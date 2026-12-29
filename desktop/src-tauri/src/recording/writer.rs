//! The thread that moves captured audio from the ring to disk.
//!
//! The audio callback only pushes samples into a lock-free ring (see `capture`). This thread
//! empties it every ~20 ms into a 32-bit float WAV and checkpoints the header every
//! `checkpoint_every`, so the file on disk is readable up to the last checkpoint even if the app
//! dies without finalizing it. A file that is full is finalized and the audio goes on in the next
//! part, so a recording may be of any length. The drain tick also runs `on_tick`, the non-realtime
//! home of anything the callback must not do itself (the level meter's emit). It can also hand a
//! copy of every drained chunk to the live transcription tap (see `live_tap`).

use crate::recording::finalize::Capture;
use crate::recording::live_tap::LiveTap;
use crate::recording::recovery::part_path;
use eyre::{bail, eyre, Context, Result};
use std::fs::File;
use std::io::BufWriter;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// How often the writer empties the ring.
const DRAIN_EVERY: Duration = Duration::from_millis(20);
/// Silence written where a pause begins: it marks the pause in the file, and it is the quiet that
/// lets live transcription close the sentence that was being spoken (it needs 600 ms).
const PAUSE_GAP: Duration = Duration::from_secs(1);

/// How a writer keeps its audio safe on disk. Tests shrink both.
#[derive(Clone, Copy)]
pub struct Limits {
    /// How often the WAV header is brought up to date on disk.
    pub checkpoint_every: Duration,
    /// The most samples, all channels counted, one file holds before the next part takes over.
    pub max_samples: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            checkpoint_every: Duration::from_secs(5),
            // A WAV stores its sizes in 32 bits: ~3.1 h of 48 kHz stereo f32 samples.
            max_samples: (u32::MAX as u64 - 1024) / 4,
        }
    }
}

type Wav = hound::WavWriter<BufWriter<File>>;

/// The live tap a writer feeds, and which device of it the writer is.
pub type LiveFeed = (Arc<Mutex<LiveTap>>, usize);

pub struct WriterReport {
    /// The device's audio in order: each finished file with the samples in it, all channels counted.
    pub parts: Capture,
    /// Samples the audio callback dropped because the ring was full.
    pub dropped: u64,
}

pub struct WriterHandle {
    /// Incremented by the audio callback for every sample that did not fit in the ring.
    pub dropped: Arc<AtomicU64>,
    /// Never sent on: dropping it is what tells the thread to stop.
    stop: mpsc::Sender<()>,
    thread: JoinHandle<Result<Capture>>,
}

/// Creates the WAV at `path` and starts the thread that fills it, and the parts after it (see
/// `recovery::part_path`), from `rx`, calling `on_tick` after every drain. An error ends the thread,
/// which says so at once through `on_error`: that runs on the thread `finish` joins, so it must not
/// finish the recording itself. With a `live` tap, every drained chunk is also copied to it once the
/// WAV has it; the tap never holds the WAV up, and a broken one is dropped without touching the file.
/// While `paused` is set the drained audio goes nowhere; the pause starts with `PAUSE_GAP` of silence.
/// A handle dropped without `finish` still stops the thread, which then finalizes the file on its own.
#[allow(clippy::too_many_arguments)]
pub fn spawn_writer(
    path: PathBuf,
    spec: hound::WavSpec,
    rx: rtrb::Consumer<f32>,
    limits: Limits,
    on_tick: impl FnMut() + Send + 'static,
    on_error: impl FnOnce(&eyre::Report) + Send + 'static,
    live: Option<LiveFeed>,
    paused: Arc<AtomicBool>,
) -> Result<WriterHandle> {
    let parts = Parts::create(path, spec, limits.max_samples)?;
    let (stop, stopped) = mpsc::channel();
    let forward = live.map(|(tap, device)| Forward {
        tap,
        device,
        scratch: Vec::new(),
    });
    let thread = std::thread::Builder::new().name("vibe-wav-writer".into()).spawn(move || {
        let written = write_until_stopped(parts, rx, &stopped, limits.checkpoint_every, on_tick, forward, &paused);
        if let Err(error) = &written {
            on_error(error);
        }
        written
    })?;
    Ok(WriterHandle {
        dropped: Arc::default(),
        stop,
        thread,
    })
}

