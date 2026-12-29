use crate::error::LogError;
use crate::ffmpeg::get_vibe_temp_folder;
use crate::{cmd::app::get_logs_folder, config};
use eyre::{eyre, Result};
use std::path::Path;
use std::time::{Duration, SystemTime};

/// A bug report needs the log of the day it happened, which is rarely today.
const KEEP_LOGS: Duration = Duration::from_secs(7 * 24 * 3600);

pub fn clean_old_logs(app: &tauri::AppHandle) -> Result<()> {
    tracing::debug!("clean old logs");
    delete_old_logs(&get_logs_folder(app.to_owned())?, SystemTime::now())
}

/// Deletes the logs in `dir` nothing was written to for `KEEP_LOGS`. One that cannot be deleted does
/// not keep the others.
fn delete_old_logs(dir: &Path, now: SystemTime) -> Result<()> {
    for entry in std::fs::read_dir(dir)?.filter_map(|entry| entry.log_error()) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with(config::LOG_FILENAME_PREFIX) || !name.ends_with(config::LOG_FILENAME_SUFFIX) {
            continue;
        }
        let written = entry.metadata().and_then(|metadata| metadata.modified());
        if written.is_ok_and(|written| now.duration_since(written).is_ok_and(|age| age > KEEP_LOGS)) {
            tracing::debug!("clean old log {name}");
            std::fs::remove_file(entry.path())
                .map_err(|error| eyre!("failed to delete {name}: {error}"))
                .log_error();
        }
    }
    Ok(())
}

pub fn clean_old_files() -> Result<()> {
    let current_temp_dir = get_vibe_temp_folder();
    let temp_dir = std::env::temp_dir();
    let temp_dir = temp_dir.to_str().unwrap_or_default();
    // Remove suffix
    let temp_dir = temp_dir.strip_suffix('/').unwrap_or(temp_dir);
    let temp_dir = temp_dir.strip_suffix('\\').unwrap_or(temp_dir);
    let pattern = format!("{}/dibe_temp*", temp_dir);
    tracing::debug!("searching old files in {}", pattern);
    for path in glob::glob(&pattern)? {
        let path = path?;
        if path == current_temp_dir {
            tracing::debug!("Skip deletion of {}", current_temp_dir.display());
            continue;
        }
        tracing::debug!("Clean old folder {}", path.clone().display());
        std::fs::remove_dir_all(path.clone())
            .map_err(|e| eyre!("failed to delete {}: {:?}", path.display(), e))
            .log_error();
    }
    Ok(())
}

pub fn clean_updater_files() -> Result<()> {
    let current_temp_dir = get_vibe_temp_folder();
    let temp_dir = std::env::temp_dir();
    let temp_dir = temp_dir.to_str().unwrap_or_default();
    // Remove suffix
    let temp_dir = temp_dir.strip_suffix('/').unwrap_or(temp_dir);
    let temp_dir = temp_dir.strip_suffix('\\').unwrap_or(temp_dir);
    let pattern = format!("{}/dibe*-updater*", temp_dir);
    tracing::debug!("searching old files in {}", pattern);
    for path in glob::glob(&pattern)? {
        let path = path?;
        if path == current_temp_dir {
            tracing::debug!("Skip deletion of {}", current_temp_dir.display());
            continue;
        }
        if path.is_dir() {
            tracing::debug!("Clean old folder {}", path.display());
            std::fs::remove_dir_all(&path)
                .map_err(|e| eyre!("failed to delete {}: {:?}", path.display(), e))
                .log_error();
        } else {
            tracing::debug!("Skipping non-directory path {}", path.display());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_is_kept_for_a_week() {
        let dir = std::env::temp_dir().join(format!("vibe-logs-{}", crate::ffmpeg::random_string(8)));
        // Something that looks like a log and cannot be deleted as one.
        std::fs::create_dir_all(dir.join("log_2026-12-01.txt")).expect("temp dir");
        let (log, settings, crash) = (
            dir.join("log_2026-12-02.txt"),
            dir.join("app_config.json"),
            dir.join("crash.txt"),
        );
        for file in [&log, &settings, &crash] {
            std::fs::write(file, "x").expect("write");
        }
        let days = |days: u64| SystemTime::now() + Duration::from_secs(days * 24 * 3600);

        delete_old_logs(&dir, days(6)).expect("clean");
        assert!(log.exists(), "the log of the day it happened");

        delete_old_logs(&dir, days(8)).expect("the folder in the way is no reason to stop");
        assert!(!log.exists());
        assert!(settings.exists() && crash.exists(), "only logs");
        std::fs::remove_dir_all(dir).ok();
    }
}
