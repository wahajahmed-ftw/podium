"""CrisperWhisper 2 word-level transcription, fillers kept as `[um]` / `[uh]` tokens."""

import functools
import gc
import logging
import re
import threading
import time
from importlib.metadata import version
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger(__name__)

# Sidecar config. ct2 has no macOS arm64 wheel (ctranslate2-crisperwhisper ships Linux x86_64 only), so: transformers.
MODEL_SIZE = "medium"
BACKEND = "transformers"
MODEL_ID = f"nyralabs/CrisperWhisper2.0_{MODEL_SIZE}"
# The weights plus the tokenizer and config files: everything in the repo but its README, licence and .gitattributes.
MODEL_FILES = ["model.safetensors", "*.json", "*.txt"]
IDLE_UNLOAD_SECS = 10 * 60


def pick_device(cuda: bool, mps: bool) -> tuple[str, str]:
    """(device, compute type): an NVIDIA GPU, else the Apple GPU, else the processor, which has no fast float16."""
    if cuda:
        return "cuda", "float16"
    if mps:
        return "mps", "float16"
    return "cpu", "float32"


def cuda_runs_on(capability: tuple[int, int], arch_list: list[str]) -> bool:
    """Whether this torch build has kernels for the GPU: an sm_XY of the same major and no newer minor, or PTX (compute_XY)
    no newer than it. is_available() alone says yes for a GTX 10xx that CUDA 12.8 builds no longer support."""
    for arch in arch_list:
        kind, digits = arch.split("_")[0], re.sub(r"\D", "", arch)
        if not digits:
            continue
        built = divmod(int(digits), 10)  # sm_86 -> (8, 6), sm_120 -> (12, 0)
        if (kind == "sm" and built[0] == capability[0] and built[1] <= capability[1]) or (kind == "compute" and built <= capability):
            return True
    return False


@functools.cache
def device() -> tuple[str, str]:
    import torch

    cuda = torch.cuda.is_available() and cuda_runs_on(torch.cuda.get_device_capability(), torch.cuda.get_arch_list())
    return pick_device(cuda, torch.backends.mps.is_available())


def engine_info() -> dict:
    # No device here: finding it imports torch, and health must stay quick in an idle sidecar. load_model logs it.
    return {"engine": f"crisperwhisper-{version('crisperwhisper')}", "model": MODEL_ID, "backend": BACKEND}


def model_downloaded() -> bool:
    from huggingface_hub import snapshot_download

    try:
        # Raises when a file the download listed is missing; the weights are checked by name too, in case that listing isn't cached.
        folder = snapshot_download(MODEL_ID, allow_patterns=MODEL_FILES, local_files_only=True)
        return (Path(folder) / "model.safetensors").is_file()
    except Exception:  # noqa: BLE001 - any miss means "not downloaded"
        return False


def load_model() -> Any:
    if not model_downloaded():
        raise RuntimeError("Transcription model not downloaded. Open Setup check and press Set up transcriber.")
    from crisperwhisper import CrisperWhisperModel

    name, compute_type = device()
    log.info("loading the model on %s (%s)", name, compute_type)
    return CrisperWhisperModel(MODEL_SIZE, backend=BACKEND, device=name, compute_type=compute_type)


def to_words(raw_words: list[Any]) -> list[dict]:
    """CrisperWhisper words (seconds) → `{id, text, startMs, endMs}`, ids a stable index."""
    words = [w for w in raw_words if w.word.strip()]
    return [
        {"id": i, "text": w.word.strip(), "startMs": round(w.start * 1000), "endMs": round(w.end * 1000)} for i, w in enumerate(words)
    ]


def _free_gpu_cache() -> None:
    """The GPU keeps freed buffers cached; hand them back so an idle sidecar holds only the weights."""
    try:
        import torch

        name = device()[0]
        if name == "cuda":
            torch.cuda.empty_cache()
        elif name == "mps":
            torch.mps.empty_cache()
    except Exception:  # noqa: BLE001 - nothing to free without torch or a GPU
        pass


class Transcriber:
    """Loads the model on first use and drops it after `idle_secs` without a request, so an idle app gives the memory back."""

    def __init__(self, loader: Callable[[], Any] = load_model, idle_secs: float = IDLE_UNLOAD_SECS):
        self._loader = loader
        self._idle_secs = idle_secs
        self._model: Any = None
        self._lock = threading.Lock()
        self._timer: threading.Timer | None = None

    @property
    def loaded(self) -> bool:
        return self._model is not None

    def transcribe(self, wav_path: str) -> dict:
        with self._lock:
            if self._timer:
                self._timer.cancel()
            if self._model is None:
                started = time.monotonic()
                self._model = self._loader()
                log.info("model loaded in %.1f s", time.monotonic() - started)
            try:
                result = self._model.transcribe(wav_path, language="en", word_timestamps=True)
            finally:
                _free_gpu_cache()
                self._timer = threading.Timer(self._idle_secs, self._unload)
                self._timer.daemon = True
                self._timer.start()
        return {"words": to_words(result.words or [])}

    def _unload(self) -> None:
        with self._lock:
            self._model = None
            gc.collect()
            _free_gpu_cache()
            log.info("model unloaded after %d idle s", self._idle_secs)
