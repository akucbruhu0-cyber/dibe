use anyhow::{bail, Context as _};
use serde::Serialize;
use whisper_rs::{ContextOptions, Segment, StreamCallbacks, TranscribeOptions, TranscribeResult};

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
pub struct EngineCapabilities {
    pub engine: String,
    pub requires_vad: bool,
    pub languages: Vec<String>,
    pub language_detection: bool,
    pub streaming: bool,
    pub translation: bool,
    pub timestamps: bool,
    pub text_prompts: bool,
}

// One engine lives at a time, so the size gap between variants costs nothing.
#[allow(clippy::large_enum_variant)]
pub enum Engine {
    Whisper(whisper_rs::Context),
    Nemotron {
        model: Box<nemotron_rs::Model>,
        vad: Option<(String, vad_rs::Vad)>,
    },
    Parakeet {
        model: Box<parakeet_rs::Model>,
        vad: Option<(String, vad_rs::Vad)>,
    },
}

impl Engine {
    pub fn requires_vad(&self) -> bool {
        matches!(self, Self::Nemotron { .. } | Self::Parakeet { .. })
    }

    pub fn load(path: &str, options: ContextOptions) -> anyhow::Result<Self> {
        if path.ends_with(".gguf") {
            if let Ok(info) = parakeet_rs::Model::metadata(path) {
                if info.architecture == "parakeet" && info.variant.contains("v3") {
                    return Ok(Self::Parakeet {
                        model: Box::new(parakeet_rs::Model::load(path)?),
                        vad: None,
                    });
                }
            }
            // A GGUF file is never a whisper model, so report why the GGUF
            // engines rejected it instead of handing it to whisper.cpp.
            let model = nemotron_rs::Model::load(path).context("GGUF file could not be loaded as Parakeet or Nemotron")?;
            return Ok(Self::Nemotron {
                model: Box::new(model),
                vad: None,
            });
        }
        Ok(Self::Whisper(whisper_rs::Context::new(path, options)?))
    }

    pub fn transcribe(&mut self, samples: &[f32], options: TranscribeOptions) -> anyhow::Result<TranscribeResult> {
        match self {
            Self::Whisper(context) => context.transcribe(samples, options).map_err(Into::into),
            Self::Nemotron { model, vad } => {
                if options.translate {
                    bail!("Nemotron does not support translation");
                }
                if options.prompt.is_some() {
                    bail!("Nemotron does not support text prompts");
                }
                let language = if options.detect_language {
                    "auto"
                } else {
                    options.language.as_deref().unwrap_or("en-US")
                };
                let vad_model_path = options
                    .vad_model_path
                    .as_deref()
                    .context("vad_model_path is required for Nemotron")?;
                if vad.as_ref().is_none_or(|(path, _)| path != vad_model_path) {
                    *vad = Some((
                        vad_model_path.to_string(),
                        vad_rs::Vad::new(vad_model_path, vad_rs::Options::default())?,
                    ));
                }
                let result = model
                    .transcribe(&mut vad.as_mut().unwrap().1, samples, language)
                    .context("Nemotron inference failed")?;
                Ok(TranscribeResult {
                    segments: result.segments.iter().filter_map(nemotron_segment).collect(),
                })
            }
            Self::Parakeet { model, vad } => {
                validate_parakeet_options(&options)?;
                let language = if options.detect_language {
                    "auto"
                } else {
                    options.language.as_deref().unwrap_or("en")
                };
                let vad = parakeet_vad(vad, options.vad_model_path.as_deref())?;
                let result = model
                    .transcribe(vad, samples, language)
                    .context("Parakeet inference failed")?;
                Ok(TranscribeResult {
                    segments: result
                        .segments
                        .iter()
                        .flat_map(|sentence| parakeet_segments(sentence, model.tokenizer(), options.word_timestamps))
                        .collect(),
                })
            }
        }
    }

