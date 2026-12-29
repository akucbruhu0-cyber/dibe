# Changelog

## DIBE 1.5.0 — 2026-12-04

Real tables in every export, find in the page, files for the AI to read, and updates that arrive by themselves on the desktop.

### New

- **Automatic updates on the desktop.** DIBE looks for a new version when it starts, every 6 hours while it stays open, and from "Check for updates" in Settings. An update downloads only when you ask, installs only if it is signed with this project's key, and never while a recording, a transcription or a summary is running. The versions before this one cannot update themselves: install this one by hand once.
- **Find with Cmd/Ctrl+F** in the finished transcript, the summary (tables included) and the live transcript, on the desktop and on Android. It shows a count with next and previous, understands Hebrew without vowel points, and works on a Hebrew keyboard layout. New live text never moves the page under you.
- **Attach files to a recording**: the lesson's slides, a handout, a glossary. Word, PowerPoint, PDF, images and text files are kept with the recording and read by the automatic summary, "Summarize again" and your follow-up questions. You can add them while recording. On Android they come from the system file picker, which includes Google Drive.
- **Real tables of any size.** What the AI compares is a real table on screen and in PDF, Word, HTML, Markdown and text. A table with more than six columns turns the PDF or Word page sideways, and a long table repeats its header on every page. Comparison cards are gone; older summaries show their comparisons as tables too. Summaries now ask for a table whenever items are compared, with every item and attribute.

### Fixes

- **Live words appear once.** Text that arrived while the window was hidden no longer plays back all at once on return, and a finished sentence no longer plays its words a second time.
- **Android exports follow the summary's language.** A Hebrew summary of an English recording is no longer laid out left to right.
- **Tables lose nothing:** an empty top-left cell, one-column tables, escaped pipes and rows past the 30th are all kept.
- **Records keep what this version does not know**, so an older DIBE no longer erases data written by a newer one.

## DIBE 1.4.0 — 2026-11-13

Charts that land where they belong, tables everywhere, a redesigned PDF, and follow-up questions in your exports.

### New

- **A redesigned PDF**, on the desktop and on Android: text justified to both edges (a right-to-left paragraph ends on the right), the app's green for headings, a clear heading hierarchy, wider margins and line spacing, visuals on soft green cards, real tables, bars with a track, and tick boxes for action items.
- **Follow-up questions in exports.** "Include follow-up questions" in the export window adds the questions you asked about a recording after its summary: each question in a light-green chat bubble in PDF, Word and HTML, and as text in the other formats.
- **Tables work.** A table the AI writes, in a summary or an answer, shows as a table on screen and in every export instead of rows of pipes.
- **Answers can draw.** A question about a recording can be answered with a chart, flow, timeline, decision tree or comparison when one makes the answer clearer.
- **How do I get a free key?** A short video in Settings → AI shows how to get a free Gemini API key and connect it, on the desktop and on Android.
- **The Android app from the desktop**: Settings → Phone has a direct link to download the Android APK.
- **Support DIBE**: a "Buy DIBE a coffee" button in Settings, on the desktop and on Android.
- **Meeting names from your calendar**, export to Apple Notes, and frontmatter (date, attendees) in Markdown exports for Obsidian and other notes apps.

### Fixes

- **Visuals go where they belong.** A chart or diagram is placed under the section it explains, also when the summary's headings are bold lines rather than `#` headings.
- **Only visuals that help.** The AI adds none to three visuals, only where one shows something the text can't, and uses only numbers that were said, never estimates.
- **All five kinds of visuals.** A decision tree written with Hebrew names was dropped silently; it now shows, and the AI picks the kind that fits the content.
- **Full recording titles**: a long title wraps instead of being cut, in the recording list on both apps.
- **Justified text** in the transcript and the summary, on both apps.
- **Copy from the live transcript on Android**: long-press selects words across lines, without the times.

## DIBE 1.2.0 — 2026-10-31

A pause that comes back after any length of time, a battery saver, files and images for the AI summary, and editing a finished transcript.

### Fixes