impl WriterHandle {
    /// Stops the thread and waits for it to write what is left in the ring and finalize the WAV.
    /// Stop the stream first: samples pushed after this are never written.
    pub fn finish(self) -> Result<WriterReport> {
        drop(self.stop);
        let parts = self.thread.join().map_err(|_| eyre!("the WAV writer thread panicked"))??;
        Ok(WriterReport {
            parts,
            dropped: self.dropped.load(Ordering::Relaxed),
        })
    }
}

/// One device's audio on disk: the file being written, and the full ones before it.
struct Parts {
    first: PathBuf,
    /// Samples in a full part: whole frames, so none is split between two files.
    max_samples: u64,
    /// The file being written, in `path`.
    wav: Wav,
    path: PathBuf,
    full: Capture,
}

impl Parts {
    fn create(first: PathBuf, spec: hound::WavSpec, max_samples: u64) -> Result<Self> {
        Ok(Self {
            max_samples: max_samples - max_samples % u64::from(spec.channels.max(1)),
            wav: hound::WavWriter::create(&first, spec)?,
            path: first.clone(),
            first,
            full: Vec::new(),
        })
    }

    fn append(&mut self, sample: f32) -> Result<()> {
        // Only once there is more to write: a recording that ends on the limit has no empty part.
        if u64::from(self.wav.len()) >= self.max_samples {
            self.next_part()?;
        }
        Ok(self.wav.write_sample(sample)?)
    }

    fn next_part(&mut self) -> Result<()> {
        let path = part_path(&self.first, self.full.len() + 2);
        let next =
            hound::WavWriter::create(&path, self.wav.spec()).with_context(|| format!("no next file {}", path.display()))?;
        tracing::info!("{} is full, the recording goes on in {}", self.path.display(), path.display());
        std::mem::replace(&mut self.wav, next).finalize()?;
        self.full.push((std::mem::replace(&mut self.path, path), self.max_samples));
        Ok(())
    }

    /// Brings the header up to date, so the file is valid up to here.
    fn checkpoint(&mut self) -> Result<()> {
        // hound's flush rewrites the header's lengths.
        self.wav.flush()?;
        // Writing to a file that was deleted (its folder with it) succeeds, and saves nothing.
        if matches!(self.path.try_exists(), Ok(false)) {
            bail!("{} is gone", self.path.display());
        }
        Ok(())
    }

    /// Finalizes the last file; every part in order, with its samples.
    fn finish(mut self) -> Result<Capture> {
        self.full.push((self.path, u64::from(self.wav.len())));
        self.wav.finalize()?;
        Ok(self.full)
    }
}

fn write_until_stopped(
    mut parts: Parts,
    mut rx: rtrb::Consumer<f32>,
    stopped: &mpsc::Receiver<()>,
    checkpoint_every: Duration,
    mut on_tick: impl FnMut(),
    mut forward: Option<Forward>,
    paused: &AtomicBool,
) -> Result<Capture> {
    let mut last_checkpoint = Instant::now();
    let mut was_paused = false;
    loop {
        let stopping = !matches!(stopped.recv_timeout(DRAIN_EVERY), Err(RecvTimeoutError::Timeout));
        let pausing = paused.load(Ordering::Relaxed);
        // The first drain of a pause still writes: it was captured before the click.
        drain(&mut rx, &mut parts, &mut forward, was_paused && pausing)?;
        if pausing && !was_paused {
            let spec = parts.wav.spec();
            let gap = PAUSE_GAP.as_millis() as usize * spec.sample_rate as usize / 1_000 * usize::from(spec.channels);
            write(&mut parts, &mut forward, &vec![0.0; gap], &[])?;
        }
        was_paused = pausing;
        if stopping {
            break;
        }
        on_tick();
        if last_checkpoint.elapsed() >= checkpoint_every {
            parts.checkpoint()?;
            last_checkpoint = Instant::now();
        }
    }
    parts.finish()
}

