//! Turns the per-device WAVs of one recording into the single file the app keeps: each device's
//! parts joined, the devices merged, the result normalized. Shared by a normal stop and by the
//! recovery of a recording the app never got to stop.

use super::recovery::{recovered_dir, scratch_path};
use crate::cmd::files::available_path;
use crate::error::LogError;
use crate::ffmpeg::get_local_time;
use eyre::eyre;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

/// One device's audio: its files in order, each a WAV with the number of samples in it. A device has
/// more than one when a file reached the size limit of a WAV (see `writer`).
pub type Capture = Vec<(PathBuf, u64)>;

pub fn remove_files(paths: impl IntoIterator<Item = PathBuf>) {
    for path in paths {
        if path.exists() {
            std::fs::remove_file(path).map_err(|e| eyre!("{e:?}")).log_error();
        }
    }
}

/// Moves a finished file into `dir` as `<stem>.<its extension>`, or under the next free name. A
/// rename, so `dir` never holds half a file, whenever the app dies.
pub fn publish(file: &Path, dir: &Path, stem: &str) -> std::io::Result<PathBuf> {
    // A free name is only free until the next one takes it, and a rename replaces what is there.
    static NAMING: Mutex<()> = Mutex::new(());
    let _naming = NAMING.lock().unwrap_or_else(PoisonError::into_inner);
    std::fs::create_dir_all(dir)?;
    // On the disk before the audio it was made of is deleted: a power cut must find one of them.
    std::fs::File::options()
        .write(true)
        .open(file)
        .and_then(|file| file.sync_all())
        .log_error();
    let extension = file.extension().unwrap_or_default().to_string_lossy();
    let rename = |stem: &str| {
        let target = available_path(dir, stem, &extension);
        std::fs::rename(file, &target).map(|()| target)
    };
    // A name the disk refuses, like one that is too long, must not cost the recording.
    rename(stem).or_else(|_| rename(&get_local_time()))
}

/// Moves a capture that is in no recording into the recovered folder beside it, where the next
/// launch offers it as a recording of its own. Where it cannot be moved it stays put, and the next
/// launch's scan rebuilds it from there.
pub fn offer_capture(capture: &Path, stem: &str) -> Option<PathBuf> {
    publish(capture, &recovered_dir(capture.parent()?), stem)
        .map_err(|error| eyre!("could not move {} to the recovered folder: {error}", capture.display()))
        .log_error()
}

fn samples(device: &Capture) -> u64 {
    device.iter().map(|(_, samples)| samples).sum()
}

/// One file with the audio of `devices` (none of them empty), and the captures that are in it:
/// all of them, or when ffmpeg fails those of the device with the most audio, or its longest part.
fn merge(devices: &[Capture], work_dir: &Path, warnings: &mut Vec<String>) -> (PathBuf, Vec<PathBuf>) {
    if let [device] = devices {
        if let [(only, _)] = device.as_slice() {
            return (only.clone(), vec![only.clone()]);
        }
    }
    let files: Vec<Vec<PathBuf>> = devices
        .iter()
        .map(|device| device.iter().map(|(path, _)| path.clone()).collect())
        .collect();
    let merged = scratch_path(work_dir, "wav");
    let Err(error) = crate::ffmpeg::merge_wav_files(&files, &merged) else {
        return (merged, files.concat());
    };
    std::fs::remove_file(&merged).ok();
    let message = format!(
        "Audio merge failed; preserving the device with the most audio; the rest is kept and offered as separate recordings at the next launch: {error:#}"
    );
    tracing::error!("{message}");
    warnings.push(message);
    let best = devices
        .iter()
        .max_by_key(|device| samples(device))
        .cloned()
        .unwrap_or_default();
    let less = match devices {
        [_] => best.into_iter().max_by_key(|(_, samples)| *samples).into_iter().collect(),
        _ => best,
    };
    merge(&[less], work_dir, warnings)
}

