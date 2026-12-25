"""um/uh recall and speed: CrisperWhisper (the app's engine) vs whisper.cpp, on hand-labelled clips.

Usage (from the repo root):
  cd sidecar && uv run --frozen python ../scripts/eval-fillers.py ../tests/private/m0

The folder holds the clips plus labels.json: {"clip1.webm": {"um": 3, "uh": 2}, ...}, counted by ear.
Needs `brew install whisper-cpp`; the ggml-large-v3-turbo model (1.6 GB) is downloaded to sidecar/models/ on first run.
Recall here is from counts (no times): min(found, labelled) / labelled, per clip and in total.
"""

import json
import os
import re
import resource
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from coach_sidecar.decode import decode
from coach_sidecar.transcribe import MODEL_ID, Transcriber

WHISPER_MODEL = Path(__file__).resolve().parent.parent / "sidecar" / "models" / "ggml-large-v3-turbo.bin"
WHISPER_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin"
KINDS = {"um": re.compile(r"^u+m+$"), "uh": re.compile(r"^u+h+$")}


def count(tokens: list[str]) -> dict[str, int]:
    bare = [re.sub(r"[^\w']", "", t.lower()) for t in tokens]
    return {k: sum(1 for t in bare if rx.match(t)) for k, rx in KINDS.items()}


def whisper_cpp(wav: Path, out: Path) -> list[str]:
    subprocess.run(["whisper-cli", "-m", str(WHISPER_MODEL), "-f", str(wav), "-l", "en", "-oj", "-of", str(out), "-np"], check=True, capture_output=True)
    segments = json.loads(out.with_suffix(".json").read_text())["transcription"]
    return " ".join(s["text"] for s in segments).split()


def recall(found: dict[str, int], want: dict[str, int]) -> tuple[int, int]:
    return sum(min(found.get(k, 0), want.get(k, 0)) for k in KINDS), sum(want.get(k, 0) for k in KINDS)


def main(folder: Path) -> None:
    labels = json.loads((folder / "labels.json").read_text())
    use_cpp = shutil.which("whisper-cli") is not None
    if not use_cpp:
        print("whisper-cli not found (brew install whisper-cpp): measuring CrisperWhisper only\n")
    elif not WHISPER_MODEL.exists():
        print(f"Downloading {WHISPER_URL} → {WHISPER_MODEL} (1.6 GB, once)…")
        WHISPER_MODEL.parent.mkdir(exist_ok=True)
        urllib.request.urlretrieve(WHISPER_URL, WHISPER_MODEL.with_suffix(".part"))
        WHISPER_MODEL.with_suffix(".part").rename(WHISPER_MODEL)

    transcriber = Transcriber()
    totals = {"cw": [0, 0], "cpp": [0, 0]}
    print(f"CrisperWhisper: {MODEL_ID}")
    print(f"{'clip':<24}{'secs':>6}{'label um/uh':>13}{'CW um/uh':>10}{'CW s':>7}{'cpp um/uh':>11}{'cpp s':>7}")
    with tempfile.TemporaryDirectory() as tmp:
        for clip, want in labels.items():
            wav = Path(tmp) / f"{Path(clip).stem}.wav"
            secs = decode(str(folder / clip), str(wav))["durationMs"] / 1000
            started = time.monotonic()
            cw = count([w["text"] for w in transcriber.transcribe(str(wav))["words"]])
            cw_secs = time.monotonic() - started  # the first clip includes loading the model
            row = f"{clip:<24}{secs:>6.1f}{want.get('um', 0):>7}/{want.get('uh', 0):<5}{cw['um']:>5}/{cw['uh']:<4}{cw_secs:>7.1f}"
            got, of = recall(cw, want)
            totals["cw"][0] += got
            totals["cw"][1] += of
            if use_cpp:
                started = time.monotonic()
                cpp = count(whisper_cpp(wav, Path(tmp) / Path(clip).stem))
                row += f"{cpp['um']:>6}/{cpp['uh']:<4}{time.monotonic() - started:>7.1f}"
                got, of = recall(cpp, want)
                totals["cpp"][0] += got
                totals["cpp"][1] += of
            print(row)

    for name, (got, of) in totals.items():
        if of and (name == "cw" or use_cpp):
            print(f"{'CrisperWhisper' if name == 'cw' else 'whisper.cpp'} um/uh recall: {got}/{of} = {got / of:.0%} (target ≥ 90%)")
    # ru_maxrss is bytes on macOS. Self = this process with CrisperWhisper loaded; children = the largest whisper-cli run.
    print(f"Peak RSS: CrisperWhisper process {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e9:.2f} GB", end="")
    print(f", whisper-cli {resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1e9:.2f} GB" if use_cpp else "")
    # RSS misses MPS (GPU) memory; phys_footprint is what Activity Monitor shows as Memory.
    fp = subprocess.run(["footprint", str(os.getpid())], capture_output=True, text=True).stdout
    print("CrisperWhisper process, Activity Monitor view:", *[l.strip() for l in fp.splitlines() if "phys_footprint" in l])


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]))
