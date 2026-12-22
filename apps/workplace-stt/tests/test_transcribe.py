"""변환기 테스트 — 가짜 변환기와 whispermlx 결과 정리 함수."""
import sys
import types
from pathlib import Path

import pytest

from app.config import load_settings
from app.transcribe import (
    FakeTranscriber,
    NotAudioError,
    WhisperMlxTranscriber,
    make_transcriber,
    segments_to_utterances,
)


def _settings(engine: str):
    return load_settings({"STT_API_KEY": "k", "STT_ENGINE": engine})


def test_fake_returns_two_speakers(tmp_path: Path):
    audio = tmp_path / "audio"
    audio.write_bytes(b"x")
    result = FakeTranscriber().transcribe(audio, "ko", None)
    assert result.diarized is True
    assert [u["speaker"] for u in result.utterances] == [1, 2]


def test_fake_empty_file_not_audio(tmp_path: Path):
    audio = tmp_path / "audio"
    audio.write_bytes(b"")
    with pytest.raises(NotAudioError):
        FakeTranscriber().transcribe(audio, "ko", None)


def test_segments_ms_sorted_and_blank_dropped():
    segments = [
        {"start": 2.0, "end": 3.5, "text": " 둘 ", "speaker": "SPEAKER_01"},
        {"start": 0.0, "end": 1.2, "text": "하나", "speaker": "SPEAKER_00"},
        {"start": 4, "end": 5, "text": "  "},
    ]
    assert segments_to_utterances(segments, True) == [
        {"startMs": 0, "endMs": 1200, "speaker": 1, "text": "하나"},
        {"startMs": 2000, "endMs": 3500, "speaker": 2, "text": "둘"},
    ]


def test_not_diarized_speaker_none():
    segments = [{"start": 0.0, "end": 1.0, "text": "안녕", "speaker": "SPEAKER_00"}]
    out = segments_to_utterances(segments, False)
    assert out[0]["speaker"] is None


def test_make_transcriber_fake():
    t = make_transcriber(_settings("fake"))
    assert isinstance(t, FakeTranscriber)
    assert t.name == "fake"


def test_whispermlx_import_is_lazy():
    sys.modules.pop("whispermlx", None)
    t = make_transcriber(_settings("whispermlx"))
    assert "whispermlx" not in sys.modules
    assert isinstance(t, WhisperMlxTranscriber)
    assert t.name == "whispermlx"


class _Stub:
    """가짜 whispermlx 패키지 — 호출 순서와 인자를 calls 에 남긴다."""

    def __init__(self, monkeypatch, audio_error: Exception | None = None, align_error: Exception | None = None):
        self.calls: list[tuple] = []
        calls = self.calls
        pkg = types.ModuleType("whispermlx")
        audio = types.ModuleType("whispermlx.audio")
        diarize = types.ModuleType("whispermlx.diarize")

        def load_audio(path):
            calls.append(("load_audio", path))
            if audio_error:
                raise audio_error
            return "WAVE"

        class Model:
            def transcribe(self, wave, language=None):
                calls.append(("transcribe", wave, language))
                return {"segments": [{"start": 0.0, "end": 1.0, "text": "안녕"}]}

        def load_model(name, device):
            calls.append(("load_model", name, device))
            return Model()

        def load_align_model(language_code, device):
            calls.append(("load_align_model", language_code, device))
            if align_error:
                raise align_error
            return "ALIGN", {"meta": 1}

        def align(segments, align_model, metadata, wave, device):
            calls.append(("align", align_model, wave, device))
            return {"segments": [{"start": 0.0, "end": 1.0, "text": "안녕", "speaker": None}]}

        class DiarizationPipeline:
            def __init__(self, token, device):
                calls.append(("DiarizationPipeline", token, device))

            def __call__(self, wave, **kwargs):
                calls.append(("diarize", wave, kwargs))
                return "DIA"

        def assign_word_speakers(diarize_segments, result):
            calls.append(("assign_word_speakers", diarize_segments))
            return {"segments": [{"start": 0.0, "end": 1.0, "text": "안녕", "speaker": "SPEAKER_01"}]}

        pkg.load_model = load_model
        pkg.load_align_model = load_align_model
        pkg.align = align
        pkg.assign_word_speakers = assign_word_speakers
        audio.load_audio = load_audio
        diarize.DiarizationPipeline = DiarizationPipeline  # 최상위에는 일부러 두지 않는다(4.0.0 과 같게)
        pkg.audio = audio
        pkg.diarize = diarize
        monkeypatch.setitem(sys.modules, "whispermlx", pkg)
        monkeypatch.setitem(sys.modules, "whispermlx.audio", audio)
        monkeypatch.setitem(sys.modules, "whispermlx.diarize", diarize)

    def names(self) -> list[str]:
        return [c[0] for c in self.calls]


