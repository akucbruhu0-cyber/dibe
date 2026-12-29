use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Copy, Default)]
pub struct ReadOptions {
    /// Cuts silences out. The audio gets shorter, so timestamps no longer match the file.
    pub enhance_audio: bool,
    /// Brings quiet speech up to an even loudness. The length, and so every timestamp, stays.
    pub normalize_loudness: bool,
    pub verbose: bool,
}

impl ReadOptions {
    /// The ffmpeg filters asked for, or None when the samples can be read as they are.
    fn filters(self) -> Option<String> {
        // Loudness first: the silence threshold is absolute, and quiet speech falls under it.
        let filters: Vec<&str> = [
            (self.normalize_loudness, "loudnorm=I=-16:TP=-1.5:LRA=11"),
            (
                self.enhance_audio,
                "silenceremove=stop_periods=-1:stop_duration=0.7:stop_threshold=-45dB",
            ),
        ]
        .into_iter()
        .filter_map(|(wanted, filter)| wanted.then_some(filter))
        .collect();
        (!filters.is_empty()).then(|| filters.join(","))
    }
}

pub fn read_file_with_options(path: impl AsRef<Path>, options: ReadOptions) -> anyhow::Result<Vec<f32>> {
    let mut file = std::fs::File::open(path)?;
    read_with_options(&mut file, options)
}

/// Decodes a file on disk without loading it whole: a native WAV is read in place,
/// anything else goes to ffmpeg by path. The upload route spools to disk and lands here.
pub fn read_path_with_options(path: &Path, options: ReadOptions) -> anyhow::Result<Vec<f32>> {
    if options.filters().is_none() {
        // Buffered: hound reads a sample at a time, which on a bare File is a syscall each.
        let mut file = std::io::BufReader::new(std::fs::File::open(path)?);
        if let Ok(samples) = try_read_native_wav(&mut file) {
            return Ok(samples);
        }
    }
    convert_and_read(path, options)
}

pub fn read_with_options<R: Read + Seek>(reader: &mut R, options: ReadOptions) -> anyhow::Result<Vec<f32>> {
    if options.filters().is_none() {
        if let Ok(samples) = try_read_native_wav(reader) {
            return Ok(samples);
        }
    }

    reader.seek(SeekFrom::Start(0))?;
    let mut input = tempfile::NamedTempFile::new()?;
    std::io::copy(reader, &mut input)?;
    input.flush()?;
    convert_and_read(input.path(), options)
}

/// ffmpeg turns `input` into a native WAV in a temp file of its own (never beside the
/// input, which may be the caller's file), and the samples are read back. The output
/// is removed on every path, a failed conversion included.
fn convert_and_read(input: &Path, options: ReadOptions) -> anyhow::Result<Vec<f32>> {
    let output = tempfile::Builder::new().suffix(".wav").tempfile()?.into_temp_path();
    convert_to_native_wav(input, &output, options)?;
    try_read_native_wav(&mut std::io::BufReader::new(std::fs::File::open(&output)?))
}

pub fn convert_to_native_wav(
    input_path: impl AsRef<Path>,
    output_path: impl AsRef<Path>,
    options: ReadOptions,
) -> anyhow::Result<()> {
    let ffmpeg = find_ffmpeg()?;
    let mut args = vec![
        "-hide_banner".to_string(),
        "-i".to_string(),
        input_path.as_ref().to_string_lossy().into_owned(),
    ];

    // ffmpeg's default stream selection keeps one audio track, the one with the
    // most channels. A recording with a track per source (OBS, Discord) would lose
    // every other speaker, and the model, hearing silence where someone talks,
    // loops on a line it heard before. Mix them all when there is more than one;
    // a single track takes the same command as before.
    let tracks = count_audio_tracks(&ffmpeg, input_path.as_ref());
    let filters = options.filters();
    if tracks > 1 {
        if options.verbose {
            eprintln!("mixing {tracks} audio tracks");
        }
        let inputs: String = (0..tracks).map(|i| format!("[0:a:{i}]")).collect();
        // normalize=0: one source per track means one voice at a time, and the
        // default would divide the loudness by the track count. duration=longest:
        // a track that ends early must not cut the mix short.
        let mut graph = format!("{inputs}amix=inputs={tracks}:duration=longest:normalize=0[mix]");
        if let Some(filters) = filters {
            graph.push_str(&format!(";[mix]{filters}[out]"));
            args.extend(["-filter_complex".to_string(), graph, "-map".to_string(), "[out]".to_string()]);
        } else {
            args.extend(["-filter_complex".to_string(), graph, "-map".to_string(), "[mix]".to_string()]);
        }
    } else if let Some(filters) = filters {
        args.extend(["-af".to_string(), filters]);
    }
    args.extend(["-ar".to_string(), "16000".to_string(), "-ac".to_string(), "1".to_string()]);
    args.extend([
        "-acodec".to_string(),
        "pcm_s16le".to_string(),
        "-y".to_string(),
        output_path.as_ref().to_string_lossy().into_owned(),
    ]);

    let output = Command::new(ffmpeg).args(args).output()?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        anyhow::bail!("ffmpeg WAV conversion failed: {}", error_tail(&stderr));
    }
    if options.verbose && !output.stderr.is_empty() {
        eprint!("{}", String::from_utf8_lossy(&output.stderr));
    }
    Ok(())
}