/// This writer's way into the live tap.
struct Forward {
    tap: Arc<Mutex<LiveTap>>,
    device: usize,
    /// The ring's two slices end to end: the tap wants one run of whole frames.
    scratch: Vec<f32>,
}

impl Forward {
    /// Copies the drained samples to the tap. False when the tap is broken (a thread panicked
    /// holding it): the caller stops forwarding. A tap whose client left just ignores the samples.
    fn send(&mut self, first: &[f32], second: &[f32]) -> bool {
        self.scratch.clear();
        self.scratch.extend_from_slice(first);
        self.scratch.extend_from_slice(second);
        let Ok(mut tap) = self.tap.lock() else {
            tracing::warn!("The live tap is broken: live transcription no longer gets this device's audio");
            return false;
        };
        tap.push(self.device, &self.scratch);
        true
    }
}

/// Writes everything the callback has queued so far (or, with `discard`, throws it away), and
/// copies it to the live tap if there is one.
fn drain(rx: &mut rtrb::Consumer<f32>, parts: &mut Parts, forward: &mut Option<Forward>, discard: bool) -> Result<()> {
    // Never asks for more than is queued, so this cannot fail.
    let Ok(chunk) = rx.read_chunk(rx.slots()) else {
        return Ok(());
    };
    if !discard {
        let (first, second) = chunk.as_slices();
        write(parts, forward, first, second)?;
    }
    chunk.commit_all();
    Ok(())
}

