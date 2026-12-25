"""JSON lines over stdio: one request `{id, op, args}` per line in, one `{id, ok, result|error}` per line out."""

import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, IO

log = logging.getLogger(__name__)

Handler = Callable[[dict[str, Any]], Any]


def handle_line(line: str, handlers: dict[str, Handler]) -> dict[str, Any]:
    """Never raises: a bad line or a failing op becomes an error response, so one bad request can't kill the sidecar."""
    req_id = None
    try:
        req = json.loads(line)
        req_id = req.get("id")
        handler = handlers.get(req.get("op"))
        if handler is None:
            raise ValueError(f"Unknown op: {req.get('op')!r}")
        return {"id": req_id, "ok": True, "result": handler(req.get("args") or {})}
    except Exception as exc:  # noqa: BLE001 - every failure goes back to main as text
        log.exception("request %s failed", req_id)
        return {"id": req_id, "ok": False, "error": str(exc) or type(exc).__name__}


def serve(stdin: IO[str], stdout: IO[str], handlers: dict[str, Handler], workers: int = 4) -> None:
    """Runs until stdin closes (main exited or closed the pipe), so the sidecar dies with the app.
    Requests run concurrently (signal alongside transcribe); main matches the replies by id. Returns once all are answered."""
    lock = threading.Lock()

    def answer(line: str) -> None:
        reply = json.dumps(handle_line(line, handlers)) + "\n"
        with lock:
            stdout.write(reply)
            stdout.flush()

    with ThreadPoolExecutor(max_workers=workers) as pool:
        for line in stdin:
            if line.strip():
                pool.submit(answer, line)
