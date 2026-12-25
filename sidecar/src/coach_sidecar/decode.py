"""PyAV (bundles its own ffmpeg libraries): any recording → 16 kHz mono 16-bit WAV."""

import os
import wave
from itertools import chain
from pathlib import Path

import av

SAMPLE_RATE = 16_000


def _write_wav(src: Path, out: Path) -> int:
    """Decodes the first audio stream into `out` and returns its frame count (0, writing nothing, when there is no audio)."""
    with av.open(str(src)) as container:
        if not container.streams.audio:
            return 0
        stream = container.streams.audio[0]
        resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
        frames = 0
        with wave.open(str(out), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(SAMPLE_RATE)
            # resample(None) flushes the samples the resampler still holds.
            for frame in chain(container.decode(stream), [None]):
                for chunk in resampler.resample(frame):
                    w.writeframes(chunk.to_ndarray().tobytes())
                    frames += chunk.samples
        return frames


def decode(input_path: str, output_path: str) -> dict:
    """Writes `output_path` atomically and returns its duration. Raises a plain message for an empty or undecodable file."""
    src = Path(input_path)
    if not src.is_file() or src.stat().st_size == 0:
        raise ValueError("The recording is empty, so there is no audio to analyse.")
    tmp = Path(output_path).with_suffix(".tmp.wav")
    try:
        frames = _write_wav(src, tmp)
    except av.FFmpegError as err:
        tmp.unlink(missing_ok=True)
        raise ValueError(f"Could not decode the recording ({err.strerror or err}).") from err
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    if frames == 0:
        tmp.unlink(missing_ok=True)
        raise ValueError("The recording has no audio in it.")
    os.replace(tmp, output_path)
    return {"durationMs": round(frames * 1000 / SAMPLE_RATE)}
