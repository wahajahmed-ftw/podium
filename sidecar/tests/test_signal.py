import math

import numpy as np
import soundfile as sf

from coach_sidecar.signal import signal

SR = 16_000


def sweep_wav(path, lead_s=0.5, sweep_s=2.0, tail_s=0.5, f_from=100.0, f_to=300.0, amp=0.5):
    """Silence, an exponential sine sweep f_from → f_to, silence (16 kHz mono, like decode's output)."""
    t = np.arange(int(sweep_s * SR)) / SR
    k = f_to / f_from
    phase = 2 * math.pi * f_from * sweep_s / math.log(k) * (k ** (t / sweep_s) - 1)
    y = np.concatenate([np.zeros(int(lead_s * SR)), amp * np.sin(phase), np.zeros(int(tail_s * SR))])
    sf.write(path, y.astype(np.float32), SR, subtype="PCM_16")
    return lambda sec: f_from * k ** ((sec - lead_s) / sweep_s)  # the sweep's frequency at a time in the file


def test_rms_every_50_ms_and_pyin_f0_every_10_ms_track_a_sine_sweep(tmp_path):
    wav = tmp_path / "audio.wav"
    freq_at = sweep_wav(wav)
    out = signal(str(wav), rms_hop_ms=50, f0_hop_ms=10, fmin_hz=65, fmax_hz=400)

    assert (out["rmsHopMs"], out["f0HopMs"]) == (50, 10)
    rms, f0 = out["rms"], out["f0"]
    assert len(rms) == 60  # 3 s / 50 ms; frame i covers [i·50, (i+1)·50) ms
    assert max(rms[:10]) < 0.001 and max(rms[-10:]) < 0.001  # the silent lead and tail
    assert all(abs(v - 0.5 / math.sqrt(2)) < 0.01 for v in rms[10:50])  # a sine's RMS is amp/√2
    assert 300 <= len(f0) <= 301  # frame i is at i·10 ms

    # f0 follows the sweep within 2% (~1/3 semitone) across its middle, and silence is unvoiced (null).
    middle = range(60, 240)  # 0.6–2.4 s, clear of the sweep's edges
    voiced = [i for i in middle if f0[i] is not None]
    assert len(voiced) >= 0.9 * len(middle)
    assert all(abs(f0[i] / freq_at(i / 100) - 1) < 0.02 for i in voiced)
    assert all(v is None for v in f0[:40] + f0[-40:])
    assert json_safe(out)


def json_safe(out):
    """NaN is not JSON: every value must be a finite float or None."""
    return all(v is None or math.isfinite(v) for v in out["rms"] + out["f0"])
