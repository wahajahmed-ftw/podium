import os
import shutil
import subprocess
from pathlib import Path

import pytest

# Offline like the running sidecar: a test must never download anything.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"


@pytest.fixture
def say(tmp_path: Path):
    """Synthetic speech from macOS `say` (never a real voice), as an AIFF file."""
    if not shutil.which("say"):
        pytest.skip("needs macOS `say`")

    def make(text: str, name: str = "speech.aiff") -> Path:
        out = tmp_path / name
        subprocess.run(["say", "-o", str(out), text], check=True)
        return out

    return make


@pytest.fixture
def webm(tmp_path: Path):
    """A synthetic webm like the recorder's (a 440 Hz tone, never a voice): opus audio, optionally with a vp8 video track."""
    import av
    import numpy as np

    def make(secs: float, audio: bool = True, video: bool = False, name: str = "recording.webm") -> Path:
        out = tmp_path / name
        with av.open(str(out), "w", format="webm") as container:
            a = container.add_stream("libopus", rate=48_000, layout="mono") if audio else None
            v = container.add_stream("libvpx", rate=10) if video else None
            if v:
                v.width, v.height, v.pix_fmt = 64, 48, "yuv420p"
                for i in range(round(secs * 10)):
                    frame = av.VideoFrame.from_ndarray(np.full((48, 64, 3), i * 20 % 255, np.uint8), format="rgb24")
                    container.mux(v.encode(frame))
                container.mux(v.encode(None))
            if a:
                t = np.arange(round(secs * 48_000)) / 48_000
                samples = (0.3 * np.sin(2 * np.pi * 440 * t) * 32767).astype(np.int16)
                for start in range(0, len(samples), 960):
                    frame = av.AudioFrame.from_ndarray(samples[None, start : start + 960], format="s16", layout="mono")
                    frame.rate = 48_000
                    container.mux(a.encode(frame))
                container.mux(a.encode(None))
        return out

    return make