    pub fn transcribe_stream(
        &mut self,
        samples: &[f32],
        options: TranscribeOptions,
        callbacks: StreamCallbacks<'_>,
    ) -> anyhow::Result<TranscribeResult> {
        match self {
            Self::Whisper(context) => context.transcribe_stream(samples, options, callbacks).map_err(Into::into),
            Self::Nemotron { model, vad } => {
                if options.translate {
                    bail!("Nemotron does not support translation");
                }
                if options.prompt.is_some() {
                    bail!("Nemotron does not support text prompts");
                }
                let language = if options.detect_language {
                    "auto"
                } else {
                    options.language.as_deref().unwrap_or("en-US")
                };
                let vad_model_path = options
                    .vad_model_path
                    .as_deref()
                    .context("vad_model_path is required for Nemotron")?;
                if vad.as_ref().is_none_or(|(path, _)| path != vad_model_path) {
                    *vad = Some((
                        vad_model_path.to_string(),
                        vad_rs::Vad::new(vad_model_path, vad_rs::Options::default())?,
                    ));
                }
                let StreamCallbacks {
                    mut on_progress,
                    mut on_segment,
                    mut should_abort,
                } = callbacks;
                let result = model.transcribe_with(
                    &mut vad.as_mut().unwrap().1,
                    samples,
                    language,
                    || should_abort.as_mut().is_some_and(|callback| callback()),
                    |transcription| {
                        if let Some(callback) = on_segment.as_mut() {
                            if let Some(segment) = nemotron_segment(transcription) {
                                callback(segment);
                            }
                        }
                    },
                    |progress| {
                        if let Some(callback) = on_progress.as_mut() {
                            callback(progress);
                        }
                    },
                )?;
                Ok(TranscribeResult {
                    segments: result.segments.iter().filter_map(nemotron_segment).collect(),
                })
            }
            Self::Parakeet { model, vad } => {
                validate_parakeet_options(&options)?;
                let language = if options.detect_language {
                    "auto"
                } else {
                    options.language.as_deref().unwrap_or("en")
                };
                let vad = parakeet_vad(vad, options.vad_model_path.as_deref())?;
                let StreamCallbacks {
                    mut on_progress,
                    mut on_segment,
                    mut should_abort,
                } = callbacks;
                let words = options.word_timestamps;
                let tokenizer = model.tokenizer();
                let result = model
                    .transcribe_with(
                        vad,
                        samples,
                        language,
                        || should_abort.as_mut().is_some_and(|callback| callback()),
                        |transcription| {
                            if let Some(callback) = on_segment.as_mut() {
                                parakeet_segments(transcription, tokenizer, words)
                                    .into_iter()
                                    .for_each(callback);
                            }
                        },
                        |progress| {
                            if let Some(callback) = on_progress.as_mut() {
                                callback(progress);
                            }
                        },
                    )
                    .context("Parakeet inference failed")?;
                Ok(TranscribeResult {
                    segments: result
                        .segments
                        .iter()
                        .flat_map(|sentence| parakeet_segments(sentence, tokenizer, words))
                        .collect(),
                })
            }
        }
    }

    pub fn capabilities(&self) -> EngineCapabilities {
        match self {
            Self::Whisper(_) => whisper_capabilities(),
            Self::Nemotron { model, .. } => EngineCapabilities {
                engine: "nemotron".to_string(),
                requires_vad: true,
                languages: model.info().languages.clone(),
                language_detection: model.info().language_detection,
                streaming: false,
                translation: false,
                timestamps: true,
                text_prompts: false,
            },
            Self::Parakeet { model, .. } => EngineCapabilities {
                engine: "parakeet".to_string(),
                requires_vad: true,
                languages: model.info().languages.clone(),
                language_detection: model.info().language_detection,
                streaming: false,
                translation: false,
                timestamps: true,
                text_prompts: false,
            },
        }
    }
}

pub fn whisper_capabilities() -> EngineCapabilities {
    EngineCapabilities {
        engine: "whisper".to_string(),
        requires_vad: false,
        languages: whisper_rs::supported_languages(),
        language_detection: true,
        streaming: true,
        translation: true,
        timestamps: true,
        text_prompts: true,
    }
}

