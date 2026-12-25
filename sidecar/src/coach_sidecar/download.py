"""One-time setup: `uv run --frozen --no-sync python -m coach_sidecar.download` fetches the transcription model into the HF cache.

Prints `{"done": bytes, "total": bytes}` JSON lines on stdout as it goes. Stopped part-way, a rerun resumes the partial file.
"""

import json
import threading
import time

from huggingface_hub import snapshot_download

from coach_sidecar.transcribe import MODEL_FILES, MODEL_ID, model_downloaded


class Bytes:
    """Counts the model's bytes and prints them, at most every `every` seconds (and always at the end).

    Hugging Face reports two counts: bytes written to disk (resumed ones too), which can lag behind in big flushes, and bytes
    received from the network, which move steadily but can total less than the files (compression). Done is the larger.
    """

    def __init__(self, total: int, cached: int = 0, every: float = 0.25, out=print):
        self.total, self._cached, self._every, self._out = total, cached, every, out
        self._counts = {"written": 0, "received": 0}
        self._lock = threading.Lock()  # the download runs several files on threads
        self._last = 0.0

    @property
    def done(self) -> int:
        return min(self._cached + max(self._counts.values()), self.total)

    def add(self, kind: str, n: int) -> None:
        with self._lock:
            self._counts[kind] += n
            now = time.monotonic()
            if now - self._last >= self._every:
                self._last = now
                self.report()

    def finish(self) -> None:
        self._cached = self.total
        self.report()

    def report(self) -> None:
        self._out(json.dumps({"done": self.done, "total": self.total}), flush=True)

    def bar_class(self) -> type:
        """A tqdm stand-in for snapshot_download, which names its two byte bars "Reconstructing…" and "Downloading bytes"."""
        counter = self

        class Bar:
            def __init__(self, *_args, desc: str = "", total: int = 0, initial: int = 0, **_kwargs):
                desc = str(desc)
                self.kind = "written" if desc.startswith("Reconstructing") else "received" if desc.startswith("Downloading bytes") else None
                self.n, self.total, self.format_dict = initial, total, {"rate": None}

            def update(self, n: float | None = 1) -> None:
                self.n += n or 0
                if self.kind:
                    counter.add(self.kind, int(n or 0))

            def refresh(self, *_args, **_kwargs) -> None:
                pass

            close = set_postfix_str = set_description = set_description_str = refresh

            def __enter__(self):
                return self

            def __exit__(self, *_exc) -> None:
                pass

        return Bar


def download() -> None:
    if model_downloaded():
        return print(json.dumps({"done": 1, "total": 1}), flush=True)
    quiet = Bytes(0).bar_class()  # the dry run's file-count bar would print to stderr
    files = snapshot_download(MODEL_ID, allow_patterns=MODEL_FILES, dry_run=True, tqdm_class=quiet)
    progress = Bytes(sum(f.file_size or 0 for f in files), sum(f.file_size or 0 for f in files if not f.will_download))
    print(f"Downloading the transcription model ({progress.total / 1e9:.1f} GB)", flush=True)
    progress.report()
    snapshot_download(MODEL_ID, allow_patterns=MODEL_FILES, tqdm_class=progress.bar_class())
    progress.finish()


if __name__ == "__main__":
    download()
