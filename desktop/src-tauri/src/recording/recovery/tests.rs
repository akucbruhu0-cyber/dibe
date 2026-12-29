use super::*;
use chrono::{DateTime, Local, Utc};
use std::time::{Duration, SystemTime};

const SESSION: &str = "11111111-2222-3333-4444-555555555555";
const OTHER_SESSION: &str = "66666666-7777-8888-9999-000000000000";

fn spec(channels: u16) -> hound::WavSpec {
    hound::WavSpec {
        channels,
        sample_rate: 48_000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    }
}

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("vibe-recovery-{name}-{}", crate::ffmpeg::random_string(8)));
    std::fs::create_dir_all(&dir).expect("create dir");
    dir
}

/// What a crash leaves behind: the audio is on disk, the two sizes hound only writes on
/// flush and finalize still read 0.
fn crashed_wav(path: &Path, channels: u16, samples: usize) {
    let mut wav = hound::WavWriter::create(path, spec(channels)).expect("create");
    for _ in 0..samples {
        wav.write_sample(0.25f32).expect("write");
    }
    wav.finalize().expect("finalize");
    let mut bytes = std::fs::read(path).expect("read");
    let data = bytes.windows(4).position(|window| window == b"data").expect("data chunk");
    bytes[4..8].fill(0);
    bytes[data + 4..data + 8].fill(0);
    std::fs::write(path, bytes).expect("write");
}

/// What a launch does, in one go.
fn scan(dir: &Path, active: Option<&Path>) -> Vec<RecoveredRecording> {
    rebuild(dir, leftovers(dir, active))
}

fn sample_count(path: &Path) -> u32 {
    hound::WavReader::open(path).expect("open").len()
}

