import wave

import pytest

from coach_sidecar.decode import decode


def test_decodes_to_16k_mono_and_reports_the_length(say, tmp_path):
    src = say("Dashboards hide the question you forgot to ask.")
    out = tmp_path / "audio.wav"
    result = decode(str(src), str(out))
    with wave.open(str(out)) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (16_000, 1, 2)
        assert result["durationMs"] == round(w.getnframes() * 1000 / 16_000)
    assert 1_500 < result["durationMs"] < 6_000
    assert not (tmp_path / "audio.tmp.wav").exists()


@pytest.mark.parametrize("video", [False, True])
def test_decodes_the_recorders_webm_with_or_without_a_video_track_to_its_true_length(webm, tmp_path, video):
    out = tmp_path / "audio.wav"
    assert decode(str(webm(3, video=video)), str(out)) == {"durationMs": 3_000}
    with wave.open(str(out)) as w:
        assert w.getnframes() == 48_000


def test_a_recording_without_an_audio_track_fails_with_a_plain_reason(webm, tmp_path):
    src = webm(1, audio=False, video=True)
    with pytest.raises(ValueError, match="no audio"):
        decode(str(src), str(tmp_path / "audio.wav"))
    assert list(tmp_path.iterdir()) == [src]


@pytest.mark.parametrize("content", [b"", None])
def test_an_empty_or_missing_recording_fails_with_a_plain_reason(tmp_path, content):
    src = tmp_path / "recording.webm"
    if content is not None:
        src.write_bytes(content)
    with pytest.raises(ValueError, match="empty"):
        decode(str(src), str(tmp_path / "audio.wav"))
    assert not (tmp_path / "audio.wav").exists()


def test_an_undecodable_file_fails_cleanly_and_leaves_nothing_behind(tmp_path):
    src = tmp_path / "recording.webm"
    src.write_bytes(b"\x1aE\xdf\xa3 not really webm" * 10)
    with pytest.raises(ValueError, match="Could not decode"):
        decode(str(src), str(tmp_path / "audio.wav"))
    assert list(tmp_path.iterdir()) == [src]
