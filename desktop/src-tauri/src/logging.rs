use chrono::{DateTime, Local};
use eyre::{Context, Result};
use std::env;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_store::Store;
use tracing_subscriber::{layer::SubscriberExt, EnvFilter, Layer, Registry};

use crate::config;

/// The log this process writes. Its day is chosen once, at startup: past midnight the app goes on
/// writing to the same file, and whoever reads the log needs that one.
pub fn get_log_path(app: &AppHandle) -> Result<PathBuf> {
    static CHOSEN: OnceLock<PathBuf> = OnceLock::new();
    Ok(log_path(&CHOSEN, &app.path().app_config_dir()?, Local::now()))
}

fn log_path(chosen: &OnceLock<PathBuf>, config_path: &Path, now: DateTime<Local>) -> PathBuf {
    let filename = || {
        format!(
            "{}_{}{}",
            config::LOG_FILENAME_PREFIX,
            now.format("%Y-%m-%d"),
            config::LOG_FILENAME_SUFFIX
        )
    };
    chosen.get_or_init(|| config_path.join(filename())).clone()
}

pub fn setup_logging(app: &AppHandle, _store: Arc<Store<Wry>>) -> Result<()> {
    let sub = Registry::default().with(
        tracing_subscriber::fmt::layer()
            .with_file(true)
            .with_line_number(true)
            .with_ansi(true)
            .with_filter(EnvFilter::from_default_env()),
    );

    // Always on, one file per day (kept for a week, see `cleaner`): a bug report needs the log of the day it happened.
    let rust_log = env::var("RUST_LOG").unwrap_or_else(|_| config::DEFAULT_LOG_DIRECTIVE.to_owned());

    let path = get_log_path(app)?;
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path.clone())
        .context(format!("failed to open file at {}", path.display()))?;
    tracing::subscriber::set_global_default(
        sub.with(
            tracing_subscriber::fmt::layer()
                .json()
                .with_writer(file)
                .with_filter(EnvFilter::new(rust_log.clone())),
        ),
    )?;

    tracing::debug!("LEVEL {}", rust_log);
    tracing::debug!("Setup logging to file at {}", path.display());
    // tracing::subscriber::set_global_default(sub)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_past_midnight_still_reads_the_log_it_writes() {
        let chosen = OnceLock::new();
        let started = Local::now();
        let log = log_path(&chosen, Path::new("config"), started);
        assert_eq!(
            log,
            Path::new("config").join(format!("log_{}.txt", started.format("%Y-%m-%d")))
        );

        let tomorrow = started + chrono::Duration::days(1);
        assert_eq!(log_path(&chosen, Path::new("config"), tomorrow), log);
        // The next launch starts that day's.
        assert_ne!(log_path(&OnceLock::new(), Path::new("config"), tomorrow), log);
    }
}
