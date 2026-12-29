use super::*;
use crate::ffmpeg::random_string;
use crate::recording::writer::LiveFeed;
use crate::transcript::Segment;
use std::str::FromStr;
use std::sync::atomic::AtomicU64;

fn spawn(path: &Path, spec: hound::WavSpec, rx: rtrb::Consumer<f32>, live: Option<LiveFeed>) -> WriterHandle {
    spawn_writer(
        path.to_path_buf(),
        spec,
        rx,
        Limits::default(),
        || {},
        |_| {},
        live,
        Arc::default(),
    )
    .expect("spawn")
}

fn disconnected(device: usize, warning: &str) -> FailedDevice {
    FailedDevice {
        device,
        warning: warning.to_string(),
        disconnected: true,
    }
}

fn sample_names() -> Vec<String> {
    ["MacBook Mic", "Speakers", "AirPods"].map(String::from).to_vec()
}

#[test]
fn mark_defaults_marks_input_and_output_defaults() {
    let flags = mark_defaults(&sample_names(), Some("MacBook Mic"), Some("Speakers"));
    assert_eq!(flags, vec![true, true, false]);
}

#[test]
fn mark_defaults_tolerates_a_machine_without_a_default_input() {
    // A Mac mini has no microphone: the list still comes back, with only the output marked.
    assert_eq!(
        mark_defaults(&sample_names(), None, Some("Speakers")),
        vec![false, true, false]
    );
    assert_eq!(mark_defaults(&sample_names(), None, None), vec![false; 3]);
    assert!(mark_defaults(&[], None, None).is_empty());
}

#[test]
fn device_id_roundtrips_through_string() {
    // CoreAudio UIDs contain colons of their own; only the first one separates the host.
    let id = DeviceId::new(cpal::default_host().id(), "AppleUSBAudioEngine:Vendor:Mic:1234:1");
    assert_eq!(DeviceId::from_str(&id.to_string()).expect("parses back"), id);
}

#[test]
fn missing_device_is_reported_by_name() {
    let host = cpal::default_host();
    let gone = AudioDevice {
        is_default: false,
        is_input: true,
        id: DeviceId::new(host.id(), "no-such-device").to_string(),
        name: "AirPods".to_string(),
    };
    let error = start_error(find_device(&host, &gone).expect_err("nothing has this id"));
    assert_eq!(error.code, "device_unavailable");
    assert!(error.message.contains("AirPods"));

    // An index saved by an older version is not a device id at all.
    let legacy = AudioDevice {
        id: "2".to_string(),
        ..gone
    };
    let error = start_error(find_device(&host, &legacy).expect_err("an index is no id"));
    assert_eq!(error.code, "device_unavailable");
}

#[test]
fn other_start_failures_stay_internal() {
    let error = start_error(eyre!("disk full"));
    assert_eq!(error.code, "internal_error");
    assert!(error.message.contains("disk full"));
}

#[test]
fn discarded_recording_leaves_nothing_to_recover() {
    let path = std::env::temp_dir().join(format!("vibe-discard-{}.wav", random_string(8)));
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 48_000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let (mut tx, rx) = capture::ring(&spec);
    let writer = spawn(&path, spec, rx, None);
    // A first device was already recording when the second one failed to start.
    capture::push_samples(&[0.5f32; 4_800], 1, &mut tx, &writer.dropped);
    let mut recording = ActiveRecording::new("session".to_string(), RecordingOrigin::Meeting, None);
    recording.writers.push(writer);
    recording.wav_paths.push(path.clone());

    discard_recording(recording);

    // Left in the in-progress folder it would be recovered at the next launch as a crash.
    assert!(!path.exists());
}

