//! Recordings the app never got to stop (a crash, a force-quit, a power cut).
//!
//! While recording, every device writes `<session id>-<device index>.wav`, and once that is full
//! `<session id>-<device index>-2.wav` and so on, into the in-progress folder in app data, which,
//! unlike the temp folder, is never wiped. A normal stop turns those files into one recording in the
//! `recovered` folder; the ones still there at the next launch belong to a recording that did not
//! finish, and the launch scan does the same with them. The UI makes a project of what is in the
//! `recovered` folder and then `forget`s it. Until then every launch offers it again, so it survives
//! a UI that quit or failed halfway.

use super::finalize::{finalize_captures, offer_capture};
use crate::error::LogError;
use crate::ffmpeg::get_vibe_temp_folder;
use chrono::{DateTime, Local};
use eyre::{bail, eyre, Context, Result};
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager};

const IN_PROGRESS_DIR: &str = "recordings-in-progress";
/// Inside the in-progress folder: the recordings rebuilt from crashed sessions, kept until the UI
/// has made a project of each.
const RECOVERED_DIR: &str = "recovered";
/// Audio that is not a whole recording yet: what ffmpeg is writing, a phone transfer coming in. Such
/// a file is never offered, and the next launch deletes what a crash left of it; the captures it was
/// made of, or the phone, still have the audio.
const SCRATCH_PREFIX: &str = "unfinished-";
/// What a recording in the recovered folder can be: this machine records WAV, and a phone sends
/// whatever its browser records (see `EXT_BY_MIME` in handoff/pwa/src/lib/recorder.ts).
pub const RECORDING_EXTENSIONS: [&str; 8] = ["wav", "m4a", "aac", "webm", "ogg", "opus", "mp4", "mp3"];
/// Every capture is a 32-bit float WAV (see `capture::wav_spec`).
pub const BYTES_PER_SAMPLE: u64 = 4;
/// A file shorter than this cannot hold a WAV header, so nothing was ever recorded in it.
const WAV_HEADER_LEN: u64 = 44;

/// A recording rebuilt from what a dead session left on disk, waiting to become a project.
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RecoveredRecording {
    pub path: String,
    pub name: String,
    /// When the recording was last written to, RFC 3339.
    pub recorded_at: String,
}

/// Where recordings are written while they run: app data, because the temp folder is wiped on
/// the next day's launch. Falls back to the temp folder, so recording never fails over this.
pub fn in_progress_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_local_data_dir()
        .map(|dir| dir.join(IN_PROGRESS_DIR))
        .map_err(|error| eyre!("{error}"))
        .and_then(|dir| Ok(std::fs::create_dir_all(&dir).map(|()| dir)?));
    dir.unwrap_or_else(|error| {
        tracing::error!("no folder for in-progress recordings, using the temp folder: {error:#}");
        get_vibe_temp_folder()
    })
}

/// The file one device of a session records into.
pub fn capture_path(dir: &Path, session_id: &str, device_index: usize) -> PathBuf {
    dir.join(format!("{session_id}-{device_index}.wav"))
}

/// Where a device's audio goes on once a file is full: `first`, its file from `capture_path`, is
/// part 1, and part 2 is `<session id>-<device index>-2.wav`.
pub fn part_path(first: &Path, part: usize) -> PathBuf {
    let stem = first.file_stem().unwrap_or_default().to_string_lossy();
    first.with_file_name(format!("{stem}-{part}.wav"))
}

/// A new file in `dir` for audio that is not finished yet.
pub fn scratch_path(dir: &Path, extension: &str) -> PathBuf {
    dir.join(format!("{SCRATCH_PREFIX}{}.{extension}", crate::ffmpeg::random_string(10)))
}

/// The session, device and part a file written by `capture_path` or `part_path` belongs to. Anything
/// else in the folder, a recovered recording included, is not a capture.
fn parse_capture(path: &Path) -> Option<(String, usize, usize)> {
    if path.extension()? != "wav" {
        return None;
    }
    // A session id is a UUID, which has dashes of its own: 36 characters.
    let (session_id, rest) = path.file_stem()?.to_str()?.split_at_checked(36)?;
    uuid::Uuid::parse_str(session_id).ok()?;
    let rest = rest.strip_prefix('-')?;
    let (device, part) = rest.split_once('-').unwrap_or((rest, "1"));
    Some((session_id.to_string(), device.parse().ok()?, part.parse().ok()?))
}

/// Sets the 4 bytes at `at`, writing only when they differ so a whole file is left untouched.
fn set_u32(file: &mut File, at: u64, value: u32) -> Result<()> {
    let mut current = [0u8; 4];
    file.seek(SeekFrom::Start(at))?;
    file.read_exact(&mut current)?;
    if u32::from_le_bytes(current) != value {
        file.seek(SeekFrom::Start(at))?;
        file.write_all(&value.to_le_bytes())?;
    }
    Ok(())
}