/// The last 500 characters of what a failed ffmpeg printed: the cause comes last, after everything it
/// found out about the input.
fn error_tail(stderr: &str) -> String {
    let stderr = stderr.trim_end();
    match stderr.char_indices().rev().nth(499) {
        Some((cut, _)) if cut > 0 => format!("...{}", &stderr[cut..]),
        _ => stderr.to_owned(),
    }
}

/// How many audio streams the container holds. `ffmpeg -i` without an output
/// exits non-zero but lists every stream on stderr; anything that goes wrong
/// counts as one, which is the command that always worked.
fn count_audio_tracks(ffmpeg: &Path, input: &Path) -> usize {
    let Ok(output) = Command::new(ffmpeg).args(["-hide_banner", "-i"]).arg(input).output() else {
        return 1;
    };
    let count = String::from_utf8_lossy(&output.stderr)
        .lines()
        .filter(|line| line.trim_start().starts_with("Stream #") && line.contains("Audio:"))
        .count();
    count.max(1)
}

fn try_read_native_wav<R: Read + Seek>(reader: &mut R) -> anyhow::Result<Vec<f32>> {
    reader.seek(SeekFrom::Start(0))?;
    let mut wav = hound::WavReader::new(reader)?;
    let spec = wav.spec();
    if spec.sample_rate != 16_000
        || spec.channels != 1
        || spec.bits_per_sample != 16
        || spec.sample_format != hound::SampleFormat::Int
    {
        anyhow::bail!("not a native 16kHz mono 16-bit PCM WAV");
    }

    let samples = wav
        .samples::<i16>()
        .map(|sample| sample.map(|sample| sample as f32 / 32768.0))
        .collect::<Result<Vec<_>, _>>()?;
    if samples.is_empty() {
        anyhow::bail!("audio file contains no samples");
    }
    Ok(samples)
}

