# Privacy

DIBE transcribes on your device. It has no analytics, no telemetry and no accounts. It looks for updates on GitHub (see below).

## What stays on your Mac

- Recordings, imported media, transcripts, summaries, copies of the files you attach (in each recording's `attachments` folder) and settings (`~/Library/Application Support/io.github.akucbruhu0-cyber.dibe` and `~/Documents/DIBE`).
- Transcription itself: the `vibe-server` engine inside the app runs locally and listens only on `127.0.0.1`, behind a token that changes every time it starts.

## When DIBE uses the network — only when you ask

| You choose to… | DIBE contacts | What is sent |
|---|---|---|
| Download a model | Hugging Face or the Vibe project's GitHub releases | A normal file download |
| Transcribe a web link | The website, and GitHub once to download `yt-dlp` | The link you entered |
| Use AI summaries or dictation clean-up | The provider you configured: Anthropic (Claude), Google (Gemini), your OpenAI-compatible server, or Ollama (local by default) | The transcript text being summarized or cleaned, and any files you attached to that recording (for summaries and questions about it), with your API key |
| Record from your phone | The pairing page hosted by the Vibe project, and peer-to-peer relays (iroh) | Audio travels encrypted from your phone to your Mac |
| Look for an update (at launch, every 6 hours while DIBE stays open, and when you press "Check for updates") | This project's GitHub releases | A request for one small file, `latest.json`. GitHub sees what any web request shows, such as your IP address |
| Install an update | The same GitHub release | A normal file download. It installs only if it is signed with this project's key, and never while a recording, transcription or summary is running |
| Report a bug | Opens a pre-filled GitHub issue in your browser | Only what you submit there |

Apart from the update check, nothing is sent in the background. With AI turned off and every model already downloaded, DIBE works offline; the update check simply finds nothing.

## Compared to Vibe

DIBE removed Vibe's anonymous usage analytics entirely (the Aptabase plugin and every event), and replaced its update server with this project's own GitHub releases, signed with a key of its own.
