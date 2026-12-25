# Podium

Podium is a desktop app for practising short talks. Spin a topic, research it first if you like, then speak for about a minute.

You get a report that quotes your own words: what worked, what to fix, and scores out of 10. It measures fillers, pace, pauses and
pitch, plus eye contact if you turn the camera on. You can retry a topic and compare attempts, and History shows your trends.

Transcription and measurements run on your computer. Claude adds the coaching and the vocabulary, content, focus and structure
scores, through Claude Code on your own Claude plan. No API key is needed.

## What you need

- A Mac with Apple Silicon (M1 or later). There is a Windows 10/11 (x64) build too, but nobody has tried it on a real PC yet.
- Free disk space: about 6 GB, or 10 GB on Windows with an NVIDIA graphics card. On first launch Podium downloads about 2 GB
  (about 5 GB with an NVIDIA card).
- A Claude Pro, Max, Team or Enterprise plan, for the coaching, and
  [Claude Code](https://claude.com/claude-code) installed and signed in with it (`claude auth login`). An API-key login is refused.

## Install

There is no ready-made download yet, so build it. You need Node 24.

```sh
npm ci
unset ELECTRON_RUN_AS_NODE  # only if your terminal sets it (VS Code does)
npm run make
```

**Mac:** open `out/make/dmg/arm64/Podium-0.1.0-arm64.dmg` and drag Podium into Applications. A copy you built yourself opens
normally. Podium isn't notarised by Apple (that costs money), so on any other Mac, macOS says *"Apple could not verify Podium
is free of malware"*. Click **Done**, then open **System Settings → Privacy & Security**, scroll down to the message about
Podium and click **Open Anyway**. You only do this once.

**Windows (not yet tried on a real PC):** run the `Podium-Setup.exe` under `out/make/`. It installs for your user only, with no
admin rights needed. Windows SmartScreen may say *"Windows protected your PC"*: click **More info**, then **Run anyway**.

## First launch

Podium sets itself up straight away. It checks there is enough disk space, installs its Python packages, then
downloads the transcription model. This needs the internet and takes a few minutes. If it is interrupted,
the next try picks up where it stopped.

The **Setup check** screen (the Setup button in the header) shows each piece as Ready, or says what's wrong and how to
fix it.

## Where data lives

- `~/Library/Application Support/Speaking Coach/`: `sessions/` (recordings, with video if the camera was on, transcripts, reports), `db/coach.sqlite`,
  `settings.json`, `logs/` (`main.log`, `sidecar.log`), and `sidecar-env/` (the transcriber's Python environment in the
  installed app). The folder keeps its pre-rename name so existing data carries over. Dev runs (`npm start`) use the
  same folder. The E2E tests use a temporary one.
- The transcription model is in the Hugging Face cache, `~/.cache/huggingface/hub/`. uv's package cache is in `~/.cache/uv/`.
- On Windows the same files live in `%APPDATA%\Speaking Coach\`, `%USERPROFILE%\.cache\huggingface\hub\` and
  `%LOCALAPPDATA%\uv\cache\`, with `sidecar-env\` in `%LOCALAPPDATA%\Speaking Coach\`.

## What leaves your computer

- **Coaching:** after each speech, Podium sends Claude the transcript, topic, mode, timings, measurements and its own report,
  through `claude -p`. With the camera on, that includes numbers about your face, such as eye contact and head movement. The exact
  text is saved as `claude-input.json` in the session folder. There is no switch to turn coaching off.
- **Never sent:** your audio, your video and your research notes.
- **Research buttons** open Wikipedia or Google Scholar in your browser with the topic's name.
- **Setup** downloads Python if you don't have a version it can use (GitHub), Python packages (PyPI, PyTorch) and the model (Hugging Face).

## Develop

You need Node 24, `uv` (`brew install uv` on a Mac) and Claude Code signed in as above. `npm run e2e` also needs ffmpeg
(`brew install ffmpeg`), which makes the fake camera's test video. In dev, Podium uses the `uv` on your PATH. The packaged app ships
its own pinned copy (`scripts/fetch-uv.mjs`).

### Run in dev

```sh
npm install                 # also fetches the MediaPipe face files into src/renderer/public/mediapipe/
unset ELECTRON_RUN_AS_NODE  # only if your terminal sets it (VS Code does); Electron would start as plain Node
npm start
```

Tests: `npm test`, `npm run lint`, `npm run typecheck`, `npm run e2e` (Playwright, runs on the unpackaged build), and
`cd sidecar && uv run --frozen pytest` for the Python sidecar.

### Publish installers

`.github/workflows/build.yml` tests and builds both installers on GitHub, without publishing them. Pushing a `v*` tag that matches the version in
`package.json` puts them in a draft release, which you publish by hand.

### Signing

macOS keeps the mic and camera permissions only while the app's signature stays the same. Create a free self-signed
certificate named `Speaking Coach Dev` (the app's old name, kept so an existing certificate still works) in Keychain
Access once, and every build is signed with it. Without it the build is signed ad-hoc and macOS asks for permission
again after each rebuild. The build output says which one it used.
Step-by-step instructions are in [docs/signing.md](docs/signing.md).

## Licence

Podium's code is under the [MIT + No Capture License (MITNC-1.1)](LICENSE). You can use, change, share and sell it, unless you are an
AI company that the licence excludes for how it restricts its models. That exception makes it source-available, not open source.
You can still use Podium with your own Claude account.

The transcription model it downloads,
[CrisperWhisper 2.0 medium](https://huggingface.co/nyralabs/CrisperWhisper2.0_medium), has its own licence, which allows
**non-commercial use only**, including of the transcripts it makes. It isn't included in this repository or in the installers.