/// Makes the WAV at `path` readable up to its last byte and returns the size of its audio.
///
/// The writer only puts the real lengths in the header at a checkpoint, so after a crash the
/// header is stale but everything after it is audio. The `data` chunk is the last one and runs to
/// the end of the file; a frame cut in half by the crash is trimmed off.
pub fn repair_wav_header(path: &Path) -> Result<u64> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    let len = file.metadata()?.len();
    let mut riff = [0u8; 12];
    file.read_exact(&mut riff).context("shorter than a WAV header")?;
    if &riff[..4] != b"RIFF" || &riff[8..] != b"WAVE" {
        bail!("not a WAV file");
    }

    // Walk the chunks to `data`: a float or extensible fmt chunk is longer than 16 bytes, so the
    // audio does not start at a fixed offset.
    let (mut block_align, mut chunk_at) = (0u64, 12u64);
    let data_at = loop {
        let mut chunk = [0u8; 8];
        file.seek(SeekFrom::Start(chunk_at))?;
        file.read_exact(&mut chunk).context("no data chunk")?;
        let size = u64::from(u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]));
        match &chunk[..4] {
            b"fmt " if size >= 16 => {
                // Format tag, channels, sample rate and byte rate come first, then the bytes in a frame.
                let mut fmt = [0u8; 14];
                file.read_exact(&mut fmt)?;
                block_align = u64::from(u16::from_le_bytes([fmt[12], fmt[13]]));
            }
            b"data" => break chunk_at + 8,
            _ => {}
        }
        chunk_at += 8 + size + (size & 1);
    };
    if block_align == 0 {
        bail!("the fmt chunk is missing or empty");
    }

    let data = (len - data_at) / block_align * block_align;
    let end = data_at + data;
    // Everything that can fail is checked before the first write: a file that cannot be repaired
    // is left exactly as it was.
    let riff_size = u32::try_from(end - 8).context("larger than a WAV can hold")?;
    let data_size = u32::try_from(data).context("larger than a WAV can hold")?;
    if end != len {
        file.set_len(end)?;
    }
    set_u32(&mut file, 4, riff_size)?;
    set_u32(&mut file, data_at - 4, data_size)?;
    Ok(data)
}

/// Where the recordings rebuilt from crashed sessions wait for the UI.
pub fn recovered_dir(in_progress: &Path) -> PathBuf {
    in_progress.join(RECOVERED_DIR)
}

/// A recording waiting in the recovered folder, described by its file: the modification time is
/// when the audio ended.
fn describe(path: &Path) -> Option<RecoveredRecording> {
    let modified = std::fs::metadata(path).and_then(|metadata| metadata.modified()).ok();
    let recorded_at: DateTime<Local> = modified.unwrap_or_else(SystemTime::now).into();
    Some(RecoveredRecording {
        name: path.file_name()?.to_string_lossy().into_owned(),
        path: path.to_string_lossy().into_owned(),
        recorded_at: recorded_at.to_rfc3339(),
    })
}

/// The files directly in `dir`; none when there is no such folder.
fn files_in(dir: &Path) -> Vec<PathBuf> {
    match std::fs::read_dir(dir) {
        Ok(entries) => entries
            .filter_map(|entry| entry.log_error())
            .map(|entry| entry.path())
            .filter(|path| path.is_file())
            .collect(),
        Err(error) => {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::error!("could not read {}: {error}", dir.display());
            }
            Vec::new()
        }
    }
}

/// Every recording in the recovered folder, oldest first.
fn list_recovered(dir: &Path) -> Vec<RecoveredRecording> {
    let mut paths = files_in(dir);
    paths.retain(|path| is_recording(path));
    // By when the audio ended: the names are not all timestamps.
    paths.sort_by_key(|path| std::fs::metadata(path).and_then(|metadata| metadata.modified()).ok());
    paths.iter().filter_map(|path| describe(path)).collect()
}

fn is_recording(path: &Path) -> bool {
    let extension = path.extension().and_then(|extension| extension.to_str());
    extension.is_some_and(|extension| RECORDING_EXTENSIONS.contains(&extension))
}

