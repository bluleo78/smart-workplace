"""faster-whisper(CPU) 변환기 테스트 — 무거운 패키지는 가짜 모듈로 바꿔 끼워 호출 인자와 예외 분류를 본다."""
import builtins
import logging
import os
import sys
import types
from pathlib import Path

import pytest

from app.config import load_settings
from app.transcribe import NotAudioError, make_transcriber
from app.transcribe_cpu import FasterWhisperTranscriber, assign_speakers

_THREAD_VARS = ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS")
_ENV_VARS = (*_THREAD_VARS, "PYANNOTE_METRICS_ENABLED", "HF_HUB_DISABLE_TELEMETRY")


class _Wave:
    """디코딩 결과 흉내 — 길이와 `wave[None, :]` 만 쓴다."""

    def __init__(self, length: int):
        self.length = length

    def __len__(self) -> int:
        return self.length

    def __getitem__(self, key):
        return ("batched", self)


class _Stub:
    """가짜 faster_whisper·av·pyannote·torch — 호출 순서와 인자를 calls 에 남긴다."""

    def __init__(
        self,
        monkeypatch,
        audio_error: str | Exception | None = None,
        length: int = 32000,
        segments: list[tuple] = ((0.0, 2.0, " 안녕하세요 "), (2.0, 4.0, "네")),
        turns: list[tuple] = ((0.0, 2.0, "SPEAKER_00"), (2.0, 4.0, "SPEAKER_01")),
        pipeline_missing: bool = False,
        diarize_error: Exception | None = None,
    ):
        self.calls: list[tuple] = []
        self.env_at_import: dict[str, dict] = {}
        calls = self.calls
        self.wave = _Wave(length)

        # 코드가 os.environ 에 직접 쓰므로, 시험 뒤 되돌아가게 monkeypatch 에 먼저 기록해 둔다.
        for name in _ENV_VARS:
            monkeypatch.setenv(name, "x")
            monkeypatch.delenv(name)

        av = types.ModuleType("av")

        class InvalidDataError(Exception):
            pass

        class AvEOFError(EOFError):
            pass

        av.error = types.SimpleNamespace(InvalidDataError=InvalidDataError, EOFError=AvEOFError)

        fw = types.ModuleType("faster_whisper")
        fw_audio = types.ModuleType("faster_whisper.audio")

        def decode_audio(path):
            calls.append(("decode_audio", path))
            if audio_error == "invalid":
                raise InvalidDataError("bad")
            if audio_error == "eof":
                raise AvEOFError("end of file")
            if audio_error:
                raise audio_error
            return self.wave

        class WhisperModel:
            def __init__(self, name, **kwargs):
                calls.append(("WhisperModel", name, kwargs))

        class BatchedInferencePipeline:
            def __init__(self, model):
                self.model = model

            def transcribe(self, wave, **kwargs):
                calls.append(("transcribe", wave, kwargs))
                return (types.SimpleNamespace(start=a, end=b, text=t) for a, b, t in segments), "INFO"

        fw.WhisperModel = WhisperModel
        fw.BatchedInferencePipeline = BatchedInferencePipeline
        fw_audio.decode_audio = decode_audio
        fw.audio = fw_audio

        torch = types.ModuleType("torch")
        torch.from_numpy = lambda array: ("tensor", array)
        torch.set_num_threads = lambda n: calls.append(("set_num_threads", n))

        pyannote = types.ModuleType("pyannote")
        pyannote_audio = types.ModuleType("pyannote.audio")

        class Annotation:
            def itertracks(self, yield_label=False):
                for a, b, label in turns:
                    yield types.SimpleNamespace(start=a, end=b), "track", label

        class Pipeline:
            @classmethod
            def from_pretrained(cls, checkpoint, token=None):
                calls.append(("from_pretrained", checkpoint, token))
                return None if pipeline_missing else cls()

            def __call__(self, file, **kwargs):
                calls.append(("diarize", file, kwargs))
                if diarize_error:
                    raise diarize_error
                return types.SimpleNamespace(speaker_diarization=Annotation())

        pyannote_audio.Pipeline = Pipeline
        pyannote.audio = pyannote_audio

        for module in (av, fw, fw_audio, torch, pyannote, pyannote_audio):
            monkeypatch.setitem(sys.modules, module.__name__, module)

        real_import = builtins.__import__

        def spy(name, *args, **kwargs):
            # 무거운 모듈을 처음 가져오는 순간의 환경 변수를 남긴다.
            if name.split(".")[0] in ("av", "faster_whisper", "torch", "pyannote"):
                self.env_at_import.setdefault(name.split(".")[0], {k: os.environ.get(k) for k in _ENV_VARS})
            return real_import(name, *args, **kwargs)

        monkeypatch.setattr(builtins, "__import__", spy)

    def names(self) -> list[str]:
        return [c[0] for c in self.calls]

    def first(self, name: str) -> tuple:
        return next(c for c in self.calls if c[0] == name)


