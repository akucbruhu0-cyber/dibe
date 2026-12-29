//! One handoff connection, from `accept` to close: authenticate the phone,
//! dispatch its op, and carry the bytes in both directions.
//!
//! The endpoint that accepts these connections lives in the parent module, and
//! the transcribe op itself in [`super::transcribe`]; this module is the wire.

use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

use eyre::Result;
use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler};
use tauri::{Emitter, Manager};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use super::devices;
use super::protocol::{self, HandoffActivity, HandoffEvent, HandoffHeader, MAX_AUDIO_BYTES, MAX_HEADER_LEN};
use super::transcribe::model_settings;
use crate::error::LogError;
use crate::recording::finalize::publish;
use crate::recording::recovery;

/// The `ProtocolHandler` the parent module registers on the iroh router: one
/// instance serves every incoming phone connection.
#[derive(Debug, Clone)]
pub(super) struct HandoffHandler {
    pub(super) app_handle: tauri::AppHandle,
    pub(super) authorization_changes: tokio::sync::watch::Receiver<()>,
}

impl ProtocolHandler for HandoffHandler {
    async fn accept(&self, connection: Connection) -> Result<(), AcceptError> {
        let (mut send, mut recv) = connection.accept_bi().await?;

        // Every failure path still owes the phone a terminal `error` line; only a
        // broken stream (which we cannot report on anyway) escapes as an error.
        let outcome = self.handle_transfer(&mut send, &mut recv).await;
        if let Err(failure) = outcome {
            tracing::error!("handoff transfer failed: [{}] {}", failure.code, failure.message);
            self.emit_activity("error", Some(failure.message.clone()));
            let line = HandoffEvent::Error {
                code: failure.code,
                message: failure.message,
            }
            .to_line();
            let _ = send.write_all(line.as_bytes()).await;
            // Stop the upload too: a revoked phone may still be writing audio
            // and cannot read our terminal reply until that write finishes.
            let _ = recv.stop(0u32.into());
        }

        let _ = send.finish();
        connection.closed().await;
        Ok(())
    }
}

/// A failure that must be reported to the phone as a terminal `error` line.
pub(super) struct TransferError {
    pub(super) code: String,
    pub(super) message: String,
}

impl TransferError {
    pub(super) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

impl From<eyre::Error> for TransferError {
    fn from(error: eyre::Error) -> Self {
        Self::new("internal_error", error.to_string())
    }
}

/// Server failures reach us as send or decode errors even when the real cause is
/// the sidecar dying, so ask the child before reporting the surface error.
pub(super) async fn server_transfer_error(
    server_state: &tokio::sync::Mutex<crate::setup::ServerState>,
    error: eyre::Error,
) -> TransferError {
    if let Some(api_error) = error.downcast_ref::<crate::server::ServerApiError>() {
        return TransferError::new(&api_error.code, api_error.message.clone());
    }
    match crate::server::death_report(server_state, crate::cmd::transcribe::SERVER_DIED).await {
        Some(message) => TransferError::new("internal_error", message),
        None => {
            let stderr = crate::server::recent_stderr(server_state).await;
            if stderr.is_empty() {
                TransferError::from(error)
            } else {
                TransferError::new("internal_error", format!("{error:#}\n\nvibe-server stderr: {stderr}"))
            }
        }
    }
}

impl HandoffHandler {
    pub(super) fn emit_activity(&self, state: &'static str, message: Option<String>) {
        self.app_handle
            .emit_to("main", "handoff_activity", HandoffActivity::new(state, message))
            .log_error();
    }

    pub(super) fn emit_done(&self, completion: protocol::HandoffCompletion) {
        self.app_handle
            .emit_to("main", "handoff_activity", HandoffActivity::done(completion))
            .log_error();
    }

