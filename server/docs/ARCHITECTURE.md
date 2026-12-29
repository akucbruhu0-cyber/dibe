# vibe-server Architecture 🧩

This document describes how vibe-server is structured internally and how the runtime behaves.

vibe-server is intentionally simple: one process, one model, one transcription at a time.

---

## Overview

vibe-server is a single-process Rust binary with two main operating modes:

- `vibe-server transcribe <model.bin> <audio>`  
  One-shot local transcription, no server.

- `vibe-server serve [model.bin] --port <n>`  
  Long-running HTTP runner with an OpenAI-compatible API.

The server follows a **runner model**, not a shared service model:

- one owner process spawns vibe-server
- the owner manages lifecycle
- communication happens over local HTTP

This keeps ownership, shutdown, and scaling explicit and predictable.

---

## Runtime Components 🧱

High-level layout of the codebase:

- `crates/vibe-server/src/cli.rs`  
  CLI entrypoints:
    - `transcribe`
    - `serve`
    - `pull`: downloads a model
    - `devices`: lists the GPUs as JSON

- `crates/dibe-core`  
  What vibe-server and the Android app share:
    - `engine.rs`: picks the engine by the model file (GGUF: Parakeet or Nemotron, anything else: Whisper)
    - `live.rs`: the live transcription algorithm
    - `resample.rs`: resampling to 16 kHz

- `crates/vibe-server/src/audio.rs`  
  Audio decoding and normalization:
    - Converts input to `16kHz` mono `float32`
    - Reads a `16kHz` mono 16-bit WAV as it is; anything else, and any audio filter, goes through `ffmpeg`
    - Mixes a file's audio tracks when it has more than one

- `crates/whisper-rs`  
  Whisper engine in Rust on ggml, ported from `whisper.cpp`:
    - Segment callbacks
    - Progress callbacks
    - Abort callbacks for cancellation
    - Stable timestamp/VAD support

- `crates/parakeet-rs`, `crates/nemotron-rs`  
  The GGUF engines. Both need a VAD model to cut the audio into chunks.

- `crates/vad-rs`  
  Silero VAD.

- `crates/diarize-rs`  
  In-process Sortformer diarization (the `diarize` feature, on by default).

- `crates/ggml-rs-sys`  
  Bindings to the ggml libraries every engine runs on.

- `crates/dibe-jni`  
  The engines for the Android app, in process, without the server.

- `crates/vibe-server/src/server`  
  HTTP layer:
    - routing
    - bearer-token check
    - model lifecycle, with unloading after an idle timeout
    - live sessions
    - concurrency control
    - graceful shutdown

---

## Server Lifecycle 🔄

1. `server::serve` binds a TCP port
    - `--port 0` is supported for auto-assigned ports

2. Once bound, vibe-server prints exactly one machine-readable line to stdout:

```json
{ "status": "ready", "port": 52341, "version": "...", "commit": "..." }
```

3. HTTP server begins handling requests

4. On `SIGINT` / `SIGTERM`:
    - stop accepting new connections
    - let running requests finish
    - unload the model by dropping its engine and exit

5. The server also exits when its parent process does (`--exit-with-parent`, on by default)

This design makes vibe-server easy to supervise from another process.

---

## API Surface 🌐

With a token set (`VIBE_SERVER_TOKEN` or `--token`), every request except `GET /health` and reading the documentation needs `Authorization: Bearer <token>`, and requests with an `Origin` header are refused. Without one the API is open.

Lifecycle endpoints:

- `GET /health`  
  Always returns `200` when the process is alive.

- `GET /ready`
    - `200` when a model is loaded, or in use (`"status": "busy"`)
    - `503` when no model is loaded

Model management:

- `POST /v1/models/load`  
  Loads a model from disk, replacing any existing model. `409` during a live session.

- `POST /v1/models/metadata`  
  Reads a model file's format and capabilities without loading it.

- `DELETE /v1/models`  
  Unloads the current model (idempotent). `409` during a live session.

- `GET /v1/models`  
  Returns an OpenAI-style model list with 0 or 1 entries, or `429` while the model is in use.

Transcription:

- `POST /v1/audio/transcriptions`  
  Multipart upload with options:
    - `response_format`: `json`, `text`, `verbose_json`, `srt`, `vtt`
    - `stream`: `true|false`
    - `language`
    - `detect_language`
    - `translate` and `prompt`: Whisper only
    - `n_threads`, `temperature`, `max_text_ctx`, `max_segment_len`
    - `sampling_strategy` (`beam_search`, otherwise greedy), `best_of`, `beam_size`
    - `word_timestamps`
    - `stable_timestamps`: needs `vad_model`
    - `vad_model`: path of a Silero VAD model; required by Parakeet and Nemotron
    - `diarize_model`: path of a Sortformer model; adds speakers
    - `enhance_audio`: cuts silences out, so timestamps no longer match the file
    - `normalize_loudness`: evens out the loudness of quiet speech; timestamps stay

Live transcription (see below):

- `POST /v1/live`
- `POST /v1/live/{id}/audio`
- `DELETE /v1/live/{id}`

Documentation endpoints:

- `/docs`
- `/openapi.json`
- `/skill`: instructions for an AI agent using the API

---

## Transcription Execution Flow 🧠

1. The transcription service attempts to acquire a global mutex using `try_lock`
2. If already busy, request fails with `429` (no queue)
3. Multipart `file` is written to a temp file as it arrives (max size: `15 GiB`)
4. The rest runs on a blocking thread, so the server keeps answering other requests
5. Audio is decoded via `audio::read_path_with_options`, then diarized if asked
6. If no model is loaded, request fails with `503`; otherwise transcription runs
    - stream requests via `Engine::transcribe_stream(...)`, where a client disconnect aborts the engine
    - other requests via `Engine::transcribe(...)`, which runs to its end even if the client disconnects
7. Output is formatted based on `response_format`:
    - `json`: `{ "text": "..." }`
    - `verbose_json`: text + timestamped segments, plus `warnings` (`code`, `message`) when something requested did not happen, such as `diarization_failed`
    - `text`, `srt`, `vtt`: plain text responses

---

## Streaming Mode 📡

When `stream=true`, the response is:

- `Content-Type: application/x-ndjson`

Events are emitted as newline-delimited JSON objects:

- `progress`
    - `progress: 0–100`

- `segment`
    - `start`, `end`
    - `text`
    - `no_speech_prob`
    - `speaker`, when diarized

- `warning`
    - `code` (`diarization_failed`), `message`
    - sent before any `segment`; the transcription continues without what failed

- `result`
    - final `text`

- `error`
    - `code` (`gpu_out_of_memory`, `out_of_memory` or `internal_error`), `message` if inference fails before disconnect

Closing the client connection cancels inference at the engine's next abort check. Parakeet and Nemotron check between speech chunks.

---

## Live Transcription 🎙️

1. `POST /v1/live` with `language`, `vad_model` and optionally `prompt`, `n_threads`, `partials` starts a session and returns its `id`
    - `409` when one is already running, `429` when the model is busy, `503` when none is loaded
2. `POST /v1/live/{id}/audio` pushes raw `float32` little-endian mono `16kHz` samples, at most 30 s at a time. It answers with `lag_ms` and `events`:
    - `final`: an utterance that closed (600 ms of silence, or 20 s without a break)
    - `partial`: a guess at the one still being spoken; replaces the previous partial
    - `warning`: something failed; the session goes on
3. `DELETE /v1/live/{id}` returns the remaining finals and releases the model

A session that gets no push for 60 s is dropped, so a client that died does not hold the model.

---

## Concurrency Model 🔒

- A single mutex protects:
    - model state
    - inference execution

Effective behavior:

- only one model loaded at a time
- only one transcription running at a time
- concurrent transcription requests return `429`
- a live session holds the mutex from start to stop, so file transcriptions return `429` meanwhile

Scaling is explicit and process-level:

- run multiple vibe-server instances if needed

---

## Build & Packaging 🛠️

- ggml release pinned via `libs/ggml-version`
- Platform-specific static libs downloaded to `libs/lib` (ignored)
- Headers fetched to `libs/include` (checked in)
- Rust binary links against the platform ggml libs
- Release packaging bundles:
    - `vibe-server`
    - `ffmpeg` binary (macOS and Windows)

See [BUILDING.md](BUILDING.md).

---

## Current Boundaries 🚧

vibe-server intentionally does **not** include:

- users or multi-tenant logic (one optional token is all)
- internal job queues or async job IDs
- daemon or service-manager integration
- in-process bindings to the server (`dibe-jni` binds the engines alone)

Integrations are expected to happen over HTTP.

This keeps vibe-server small, predictable, and easy to embed.