def test_make_transcriber_is_lazy(monkeypatch):
    monkeypatch.delitem(sys.modules, "faster_whisper", raising=False)
    t = make_transcriber(load_settings({"STT_API_KEY": "k", "STT_ENGINE": "faster-whisper"}))
    assert isinstance(t, FasterWhisperTranscriber)
    assert t.name == "faster-whisper"
    assert "faster_whisper" not in sys.modules


def test_model_and_batch_arguments(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch)
    FasterWhisperTranscriber("m", None, 3).transcribe(tmp_path / "a", "ko", None)
    assert stub.first("WhisperModel")[1:] == ("m", {"device": "cpu", "compute_type": "int8", "cpu_threads": 3})
    assert stub.first("decode_audio")[1] == str(tmp_path / "a")
    assert stub.first("transcribe")[1] is stub.wave
    assert stub.first("transcribe")[2] == {
        "language": "ko",
        "beam_size": 5,
        "batch_size": 4,
        "without_timestamps": False,
    }


def test_without_token_not_diarized_and_skips_pyannote(monkeypatch, tmp_path: Path):
    _Stub(monkeypatch)
    for name in ("pyannote", "pyannote.audio", "torch"):
        monkeypatch.setitem(sys.modules, name, None)  # 가져오려 하면 ImportError 가 난다
    result = FasterWhisperTranscriber("m", None, 3).transcribe(tmp_path / "a", "ko", 2)
    assert result.diarized is False
    assert result.utterances == [
        {"startMs": 0, "endMs": 2000, "speaker": None, "text": "안녕하세요"},
        {"startMs": 2000, "endMs": 4000, "speaker": None, "text": "네"},
    ]


def test_with_token_diarizes_and_loads_pipeline_once(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch)
    t = FasterWhisperTranscriber("m", "t", 3)
    result = t.transcribe(tmp_path / "a", "ko", 2)
    t.transcribe(tmp_path / "a", "ko", None)
    assert result.diarized is True
    assert [u["speaker"] for u in result.utterances] == [1, 2]
    assert [c[1:] for c in stub.calls if c[0] == "from_pretrained"] == [
        ("pyannote/speaker-diarization-community-1", "t")
    ]
    diarize = [c for c in stub.calls if c[0] == "diarize"]
    assert diarize[0][1] == {"waveform": ("tensor", ("batched", stub.wave)), "sample_rate": 16000}
    assert [c[2] for c in diarize] == [{"num_speakers": 2}, {}]
    assert stub.first("set_num_threads")[1] == 3
    assert stub.names().count("WhisperModel") == 1


def test_pipeline_unavailable_is_engine_error(monkeypatch, tmp_path: Path):
    """약관 미동의 등으로 from_pretrained 가 None 을 주면 조용히 화자 없이 끝내지 않는다."""
    _Stub(monkeypatch, pipeline_missing=True)
    with pytest.raises(RuntimeError):
        FasterWhisperTranscriber("m", "t", 3).transcribe(tmp_path / "a", "ko", None)


def test_assign_speakers_longest_total_overlap():
    segments = [{"start": 0.0, "end": 10.0, "text": "가"}, {"start": 20.0, "end": 21.0, "text": "나"}]
    turns = [(0.0, 3.0, "SPEAKER_00"), (3.0, 7.0, "SPEAKER_01"), (7.0, 10.0, "SPEAKER_00"), (10.0, 20.0, "SPEAKER_02")]
    out = assign_speakers(segments, turns)
    assert out[0]["speaker"] == "SPEAKER_00"  # 3+3초 > 4초
    assert "speaker" not in out[1]  # 겹침 없음(경계만 닿는 것은 겹침이 아니다)
    assert "speaker" not in segments[0]  # 입력은 바꾸지 않는다


