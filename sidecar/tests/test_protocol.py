import io
import json
import threading

from coach_sidecar.protocol import handle_line, serve


def test_answers_each_line_with_its_id_and_survives_bad_requests():
    def boom(_args):
        raise ValueError("The recording is empty.")

    handlers = {"health": lambda _a: {"up": True}, "decode": boom}
    lines = [
        json.dumps({"id": 1, "op": "health", "args": {}}),
        "not json",
        json.dumps({"id": 2, "op": "nope"}),
        json.dumps({"id": 3, "op": "decode", "args": {}}),
        "",
        json.dumps({"id": 4, "op": "health"}),
    ]
    out = io.StringIO()
    serve(io.StringIO("\n".join(lines) + "\n"), out, handlers)  # returns at EOF, as when main closes stdin
    # Requests are served concurrently, so replies can come back in any order: main matches them by id.
    replies = sorted((json.loads(line) for line in out.getvalue().splitlines()), key=lambda r: (r["id"] is not None, r["id"] or 0))
    assert replies == [
        {"id": None, "ok": False, "error": replies[0]["error"]},
        {"id": 1, "ok": True, "result": {"up": True}},
        {"id": 2, "ok": False, "error": "Unknown op: 'nope'"},
        {"id": 3, "ok": False, "error": "The recording is empty."},
        {"id": 4, "ok": True, "result": {"up": True}},
    ]


def test_an_error_without_a_message_still_says_what_it_was():
    def boom(_args):
        raise KeyError()

    assert handle_line(json.dumps({"id": 9, "op": "x"}), {"x": boom}) == {"id": 9, "ok": False, "error": "KeyError"}


def test_a_slow_request_does_not_hold_up_the_next_one():
    """transcribe and signal arrive together; signal must not wait for the whole transcription."""
    other_ran = threading.Event()
    handlers = {
        "transcribe": lambda _a: {"otherRanMeanwhile": other_ran.wait(timeout=5)},
        "signal": lambda _a: other_ran.set() or {},
    }
    lines = [json.dumps({"id": 1, "op": "transcribe"}), json.dumps({"id": 2, "op": "signal"})]
    out = io.StringIO()
    serve(io.StringIO("\n".join(lines) + "\n"), out, handlers)
    replies = {r["id"]: r for r in map(json.loads, out.getvalue().splitlines())}
    assert replies[1]["result"] == {"otherRanMeanwhile": True}
    assert replies[2]["ok"]
