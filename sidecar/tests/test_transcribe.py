import re
import time
from types import SimpleNamespace

import pytest

from coach_sidecar.decode import decode
from coach_sidecar.transcribe import Transcriber, cuda_runs_on, model_downloaded, pick_device, to_words


def test_words_get_stable_ids_and_whole_ms_and_blank_tokens_are_dropped():
    raw = [SimpleNamespace(word=" So", start=0.1004, end=0.32), SimpleNamespace(word=" ", start=0.4, end=0.4), SimpleNamespace(word="[um]", start=0.5, end=0.9996)]
    assert to_words(raw) == [{"id": 0, "text": "So", "startMs": 100, "endMs": 320}, {"id": 1, "text": "[um]", "startMs": 500, "endMs": 1000}]


def test_a_part_downloaded_model_does_not_count_as_downloaded(tmp_path, monkeypatch):
    """A cancelled download leaves the small files and no weights; the sidecar must not report the model as there."""
    from huggingface_hub import constants

    from coach_sidecar.transcribe import MODEL_ID

    monkeypatch.setattr(constants, "HF_HUB_CACHE", str(tmp_path))
    repo = tmp_path / f"models--{MODEL_ID.replace('/', '--')}"
    (repo / "refs").mkdir(parents=True)
    (repo / "refs" / "main").write_text("0" * 40)
    snapshot = repo / "snapshots" / ("0" * 40)
    snapshot.mkdir(parents=True)
    (snapshot / "config.json").write_text("{}")
    assert not model_downloaded()
    (snapshot / "model.safetensors").write_bytes(b"weights")
    assert model_downloaded()


def test_device_prefers_nvidia_then_apple_gpu_then_processor_in_float32():
    assert pick_device(cuda=True, mps=True) == ("cuda", "float16")
    assert pick_device(cuda=False, mps=True) == ("mps", "float16")
    assert pick_device(cuda=False, mps=False) == ("cpu", "float32")


BUILT = ["sm_70", "sm_75", "sm_80", "sm_86", "sm_90", "sm_100", "sm_120"]  # shaped like a CUDA 12.8 build's arch list


def test_cuda_only_on_a_gpu_the_torch_build_has_kernels_for():
    assert cuda_runs_on((8, 9), BUILT)  # RTX 40xx runs the sm_86 kernels
    assert cuda_runs_on((12, 0), BUILT)  # RTX 50xx
    assert not cuda_runs_on((6, 1), BUILT)  # GTX 10xx: is_available() says yes, every kernel would fail
    assert not cuda_runs_on((9, 0), ["sm_80", "sm_86"])  # a newer major needs PTX
    assert cuda_runs_on((9, 0), ["sm_80", "compute_80"])
    assert not cuda_runs_on((7, 5), [])


class FakeModel:
    def transcribe(self, _path, **_kw):
        return SimpleNamespace(words=[SimpleNamespace(word="hi", start=0.0, end=0.2)])


def test_loads_once_unloads_after_the_idle_time_and_loads_again_when_needed():
    loads = []
    t = Transcriber(loader=lambda: loads.append(1) or FakeModel(), idle_secs=0.2)
    t.transcribe("a.wav")
    t.transcribe("a.wav")
    assert len(loads) == 1 and t.loaded
    time.sleep(0.4)
    assert not t.loaded
    t.transcribe("a.wav")
    assert len(loads) == 2


def test_each_request_restarts_the_idle_clock():
    t = Transcriber(loader=FakeModel, idle_secs=0.3)
    t.transcribe("a.wav")
    time.sleep(0.2)
    t.transcribe("a.wav")
    time.sleep(0.2)
    assert t.loaded  # 0.4 s since the first request, but only 0.2 s idle


@pytest.mark.skipif(not model_downloaded(), reason="model not downloaded (python -m coach_sidecar.download)")
def test_real_model_keeps_the_um_with_monotonic_word_times(say, tmp_path):
    wav = tmp_path / "audio.wav"
    decode(str(say("So, um, I think dashboards hide the question you forgot to ask.")), str(wav))
    words = Transcriber().transcribe(str(wav))["words"]
    print([w["text"] for w in words])
    starts = [w["startMs"] for w in words]
    assert words and starts == sorted(starts)
    assert all(w["startMs"] <= w["endMs"] for w in words)
    assert any(re.fullmatch(r"\W*u+[mh]+\W*", w["text"].lower()) for w in words), "TTS 'um' was not kept as a filler"