@pytest.mark.parametrize(
    "error",
    ["invalid", "eof", IndexError("tuple index out of range")],
    ids=["broken", "truncated", "no-audio-track"],
)
def test_decode_failure_is_not_audio_and_skips_model(monkeypatch, tmp_path: Path, error):
    stub = _Stub(monkeypatch, audio_error=error)
    with pytest.raises(NotAudioError):
        FasterWhisperTranscriber("m", None, 3).transcribe(tmp_path / "a", "ko", None)
    assert "WhisperModel" not in stub.names()


def test_zero_length_is_not_audio(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch, length=0)
    with pytest.raises(NotAudioError):
        FasterWhisperTranscriber("m", None, 3).transcribe(tmp_path / "a", "ko", None)
    assert "WhisperModel" not in stub.names()


@pytest.mark.parametrize("error", [FileNotFoundError("a"), MemoryError()], ids=["missing", "memory"])
def test_environment_errors_propagate(monkeypatch, tmp_path: Path, error):
    _Stub(monkeypatch, audio_error=error)
    with pytest.raises(type(error)):
        FasterWhisperTranscriber("m", None, 3).transcribe(tmp_path / "a", "ko", None)


def test_silence_gives_empty_utterances(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch, segments=[])
    result = FasterWhisperTranscriber("m", "t", 3).transcribe(tmp_path / "a", "ko", None)
    assert result.utterances == []
    assert result.diarized is True
    assert "diarize" not in stub.names()  # 나눌 문장이 없으면 화자 구분도 돌리지 않는다


def test_warm_up_loads_model_once(monkeypatch):
    """토큰이 있으면 화자 구분 파이프라인까지 기동 때 한 번만 올린다."""
    stub = _Stub(monkeypatch)
    t = FasterWhisperTranscriber("m", "t", 3)
    t.warm_up()
    t.warm_up()
    assert stub.names() == ["set_num_threads", "from_pretrained", "WhisperModel"]


def test_transcribe_after_warm_up_does_not_reload_pipeline(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch)
    t = FasterWhisperTranscriber("m", "t", 3)
    t.warm_up()
    t.transcribe(tmp_path / "a", "ko", None)
    assert stub.names().count("from_pretrained") == 1
    assert stub.names().count("diarize") == 1


def test_warm_up_fails_when_pipeline_unavailable(monkeypatch):
    """토큰이 틀렸거나 약관 미동의면 긴 변환 뒤가 아니라 기동 때 실패한다."""
    _Stub(monkeypatch, pipeline_missing=True)
    with pytest.raises(RuntimeError):
        FasterWhisperTranscriber("m", "t", 3).warm_up()


def test_pipeline_loaded_before_transcription_without_warm_up(monkeypatch, tmp_path: Path):
    """warm_up 없이 불러도(compare.py) 파이프라인 적재 실패가 변환 전에 드러난다."""
    stub = _Stub(monkeypatch)
    FasterWhisperTranscriber("m", "t", 3).transcribe(tmp_path / "a", "ko", None)
    assert stub.names().index("from_pretrained") < stub.names().index("transcribe")


# 한도 1분의 표본 수(16kHz)
_ONE_MINUTE = 60 * 16000


@pytest.mark.parametrize("length", [_ONE_MINUTE - 1, _ONE_MINUTE], ids=["under", "equal"])
def test_diarizes_up_to_limit(monkeypatch, tmp_path: Path, length):
    stub = _Stub(monkeypatch, length=length)
    result = FasterWhisperTranscriber("m", "t", 3, diarize_max_minutes=1).transcribe(tmp_path / "a", "ko", None)
    assert result.diarized is True
    assert [u["speaker"] for u in result.utterances] == [1, 2]
    assert "diarize" in stub.names()