#[test]
fn stream_error_finishes_session_with_audio() {
    let path = std::env::temp_dir().join(format!("vibe-stream-error-{}.wav", random_string(8)));
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 48_000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let (mut tx, rx) = capture::ring(&spec);
    let writer = spawn(&path, spec, rx, None);
    let state = RecordingState::default();
    let session_id = state.try_begin(RecordingOrigin::Meeting).expect("begin");
    // The device delivered 0.1 s of audio and was unplugged: cpal calls the error callback and
    // never the data callback again.
    capture::push_samples(&[0.5f32; 4_800], 1, &mut tx, &writer.dropped);
    drop(tx);
    let mut recording = ActiveRecording::new(session_id.clone(), RecordingOrigin::Meeting, None);
    recording.writers.push(writer);
    recording.wav_paths.push(path.clone());
    assert!(state.install(recording).is_ok());

    // What the error callback does: the only device failed, so the session ends; its captures
    // are closed, what was saved is kept and the failure rides on it as a warning.
    let failure = "The recording device stopped (Device disconnected)".to_string();
    let DeviceFailure::Ended(recording) = state.device_failed(&session_id, disconnected(0, &failure)) else {
        panic!("the failure ends the active session");
    };
    let closed = close_captures(recording.streams, recording.writers, recording.wav_paths);
    let (event, payload) = recording_event(&session_id, recording.origin, Some(&path), vec![failure.clone()], true, None);

    assert_eq!(
        closed.devices,
        vec![vec![(path.clone(), 4_800)]],
        "the audio before the failure was saved"
    );
    assert_eq!(hound::WavReader::open(&path).expect("saved WAV").len(), 4_800);
    assert_eq!(event, "record_finish", "saved audio becomes a project");
    assert_eq!(payload["path"], path.to_string_lossy().as_ref());
    assert_eq!(payload["origin"], "meeting");
    assert!(payload["warning"]
        .as_str()
        .is_some_and(|warning| warning.contains("Device disconnected")));
    // A second error from it finds no session left to end.
    let again = state.device_failed(&session_id, disconnected(0, &failure));
    assert!(matches!(again, DeviceFailure::Known));
    // Had the device failed before delivering any audio, there would be no project: an error says why.
    let (event, payload) = recording_event(&session_id, recording.origin, None, vec![failure], true, None);
    assert_eq!(event, "record_error");
    assert!(payload["message"]
        .as_str()
        .is_some_and(|message| message.contains("Device disconnected")));
    std::fs::remove_file(path).ok();
}

#[test]
fn a_failed_device_leaves_the_other_recording_until_the_stop() {
    let dir = std::env::temp_dir().join(format!("vibe-device-failed-{}", random_string(8)));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 48_000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let state = RecordingState::default();
    let session_id = state.try_begin(RecordingOrigin::Meeting).expect("begin");
    let mut recording = ActiveRecording::new(session_id.clone(), RecordingOrigin::Meeting, None);
    let mut rings = Vec::new();
    for device in 0..2 {
        let path = dir.join(format!("{device}.wav"));
        let (tx, rx) = capture::ring(&spec);
        recording.writers.push(spawn(&path, spec, rx, None));
        recording.wav_paths.push(path);
        rings.push(tx);
    }
    let dropped = recording.writers[1].dropped.clone();
    let (mic, system) = (dir.join("0.wav"), dir.join("1.wav"));
    assert!(state.install(recording).is_ok());

    // The mic (AirPods) delivers 0.1 s and goes away; the system audio goes on.
    capture::push_samples(&[0.5f32; 4_800], 1, &mut rings[0], &AtomicU64::new(0));
    let failure = "A recording device stopped (Device disconnected)".to_string();
    let goes_on = state.device_failed(&session_id, disconnected(0, &failure));
    assert!(matches!(goes_on, DeviceFailure::GoesOn(RecordingOrigin::Meeting)));
    capture::push_samples(&[0.5f32; 9_600], 1, &mut rings[1], &dropped);

    // The user's Stop: what the mic saved and its failure ride on the recording.
    let recording = state.take(&session_id).expect("still recording");
    let (event, payload) = finished_event(recording, &dir, &dir);

    assert_eq!(event, "record_finish");
    assert_eq!(payload["deviceDisconnected"], true);
    assert!(payload["warning"]
        .as_str()
        .is_some_and(|warning| warning.contains("Device disconnected")));
    let saved = PathBuf::from(payload["path"].as_str().expect("a path"));
    assert!(saved.is_file());
    assert!(!mic.exists() && !system.exists(), "both captures went into the recording");
    std::fs::remove_dir_all(dir).ok();
}

/// 48 kHz float audio of `channels` for one device.
fn device_spec(channels: u16) -> hound::WavSpec {
    hound::WavSpec {
        channels,
        sample_rate: 48_000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    }
}

