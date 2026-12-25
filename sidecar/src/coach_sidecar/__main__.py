"""`uv run --frozen python -m coach_sidecar`: serve JSON lines on stdio until stdin closes."""

import os

# Offline at runtime: the model is downloaded once by `python -m coach_sidecar.download`. Set before any HF import.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"

import logging  # noqa: E402
import sys  # noqa: E402

from coach_sidecar.decode import decode  # noqa: E402
from coach_sidecar.protocol import serve  # noqa: E402
from coach_sidecar.signal import signal  # noqa: E402
from coach_sidecar.transcribe import Transcriber, engine_info, model_downloaded  # noqa: E402


def main() -> None:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    # Only protocol lines may reach main's stdout: keep a private copy of fd 1 and point fd 1 (C libs, stray prints) at stderr.
    protocol_out = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    transcriber = Transcriber()
    handlers = {
        "health": lambda _args: {**engine_info(), "modelDownloaded": model_downloaded(), "modelLoaded": transcriber.loaded},
        "decode": lambda args: decode(args["input"], args["output"]),
        "transcribe": lambda args: transcriber.transcribe(args["input"]),
        "signal": lambda args: signal(args["input"], args["rmsHopMs"], args["f0HopMs"], args["fminHz"], args["fmaxHz"]),
    }
    serve(sys.stdin, protocol_out, handlers)


main()
