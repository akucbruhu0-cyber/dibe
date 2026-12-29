pub const LOG_FILENAME_PREFIX: &str = "log";
pub const LOG_FILENAME_SUFFIX: &str = ".txt";
// The tracing target is the crate's name, which stays `vibe` (internal, never shown).
pub const DEFAULT_LOG_DIRECTIVE: &str = "vibe=DEBUG";
pub const STORE_FILENAME: &str = "app_config.json";
pub const DOCUMENTS_SUBFOLDER: &str = "DIBE";

/// The name people see: window title, tray, notifications, keep-awake reason.
pub const APP_NAME: &str = "DIBE";
/// Must equal `identifier` in tauri.conf.json (a test checks it).
pub const APP_ID: &str = "io.github.akucbruhu0-cyber.dibe";

/// The original app DIBE was forked from; its data is copied once on first launch.
pub const VIBE_APP_ID: &str = "github.com.thewh1teagle.vibe";
pub const VIBE_DOCUMENTS_SUBFOLDER: &str = "Vibe";

#[cfg(test)]
mod tests {
    #[test]
    fn app_id_matches_the_tauri_identifier() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], super::APP_ID);
        assert_eq!(conf["productName"], super::APP_NAME);
    }
    #[test]
    fn the_windows_may_do_what_the_ui_asks() {
        let capability: serde_json::Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        let permissions = capability["permissions"].as_array().unwrap();
        for needed in [
            // The theme picker; without it every launch logs an error.
            "core:window:allow-set-theme",
            // Moving a finished recording from the recovered folder into its project.
            "fs:allow-copy-file",
            "fs:allow-remove",
        ] {
            assert!(permissions.iter().any(|permission| permission == needed), "{needed}");
        }
        let scope = permissions
            .iter()
            .find(|permission| permission["identifier"] == "fs:scope")
            .unwrap();
        let folders = scope["allow"].as_array().unwrap();
        assert!(
            folders.iter().any(|folder| folder["path"] == "$APPLOCALDATA/**"),
            "where it is"
        );
    }
}