- **Live transcription comes back after a long pause.** After a pause of more than about five and a half minutes the live transcript stopped for good, and "Try again" could not help: the server closes a session that hears nothing for 30 seconds, then unloads the model after its unload timeout, and every new session was refused with "no model loaded". DIBE now loads the model again by itself and goes on; what was said while it loads is kept and transcribed right after.
- **A pause really rests.** The microphone and system audio stop (the Mac's microphone indicator goes off), and the live transcription finishes the last sentence before the pause, closes its session and frees the model. Nothing goes to the server until you resume.

### New

- **Battery saver** in Settings → Recording → Live transcription: send the audio every 10 or every 30 seconds instead of every 1 to 3. The server runs speech detection and transcription far less often; the text appears up to 10 or 30 seconds after it is said.
- **Attach files and images to a summary** from the summary menu → "Fine-tune summary…". Images go to Claude, OpenAI, Gemini and Ollama; PDFs to Claude, OpenAI and Gemini; text files (txt, md, csv, json, srt, vtt, html and more) go into the prompt. Up to 20 MB a file; the attachments belong to that one summary.
- **Edit a finished transcript as one document.** An Edit button in the toolbar turns the transcript into the same editor as the live one: Cmd+A takes the whole transcript, the arrows and Backspace cross lines, and times stay out of the text. Edits are saved to the project and reach exports and the AI summary.
- **Opens on live transcription**, the main use, instead of the file upload; "New transcription" and the end of a recording come back to it too.
- **A new logo**: a green circle with a white microphone and orange sparkles.

## DIBE 1.1.0 — 2026-10-28

A live transcript to follow a lecture or a meeting with, and copy from, for hours.

### New

- **A recording screen made for reading.** The live transcript fills the window and grows with it, at a text size of your choosing, justified to both edges, as timed lines or as one block of prose without times.
- **Edit while it is being written.** The live transcript is one editable document: Cmd+A, the arrow keys, selection and Backspace cross from sentence to sentence, and new sentences are added at the end without touching what you are editing. Your edits are kept in downloads and in the recording's project.
- **Copy without times.** Times are drawn beside the text, so a copy takes only the words.
- **Download the transcript so far** in the middle of a recording (`.txt`, `.srt`, `.vtt`), while it goes on.
- **Pause and resume**, besides stop. A paused recording saves and transcribes nothing; one second of silence marks the pause so the last sentence before it is transcribed in full.
- **Back to the live transcription** — a button over any other screen while a recording runs; switching screens never stops it.
- **Transcript and Summary tabs** in the toolbar once a transcript has an AI summary.
- **Delete the recording only** — in a project's menu: frees the disk the audio takes and keeps the transcript and summary. An imported original file is never touched.

### Battery

- Live transcription uses far less battery. Whisper always processes a full 30-second window, so asking it four times a second cost about 25–30 times the work of transcribing the same file. Audio now goes to the engine every 3 seconds while words are shown as they are spoken, and every second otherwise.
- New setting: Settings → Recording → Live transcription → **Show words while they are spoken**. Off saves the most battery; each sentence then appears about a second after it ends.

### Fixes

- **Exports show the summary's formatting, not its Markdown.** Word documents get real headings, bold and italic, lists and a rule instead of `###`, `**` and `---`; PDF and HTML likewise; plain text and subtitles get the words with bullets. Automatic exports included.
- In PDF exports, a right-to-left sentence with bold words kept its final period at the wrong end of the line.
- After a long pause, live transcription reconnects quietly instead of showing "Live transcription paused".

## DIBE 1.0.0 — 2026-10-28

The first release of DIBE, forked from [Vibe 3.2.2](https://github.com/thewh1teagle/vibe/releases/tag/v3.2.2).

### New

- **Live transcription while recording.** The engine transcribes each sentence as soon as you pause, with a grey preview of the sentence still being spoken. At the end, keep the live transcript or transcribe the recording again; an incomplete live transcript (a gap, a server problem) triggers a full transcription automatically.
- **Google Gemini** as an AI provider for summaries and dictation clean-up (default model `gemini-3.8-flash`).
- **Model storage** in Settings → Models: total size, byte-identical duplicates and leftover files, deletion with a confirmation.
- **Its own identity beside Vibe:** DIBE name and green icon, `dibe://` links, its own data and projects folders. The first launch copies Vibe's models, settings and projects with an APFS clone (no extra disk space) and rewrites the paths inside them; Vibe itself is never modified.

### Reliability

- Disk writes moved off the real-time audio thread (lock-free ring buffer); the WAV is checkpointed every 5 seconds.
- In-progress recordings live in the app data folder and are recovered as projects after a crash or force-quit; an unreadable capture is never deleted.
- Only one recording runs at a time — the dictation hotkey can no longer stop a meeting recording.
- A device that disconnects ends only its own track; the recording continues on the others.
- A failed merge keeps both devices' audio.
- Stopping a live recording keeps the audio recoverable until the project is saved.
- Audio devices are identified by stable ids, and a Mac without a default microphone can still record system audio.
- Cancelling a transcription takes effect immediately; the next queued file waits for the server instead of failing.
- Speaker-diarization failures are reported instead of silently dropping speakers.
- Uploads are streamed to disk instead of being held in memory twice.

### Security and privacy

- The local API requires a per-launch token and refuses browser-origin requests; `server.json` tells local tools the port and token.
- All analytics removed.
- Automatic updates disabled (DIBE is updated by rebuilding from source).

### Fixes

- The window can be dragged by its title bar on macOS (the overlay title bar lacked the `start-dragging` permission).