    async fn handle_transfer(
        &self,
        send: &mut iroh::endpoint::SendStream,
        recv: &mut iroh::endpoint::RecvStream,
    ) -> Result<(), TransferError> {
        let header = read_header(recv).await?;

        if header.op.as_deref() == Some(protocol::OP_PAIR) {
            let token = header
                .device_token
                .as_deref()
                .ok_or_else(|| TransferError::new("invalid_request", "Missing device credential"))?;
            let device = devices::pair(
                &self.app_handle,
                &header.token,
                token,
                header.device_name.as_deref().unwrap_or("Phone"),
            )
            .map_err(|error| TransferError::new("pairing_failed", error.to_string()))?;
            write_event(
                send,
                &HandoffEvent::Paired {
                    device_id: device.id.clone(),
                },
            )
            .await?;
            self.app_handle
                .emit_to(
                    "main",
                    "handoff_paired",
                    serde_json::json!({
                        "pairingId": super::pairing_id(&header.token),
                        "device": device,
                    }),
                )
                .log_error();
            return Ok(());
        }

        // Invitations only enroll a device; they never authorize recordings.
        // Subscribe before checking to close the race with a simultaneous revoke.
        let mut changes = self.authorization_changes.clone();
        if devices::authorize(&self.app_handle, &header.token)?.is_none() {
            return Err(TransferError::new(
                "unauthorized",
                "Phone access was revoked or pairing is required. Scan a new code in DIBE.",
            ));
        }
        let token = header.token.clone();
        tokio::select! {
            biased;
            _ = wait_for_revocation(&mut changes, || matches!(devices::authorize(&self.app_handle, &token), Ok(Some(_)))) => {
                Err(TransferError::new("unauthorized", "Phone access was revoked."))
            }
            result = self.dispatch(send, recv, header) => result,
        }
    }

    async fn dispatch(
        &self,
        send: &mut iroh::endpoint::SendStream,
        recv: &mut iroh::endpoint::RecvStream,
        header: HandoffHeader,
    ) -> Result<(), TransferError> {
        // Dispatch happens only after the token check, and each branch is a
        // separate function, so a capabilities request can never fall through into
        // the audio-reading loop and block on bytes that will never arrive.
        match header.op.as_deref() {
            None | Some(protocol::OP_TRANSCRIBE) => self.handle_transcribe(send, recv, header).await,
            Some(protocol::OP_CAPABILITIES) => {
                let event = self.capabilities().await;
                // Exactly one line, then the caller finishes the stream.
                write_event(send, &event).await?;
                Ok(())
            }
            Some(other) => Err(TransferError::new("invalid_request", format!("Unknown op '{other}'"))),
        }
    }

    /// Report what the currently loaded model can do. Never fails for the
    /// ordinary "nothing loaded yet" case — that is a normal state the phone
    /// renders, not an error.
    async fn capabilities(&self) -> HandoffEvent {
        match self.read_capabilities().await {
            Ok(event) => event,
            Err(error) => {
                // Degrade honestly: if we cannot confirm what is loaded, we say
                // nothing is, rather than advertising languages we may not have.
                tracing::warn!("handoff could not read model capabilities: {:?}", error);
                HandoffEvent::no_capabilities()
            }
        }
    }