/// What a model file can do, read from its header without loading it.
pub fn metadata(path: &str) -> Result<EngineCapabilities, String> {
    // Probing a whisper model with the GGUF readers only makes ggml log a
    // magic mismatch, so files that are not GGUF go straight to whisper.
    if !is_gguf(path) {
        return whisper_rs::validate_model_file(path)
            .map(|()| whisper_capabilities())
            .map_err(|err| {
                tracing::error!(model = path, "model metadata check failed: {err}");
                err.to_string()
            });
    }

    if let Ok(info) = parakeet_rs::Model::metadata(path) {
        if info.architecture == "parakeet" && info.head_kind == "tdt" && info.variant.contains("v3") {
            return Ok(EngineCapabilities {
                engine: "parakeet".to_string(),
                requires_vad: true,
                languages: info.languages,
                language_detection: info.language_detection,
                streaming: false,
                translation: false,
                timestamps: true,
                text_prompts: false,
            });
        }
    }

    match nemotron_rs::Model::metadata(path) {
        Ok(info) if info.architecture == "parakeet" && info.head_kind == "rnnt" => Ok(EngineCapabilities {
            engine: "nemotron".to_string(),
            requires_vad: true,
            languages: info.languages,
            language_detection: info.language_detection,
            streaming: false,
            translation: false,
            timestamps: true,
            text_prompts: false,
        }),
        Ok(info) => Err(format!(
            "unsupported GGUF architecture '{}' with head '{}'",
            info.architecture, info.head_kind
        )),
        Err(err) => {
            tracing::error!(model = path, "failed to read GGUF metadata: {err}");
            Err(format!("failed to read GGUF metadata: {err}"))
        }
    }
}

/// Whether the file starts with the GGUF magic. Whisper models use the older
/// GGML container and are handled by whisper.cpp instead.
fn is_gguf(path: &str) -> bool {
    use std::io::Read;

    let mut magic = [0u8; 4];
    std::fs::File::open(path).is_ok_and(|mut file| file.read_exact(&mut magic).is_ok()) && &magic == b"GGUF"
}

/// Whisper's convention, a space before each segment's text: `TranscribeResult::text()` joins them as
/// they are, and the GGUF engines decode theirs trimmed.
fn spaced(text: &str) -> String {
    format!(" {text}")
}

fn nemotron_segment(transcription: &nemotron_rs::Transcription) -> Option<Segment> {
    (!transcription.text.is_empty()).then(|| Segment {
        start: transcription.tokens.first().map_or(0, |token| token.frame as i64 * 8),
        end: transcription.tokens.last().map_or(0, |token| (token.frame as i64 + 1) * 8),
        text: spaced(&transcription.text),
        no_speech_prob: 0.0,
    })
}

fn validate_parakeet_options(options: &TranscribeOptions) -> anyhow::Result<()> {
    if options.translate {
        bail!("Parakeet does not support translation");
    }
    if options.prompt.is_some() {
        bail!("Parakeet does not support text prompts");
    }
    Ok(())
}

fn parakeet_vad<'a>(cached: &'a mut Option<(String, vad_rs::Vad)>, path: Option<&str>) -> anyhow::Result<&'a mut vad_rs::Vad> {
    let path = path.context("vad_model_path is required for Parakeet")?;
    if cached.as_ref().is_none_or(|(cached_path, _)| cached_path != path) {
        *cached = Some((path.to_owned(), vad_rs::Vad::new(path, vad_rs::Options::default())?));
    }
    Ok(&mut cached.as_mut().expect("VAD initialized").1)
}

/// A sentence as the engine reports it: whole, or one segment per word.
fn parakeet_segments(sentence: &parakeet_rs::Transcription, tokenizer: &parakeet_rs::Tokenizer, words: bool) -> Vec<Segment> {
    if words {
        parakeet_rs::split_words(&sentence.tokens, tokenizer)
            .iter()
            .filter_map(parakeet_segment)
            .collect()
    } else {
        parakeet_segment(sentence).into_iter().collect()
    }
}

fn parakeet_segment(transcription: &parakeet_rs::Transcription) -> Option<Segment> {
    (!transcription.text.is_empty()).then(|| Segment {
        start: transcription.tokens.first().map_or(0, |token| token.frame as i64 * 8),
        end: transcription
            .tokens
            .last()
            .map_or(0, |token| (token.frame + token.duration_frames.max(1)) as i64 * 8),
        text: spaced(&transcription.text),
        no_speech_prob: 0.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentences_do_not_run_together_in_the_text() {
        // As both GGUF engines decode them: trimmed.
        let sentences = ["שלום לכולם.", "מתחילים."];
        let parakeet = sentences.map(|text| {
            parakeet_segment(&parakeet_rs::Transcription {
                text: text.into(),
                tokens: Vec::new(),
            })
        });
        let nemotron = sentences.map(|text| {
            nemotron_segment(&nemotron_rs::Transcription {
                text: text.into(),
                tokens: Vec::new(),
            })
        });
        for segments in [parakeet, nemotron] {
            let segments = segments.into_iter().flatten().collect();
            assert_eq!(TranscribeResult { segments }.text(), " שלום לכולם. מתחילים.");
        }
    }
}