/// Delivers `seconds` of a device like its callback would, silent but for a tone in second `tone_at`.
fn play(tx: &mut rtrb::Producer<f32>, dropped: &AtomicU64, channels: u16, seconds: usize, tone_at: usize) {
    for n in 0..seconds * 48_000 {
        let on = n / 48_000 == tone_at;
        let sample = if on { 0.5 * (n as f32 * 0.13).sin() } else { 0.0 };
        while tx.slots() < usize::from(channels) {
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        capture::push_samples(&vec![sample; usize::from(channels)], usize::from(channels), tx, dropped);
    }
}

#[test]
fn a_recording_past_the_file_size_limit_is_one_recording_with_every_second_in_place() {
    let dir = std::env::temp_dir().join(format!("vibe-long-{}", random_string(8)));
    let recovered = recovery::recovered_dir(&dir);
    std::fs::create_dir_all(&dir).expect("temp dir");
    let mut recording = ActiveRecording::new("session".to_string(), RecordingOrigin::Meeting, Some("talk".to_string()));
    // Three seconds of the stereo system audio fill a file, which holds six of the mono mic: a
    // 10 s meeting takes 2 files of the mic and 4 of the system audio.
    let limits = Limits {
        max_samples: 3 * 2 * 48_000,
        ..Limits::default()
    };
    for (device, channels, tone_at) in [(0, 1, 7), (1, 2, 4)] {
        let path = dir.join(format!("{device}.wav"));
        let spec = device_spec(channels);
        let (mut tx, rx) = capture::ring(&spec);
        let writer = spawn_writer(path.clone(), spec, rx, limits, || {}, |_| {}, None, Arc::default()).expect("spawn");
        play(&mut tx, &writer.dropped, channels, 10, tone_at);
        recording.writers.push(writer);
        recording.wav_paths.push(path);
    }

    let (event, payload) = finished_event(recording, &dir, &recovered);

    assert_eq!((event, &payload["warning"]), ("record_finish", &Value::Null));
    let saved = PathBuf::from(payload["path"].as_str().expect("a path"));
    assert_eq!(saved, recovered.join("talk.wav"));
    let mut reader = hound::WavReader::open(&saved).expect("open");
    assert_eq!(reader.spec().sample_rate, 16_000);
    let samples: Vec<i16> = reader.samples::<i16>().map(|sample| sample.expect("sample")).collect();
    assert_eq!(samples.len(), 10 * 16_000);
    // The tone of the system audio's 2nd file, and the one of the mic's 2nd: each in its own second.
    let loud: Vec<usize> = samples
        .chunks(1_600)
        .enumerate()
        // Most of it: the resampler rings for a moment past the end of a tone.
        .filter(|(_, tenth)| tenth.iter().filter(|sample| sample.unsigned_abs() > 3_000).count() > 800)
        .map(|(tenth, _)| tenth)
        .collect();
    assert_eq!(
        loud,
        (40..50).chain(70..80).collect::<Vec<_>>(),
        "tenths of a second with a tone"
    );
    let left: Vec<_> = std::fs::read_dir(&dir)
        .expect("read dir")
        .map(|entry| entry.expect("entry").path())
        .collect();
    assert_eq!(left, vec![recovered], "no part is left behind");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn devices_that_can_no_longer_be_saved_keep_all_their_parts() {
    let dir = std::env::temp_dir().join(format!("vibe-disk-full-{}", random_string(8)));
    let state = RecordingState::default();
    let session_id = state.try_begin(RecordingOrigin::Meeting).expect("begin");
    let mut recording = ActiveRecording::new(session_id.clone(), RecordingOrigin::Meeting, None);
    let limits = Limits {
        max_samples: 48_000,
        ..Limits::default()
    };
    let (failed, failures) = std::sync::mpsc::channel();
    for device in 0..2 {
        let path = dir.join(format!("{device}.wav"));
        // In the way of the third file: stands for the disk that fills up.
        std::fs::create_dir_all(recovery::part_path(&path, 3)).expect("temp dir");
        let spec = device_spec(1);
        let (mut tx, rx) = capture::ring(&spec);
        let failed = failed.clone();
        let on_error = move |error: &eyre::Report| failed.send(write_failure(device, error)).expect("the test waits");
        let writer = spawn_writer(path.clone(), spec, rx, limits, || {}, on_error, None, Arc::default()).expect("spawn");
        capture::push_samples(&[0.5f32; 120_000], 1, &mut tx, &writer.dropped);
        recording.writers.push(writer);
        recording.wav_paths.push(path);
    }
    assert!(state.install(recording).is_ok());

    // What `end_on_write_error` does with each, off the writer's thread and before any stop.
    let mut reported: Vec<FailedDevice> = (0..2)
        .map(|_| {
            failures
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("reported at once")
        })
        .collect();
    reported.sort_by_key(|failure| std::cmp::Reverse(failure.device));
    let goes_on = state.device_failed(&session_id, reported.remove(0));
    assert!(matches!(goes_on, DeviceFailure::GoesOn(_)));
    let DeviceFailure::Ended(recording) = state.device_failed(&session_id, reported.remove(0)) else {
        panic!("no other device records");
    };
    let (event, payload) = finished_event(*recording, &dir, &dir.join("recovered"));

    assert_eq!(event, "record_finish");
    let saved = hound::WavReader::open(payload["path"].as_str().expect("a path")).expect("open");
    assert_eq!(saved.duration(), 2 * 16_000, "both whole files of each device");
    let warning = payload["warning"].as_str().expect("a warning");
    assert_eq!(
        warning.matches("could not be saved").count(),
        2,
        "each device once, not again at the stop: {warning}"
    );
    assert_eq!(payload["deviceDisconnected"], false, "the devices are still there");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn only_a_dictation_ends_in_the_folder_that_is_wiped() {
    let dir = std::env::temp_dir().join(format!("vibe-output-{}", random_string(8)));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let recovered = recovery::recovered_dir(&dir);
    let temp = get_vibe_temp_folder();
    for origin in [RecordingOrigin::Manual, RecordingOrigin::Shortcut, RecordingOrigin::Meeting] {
        assert_eq!(output_dirs(dir.clone(), origin), (dir.clone(), recovered.clone()));
    }
    assert_eq!(
        output_dirs(dir.clone(), RecordingOrigin::Dictation),
        (temp.clone(), temp.clone())
    );

    // A recovered folder that cannot be made costs the safety net, not the recording.
    std::fs::remove_dir(&recovered).expect("created by the call above");
    std::fs::write(&recovered, "in the way").expect("write");
    assert_eq!(output_dirs(dir.clone(), RecordingOrigin::Meeting), (temp.clone(), temp));
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn a_lost_device_is_announced_with_the_session_it_belongs_to() {
    let payload = record_warning("s1", RecordingOrigin::Meeting, "A recording device stopped");
    let expected = json!({ "sessionId": "s1", "origin": "meeting", "message": "A recording device stopped" });
    assert_eq!(payload, expected);
}

#[test]
fn recording_without_live_finishes_as_before() {
    let dir = std::env::temp_dir().join(format!("vibe-no-live-{}", random_string(8)));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let path = dir.join("capture.wav");
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 48_000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut recording = ActiveRecording::new("session".to_string(), RecordingOrigin::Manual, Some("talk".to_string()));
    // What start_streams hands each writer when the recording did not ask for live.
    let live = recording.live.as_ref().map(|live| live.feed(0));
    assert!(live.is_none(), "no client, so no tap");
    let (mut tx, rx) = capture::ring(&spec);
    let writer = spawn(&path, spec, rx, live);
    capture::push_samples(&[0.5f32; 4_800], 1, &mut tx, &writer.dropped);
    recording.writers.push(writer);
    recording.wav_paths.push(path);

    let (event, payload) = finished_event(recording, &dir, &dir);

    assert_eq!(event, "record_finish");
    assert_eq!(payload.get("liveSegments"), Some(&Value::Null));
    assert_eq!(payload.get("liveComplete"), Some(&Value::Null), "null when live was off");
    let saved = PathBuf::from(payload["path"].as_str().expect("a path"));
    assert!(saved.starts_with(&dir) && saved.is_file());
    std::fs::remove_dir_all(dir).ok();
}

fn said(text: &str) -> LiveTranscript {
    LiveTranscript {
        finals: vec![Segment {
            start: 0,
            stop: 100,
            text: text.to_string(),
            speaker: None,
        }],
        complete: true,
    }
}

#[test]
fn captures_stay_recoverable_while_the_live_finals_are_awaited() {
    let dir = std::env::temp_dir().join(format!("vibe-live-stop-{}", random_string(8)));
    let out_dir = dir.join("out");
    std::fs::create_dir_all(&out_dir).expect("temp dirs");
    let path = dir.join("capture.wav");
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 48_000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut recording = ActiveRecording::new("session".to_string(), RecordingOrigin::Manual, None);
    let (mut tx, rx) = capture::ring(&spec);
    let writer = spawn(&path, spec, rx, None);
    capture::push_samples(&[0.5f32; 4_800], 1, &mut tx, &writer.dropped);
    recording.writers.push(writer);
    recording.wav_paths.push(path.clone());
    // The stop waits for the last finals; an app quit during that wait must still find the
    // capture in the in-progress folder, where the next launch recovers it.
    let capture = path.clone();
    let task = tauri::async_runtime::spawn(async move {
        for _ in 0..100 {
            if !capture.exists() {
                return said("finalized while waiting");
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        said("recoverable")
    });
    recording.live = Some(LiveClient::with_task(task));

    let (event, payload) = finished_event(recording, &dir, &out_dir);

    assert_eq!(event, "record_finish");
    assert_eq!(payload["liveSegments"][0]["text"], "recoverable");
    assert_eq!(payload["liveComplete"], true);
    assert!(!path.exists(), "finalized once the finals were in");
    std::fs::remove_dir_all(dir).ok();
}