    async fn read_capabilities(&self) -> Result<HandoffEvent> {
        let server_state = self.app_handle.state::<tokio::sync::Mutex<crate::setup::ServerState>>();
        let endpoint = {
            let state = server_state.lock().await;
            state.process.as_ref().map(|process| (process.client(), process.base_url()))
        }; // lock released here, before any I/O
        let Some((client, base_url)) = endpoint else {
            tracing::debug!("handoff capabilities: server is not running");
            return Ok(HandoffEvent::no_capabilities());
        };

        // The same selection the transcribe path will load on demand, so a
        // `modelLoaded: true` here is a promise the transcribe path can keep.
        let Some(model_path) = model_settings(&self.app_handle).map(|settings| settings.path) else {
            tracing::debug!("handoff capabilities: no model selected in {}", crate::config::STORE_FILENAME);
            return Ok(HandoffEvent::no_capabilities());
        };
        if !std::path::Path::new(&model_path).is_file() {
            tracing::warn!("handoff capabilities: selected model {} does not exist", model_path);
            return Ok(HandoffEvent::no_capabilities());
        }

        let metadata = crate::server::ServerProcess::model_metadata_with(&client, &base_url, &model_path).await?;
        let model_name = std::path::Path::new(&model_path)
            .file_name()
            .map(|name| name.to_string_lossy().to_string());

        Ok(HandoffEvent::Capabilities {
            model_loaded: true,
            model_name,
            languages: metadata.capabilities.languages,
            language_detection: metadata.capabilities.language_detection,
            translation: metadata.capabilities.translation,
            max_audio_bytes: MAX_AUDIO_BYTES,
        })
    }
}

/// Watch before authenticating, then recheck on every mutation. Revoking a
/// different phone wakes this request without interrupting it.
async fn wait_for_revocation(changes: &mut tokio::sync::watch::Receiver<()>, authorized: impl Fn() -> bool) {
    while changes.changed().await.is_ok() {
        if !authorized() {
            return;
        }
    }
}

pub(super) async fn write_event(send: &mut iroh::endpoint::SendStream, event: &HandoffEvent) -> Result<(), TransferError> {
    send.write_all(event.to_line().as_bytes())
        .await
        .map_err(|error| TransferError::new("internal_error", format!("failed to write to phone: {error}")))
}

async fn read_header(recv: &mut iroh::endpoint::RecvStream) -> Result<HandoffHeader, TransferError> {
    let mut len_bytes = [0u8; 4];
    recv.read_exact(&mut len_bytes)
        .await
        .map_err(|error| TransferError::new("invalid_request", format!("failed to read header length: {error}")))?;
    let header_len = u32::from_be_bytes(len_bytes);
    if header_len == 0 || header_len > MAX_HEADER_LEN {
        return Err(TransferError::new(
            "invalid_request",
            format!("header length {header_len} out of range"),
        ));
    }

    let mut buffer = vec![0u8; header_len as usize];
    recv.read_exact(&mut buffer)
        .await
        .map_err(|error| TransferError::new("invalid_request", format!("failed to read header: {error}")))?;
    serde_json::from_slice::<HandoffHeader>(&buffer)
        .map_err(|error| TransferError::new("invalid_request", format!("malformed header: {error}")))
}

/// Receives the audio body and keeps it like any other recording: where every launch offers it until
/// the UI has made a project of it.
pub(super) async fn receive_audio(
    app: &tauri::AppHandle,
    recv: &mut iroh::endpoint::RecvStream,
    filename: Option<&str>,
) -> Result<(PathBuf, u64), TransferError> {
    receive_into(recv, filename, &recovery::in_progress_dir(app)).await
}

/// A recording that is still coming in. Dropped before it is published, also when a revoked phone's
/// transfer is dropped halfway, it takes its file along: the phone still has the audio.
struct Unfinished(PathBuf);

impl Drop for Unfinished {
    fn drop(&mut self) {
        std::fs::remove_file(&self.0).ok();
    }
}

/// Streams a recording to a file in `in_progress` that is never offered, enforcing the size cap as we
/// go so a hostile peer can never fill the disk, and moves it to the recovered folder once it is whole.
async fn receive_into(
    mut recv: impl AsyncRead + Unpin,
    filename: Option<&str>,
    in_progress: &Path,
) -> Result<(PathBuf, u64), TransferError> {
    let unfinished = Unfinished(recovery::scratch_path(in_progress, &audio_extension(filename)));
    let mut file = tokio::fs::File::create(&unfinished.0)
        .await
        .map_err(|error| TransferError::new("internal_error", format!("failed to create a recording file: {error}")))?;

    let mut buffer = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let read = match recv
            .read(&mut buffer)
            .await
            .map_err(|error| TransferError::new("invalid_request", format!("failed to read audio: {error}")))?
        {
            0 => break,
            read => read,
        };
        total += read as u64;
        if total > MAX_AUDIO_BYTES {
            return Err(TransferError::new(
                "payload_too_large",
                format!("Audio exceeds the {} MiB limit", MAX_AUDIO_BYTES / (1024 * 1024)),
            ));
        }
        file.write_all(&buffer[..read])
            .await
            .map_err(|error| TransferError::new("internal_error", format!("failed to write recording: {error}")))?;
    }

    file.flush()
        .await
        .map_err(|error| TransferError::new("internal_error", format!("failed to flush recording: {error}")))?;
    drop(file);

    if total == 0 {
        return Err(TransferError::new("invalid_request", "No audio received"));
    }
    let recovered = recovery::recovered_dir(in_progress);
    let kept = tauri::async_runtime::spawn_blocking(move || keep_recording(&unfinished.0, &recovered)).await;
    let path = kept
        .map_err(eyre::Report::from)
        .and_then(|kept| Ok(kept?))
        .map_err(|error| TransferError::new("internal_error", format!("failed to keep the recording: {error:#}")))?;
    Ok((path, total))
}