/// Joins, merges and normalizes the captures of `devices` into `out_dir/<stem>.wav`, removes what
/// went into it, and returns it; captures a failed merge left out follow it, each a recording of its
/// own in the recovered folder. A failed normalization keeps the audio unnormalized. `warnings` says
/// what failed and why. Nothing when no capture holds any audio; the empty files are removed.
///
/// Everything unfinished is written to `work_dir`, on the same disk as `out_dir`.
pub fn finalize_captures(
    devices: &[Capture],
    work_dir: &Path,
    out_dir: &Path,
    stem: &str,
    warnings: &mut Vec<String>,
) -> Vec<PathBuf> {
    let captures = || devices.iter().flatten().map(|(path, _)| path.clone());
    let with_audio: Vec<Capture> = devices
        .iter()
        .map(|device| device.iter().filter(|(_, samples)| *samples > 0).cloned().collect())
        .filter(|device: &Capture| !device.is_empty())
        .collect();
    if with_audio.is_empty() {
        remove_files(captures());
        return Vec::new();
    }

    let (merged, used) = merge(&with_audio, work_dir, warnings);
    let normalized = scratch_path(work_dir, "wav");
    let finished = match crate::ffmpeg::normalize(merged.clone(), normalized.clone(), None) {
        Ok(()) => normalized,
        Err(error) => {
            std::fs::remove_file(&normalized).ok();
            let message = format!("Audio normalization failed; preserving the unnormalized capture: {error:#}");
            tracing::error!("{message}");
            warnings.push(message);
            merged.clone()
        }
    };
    let output = match publish(&finished, out_dir, stem) {
        Ok(output) => output,
        Err(error) => {
            // The caller still gets it, but nothing is deleted: the next launch rebuilds the
            // recording from its captures.
            tracing::error!("could not move {} to {}: {error}", finished.display(), out_dir.display());
            return vec![finished];
        }
    };

    // Only now that the recording is in place: a crash before this leaves it twice, never not at all.
    let empty = devices
        .iter()
        .flatten()
        .filter(|(_, samples)| *samples == 0)
        .map(|(path, _)| path.clone());
    remove_files(
        used.iter()
            .cloned()
            .chain(empty)
            .chain([merged])
            .filter(|path| *path != output),
    );
    let left_out = with_audio
        .iter()
        .flatten()
        .map(|(path, _)| path)
        .filter(|path| !used.contains(path));
    let mut saved = vec![output];
    saved.extend(left_out.filter_map(|capture| offer_capture(capture, stem)));
    saved
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ffmpeg::random_string;
    use crate::recording::recovery::part_path;

    fn temp_dir(name: &str) -> PathBuf {
        // What a folder in a user's disk may be called: ffmpeg gets it as it is.
        let dir = std::env::temp_dir().join(format!("vibe finalize's {name} שלו-{}", random_string(8)));
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    /// A 48 kHz WAV of `seconds`, silent but for a full second of 0.5 from `tone_at` on.
    fn wav(path: &Path, channels: u16, seconds: usize, tone_at: Option<usize>) -> (PathBuf, u64) {
        let spec = hound::WavSpec {
            channels,
            sample_rate: 48_000,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        };
        let mut writer = hound::WavWriter::create(path, spec).expect("create");
        for second in 0..seconds {
            // A tone, not a constant: a resampler may take a constant for an offset and filter it.
            for n in 0..48_000 {
                let on = tone_at == Some(second);
                let sample = if on { 0.5 * (n as f32 * 0.13).sin() } else { 0.0 };
                (0..channels).for_each(|_| writer.write_sample(sample).expect("write"));
            }
        }
        writer.finalize().expect("finalize");
        (path.to_path_buf(), (seconds * 48_000 * usize::from(channels)) as u64)
    }

    /// Seconds of audio in a finished recording, and the second its tone starts and ends at.
    fn length_and_tone(path: &Path) -> (f64, f64, f64) {
        let mut reader = hound::WavReader::open(path).expect("open");
        assert_eq!((reader.spec().sample_rate, reader.spec().channels), (16_000, 1), "normalized");
        let samples: Vec<i16> = reader.samples::<i16>().map(|sample| sample.expect("sample")).collect();
        let loud = |sample: &i16| sample.unsigned_abs() > 3_000;
        let at = |index: Option<usize>| index.map_or(f64::NAN, |index| index as f64 / 16_000.0);
        (
            samples.len() as f64 / 16_000.0,
            at(samples.iter().position(loud)),
            at(samples.iter().rposition(loud)),
        )
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_devices_parts_become_one_recording_on_the_other_devices_clock() {
        let dir = temp_dir("parts");
        // The mic wrote one file; the system audio, twice the size, needed three for the same 5 s.
        let mic = dir.join("s-0.wav");
        let system = dir.join("s-1.wav");
        let captures = [
            vec![wav(&mic, 1, 5, None)],
            vec![
                wav(&system, 2, 2, None),
                wav(&part_path(&system, 2), 2, 2, Some(1)),
                wav(&part_path(&system, 3), 2, 1, None),
            ],
        ];
        let mut warnings = Vec::new();

        let saved = finalize_captures(&captures, &dir, &recovered_dir(&dir), "talk", &mut warnings);

        assert_eq!(warnings, Vec::<String>::new());
        assert_eq!(saved, vec![recovered_dir(&dir).join("talk.wav")]);
        let (length, start, end) = length_and_tone(&saved[0]);
        assert!((length - 5.0).abs() < 0.01, "{length} s");
        assert!(
            (start - 3.0).abs() < 0.01 && (end - 4.0).abs() < 0.01,
            "tone at {start}-{end} s"
        );
        assert_eq!(files(&dir), ["recovered"], "nothing left to recover or to clean up");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn one_devices_parts_are_joined() {
        let dir = temp_dir("one device");
        let mic = dir.join("s-0.wav");
        // The last part was opened and never written to.
        let captures = [vec![
            wav(&mic, 1, 1, None),
            wav(&part_path(&mic, 2), 1, 2, Some(0)),
            wav(&part_path(&mic, 3), 1, 0, None),
        ]];

        let saved = finalize_captures(&captures, &dir, &recovered_dir(&dir), "talk", &mut Vec::new());

        let (length, start, _) = length_and_tone(&saved[0]);
        assert!(
            (length - 3.0).abs() < 0.01 && (start - 1.0).abs() < 0.01,
            "{length} s, tone at {start} s"
        );
        assert_eq!(files(&dir), ["recovered"]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_failed_merge_offers_the_other_device_at_the_next_launch() {
        let dir = temp_dir("merge failed");
        let mic = wav(&dir.join("s-0.wav"), 1, 1, None);
        // ffmpeg cannot read this one, so the merge fails.
        let system = dir.join("s-1.wav");
        std::fs::write(&system, b"not audio").expect("write");
        let mut warnings = Vec::new();

        let captures = [vec![mic], vec![(system, 100)]];
        let saved = finalize_captures(&captures, &dir, &recovered_dir(&dir), "talk", &mut warnings);

        // The recording has the name; the audio it is missing waits beside it, not deleted.
        let recovered = recovered_dir(&dir);
        assert_eq!(saved, vec![recovered.join("talk.wav"), recovered.join("talk (1).wav")]);
        assert_eq!(length_and_tone(&saved[0]).0, 1.0);
        assert_eq!(std::fs::read(&saved[1]).ok().as_deref(), Some(&b"not audio"[..]));
        assert_eq!(files(&dir), ["recovered"]);
        assert!(warnings.iter().any(|warning| warning.contains("next launch")), "{warnings:?}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_failed_merge_loses_no_part_of_any_device() {
        let dir = temp_dir("part failed");
        let (mic, system) = (dir.join("s-0.wav"), dir.join("s-1.wav"));
        std::fs::write(part_path(&mic, 2), b"not audio").expect("write");
        let captures = [
            vec![wav(&mic, 1, 2, None), (part_path(&mic, 2), 100)],
            vec![wav(&system, 2, 2, None), wav(&part_path(&system, 2), 2, 1, Some(0))],
        ];
        let mut warnings = Vec::new();

        let saved = finalize_captures(&captures, &dir, &recovered_dir(&dir), "talk", &mut warnings);

        // The device with the most audio is whole: only the other one could not be read.
        let (length, start, _) = length_and_tone(&saved[0]);
        assert!(
            (length - 3.0).abs() < 0.01 && (start - 2.0).abs() < 0.01,
            "{length} s, tone at {start} s"
        );
        assert_eq!(files(&recovered_dir(&dir)), ["talk (1).wav", "talk (2).wav", "talk.wav"]);
        assert_eq!(saved.len(), 3);
        assert_eq!(files(&dir), ["recovered"]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_name_the_disk_refuses_does_not_cost_the_recording() {
        let dir = temp_dir("long name");
        let captures = [vec![wav(&dir.join("s-0.wav"), 1, 1, None)]];

        let saved = finalize_captures(&captures, &dir, &recovered_dir(&dir), &"שיעור".repeat(60), &mut Vec::new());

        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].parent(), Some(recovered_dir(&dir).as_path()));
        assert_eq!(length_and_tone(&saved[0]).0, 1.0);
        std::fs::remove_dir_all(dir).ok();
    }
}
