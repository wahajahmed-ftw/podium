"""RMS and pYIN f0 from the decoded 16 kHz mono WAV, for pause confirmation and pitch."""

import math

import librosa
import soundfile as sf

# 64 ms at 16 kHz: about four periods of a 65 Hz voice (pYIN's longest lag is sr / fmin = 247 samples).
PYIN_FRAME = 1024


def signal(wav_path: str, rms_hop_ms: int, f0_hop_ms: int, fmin_hz: float, fmax_hz: float) -> dict:
    """RMS frame i covers [i·rms_hop, (i+1)·rms_hop) ms; f0 frame i is centred at i·f0_hop ms and is None when unvoiced."""
    y, sr = sf.read(wav_path, dtype="float32")
    rms_hop = sr * rms_hop_ms // 1000
    rms = librosa.feature.rms(y=y, frame_length=rms_hop, hop_length=rms_hop, center=False)[0]
    f0, _, _ = librosa.pyin(y, fmin=fmin_hz, fmax=fmax_hz, sr=sr, frame_length=PYIN_FRAME, hop_length=sr * f0_hop_ms // 1000)
    return {
        "rmsHopMs": rms_hop_ms,
        "rms": [round(float(v), 6) for v in rms],
        "f0HopMs": f0_hop_ms,
        "f0": [round(float(f), 2) if math.isfinite(f) else None for f in f0],  # pYIN gives NaN for unvoiced frames
    }


