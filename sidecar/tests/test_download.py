import json

from coach_sidecar.download import Bytes


def test_reports_the_larger_of_bytes_written_and_received_plus_what_was_cached_never_past_the_total():
    lines = []
    progress = Bytes(total=1_000, cached=100, every=0, out=lambda line, flush: lines.append(json.loads(line)))
    bar = progress.bar_class()
    written = bar(desc="Reconstructing (incomplete total...)", total=0, initial=0)
    received = bar(desc="Downloading bytes", total=0, initial=0)
    files = bar(desc="Fetching 11 files", total=11)  # a file count, not bytes
    received.update(300)  # the network runs ahead of the disk...
    written.update(100)
    files.update(1)
    written.update(500)  # ...until a flush catches up
    received.update(5_000)
    assert [line["done"] for line in lines] == [400, 400, 700, 1_000]
    assert {line["total"] for line in lines} == {1_000}