/// Moves a whole phone recording into the recovered folder and returns where it is. A phone sends a
/// recording again until it has a transcript, so one that waits there already is not kept twice.
fn keep_recording(received: &Path, recovered: &Path) -> std::io::Result<PathBuf> {
    let waiting = std::fs::read_dir(recovered)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path());
    if let Some(same) = waiting.into_iter().find(|path| same_file(path, received).unwrap_or(false)) {
        return Ok(same);
    }
    // Timestamped, so recordings sort chronologically.
    let stem = format!("phone-{}", chrono::Local::now().format("%Y-%m-%d-%H-%M-%S"));
    publish(received, recovered, &stem).or_else(|error| {
        tracing::error!("could not keep a phone recording in {}: {error}", recovered.display());
        publish(received, &crate::ffmpeg::get_vibe_temp_folder(), &stem)
    })
}

/// The record of the project in `projects` that holds this very recording, if one does: a phone sends
/// a recording again until it has a transcript, and DIBE may have made a project of it meanwhile.
pub(crate) fn project_of(recording: &Path, projects: &Path) -> Option<PathBuf> {
    let audio = format!("audio.{}", recording.extension()?.to_str()?);
    let folders = std::fs::read_dir(projects).ok()?.flatten().map(|entry| entry.path());
    folders
        .filter(|folder| same_file(&folder.join(&audio), recording).unwrap_or(false))
        .map(|folder| folder.join("transcript.vibe.json"))
        .find(|record| record.is_file())
}

fn same_file(a: &Path, b: &Path) -> std::io::Result<bool> {
    let (a, b) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    if a.metadata()?.len() != b.metadata()?.len() {
        return Ok(false);
    }
    let bytes = |file| BufReader::new(file).bytes().map_while(std::io::Result::ok);
    Ok(bytes(a).eq(bytes(b)))
}