fn find_ffmpeg() -> anyhow::Result<PathBuf> {
    if let Some(path) = find_in_path("ffmpeg") {
        return Ok(path);
    }

    if let Ok(path) = std::env::var("VIBE_SERVER_FFMPEG_PATH") {
        let path = PathBuf::from(path);
        if path.exists() {
            return Ok(path);
        }
        eprintln!(
            "warning: VIBE_SERVER_FFMPEG_PATH set to {:?} but not found, continuing search",
            path
        );
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in ["ffmpeg", "ffmpeg.exe"] {
                let candidate = dir.join(name);
                if candidate.exists() {
                    return Ok(candidate);
                }
            }
        }
    }

    anyhow::bail!("ffmpeg not found")
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths)
        .map(|path| path.join(name))
        .find(|path| path.exists())
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    fn fixture(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures").join(name)
    }

    fn rms(samples: &[f32]) -> f32 {
        (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
    }

    /// two-tracks.mp4 is multi.wav split in two: track 0 carries the first 24 s and
    /// then silence, track 1 silence and then the rest. ffmpeg's default selection
    /// keeps only track 0, so the last quarter used to come out silent.
    #[test]
    fn every_track_is_heard() {
        if find_ffmpeg().is_err() {
            eprintln!("skipping: ffmpeg not found");
            return;
        }
        assert_eq!(count_audio_tracks(&find_ffmpeg().unwrap(), &fixture("two-tracks.mp4")), 2);
        assert_eq!(count_audio_tracks(&find_ffmpeg().unwrap(), &fixture("short.mp4")), 1);
        let mixed = read_file_with_options(fixture("two-tracks.mp4"), ReadOptions::default()).unwrap();
        let whole = read_file_with_options(fixture("multi.wav"), ReadOptions::default()).unwrap();
        let quarter = mixed.len() / 4;
        assert!(rms(&mixed[..quarter]) > 0.01, "first quarter is silent");
        assert!(
            rms(&mixed[mixed.len() - quarter..]) > 0.01,
            "last quarter is silent: the second track was dropped"
        );
        let drift = (mixed.len() as f32 - whole.len() as f32).abs() / whole.len() as f32;
        assert!(drift < 0.02, "mix is {} samples, source {}", mixed.len(), whole.len());
    }

    /// The upload route decodes from the spooled file; it must hear what the in-memory
    /// route heard, for a native WAV (read directly) and for a container (ffmpeg).
    #[test]
    fn read_path_matches_read_bytes() {
        let have_ffmpeg = find_ffmpeg().is_ok();
        for name in ["short.wav", "short.mp4"] {
            if name.ends_with(".mp4") && !have_ffmpeg {
                eprintln!("skipping {name}: ffmpeg not found");
                continue;
            }
            let path = fixture(name);
            let bytes = std::fs::read(&path).unwrap();
            let from_bytes = read_with_options(&mut Cursor::new(bytes), ReadOptions::default()).unwrap();
            let from_path = read_path_with_options(&path, ReadOptions::default()).unwrap();
            assert!(!from_path.is_empty(), "{name} decoded to nothing");
            assert_eq!(from_path, from_bytes, "{name}");
        }
    }

    #[test]
    fn a_failed_conversion_reports_the_cause() {
        if find_ffmpeg().is_err() {
            return;
        }
        let input = tempfile::Builder::new().prefix("הקלטה").suffix(".mp4").tempfile().unwrap();
        std::fs::write(input.path(), b"not a recording").unwrap();
        let err = read_path_with_options(input.path(), ReadOptions::default())
            .unwrap_err()
            .to_string();
        assert!(err.contains("Invalid data found"), "{err}");
    }

    /// Hebrew is two bytes a letter, so one of the two pads puts any cut inside a letter.
    #[test]
    fn a_long_error_keeps_its_end_and_is_cut_between_letters() {
        for pad in ["x", ""] {
            let stderr = format!("{pad}{}: the cause\n", "ש".repeat(1_000));
            let tail = error_tail(&stderr);
            assert!(tail.ends_with("ש: the cause"), "{tail}");
            assert!(tail.chars().count() < 600, "{} characters kept", tail.chars().count());
        }
        assert_eq!(error_tail("short\n"), "short");
    }

    /// The silence trim still applies on top of a mix.
    #[test]
    fn enhance_audio_runs_after_the_mix() {
        if find_ffmpeg().is_err() {
            return;
        }
        let plain = read_file_with_options(fixture("two-tracks.mp4"), ReadOptions::default()).unwrap();
        let trimmed = read_file_with_options(
            fixture("two-tracks.mp4"),
            ReadOptions {
                enhance_audio: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(trimmed.len() < plain.len(), "silenceremove had no effect on the mix");
    }

    /// A native WAV normally skips ffmpeg; asking for normalization must not. The length has
    /// to survive, or the transcript drifts from the recording it is played against.
    #[test]
    fn normalize_loudness_raises_quiet_audio_and_keeps_its_length() {
        if find_ffmpeg().is_err() {
            return;
        }
        let samples = read_file_with_options(fixture("single.wav"), ReadOptions::default()).unwrap();
        let quiet = tempfile::Builder::new().suffix(".wav").tempfile().unwrap();
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(quiet.path(), spec).unwrap();
        for sample in &samples {
            writer.write_sample((sample * 0.01 * 32767.0) as i16).unwrap();
        }
        writer.finalize().unwrap();

        let plain = read_path_with_options(quiet.path(), ReadOptions::default()).unwrap();
        let normalized = read_path_with_options(
            quiet.path(),
            ReadOptions {
                normalize_loudness: true,
                ..Default::default()
            },
        )
        .unwrap();

        assert!(
            rms(&normalized) > rms(&plain) * 10.0,
            "{} is not louder than {}",
            rms(&normalized),
            rms(&plain)
        );
        let drift = normalized.len().abs_diff(plain.len());
        assert!(drift < 160, "the length moved by {drift} samples");
    }
}