/// Deletes a recording from the recovered folder once the UI has saved it as a project. This is
/// the only thing the UI can make the app delete, so it refuses everything that does not resolve
/// (links and `..` included) to a recording directly inside the recovered folder. A path that is already
/// gone is fine.
pub fn forget(recovered_dir: &Path, path: &Path) -> Result<()> {
    let path = match path.canonicalize() {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let root = recovered_dir.canonicalize().context("no recovered recordings folder")?;
    if path.parent() != Some(root.as_path()) || !is_recording(&path) {
        bail!("{} is not a recovered recording", path.display());
    }
    Ok(std::fs::remove_file(path)?)
}

/// The files of one session: for each device its parts, both in order.
type Session = BTreeMap<usize, BTreeMap<usize, PathBuf>>;

/// Rebuilds one dead session: repairs its files, then joins, merges and normalizes them like a normal
/// stop does, into the recovered folder. Returns where the audio ended up.
fn recover_session(dir: &Path, session: Session) -> Vec<PathBuf> {
    let (mut devices, mut unplaced) = (Vec::new(), Vec::new());
    let mut last_written: Option<SystemTime> = None;
    for parts in session.into_values() {
        let (mut device, mut broken) = (Vec::new(), false);
        for path in parts.into_values() {
            // Before the repair touches the file: the modification time is when the audio ended.
            let metadata = std::fs::metadata(&path).ok();
            last_written = last_written.max(metadata.as_ref().and_then(|metadata| metadata.modified().ok()));
            match repair_wav_header(&path) {
                // How long the part before it was is unknown, and so when this one starts: not merged
                // with the other devices, but a recording of its own.
                Ok(bytes) if broken && bytes > 0 => unplaced.push(path),
                Ok(bytes) => device.push((path, bytes / BYTES_PER_SAMPLE)),
                // Too short to hold a header: nothing was ever recorded, so it is safe to remove.
                Err(_) if metadata.is_some_and(|metadata| metadata.len() < WAV_HEADER_LEN) => device.push((path, 0)),
                // Anything else may be a recording that only lost its header, possibly the only copy:
                // it stays on disk as it is, out of the merge.
                // ponytail: retried and logged on every launch; rename it to `.corrupt` if that gets noisy.
                Err(error) => {
                    tracing::error!("leaving {} as it is, it cannot be repaired: {error:#}", path.display());
                    broken = true;
                }
            }
        }
        devices.push(device);
    }

    let last_written = last_written.unwrap_or_else(SystemTime::now);
    let stem = DateTime::<Local>::from(last_written).format("%Y-%m-%d %H-%M-%S").to_string();
    // What went wrong along the way is logged by `finalize_captures`; the audio is what matters here.
    let mut saved = finalize_captures(&devices, dir, &recovered_dir(dir), &stem, &mut Vec::new());
    saved.extend(unplaced.iter().filter_map(|part| offer_capture(part, &stem)));
    for path in &saved {
        // The recording ended when its captures were last written, not when this launch rebuilt it.
        File::options()
            .write(true)
            .open(path)
            .and_then(|file| file.set_modified(last_written))
            .log_error();
    }
    saved
}

/// What earlier runs left in the in-progress folder.
pub struct Leftovers {
    /// Recordings that wait in the recovered folder for the UI.
    waiting: Vec<RecoveredRecording>,
    /// Sessions that were never stopped, by id.
    sessions: BTreeMap<String, Session>,
}

/// Lists what earlier runs left in `dir` (except the session `active` belongs to), and deletes what
/// they never finished writing. Before this run saves anything there: a recording it finishes while
/// the leftovers are rebuilt goes to the UI by itself, and must not be offered as one of them too.
pub fn leftovers(dir: &Path, active: Option<&Path>) -> Leftovers {
    // A running session writes several files: skip by session, not by file.
    let active_session = active.and_then(parse_capture).map(|(session_id, ..)| session_id);
    let mut sessions: BTreeMap<String, Session> = BTreeMap::new();
    for path in files_in(dir) {
        if path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with(SCRATCH_PREFIX))
        {
            std::fs::remove_file(&path).log_error();
        } else if let Some((session_id, device, part)) = parse_capture(&path) {
            if active_session.as_ref() != Some(&session_id) {
                sessions
                    .entry(session_id)
                    .or_default()
                    .entry(device)
                    .or_default()
                    .insert(part, path);
            }
        }
    }
    Leftovers {
        waiting: list_recovered(&recovered_dir(dir)),
        sessions,
    }
}

/// Turns every session in `leftovers` into a recording and returns what waits for the UI: these, and
/// the ones earlier launches left that were never forgotten. A session that cannot be rebuilt is
/// logged and skipped, never an error for the launch.
pub fn rebuild(dir: &Path, leftovers: Leftovers) -> Vec<RecoveredRecording> {
    let rebuilt = leftovers
        .sessions
        .into_values()
        .flat_map(|session| recover_session(dir, session));
    let mut offered = leftovers.waiting;
    offered.extend(rebuilt.filter_map(|path| describe(&path)));
    offered
}

/// The recordings the launch scan found. It runs in the background, since merging a long
/// recording takes a while, and the UI collects the result once, whenever it is ready.
#[derive(Default)]
pub struct PendingRecovery(Mutex<Option<JoinHandle<Vec<RecoveredRecording>>>>);

impl PendingRecovery {
    fn slot(&self) -> MutexGuard<'_, Option<JoinHandle<Vec<RecoveredRecording>>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn start(&self, scan: impl FnOnce() -> Vec<RecoveredRecording> + Send + 'static) {
        *self.slot() = Some(tauri::async_runtime::spawn_blocking(scan));
    }

    /// Waits for the scan and hands over what it found. Later calls get nothing.
    pub async fn take(&self) -> Vec<RecoveredRecording> {
        let Some(scan) = self.slot().take() else {
            return Vec::new();
        };
        scan.await.map_err(|error| eyre!("{error:?}")).log_error().unwrap_or_default()
    }
}

/// Starts the launch-time scan of the in-progress folder (nothing is recording yet).
pub fn start_scan(app: &AppHandle) {
    let dir = in_progress_dir(app);
    let leftovers = leftovers(&dir, None);
    app.state::<PendingRecovery>().start(move || rebuild(&dir, leftovers));
}

#[cfg(test)]
mod tests;