/// Appends the two slices to the recording, then hands them to the live tap.
fn write(parts: &mut Parts, forward: &mut Option<Forward>, first: &[f32], second: &[f32]) -> Result<()> {
    for &sample in first.iter().chain(second) {
        parts.append(sample)?;
    }
    if forward.as_mut().is_some_and(|forward| !forward.send(first, second)) {
        *forward = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn mono_spec() -> hound::WavSpec {
        hound::WavSpec {
            channels: 1,
            sample_rate: 48_000,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        }
    }

    fn temp_wav(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("vibe-writer-{name}-{}.wav", crate::ffmpeg::random_string(8)))
    }

    fn push(tx: &mut rtrb::Producer<f32>, count: usize) {
        let chunk = tx.write_chunk_uninit(count).expect("ring has room");
        chunk.fill_from_iter(std::iter::repeat(0.25));
    }

    fn limits(checkpoint_every: Duration, max_samples: u64) -> Limits {
        Limits {
            checkpoint_every,
            max_samples,
        }
    }

    fn spawn(path: &Path, rx: rtrb::Consumer<f32>, limits: Limits, live: Option<LiveFeed>) -> WriterHandle {
        spawn_writer(
            path.to_path_buf(),
            mono_spec(),
            rx,
            limits,
            || {},
            |_| {},
            live,
            Arc::default(),
        )
        .expect("spawn")
    }

    fn samples(report: &WriterReport) -> u64 {
        report.parts.iter().map(|(_, samples)| samples).sum()
    }

    #[test]
    fn checkpoint_makes_file_readable_while_writing() {
        let path = temp_wav("checkpoint");
        let (mut tx, rx) = rtrb::RingBuffer::new(48_000);
        let writer = spawn(&path, rx, limits(Duration::ZERO, u64::MAX), None);
        push(&mut tx, 48_000);

        // The recording is still running: only a checkpoint can have put the length in the header.
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut on_disk = 0;
        while on_disk != 48_000 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
            on_disk = hound::WavReader::open(&path).map(|reader| reader.len()).unwrap_or(0);
        }
        assert_eq!(on_disk, 48_000);

        writer.finish().expect("finish");
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn finish_reports_samples_and_drops() {
        let path = temp_wav("finish");
        let (mut tx, rx) = rtrb::RingBuffer::new(1_000);
        let writer = spawn(&path, rx, Limits::default(), None);
        push(&mut tx, 600);
        // What the audio callback adds when the ring is full.
        writer.dropped.fetch_add(7, Ordering::Relaxed);

        // No checkpoint is due for 5 s: the count on disk comes from finish's own drain and finalize.
        let report = writer.finish().expect("finish");
        assert_eq!((samples(&report), report.dropped), (600, 7));
        assert_eq!(hound::WavReader::open(&path).expect("open").len(), 600);
        std::fs::remove_file(path).ok();
    }

    /// A tap for one 48 kHz mono device, and the live client's end of its channel.
    fn live_tap() -> (Arc<Mutex<LiveTap>>, tokio::sync::mpsc::Receiver<Vec<f32>>) {
        let (live_tx, live_rx) = tokio::sync::mpsc::channel(64);
        (Arc::new(Mutex::new(LiveTap::new(&[(48_000, 1)], live_tx))), live_rx)
    }

    /// Whether the WAV holds exactly `count` samples, all of them `push`'s 0.25.
    fn wav_is_all_pushed(path: &PathBuf, count: usize) -> bool {
        let mut reader = hound::WavReader::open(path).expect("open");
        let samples: Vec<f32> = reader.samples::<f32>().map(|sample| sample.expect("sample")).collect();
        samples.len() == count && samples.iter().all(|&sample| sample == 0.25)
    }

    #[test]
    fn live_tap_gets_a_copy_and_the_wav_keeps_every_sample() {
        let path = temp_wav("live");
        let (mut tx, rx) = rtrb::RingBuffer::new(48_000);
        let (tap, mut live_rx) = live_tap();
        let writer = spawn(&path, rx, Limits::default(), Some((tap, 0)));
        push(&mut tx, 9_600);

        let report = writer.finish().expect("finish");

        assert_eq!(samples(&report), 9_600);
        assert!(wav_is_all_pushed(&path, 9_600));
        // 200 ms at 48 kHz reached the tap, which sent it on as two 100 ms chunks at 16 kHz.
        let chunks: Vec<Vec<f32>> = std::iter::from_fn(|| live_rx.try_recv().ok()).collect();
        assert_eq!(chunks.len(), 2);
        assert!(chunks
            .iter()
            .all(|chunk| chunk.len() == 1_600 && chunk.iter().all(|&sample| sample == 0.25)));
        std::fs::remove_file(path).ok();
    }

    /// Waits until the writer has emptied the ring, so a flag flip after it is a new moment.
    fn drained(tx: &rtrb::Producer<f32>) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while tx.slots() < tx.buffer().capacity() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_pause_keeps_its_audio_out_and_leaves_a_second_of_silence() {
        let path = temp_wav("pause");
        let (mut tx, rx) = rtrb::RingBuffer::new(48_000);
        let (tap, mut live_rx) = live_tap();
        let paused = Arc::new(AtomicBool::new(false));
        let writer = spawn_writer(
            path.clone(),
            mono_spec(),
            rx,
            Limits::default(),
            || {},
            |_| {},
            Some((tap, 0)),
            paused.clone(),
        )
        .expect("spawn");
        push(&mut tx, 4_800);
        drained(&tx);

        paused.store(true, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(60));
        // Spoken while paused: never recorded, never transcribed.
        push(&mut tx, 9_600);
        drained(&tx);
        paused.store(false, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(60));
        push(&mut tx, 4_800);

        let report = writer.finish().expect("finish");

        // 100 ms, then the pause's 1 s of silence, then 100 ms.
        assert_eq!(samples(&report), 4_800 + 48_000 + 4_800);
        let mut reader = hound::WavReader::open(&path).expect("open");
        let samples: Vec<f32> = reader.samples::<f32>().map(|sample| sample.expect("sample")).collect();
        assert!(samples[..4_800].iter().all(|&sample| sample == 0.25));
        assert!(samples[4_800..52_800].iter().all(|&sample| sample == 0.0));
        assert!(samples[52_800..].iter().all(|&sample| sample == 0.25));
        // The tap heard the same 1.2 s: the live clock stays on the recording's.
        let live: usize = std::iter::from_fn(|| live_rx.try_recv().ok()).map(|chunk| chunk.len()).sum();
        // (The resampler holds back its last sample, so the twelfth chunk may still wait for a flush.)
        assert!((11..=12).contains(&(live / 1_600)), "{live} samples");
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn broken_tap_does_not_touch_the_wav() {
        let path = temp_wav("broken-tap");
        let (mut tx, rx) = rtrb::RingBuffer::new(48_000);
        let (tap, mut live_rx) = live_tap();
        // A writer of another device panicked while it held the tap.
        let poisoner = tap.clone();
        std::thread::spawn(move || {
            let _held = poisoner.lock();
            panic!("poisons the tap on purpose");
        })
        .join()
        .ok();
        let writer = spawn(&path, rx, Limits::default(), Some((tap, 0)));
        push(&mut tx, 9_600);

        let report = writer.finish().expect("a broken tap is not the writer's failure");

        assert_eq!(samples(&report), 9_600);
        assert!(wav_is_all_pushed(&path, 9_600));
        assert!(live_rx.try_recv().is_err());
        std::fs::remove_file(path).ok();
    }

    fn read(path: &Path) -> Vec<f32> {
        let mut reader = hound::WavReader::open(path).expect("open");
        reader.samples::<f32>().map(|sample| sample.expect("sample")).collect()
    }

    #[test]
    fn a_full_file_goes_on_in_the_next_part_without_losing_a_sample() {
        let path = temp_wav("parts");
        let spec = hound::WavSpec {
            channels: 2,
            ..mono_spec()
        };
        let (mut tx, rx) = rtrb::RingBuffer::new(48_000);
        // An odd limit: a part still ends on a whole frame, or left and right would swap.
        let limits = limits(Duration::ZERO, 1_001);
        let writer = spawn_writer(
            path.clone(),
            spec,
            rx,
            limits,
            || {},
            |error| panic!("{error:#}"),
            None,
            Arc::default(),
        )
        .expect("spawn");
        let recorded: Vec<f32> = (0..2_500).map(|n| n as f32).collect();
        for block in recorded.chunks(700) {
            tx.write_chunk_uninit(block.len())
                .expect("ring has room")
                .fill_from_iter(block.iter().copied());
            drained(&tx);
        }

        let report = writer.finish().expect("the limit is not an error");

        let parts = [path.clone(), part_path(&path, 2), part_path(&path, 3)];
        let lengths = [1_000, 1_000, 500];
        assert_eq!(report.parts, parts.iter().cloned().zip(lengths).collect::<Vec<_>>());
        assert_eq!(parts.iter().flat_map(|part| read(part)).collect::<Vec<_>>(), recorded);
        parts.iter().for_each(|part| std::fs::remove_file(part).unwrap());
    }

    #[test]
    fn a_failed_write_is_reported_at_once_not_at_the_stop() {
        let dir = std::env::temp_dir().join(format!("vibe-writer-gone-{}", crate::ffmpeg::random_string(8)));
        let path = dir.join("mic.wav");
        // Whatever is in the way of the next part stands for a disk that takes no more.
        std::fs::create_dir_all(part_path(&path, 2)).expect("temp dirs");
        let (mut tx, rx) = rtrb::RingBuffer::new(48_000);
        let (failed, failure) = mpsc::channel();
        let writer = spawn_writer(
            path.clone(),
            mono_spec(),
            rx,
            limits(Duration::from_secs(5), 1_000),
            || {},
            move |error| failed.send(format!("{error:#}")).expect("the test waits"),
            None,
            Arc::default(),
        )
        .expect("spawn");
        push(&mut tx, 1_500);

        // Nobody stopped the recording: the writer says it by itself, and its file is closed by then.
        failure.recv_timeout(Duration::from_secs(5)).expect("reported");
        assert_eq!(read(&path).len(), 1_000, "what was written until then is a whole file");
        assert!(writer.finish().is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn a_file_deleted_under_the_recording_is_reported() {
        let path = temp_wav("deleted");
        let (_tx, rx) = rtrb::RingBuffer::new(48_000);
        let (failed, failure) = mpsc::channel();
        let _writer = spawn_writer(
            path.clone(),
            mono_spec(),
            rx,
            limits(Duration::from_millis(50), u64::MAX),
            || {},
            move |error| failed.send(format!("{error:#}")).expect("the test waits"),
            None,
            Arc::default(),
        )
        .expect("spawn");

        // The writes go on succeeding, into a file nobody can open anymore.
        std::fs::remove_file(&path).expect("delete");

        let error = failure.recv_timeout(Duration::from_secs(5)).expect("reported");
        assert!(error.contains("gone"), "{error}");
    }
}