/// The extension to save under, taken from the phone-supplied file name but
/// never the name itself: only the extension of a format recordings come in is
/// trusted, so a peer cannot steer the write out of the recordings folder. The
/// default is as good for a format we do not know: ffmpeg goes by the content.
fn audio_extension(filename: Option<&str>) -> String {
    filename
        .and_then(|name| Path::new(name).extension())
        .and_then(|ext| ext.to_str())
        .map(str::to_lowercase)
        .filter(|ext| recovery::RECORDING_EXTENSIONS.contains(&ext.as_str()))
        .unwrap_or_else(|| "m4a".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recording::recovery::recovered_dir;

    #[tokio::test]
    async fn revocation_interrupts_only_requests_with_removed_credentials() {
        use futures_util::FutureExt;
        use std::sync::atomic::{AtomicBool, Ordering};
        let authorized = AtomicBool::new(true);
        let (changes, mut receiver) = tokio::sync::watch::channel(());
        let waiting = wait_for_revocation(&mut receiver, || authorized.load(Ordering::SeqCst));
        tokio::pin!(waiting);
        changes.send_replace(()); // Another phone was revoked.
        assert!(waiting.as_mut().now_or_never().is_none());
        authorized.store(false, Ordering::SeqCst);
        changes.send_replace(());
        tokio::time::timeout(std::time::Duration::from_millis(100), waiting)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn revocation_between_authentication_and_polling_is_not_lost() {
        let (changes, mut receiver) = tokio::sync::watch::channel(());
        changes.send_replace(());
        tokio::time::timeout(
            std::time::Duration::from_millis(100),
            wait_for_revocation(&mut receiver, || false),
        )
        .await
        .unwrap();
    }

    #[test]
    fn extension_comes_from_the_phone_but_only_when_it_is_safe() {
        assert_eq!(audio_extension(Some("recording.m4a")), "m4a");
        assert_eq!(audio_extension(Some("Recording.WAV")), "wav");
        // No name, no extension, or a hostile one all fall back to the default.
        assert_eq!(audio_extension(None), "m4a");
        assert_eq!(audio_extension(Some("")), "m4a");
        assert_eq!(audio_extension(Some("recording")), "m4a");
        assert_eq!(audio_extension(Some("../../etc/passwd")), "m4a");
        assert_eq!(audio_extension(Some("x.verylongextension")), "m4a");
        assert_eq!(audio_extension(Some("x.m4a/../..")), "m4a");
        // What the phone calls a format it does not know, and a file that is no recording at all:
        // under those names it would never be offered.
        assert_eq!(audio_extension(Some("recording.bin")), "m4a");
        assert_eq!(audio_extension(Some("notes.txt")), "m4a");
    }

    /// An in-progress folder of its own, and the names in its recovered folder.
    fn in_progress(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vibe-phone-{name}-{}", crate::ffmpeg::random_string(8)));
        std::fs::create_dir(&dir).unwrap();
        dir
    }

    fn names(dir: &Path) -> Vec<String> {
        let entries = std::fs::read_dir(dir).into_iter().flatten();
        entries
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect()
    }

    #[tokio::test]
    async fn a_whole_phone_recording_waits_in_the_recovered_folder() {
        let dir = in_progress("whole");

        let (path, size) = receive_into(&b"the audio"[..], Some("recording.webm"), &dir)
            .await
            .ok()
            .unwrap();

        assert_eq!((path.parent(), size), (Some(recovered_dir(&dir).as_path()), 9));
        let name = path.file_name().unwrap().to_str().unwrap();
        assert!(name.starts_with("phone-") && name.ends_with(".webm"), "{name}");
        assert_eq!(std::fs::read(&path).unwrap(), b"the audio");
        assert_eq!(names(&dir), ["recovered"], "nothing unfinished is left");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn an_interrupted_phone_recording_is_never_offered() {
        let dir = in_progress("interrupted");
        let (mut phone, desktop) = tokio::io::duplex(64);
        let transfer = tokio::spawn({
            let dir = dir.clone();
            async move { receive_into(desktop, Some("recording.m4a"), &dir).await.is_ok() }
        });
        phone.write_all(&[1; 200]).await.unwrap();

        // Coming in: on this machine, but not where a finished recording is.
        assert_eq!(names(&recovered_dir(&dir)), Vec::<String>::new());
        assert!(
            names(&dir).iter().any(|name| name.starts_with("unfinished-")),
            "{:?}",
            names(&dir)
        );
        // The phone was revoked: the transfer is dropped where it is.
        transfer.abort();
        assert!(transfer.await.unwrap_err().is_cancelled());

        assert_eq!(names(&dir), Vec::<String>::new());
        // Nothing sent is no recording either.
        assert!(receive_into(&b""[..], None, &dir).await.is_err());
        assert_eq!(names(&dir), Vec::<String>::new());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_recording_the_phone_sends_again_is_kept_once() {
        let dir = in_progress("again");
        // Its transcription failed, so the phone still has it and sends it when it can.
        let (first, _) = receive_into(&b"the audio"[..], Some("a.m4a"), &dir).await.ok().unwrap();
        let (again, _) = receive_into(&b"the audio"[..], Some("a.m4a"), &dir).await.ok().unwrap();
        let (other, _) = receive_into(&b"not the a"[..], Some("a.m4a"), &dir).await.ok().unwrap();

        assert_eq!(first, again);
        assert_ne!(first, other);
        assert_eq!(names(&recovered_dir(&dir)).len(), 2);
        assert_eq!(names(&dir), ["recovered"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_recording_sent_again_finds_the_project_it_already_has() {
        let projects = in_progress("projects");
        for (project, audio) in [("Record-other-1", "not the a"), ("Record-same-2", "the audio")] {
            std::fs::create_dir(projects.join(project)).unwrap();
            std::fs::write(projects.join(project).join("audio.m4a"), audio).unwrap();
            std::fs::write(projects.join(project).join("transcript.vibe.json"), "{}").unwrap();
        }
        // Audio with no record beside it is no project.
        std::fs::create_dir(projects.join("empty")).unwrap();
        std::fs::write(projects.join("empty/audio.m4a"), "an orphan").unwrap();
        let sent = |audio: &str| {
            let path = projects.join("sent.m4a");
            std::fs::write(&path, audio).unwrap();
            project_of(&path, &projects)
        };

        assert_eq!(
            sent("the audio"),
            Some(projects.join("Record-same-2").join("transcript.vibe.json"))
        );
        assert_eq!(sent("something else"), None);
        assert_eq!(sent("an orphan"), None);
        assert_eq!(project_of(Path::new("/gone.m4a"), &projects), None);
        std::fs::remove_dir_all(projects).unwrap();
    }
}