#[test]
fn repair_restores_length_of_unfinalized_file() {
    let dir = temp_dir("repair");
    let path = dir.join("capture.wav");
    crashed_wav(&path, 1, 1_000);
    assert_eq!(sample_count(&path), 0, "the header says the file is empty");

    assert_eq!(repair_wav_header(&path).expect("repair"), 4_000);
    assert_eq!(sample_count(&path), 1_000);
    // A file that is already whole stays as it is.
    assert_eq!(repair_wav_header(&path).expect("repair again"), 4_000);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn repair_trims_a_trailing_partial_frame() {
    let dir = temp_dir("trim");
    let path = dir.join("capture.wav");
    crashed_wav(&path, 2, 200);
    // The crash hit in the middle of a frame: half of a stereo float frame made it to disk.
    let mut bytes = std::fs::read(&path).expect("read");
    let whole = bytes.len();
    bytes.extend_from_slice(&[0, 0, 0x80, 0x3e]);
    std::fs::write(&path, bytes).expect("write");

    assert_eq!(repair_wav_header(&path).expect("repair"), 800);
    assert_eq!(sample_count(&path), 200);
    assert_eq!(std::fs::metadata(&path).expect("metadata").len() as usize, whole);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn scan_recovers_unfinalized_file() {
    let dir = temp_dir("recovers");
    let capture = capture_path(&dir, SESSION, 0);
    crashed_wav(&capture, 1, 48_000);
    // The recording ended three days ago; relaunching must not make it look like it ended now.
    let ended = SystemTime::now() - Duration::from_secs(3 * 24 * 3600);
    std::fs::File::options()
        .write(true)
        .open(&capture)
        .and_then(|file| file.set_modified(ended))
        .expect("set mtime");

    let recovered = scan(&dir, None);

    assert_eq!(recovered.len(), 1);
    let path = PathBuf::from(&recovered[0].path);
    assert!(
        path.is_file() && path.parent() == Some(dir.join("recovered").as_path()),
        "kept in the folder that is never wiped, apart from the captures"
    );
    // Normalized (16 kHz mono) when ffmpeg is there, the repaired capture otherwise: audio either way.
    assert!(sample_count(&path) > 0);
    assert!(!capture.exists(), "the capture was turned into the recording");
    assert_eq!(
        path.file_name().map(|name| name.to_string_lossy().into_owned()),
        Some(recovered[0].name.clone())
    );
    let recorded_at = DateTime::parse_from_rfc3339(&recovered[0].recorded_at).expect("RFC 3339");
    assert_eq!(recorded_at.timestamp(), DateTime::<Utc>::from(ended).timestamp());
    let stamp = DateTime::<Local>::from(ended).format("%Y-%m-%d %H-%M-%S");
    assert_eq!(recovered[0].name, format!("{stamp}.wav"));
    assert!(serde_json::to_value(&recovered[0]).expect("json")["recordedAt"].is_string());
    // Offered again by every launch until the UI has saved it and says so: the one that
    // collected it may have quit before it did.
    let again = scan(&dir, None);
    assert_eq!(again.len(), 1);
    assert_eq!(
        (&again[0].path, &again[0].recorded_at),
        (&recovered[0].path, &recovered[0].recorded_at)
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn scan_offers_recovered_files_again_until_they_are_forgotten() {
    let dir = temp_dir("offered");
    let recovered_dir = dir.join("recovered");
    std::fs::create_dir_all(&recovered_dir).expect("create dir");
    let left_over = recovered_dir.join("2026-10-24 09-00-00.wav");
    crashed_wav(&left_over, 1, 4_800);
    let ended = SystemTime::now() - Duration::from_secs(2 * 24 * 3600);
    std::fs::File::options()
        .write(true)
        .open(&left_over)
        .and_then(|file| file.set_modified(ended))
        .expect("set mtime");
    std::fs::write(recovered_dir.join("notes.txt"), "not audio").expect("write");
    // A phone sends what its browser records.
    let phone = recovered_dir.join("phone-2026-12-01-10-00-00.m4a");
    std::fs::write(&phone, "audio").expect("write");

    let offered = scan(&dir, None);

    assert_eq!(offered.len(), 2, "only recordings are offered, the oldest first");
    assert_eq!(offered[1].path, phone.to_string_lossy());
    forget(&recovered_dir, &phone).expect("forget");
    assert!(!phone.exists());
    assert_eq!(offered[0].path, left_over.to_string_lossy());
    assert_eq!(offered[0].name, "2026-10-24 09-00-00.wav");
    let recorded_at = DateTime::parse_from_rfc3339(&offered[0].recorded_at).expect("RFC 3339");
    assert_eq!(recorded_at.timestamp(), DateTime::<Utc>::from(ended).timestamp());
    assert!(left_over.exists(), "offering it does not consume it");
    assert_eq!(scan(&dir, None).len(), 1);

    forget(&recovered_dir, &left_over).expect("forget");
    assert!(scan(&dir, None).is_empty());
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn a_recording_saved_while_the_scan_runs_is_not_offered_by_it() {
    let dir = temp_dir("meanwhile");
    let recovered_dir = recovered_dir(&dir);
    std::fs::create_dir_all(&recovered_dir).expect("create dir");
    let (waiting, saved) = (recovered_dir.join("b.wav"), recovered_dir.join("a.wav"));
    crashed_wav(&waiting, 1, 4_800);
    crashed_wav(&capture_path(&dir, SESSION, 0), 1, 48_000);
    // What a crash left of a merge or a phone transfer.
    let unfinished = scratch_path(&dir, "wav");
    std::fs::write(&unfinished, "half a file").expect("write");

    let leftovers = leftovers(&dir, None);
    // A recording that ends, and a merge that starts, while the crashed session is being rebuilt.
    crashed_wav(&saved, 1, 4_800);
    let merging = scratch_path(&dir, "wav");
    std::fs::write(&merging, "half a file").expect("write");
    let offered = rebuild(&dir, leftovers);

    assert_eq!(offered.len(), 2, "what waited, and what was rebuilt: {offered:?}");
    assert_eq!(offered[0].path, waiting.to_string_lossy());
    assert!(offered.iter().all(|recording| recording.path != saved.to_string_lossy()));
    assert!(!unfinished.exists() && merging.exists());
    // Never saved as a project: the next launch offers it.
    assert_eq!(scan(&dir, None).len(), 3);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn forget_deletes_inside_the_recovered_folder_and_refuses_anything_else() {
    let dir = temp_dir("forget");
    let recovered_dir = dir.join("recovered");
    std::fs::create_dir_all(&recovered_dir).expect("create dir");
    let inside = recovered_dir.join("a.wav");
    let outside = dir.join("outside.wav");
    std::fs::write(&inside, "audio").expect("write");
    std::fs::write(&outside, "audio").expect("write");

    assert!(forget(&recovered_dir, &outside).is_err());
    assert!(forget(&recovered_dir, &recovered_dir.join("..").join("outside.wav")).is_err());
    assert!(forget(&recovered_dir, &recovered_dir).is_err(), "not the folder itself");
    let not_audio = recovered_dir.join("notes.txt");
    std::fs::write(&not_audio, "x").expect("write");
    assert!(forget(&recovered_dir, &not_audio).is_err(), "only recordings");
    #[cfg(unix)]
    {
        let link = recovered_dir.join("link.wav");
        std::os::unix::fs::symlink(&outside, &link).expect("symlink");
        assert!(
            forget(&recovered_dir, &link).is_err(),
            "a link out of the folder is not inside it"
        );
    }
    assert!(outside.exists() && not_audio.exists(), "nothing outside was touched");

    forget(&recovered_dir, &inside).expect("forget");
    assert!(!inside.exists());
    forget(&recovered_dir, &inside).expect("already gone is fine");
    std::fs::remove_dir_all(dir).ok();
}

/// Seconds of audio in a recovered recording, and the second its tone starts at.
fn length_and_tone(recording: &RecoveredRecording) -> (f64, f64) {
    let mut reader = hound::WavReader::open(&recording.path).expect("open");
    let rate = f64::from(reader.spec().sample_rate);
    let samples: Vec<i16> = reader.samples::<i16>().map(|sample| sample.expect("sample")).collect();
    let tone = samples.iter().position(|sample| sample.unsigned_abs() > 3_000);
    (samples.len() as f64 / rate, tone.map_or(f64::NAN, |at| at as f64 / rate))
}

/// `seconds` of a device that a crash cut off, silent or a tone throughout.
fn crashed_seconds(path: &Path, channels: u16, seconds: usize, tone: bool) {
    let mut wav = hound::WavWriter::create(path, spec(channels)).expect("create");
    for n in 0..seconds * 48_000 {
        let sample = if tone { 0.5 * (n as f32 * 0.13).sin() } else { 0.0 };
        (0..channels).for_each(|_| wav.write_sample(sample).expect("write"));
    }
    wav.finalize().expect("finalize");
    let mut bytes = std::fs::read(path).expect("read");
    let data = bytes.windows(4).position(|window| window == b"data").expect("data chunk");
    bytes[4..8].fill(0);
    bytes[data + 4..data + 8].fill(0);
    std::fs::write(path, bytes).expect("write");
}

#[test]
fn scan_joins_the_parts_of_a_session_that_crashed_after_a_full_file() {
    let dir = temp_dir("parts");
    let (mic, system) = (capture_path(&dir, SESSION, 0), capture_path(&dir, SESSION, 1));
    crashed_seconds(&mic, 1, 5, false);
    // The system audio filled its first file after 3 s and was in the second when the app died.
    crashed_seconds(&system, 2, 3, false);
    crashed_seconds(&part_path(&system, 2), 2, 2, true);
    // Another recording of the same day is not mixed into it.
    crashed_seconds(&capture_path(&dir, OTHER_SESSION, 0), 1, 1, false);

    let mut recovered = scan(&dir, None);

    assert_eq!(recovered.len(), 2, "one recording per session: {recovered:?}");
    recovered.sort_by(|a, b| length_and_tone(a).0.total_cmp(&length_and_tone(b).0));
    assert_eq!(length_and_tone(&recovered[0]).0, 1.0);
    let (length, tone) = length_and_tone(&recovered[1]);
    assert!((length - 5.0).abs() < 0.01, "{length} s");
    assert!((tone - 3.0).abs() < 0.01, "the second part starts at {tone} s");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn a_part_after_an_unreadable_one_is_not_moved_to_the_start() {
    let dir = temp_dir("broken-part");
    let (mic, system) = (capture_path(&dir, SESSION, 0), capture_path(&dir, SESSION, 1));
    crashed_seconds(&mic, 1, 5, false);
    // Nothing says how long the first part was, so nothing says when the second one starts.
    std::fs::write(&system, [0u8; 4_096]).expect("write");
    crashed_seconds(&part_path(&system, 2), 2, 2, true);

    let recovered = scan(&dir, None);

    // Nothing is lost, and the mic's recording is not covered with audio from another time.
    assert_eq!(recovered.len(), 2, "{recovered:?}");
    let whole = recovered.iter().find(|recording| recording.path.ends_with("(1).wav"));
    let mic = recovered
        .iter()
        .find(|recording| Some(recording.path.as_str()) != whole.map(|whole| whole.path.as_str()));
    let (length, tone) = length_and_tone(mic.expect("the mic"));
    assert!((length - 5.0).abs() < 0.01 && tone.is_nan(), "{length} s, tone at {tone} s");
    assert!(sample_count(Path::new(&whole.expect("the second part").path)) == 2 * 2 * 48_000);
    assert!(system.exists(), "left as it is: it may be the only copy");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn only_a_capture_is_taken_for_one() {
    let parse = |name: &str| parse_capture(Path::new(name));
    let session = SESSION.to_string();
    // What every version wrote, and the parts after it.
    assert_eq!(parse(&format!("{SESSION}-0.wav")), Some((session.clone(), 0, 1)));
    assert_eq!(parse(&format!("{SESSION}-1-2.wav")), Some((session.clone(), 1, 2)));
    assert_eq!(
        parse_capture(&part_path(&capture_path(Path::new(""), SESSION, 3), 12)),
        Some((session, 3, 12))
    );
    for other in [
        format!("{SESSION}.wav"),
        format!("{SESSION}-0.m4a"),
        format!("{SESSION}-0-2-3.wav"),
        format!("{SESSION}-x.wav"),
        "2026-10-24 09-00-00.wav".to_string(),
        "unfinished-abc.wav".to_string(),
        "הקלטה ארוכה מאוד של שיעור-1.wav".to_string(),
    ] {
        assert_eq!(parse(&other), None, "{other}");
    }
}

#[test]
fn scan_leaves_an_unreadable_capture_alone() {
    let dir = temp_dir("unreadable");
    // A power cut lost the header of these files but not their audio: unreadable is not empty.
    let damage = |path: &Path| {
        crashed_wav(path, 1, 48_000);
        let mut bytes = std::fs::read(path).expect("read");
        bytes[..64].fill(0);
        std::fs::write(path, &bytes).expect("write");
        bytes
    };
    let lone = capture_path(&dir, OTHER_SESSION, 0);
    let lone_bytes = damage(&lone);
    let sibling = capture_path(&dir, SESSION, 1);
    let sibling_bytes = damage(&sibling);
    // A healthy session recovers around them.
    crashed_wav(&capture_path(&dir, SESSION, 0), 1, 48_000);

    let recovered = scan(&dir, None);

    assert_eq!(recovered.len(), 1, "the readable device is recovered, nothing else");
    assert_eq!(std::fs::read(&lone).expect("still there"), lone_bytes);
    assert_eq!(std::fs::read(&sibling).expect("still there"), sibling_bytes);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn scan_skips_active_session_file() {
    let dir = temp_dir("active");
    let (mic, system) = (capture_path(&dir, SESSION, 0), capture_path(&dir, SESSION, 1));
    crashed_wav(&mic, 1, 4_800);
    crashed_wav(&system, 2, 4_800);
    crashed_wav(&capture_path(&dir, OTHER_SESSION, 0), 1, 4_800);

    // The running session has one file per device; naming either one protects both.
    let recovered = scan(&dir, Some(&mic));

    assert_eq!(recovered.len(), 1, "only the dead session is recovered");
    assert!(mic.exists() && system.exists());
    assert_eq!(sample_count(&mic), 0, "still being written: left exactly as it was");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn scan_makes_one_recording_of_a_sessions_devices() {
    let dir = temp_dir("devices");
    crashed_wav(&capture_path(&dir, SESSION, 0), 1, 48_000);
    crashed_wav(&capture_path(&dir, SESSION, 1), 2, 96_000);

    let recovered = scan(&dir, None);

    assert_eq!(recovered.len(), 1);
    let list = |dir: &Path| -> Vec<PathBuf> {
        std::fs::read_dir(dir)
            .expect("read dir")
            .map(|entry| entry.expect("entry").path())
            .collect()
    };
    // Merged when ffmpeg is there, the longer capture otherwise: one file holding audio, no leftovers.
    assert_eq!(list(&dir), vec![dir.join("recovered")]);
    assert_eq!(list(&dir.join("recovered")), vec![PathBuf::from(&recovered[0].path)]);
    assert!(sample_count(&PathBuf::from(&recovered[0].path)) > 0);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn scan_drops_sessions_without_audio() {
    let dir = temp_dir("silent");
    // A crash before the first checkpoint leaves an empty file, or just the header.
    let empty = capture_path(&dir, SESSION, 0);
    std::fs::write(&empty, []).expect("write");
    let header_only = capture_path(&dir, SESSION, 1);
    crashed_wav(&header_only, 1, 0);

    assert!(scan(&dir, None).is_empty());
    assert!(!empty.exists() && !header_only.exists());
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn recovered_recordings_are_handed_over_once() {
    let pending = PendingRecovery::default();
    assert!(
        tauri::async_runtime::block_on(pending.take()).is_empty(),
        "no scan was started"
    );
    pending.start(|| {
        vec![RecoveredRecording {
            path: "a.wav".into(),
            name: "a.wav".into(),
            recorded_at: "2026-10-25T10:00:00+00:00".into(),
        }]
    });
    assert_eq!(tauri::async_runtime::block_on(pending.take()).len(), 1);
    assert!(tauri::async_runtime::block_on(pending.take()).is_empty());
}

#[test]
fn scan_ignores_a_missing_folder() {
    assert!(scan(&std::env::temp_dir().join("vibe-recovery-never-created"), None).is_empty());
}
