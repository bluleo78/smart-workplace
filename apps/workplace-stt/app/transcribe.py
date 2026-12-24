"""변환기 — 소리 파일을 발화 목록으로 바꾼다.

테스트는 가짜 변환기, 사내 Mac 은 whispermlx, Linux CPU 는 faster-whisper(app/transcribe_cpu.py)를 쓴다.
엔진 패키지는 쓰는 환경에만 깔리므로 기동 확인·첫 변환 때 가져온다(지연 import) — 다른 환경에서도 이 모듈과 서버가 뜨게 하려는 것이다.
회의 내용(전문·소리)은 로그에 남기지 않는다.
"""
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from app.config import Settings


@dataclass(frozen=True)
class TranscribeResult:
    """변환 결과. utterances 항목은 {"startMs","endMs","speaker"(int|None),"text"}."""

    diarized: bool
    utterances: list[dict]


class NotAudioError(Exception):
    """소리로 읽을 수 없는 파일(빈 파일·깨진 파일)일 때 던진다. 다시 시도해도 소용없다."""


# Whisper 가 아는 언어 코드. 이 밖의 코드(kor·xx 등)는 어느 엔진도 처리하지 못하므로 접수 때 422 로 거절한다
# — 받아 두면 처리기에서 실패하고, 다시 보내도 같은 실패라 재시도만 헛돈다(WP-3235 리뷰 후속).
SUPPORTED_LANGUAGES = frozenset(
    "en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt "
    "la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc "
    "ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue".split()
)


class Transcriber(Protocol):
    """변환기 규약 — 서버는 이 모양만 안다."""

    name: str

    def warm_up(self) -> None:
        """기동 때 엔진을 미리 불러 둔다. 설치·설정이 잘못됐으면(모듈 없음·없는 모델) 여기서 예외를 던져 서버가 뜨지 않게 한다."""
        ...

    def transcribe(self, audio: Path, language: str, speakers: int | None) -> TranscribeResult:
        """소리 파일을 변환한다. 소리가 아니면 NotAudioError."""
        ...


class FakeTranscriber:
    """테스트·Linux 용 가짜 변환기 — 고정 발화 2개(화자 1·2)를 돌려준다."""

    name = "fake"

    def warm_up(self) -> None:
        """가짜 변환기는 불러 둘 것이 없다."""

    def transcribe(self, audio: Path, language: str, speakers: int | None) -> TranscribeResult:
        # 0바이트 파일은 소리가 아닌 것으로 본다(실제 변환기의 디코딩 실패를 흉내).
        if audio.stat().st_size == 0:
            raise NotAudioError("빈 파일")
        return TranscribeResult(
            diarized=True,
            utterances=[
                {"startMs": 0, "endMs": 1000, "speaker": 1, "text": "안녕하세요"},
                {"startMs": 1000, "endMs": 2000, "speaker": 2, "text": "네 반갑습니다"},
            ],
        )


_SPEAKER_RE = re.compile(r"(\d+)\s*$")


def _speaker_number(label: object) -> int | None:
    """`SPEAKER_00` 같은 라벨을 번호+1 로 바꾼다(처음 나온 순서가 아니라 라벨 번호 기준). 없으면 None."""
    if not isinstance(label, str):
        return None
    m = _SPEAKER_RE.search(label)
    return int(m.group(1)) + 1 if m else None


def segments_to_utterances(segments: list[dict], diarized: bool) -> list[dict]:
    """엔진이 낸 구간(초 단위)을 API 발화 모양으로 정리한다.

    초 → 밀리초(반올림), 글 앞뒤 공백 제거, 빈 글 버림, 시작 시각순 정렬.
    화자는 diarized 일 때만 채우고 라벨이 없는 줄은 None 으로 둔다.
    """
    out: list[dict] = []
    for seg in segments:
        text = (seg.get("text") or "").strip()
        if not text:
            continue
        out.append(
            {
                "startMs": int(round(float(seg["start"]) * 1000)),
                "endMs": int(round(float(seg["end"]) * 1000)),
                "speaker": _speaker_number(seg.get("speaker")) if diarized else None,
                "text": text,
            }
        )
    out.sort(key=lambda u: u["startMs"])
    return out


def _import_engine():
    """whispermlx 와 변환에 쓰는 하위 모듈을 가져온다(지연 import — whispermlx 가 없는 환경에서도 이 모듈이 읽히게).

    warm_up 과 transcribe 가 같이 써서, 기동 때 확인한 것과 변환 때 쓰는 것이 어긋나지 않게 한다.
    DiarizationPipeline 은 whispermlx 4.0.0 이 최상위로 내보내지 않아 하위 모듈에서 가져온다.
    """
    import whispermlx
    from whispermlx.audio import load_audio
    from whispermlx.diarize import DiarizationPipeline

    return whispermlx, load_audio, DiarizationPipeline