def test_over_limit_skips_diarization_and_warns(monkeypatch, tmp_path: Path, caplog):
    """한도를 넘는 녹음은 pyannote 를 부르지 않고 글만 돌려준다. 로그에는 길이와 한도만 남는다."""
    stub = _Stub(monkeypatch, length=_ONE_MINUTE * 3 // 2)
    for name in ("pyannote", "pyannote.audio", "torch"):
        monkeypatch.setitem(sys.modules, name, None)  # 가져오려 하면 ImportError 가 난다
    with caplog.at_level(logging.WARNING):
        result = FasterWhisperTranscriber("m", "t", 3, diarize_max_minutes=1).transcribe(
            tmp_path / "secret-meeting", "ko", None
        )
    assert result.diarized is False
    assert [u["speaker"] for u in result.utterances] == [None, None]
    assert "from_pretrained" not in stub.names()
    assert [(r.levelno, r.getMessage()) for r in caplog.records] == [
        (logging.WARNING, "화자 구분을 건너뛴다 길이=1.5분 한도=1분")
    ]


def test_one_sample_over_limit_after_warm_up_does_not_diarize(monkeypatch, tmp_path: Path):
    stub = _Stub(monkeypatch, length=_ONE_MINUTE + 1)
    t = FasterWhisperTranscriber("m", "t", 3, diarize_max_minutes=1)
    t.warm_up()
    assert t.transcribe(tmp_path / "a", "ko", None).diarized is False
    assert "diarize" not in stub.names()


def test_over_limit_without_token_does_not_warn(monkeypatch, tmp_path: Path, caplog):
    _Stub(monkeypatch, length=_ONE_MINUTE + 1)
    with caplog.at_level(logging.WARNING):
        FasterWhisperTranscriber("m", None, 3, diarize_max_minutes=1).transcribe(tmp_path / "a", "ko", None)
    assert caplog.records == []


def test_make_transcriber_passes_diarize_limit():
    env = {"STT_API_KEY": "k", "STT_ENGINE": "faster-whisper", "STT_DIARIZE_MAX_MINUTES": "7"}
    assert make_transcriber(load_settings(env))._diarize_max_minutes == 7


def test_warm_up_fails_without_package(monkeypatch):
    _Stub(monkeypatch)
    monkeypatch.setitem(sys.modules, "faster_whisper", None)
    with pytest.raises(ImportError):
        FasterWhisperTranscriber("m", None, 3).warm_up()


def test_warm_up_with_token_fails_without_diarization_package(monkeypatch):
    """토큰이 있는데 pyannote 를 못 가져오면 첫 작업이 아니라 기동 때 드러난다."""
    _Stub(monkeypatch)
    monkeypatch.setitem(sys.modules, "pyannote.audio", None)
    with pytest.raises(ImportError):
        FasterWhisperTranscriber("m", "t", 3).warm_up()


def test_warm_up_without_token_skips_pyannote(monkeypatch):
    _Stub(monkeypatch)
    for name in ("pyannote", "pyannote.audio", "torch"):
        monkeypatch.setitem(sys.modules, name, None)  # 가져오려 하면 ImportError 가 난다
    FasterWhisperTranscriber("m", None, 3).warm_up()


def test_env_set_before_heavy_imports(monkeypatch, tmp_path: Path):
    """스레드 수 제한과 사용 기록 끄기는 무거운 모듈을 가져오기 전에 들어가 있어야 효과가 있다."""
    stub = _Stub(monkeypatch)
    FasterWhisperTranscriber("m", "t", 3).transcribe(tmp_path / "a", "ko", None)
    expected = dict.fromkeys(_THREAD_VARS, "3")
    expected |= {"PYANNOTE_METRICS_ENABLED": "false", "HF_HUB_DISABLE_TELEMETRY": "1"}
    assert set(stub.env_at_import) == {"av", "faster_whisper", "torch", "pyannote"}
    assert all(env == expected for env in stub.env_at_import.values())


@pytest.mark.parametrize("error", [RuntimeError("비밀 내용"), MemoryError()], ids=["runtime", "memory"])
def test_diarization_failure_keeps_transcript(monkeypatch, tmp_path: Path, caplog, error):
    """긴 변환이 끝난 뒤 화자 구분만 실패하면 전문을 버리지 않고 글만 돌려준다. 로그에는 예외 종류만 남긴다."""
    _Stub(monkeypatch, diarize_error=error)
    with caplog.at_level(logging.WARNING):
        r = FasterWhisperTranscriber("m", "t", 3).transcribe(tmp_path / "a.wav", "ko", None)
    assert r.diarized is False
    assert [u["text"] for u in r.utterances] == ["안녕하세요", "네"]
    assert all(u["speaker"] is None for u in r.utterances)
    assert type(error).__name__ in caplog.text
    assert "비밀 내용" not in caplog.text
