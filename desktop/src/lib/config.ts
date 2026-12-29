/** The name people see; Rust has the same in `config::APP_NAME`. */
export const appName = 'DIBE'
export const repoURL = 'https://github.com/akucbruhu0-cyber/dibe'
export const aboutURL = repoURL
export const updateVersionURL = `${repoURL}/releases/latest`
// Models and the community still live with the original Vibe project.
export const modelsDocURL = 'https://thewh1teagle.github.io/vibe/docs#models'
/** Release notes: that release's page with a version, otherwise the whole list. */
export const changelogURL = (version?: string) => `${repoURL}/releases${version ? `/tag/v${version}` : ''}`
export const discordURL = 'https://discord.gg/EcxWSstQN8'
/** The Buy Me a Coffee page; Android has the same in `SUPPORT_URL` (`SettingsScreen.kt`). */
export const supportVibeURL = 'https://buymeacoffee.com/dibe'
export const privacyPolicyURL = `${repoURL}/blob/main/PRIVACY.md`
export const storeFilename = 'app_config.json'

/** What the catalog knows about a finished download, beyond the bytes themselves. */
export interface ModelIntegrity {
	/** Exact size in bytes of the published artifact. */
	size?: number
	/** Lowercase hex SHA-256 of the published artifact. */
	sha256?: string
}

/** One downloadable model. Only catalog entries carry integrity metadata — a URL the user pastes
 * into settings or opens with `dibe://download/?url=` never does, and falls back to the size and
 * magic-byte checks the backend runs on every download. */
export interface ModelDownload extends ModelIntegrity {
	url: string
}

/** Hugging Face publishes each file's SHA-256 as its `X-Linked-Etag`; both turbo mirrors serve the same bytes. */
const TURBO: ModelIntegrity = { size: 1_624_555_275, sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69' }

// ponytail: the GitHub copy is checked by size only; GitHub publishes no hash, and a guessed one
// would reject a good download. Add it once someone hashes that exact asset.
export const modelUrls: Record<'default' | 'hebrew', ModelDownload[]> = {
	default: [
		{ url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin', ...TURBO },
		{ url: 'https://huggingface.co/vibe-app/whisper-large-v3-turbo-gguf/resolve/main/ggml-large-v3-turbo.bin', ...TURBO }, // Hugging Face fallback
		{ url: 'https://github.com/thewh1teagle/vibe/releases/download/model-files-v1.0/ggml-large-v3-turbo.bin', size: TURBO.size }, // GitHub fallback
	],
	// Checked against a local download too.
	hebrew: [
		{
			url: 'https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml/resolve/main/ggml-model.bin',
			size: 1_624_555_275,
			sha256: 'c8090411113357097bfafc2b8e228ec1639fa7f5fe4ecb5d054ac0ccef8641b1',
		},
	],
}

export const embeddingModelFilename = 'wespeaker_en_voxceleb_CAM++.onnx'
export const segmentModelFilename = 'segmentation-3.0.onnx'
export const embeddingModelUrl = 'https://github.com/thewh1teagle/vibe/releases/download/v0.0.1/wespeaker_en_voxceleb_CAM++.onnx'
export const segmentModelUrl = 'https://github.com/thewh1teagle/vibe/releases/download/v0.0.1/segmentation-3.0.onnx'

/**
 * Diarization runs NVIDIA Sortformer on ggml now, not ONNX Runtime, so this is a GGUF built from
 * the original `.nemo` checkpoint rather than an ONNX export. Q8_0: the k-quant tiers are unsafe
 * for this model — its speaker-cache compression makes discrete near-tie decisions that quant
 * error can flip, permuting speaker labels mid-stream.
 *
 * Mirrored into the vibe-app org from `nvidia/diar_streaming_sortformer_4spk-v2` (cc-by-4.0).
 *
 * Anyone upgrading still has the old `.onnx` sitting in their models folder. Nothing reads it any
 * more and it is not a `.gguf`/`.bin`, so it stays invisible to the model listing; the gate simply
 * finds this file missing and offers the download. Settings → Models → Storage flags the stale
 * 492 MB file (`LEGACY_FILES` in cmd/storage.rs) and deletes it once the user confirms.
 */
export const diarizeModelFilename = 'diar_streaming_sortformer_4spk-v2.q8_0.gguf'
export const diarizeModelUrl = 'https://huggingface.co/vibe-app/diar-streaming-sortformer-4spk-v2-gguf/resolve/main/diar_streaming_sortformer_4spk-v2.q8_0.gguf'
export const diarizeModelIntegrity: ModelIntegrity = {
	size: 147075776,
	sha256: '0679cfeb1ce356d0dea9470b31274f4bfc7eb927497d82005483770666da998a',
}
export const vadModelFilename = 'ggml-silero-v6.2.0.bin'
export const vadModelUrl = 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin'

export const llmApiKeyUrl = 'https://console.anthropic.com/settings/keys'
export const llmDefaultMaxTokens = 8192 // https://docs.anthropic.com/en/docs/about-claude/models
export const llmLimitsUrl = 'https://console.anthropic.com/settings/limits'
export const llmCostUrl = 'https://console.anthropic.com/settings/cost'
export const geminiApiKeyUrl = 'https://aistudio.google.com/apikey'
export const geminiModelsUrl = 'https://ai.google.dev/gemini-api/docs/models'
/** Same link as the README's: the newest release's Android build. */
export const androidApkUrl = 'https://github.com/akucbruhu0-cyber/dibe/releases/latest/download/dibe-android-arm64.apk'

export const ytDlpAssetNames: Record<string, string> = {
	'windows-x86_64': 'yt-dlp.exe',
	'windows-aarch64': 'yt-dlp_arm64.exe',
	'linux-x86_64': 'yt-dlp_linux',
	'linux-aarch64': 'yt-dlp_linux_aarch64',
	'macos-x86_64': 'yt-dlp_macos',
	'macos-aarch64': 'yt-dlp_macos',
}

export function ytDlpDownloadUrl(version: string, key: string): string {
	return `https://github.com/yt-dlp/yt-dlp/releases/download/${version}/${ytDlpAssetNames[key]}`
}

export const videoExtensions = ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'mxf']
export const audioExtensions = ['mp3', 'wav', 'aac', 'flac', 'oga', 'ogg', 'opic', 'opus', 'm4a', 'm4b', 'wma']
export const themes = ['light', 'dark']
export const defaultAutoSummarizeOnFinish = false

/**
 * Default dictation shortcut: Option+Space on macOS, Ctrl+Space elsewhere. Resolved on call rather
 * than at module scope: reading the platform at import time makes this file unimportable outside a
 * webview (and untestable).
 */
export function getDefaultHotkeyShortcut() {
	const isMac = navigator.platform.toUpperCase().includes('MAC')
	return isMac ? 'Alt+Space' : 'Ctrl+Space'
}

/** Global recording uses one portable accelerator on every desktop platform. */
export function getDefaultRecordingShortcut() {
	return 'CmdOrCtrl+Shift+R'
}