def test_whispermlx_end_to_end_with_diarization(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch)
    t = WhisperMlxTranscriber("m", "hf-token")
    result = t.transcribe(tmp_path / "a", "ko", 3)
    assert stub.names() == [
        "load_audio", "load_model", "transcribe", "load_align_model",
        "align", "DiarizationPipeline", "diarize", "assign_word_speakers",
    ]
    by_name = {c[0]: c for c in stub.calls}
    assert by_name["transcribe"][1:] == ("WAVE", "ko")
    assert by_name["load_align_model"][1] == "ko"
    assert by_name["DiarizationPipeline"][1:] == ("hf-token", "cpu")
    assert by_name["diarize"][2] == {"num_speakers": 3}
    assert result.diarized is True
    assert result.utterances == [{"startMs": 0, "endMs": 1000, "speaker": 2, "text": "안녕"}]


def test_whispermlx_without_token_not_diarized(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch)
    result = WhisperMlxTranscriber("m", None).transcribe(tmp_path / "a", "ko", None)
    assert "DiarizationPipeline" not in stub.names()
    assert result.diarized is False
    assert result.utterances[0]["speaker"] is None


def test_whispermlx_no_num_speakers_when_unspecified(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch)
    WhisperMlxTranscriber("m", "t").transcribe(tmp_path / "a", "ko", None)
    assert [c for c in stub.calls if c[0] == "diarize"][0][2] == {}


def test_whispermlx_caches_models(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch)
    t = WhisperMlxTranscriber("m", "t")
    t.transcribe(tmp_path / "a", "ko", None)
    t.transcribe(tmp_path / "a", "ko", None)
    t.transcribe(tmp_path / "a", "en", None)
    assert stub.names().count("load_model") == 1
    assert stub.names().count("DiarizationPipeline") == 1
    assert [c[1] for c in stub.calls if c[0] == "load_align_model"] == ["ko", "en"]


def test_whispermlx_decode_failure_is_not_audio_and_skips_model(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch, audio_error=RuntimeError("bad"))
    with pytest.raises(NotAudioError):
        WhisperMlxTranscriber("m", None).transcribe(tmp_path / "a", "ko", None)
    assert "load_model" not in stub.names()


def test_whispermlx_missing_ffmpeg_propagates(monkeypatch, tmp_path: Path):
    _Stub(monkeypatch, audio_error=FileNotFoundError("ffmpeg"))
    with pytest.raises(FileNotFoundError):
        WhisperMlxTranscriber("m", None).transcribe(tmp_path / "a", "ko", None)


def test_whispermlx_no_align_model_skips_alignment(monkeypatch, tmp_path: Path):
    """기본 정렬 모델이 없는 언어는 정렬을 건너뛰고 구간 시각으로 결과를 낸다 — 변환 결과를 버리지 않는다."""
    stub = _Stub(monkeypatch, align_error=ValueError("No default align-model for language: sw"))
    t = WhisperMlxTranscriber("m", None)
    result = t.transcribe(tmp_path / "a", "sw", None)
    t.transcribe(tmp_path / "a", "sw", None)
    assert "align" not in stub.names()
    assert stub.names().count("load_align_model") == 1  # 없다는 것도 기억한다
    assert result.utterances == [{"startMs": 0, "endMs": 1000, "speaker": None, "text": "안녕"}]


def test_whispermlx_other_align_value_error_propagates(monkeypatch, tmp_path: Path):
    """정렬 모델 없음이 아닌 ValueError 는 그대로 올라가 재시도 가능한 엔진 오류가 된다."""
    _Stub(monkeypatch, align_error=ValueError("bad metadata"))
    with pytest.raises(ValueError):
        WhisperMlxTranscriber("m", None).transcribe(tmp_path / "a", "ko", None)


def test_whispermlx_warm_up_loads_model_once(monkeypatch):
    """기동 때 모델을 올려 두고, 첫 변환에서 다시 올리지 않는다."""
    stub = _Stub(monkeypatch)
    t = WhisperMlxTranscriber("m", None)
    t.warm_up()
    t.warm_up()
    assert stub.names() == ["load_model"]


def test_whispermlx_warm_up_fails_without_package(monkeypatch):
    """whispermlx 가 없으면(mac extra 미설치) 기동 때 ImportError 로 드러난다."""
    monkeypatch.setitem(sys.modules, "whispermlx", None)
    with pytest.raises(ImportError):
        WhisperMlxTranscriber("m", None).warm_up()


def test_fake_warm_up_is_noop():
    FakeTranscriber().warm_up()
