"""Transcription speed on this machine: the Windows CI job runs it on a processor, no NVIDIA.

Usage (from the repo root, after `python -m coach_sidecar.download`):
  uv run --project sidecar --frozen --extra cpu python scripts/speed-check.py speech.wav

speech.wav: 16 kHz mono speech, about 60 s (CI makes it with Windows' built-in voice, never a real recording).
Prints the cold run (model load included, as on the first recording after the app starts) and a warm one.
"""

import os
import sys
import time
import wave

os.environ["HF_HUB_OFFLINE"] = "1"  # like the app: the model must already be downloaded
os.environ["TRANSFORMERS_OFFLINE"] = "1"

from coach_sidecar.transcribe import Transcriber, device  # noqa: E402

wav = sys.argv[1]
with wave.open(wav) as w:
    audio_secs = w.getnframes() / w.getframerate()
transcriber = Transcriber()
for run in ("cold", "warm"):
    started = time.monotonic()
    words = transcriber.transcribe(wav)["words"]
    secs = time.monotonic() - started
    line = f"{run}: {secs:.1f} s wall clock for {audio_secs:.1f} s of audio ({secs / audio_secs:.2f}x), {len(words)} words, device {device()[0]}"
    print(line, flush=True)
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as f:
            f.write(f"- Transcription speed, {line}\n")