class WhisperMlxTranscriber:
    """whispermlx 로 변환한다(Mac). 변환 모델·언어별 정렬 모델·화자 구분 파이프라인은 한 번만 올려 재사용한다."""

    name = "whispermlx"

    def __init__(self, model: str, hf_token: str | None):
        self._model_name = model
        self._hf_token = hf_token
        self._model = None
        self._align_models: dict[str, tuple | None] = {}  # 언어 코드 → (정렬 모델, 메타데이터), 정렬 모델 없는 언어는 None
        self._pipeline = None
        self._lock = threading.Lock()  # 모델 적재가 겹치지 않게

    def _load_model(self, whispermlx):
        """변환 모델을 한 번만 올린다."""
        with self._lock:
            if self._model is None:
                self._model = whispermlx.load_model(self._model_name, device="cpu")
            return self._model

    def _load_align(self, whispermlx, language: str):
        """언어별 정렬 모델을 한 번만 올린다(매 작업마다 다시 올리면 느리다).

        기본 정렬 모델이 없는 언어(whispermlx 가 "No default align-model" ValueError 로 알린다)는 None 을 기억해 돌려준다
        — 정렬 없이 구간 시각으로 내보내 변환 결과를 버리지 않는다(WP-3235 리뷰 후속). 다른 ValueError 는 그대로 올린다.
        """
        with self._lock:
            if language not in self._align_models:
                try:
                    self._align_models[language] = whispermlx.load_align_model(language_code=language, device="cpu")
                except ValueError as e:
                    if "align-model" not in str(e):
                        raise
                    self._align_models[language] = None
            return self._align_models[language]

    def _load_pipeline(self, diarization_pipeline_cls):
        """화자 구분 파이프라인을 한 번만 올린다."""
        with self._lock:
            if self._pipeline is None:
                self._pipeline = diarization_pipeline_cls(token=self._hf_token, device="cpu")
            return self._pipeline

    def warm_up(self) -> None:
        """기동 때 whispermlx 를 가져오고 변환 모델을 올린다.

        mac extra 미설치(ImportError)·잘못된 STT_MODEL 같은 실패를 첫 작업이 아니라 기동 때 드러내 서버가 뜨지 않게 한다
        — 작업마다 재시도 가능한 실패로 쌓이지 않게 하려는 것이다(WP-3235 리뷰 후속).
        """
        whispermlx, _, _ = _import_engine()
        self._load_model(whispermlx)

    def transcribe(self, audio: Path, language: str, speakers: int | None) -> TranscribeResult:
        whispermlx, load_audio, DiarizationPipeline = _import_engine()

        try:
            # 소리를 먼저 읽는다 — 깨진 파일 때문에 무거운 모델을 올리지 않게 한다.
            # 디코딩 실패는 RuntimeError 로 온다. ffmpeg 없음(FileNotFoundError) 같은 환경 문제는
            # 소리 탓이 아니므로 그대로 올려 재시도 가능한 ENGINE_ERROR 가 되게 한다.
            wave = load_audio(str(audio))
        except RuntimeError as e:
            raise NotAudioError("소리로 읽을 수 없는 파일") from e

        model = self._load_model(whispermlx)
        result = model.transcribe(wave, language=language)
        # 단어 단위로 시각을 맞춘다(화자 배정이 단어 시각을 쓰기 때문).
        # 정렬 모델이 없는 언어는 정렬을 건너뛰고 구간 시각을 그대로 쓴다(화자 배정은 구간 시각으로 한다).
        align = self._load_align(whispermlx, language)
        if align is not None:
            align_model, metadata = align
            result = whispermlx.align(result["segments"], align_model, metadata, wave, "cpu")

        diarized = False
        if self._hf_token:
            # 화자 구분 토큰이 있을 때만 화자를 나눈다. 없으면 diarized=False.
            pipeline = self._load_pipeline(DiarizationPipeline)
            kwargs = {"num_speakers": speakers} if speakers else {}
            diarize_segments = pipeline(wave, **kwargs)
            result = whispermlx.assign_word_speakers(diarize_segments, result)
            diarized = True

        return TranscribeResult(
            diarized=diarized,
            utterances=segments_to_utterances(result["segments"], diarized),
        )


def make_transcriber(settings: Settings) -> Transcriber:
    """설정의 엔진 이름에 맞는 변환기를 만든다(무거운 엔진 패키지는 여기서 import 하지 않는다)."""
    if settings.engine == "fake":
        return FakeTranscriber()
    if settings.engine == "faster-whisper":
        # transcribe_cpu 가 이 모듈의 결과 타입을 가져다 쓰므로 순환을 피해 여기서 가져온다.
        from app.transcribe_cpu import FasterWhisperTranscriber

        return FasterWhisperTranscriber(
            settings.model, settings.hf_token, settings.cpu_threads, settings.diarize_max_minutes
        )
    return WhisperMlxTranscriber(settings.model, settings.hf_token)
