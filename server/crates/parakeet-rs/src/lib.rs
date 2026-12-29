//! Native Parakeet ASR inference built on vibe-server's shared GGML runtime.

mod decoder;
mod encoder;
mod load;
mod mel;
mod model;
mod ops;
mod runtime;
mod segment;
mod tokenizer;

pub use decoder::Token;
pub use ggml_rs_sys as sys;
pub use mel::{MelConfig, MelFeatures, MelFrontend};
pub use model::{LongFormTranscription, Transcription};
pub use model::{Model, ModelInfo};
pub use segment::split_words;
pub use tokenizer::Tokenizer;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("model path contains an interior NUL")]
    InvalidPath,
    #[error("failed to load GGUF model: {0}")]
    Load(String),
    #[error("missing GGUF metadata key: {0}")]
    MissingMetadata(&'static str),
    #[error("invalid GGUF metadata {key}: {message}")]
    InvalidMetadata { key: &'static str, message: String },
    #[error("unsupported model architecture {0:?}; expected parakeet")]
    UnsupportedArchitecture(String),
    #[error("unsupported Parakeet head {0:?}; expected tdt")]
    UnsupportedHead(String),
    #[error("model is missing required tensor {0}")]
    MissingTensor(String),
    #[error("unsupported transcription language {0:?}")]
    UnsupportedLanguage(String),
    #[error("GGML operation failed: {0}")]
    Ggml(&'static str),
    #[error("VAD failed: {0}")]
    Vad(String),
    #[error("transcription aborted")]
    Aborted,
}

pub type Result<T> = std::result::Result<T, Error>;

/// Logging stays off unless PARAKEET_DEBUG is set: every stderr write costs real time on a phone.
pub(crate) fn debug_logging() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("PARAKEET_DEBUG").is_some())
}

/// Confirms that the shared GGML backend registry is available.
pub fn backend_device_count() -> usize {
    unsafe { sys::ggml_backend_dev_count() }
}

#[cfg(test)]
mod tests {
    #[test]
    fn shares_the_ggml_runtime() {
        let _ = super::backend_device_count();
    }

    /// The app keeps this engine's stderr in its log, and a live recording runs it for hours.
    #[test]
    fn every_log_line_waits_for_debug_logging() {
        for file in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).unwrap() {
            let path = file.unwrap().path();
            let source = std::fs::read_to_string(&path).unwrap();
            let lines: Vec<&str> = source.lines().collect();
            let indent = |line: &str| line.len() - line.trim_start().len();
            for (index, line) in lines.iter().enumerate() {
                if !line.trim_start().starts_with("eprintln!") {
                    continue;
                }
                // The line that opens the block it is in, as rustfmt lays it out.
                let block = lines[..index]
                    .iter()
                    .rfind(|above| !above.trim().is_empty() && indent(above) < indent(line));
                assert!(
                    block.is_some_and(|block| block.contains("debug_logging()")),
                    "{}:{} always prints",
                    path.display(),
                    index + 1
                );
            }
        }
    }
}
