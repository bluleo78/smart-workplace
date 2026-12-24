"""Linux CPU 변환기 — faster-whisper 로 글로 바꾸고, 토큰이 있으면 pyannote 로 화자를 나눈다.

무거운 패키지(extra `cpu`)는 기동 확인·첫 변환 때 가져온다(지연 import). 가져오기 전에 스레드 수 제한과
사용 기록 끄기를 환경 변수로 넣는다. 회의 내용(전문·소리)은 로그에 남기지 않는다.
"""
import logging
import os
import threading
from pathlib import Path

from app.config import DEFAULT_DIARIZE_MAX_MINUTES
from app.transcribe import NotAudioError, TranscribeResult, segments_to_utterances

log = logging.getLogger(__name__)

# Whisper·pyannote 가 받는 표본율(Hz).
SAMPLE_RATE = 16000

# 화자 구분 파이프라인. Hugging Face 에서 약관에 동의한 토큰이 있어야 받아진다.
DIARIZATION_MODEL = "pyannote/speaker-diarization-community-1"


def assign_speakers(segments: list[dict], turns: list[tuple[float, float, str]]) -> list[dict]:
    """문장마다 겹친 시간 합이 가장 긴 화자 라벨을 `speaker` 로 붙여 돌려준다. 겹치는 화자가 없으면 붙이지 않는다."""
    out: list[dict] = []
    for seg in segments:
        overlaps: dict[str, float] = {}
        for start, end, label in turns:
            overlap = min(seg["end"], end) - max(seg["start"], start)
            if overlap > 0:
                overlaps[label] = overlaps.get(label, 0.0) + overlap
        out.append({**seg, "speaker": max(overlaps, key=overlaps.get)} if overlaps else dict(seg))
    return out


class FasterWhisperTranscriber:
    """faster-whisper 로 변환한다(CPU). 변환 모델과 화자 구분 파이프라인은 한 번만 올려 재사용한다."""

    name = "faster-whisper"

    def __init__(
        self,
        model: str,
        hf_token: str | None,
        cpu_threads: int,
        diarize_max_minutes: int = DEFAULT_DIARIZE_MAX_MINUTES,
    ):
        self._diarize_max_minutes = diarize_max_minutes
        self._model_name = model
        self._hf_token = hf_token
        self._cpu_threads = cpu_threads
        self._batched = None
        self._pipeline = None
        self._lock = threading.Lock()  # 모델 적재가 겹치지 않게

    def _prepare_env(self) -> None:
        """무거운 모듈을 가져오기 전에 환경 변수를 넣는다(가져온 뒤에는 효과가 없다)."""
        # OpenMP·BLAS 가 노드의 전체 코어 수만큼 스레드를 만들어 CPU 제한에 걸리지 않게 한다.
        for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
            os.environ[name] = str(self._cpu_threads)
        # pyannote 는 기본으로 사용 기록을 밖에 보낸다 — 회의를 다루는 서버라 끈다.
        os.environ["PYANNOTE_METRICS_ENABLED"] = "false"
        os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

    def _import_engine(self):
        """faster-whisper 와 PyAV 를 가져온다. warm_up 과 transcribe 가 같이 써서 확인한 것과 쓰는 것이 같게 한다."""
        self._prepare_env()
        import av
        import faster_whisper
        from faster_whisper.audio import decode_audio

        return av, faster_whisper, decode_audio

    def _import_diarization(self):
        """torch 와 pyannote 를 가져온다. 토큰이 있을 때만 부른다. 환경 변수는 앞선 _import_engine 이 넣었다."""
        import torch
        from pyannote.audio import Pipeline

        return torch, Pipeline

    def _load_model(self, faster_whisper):
        """변환 모델을 한 번만 올린다."""
        with self._lock:
            if self._batched is None:
                model = faster_whisper.WhisperModel(
                    self._model_name, device="cpu", compute_type="int8", cpu_threads=self._cpu_threads
                )
                self._batched = faster_whisper.BatchedInferencePipeline(model)
            return self._batched

    def _load_pipeline(self):
        """화자 구분 파이프라인을 한 번만 올린다. 받지 못하면 예외(재시도 가능한 엔진 오류)."""
        with self._lock:
            if self._pipeline is None:
                torch, Pipeline = self._import_diarization()
                torch.set_num_threads(self._cpu_threads)
                pipeline = Pipeline.from_pretrained(DIARIZATION_MODEL, token=self._hf_token)
                if pipeline is None:
                    # 예외 없이 None 이 온다 — 화자 없이 조용히 끝내지 않는다.
                    raise RuntimeError("화자 구분 모델을 받지 못했다(토큰·약관 동의 확인)")
                self._pipeline = pipeline
            return self._pipeline

    def _speaker_turns(self, wave, speakers: int | None) -> list[tuple[float, float, str]]:
        """파형에서 (시작 초, 끝 초, 화자 라벨) 목록을 만든다."""
        pipeline = self._load_pipeline()
        torch, _ = self._import_diarization()

        kwargs = {"num_speakers": speakers} if speakers else {}
        # 파일 경로 대신 파형을 넘겨 pyannote 가 소리를 다시 읽지 않게 한다. 모양은 (채널, 표본).
        output = pipeline({"waveform": torch.from_numpy(wave[None, :]), "sample_rate": SAMPLE_RATE}, **kwargs)
        return [(t.start, t.end, label) for t, _, label in output.speaker_diarization.itertracks(yield_label=True)]

    def _fits_diarization(self, wave) -> bool:
        """화자를 나눌 수 있는 길이인지 본다. 한도를 넘으면 길이와 한도만 경고로 남긴다(소리·전문·파일 이름은 남기지 않는다).

        pyannote 군집화 메모리는 길이의 제곱으로 는다. 메모리가 넘치면 예외가 아니라 Pod 가 죽어 전문까지 잃으므로
        긴 녹음은 화자 구분만 건너뛴다.
        """
        if len(wave) <= self._diarize_max_minutes * 60 * SAMPLE_RATE:
            return True
        log.warning(
            "화자 구분을 건너뛴다 길이=%.1f분 한도=%d분", len(wave) / SAMPLE_RATE / 60, self._diarize_max_minutes
        )
        return False

    def warm_up(self) -> None:
        """기동 때 패키지를 가져오고 모델을 올린다 — 설치·모델 설정이 잘못됐으면 서버가 뜨지 않게 한다.

        토큰이 있으면 화자 구분 파이프라인까지 올린다. 토큰이 틀렸거나 약관 미동의면 긴 변환 뒤가 아니라
        배포 때 드러나게 하려는 것이다.
        """
        _, faster_whisper, _ = self._import_engine()
        if self._hf_token:
            self._load_pipeline()
        self._load_model(faster_whisper)

    def transcribe(self, audio: Path, language: str, speakers: int | None) -> TranscribeResult:
        """소리 파일을 시각이 있는 발화로 바꾼다. 토큰이 있고 길이가 한도 안이면 화자도 나눈다.

        소리로 읽을 수 없으면 NotAudioError(재시도 안 함), 그 밖의 예외는 재시도할 수 있는 엔진 오류다.
        글을 다 바꾼 뒤 화자 구분만 실패하면 전문을 버리지 않고 화자 없이 돌려준다 — 긴 변환을 되풀이하지 않게.
        """
        av, faster_whisper, decode_audio = self._import_engine()

        try:
            # 소리를 한 번만 읽어 변환과 화자 구분이 같이 쓴다. 모델보다 먼저 읽어 깨진 파일에 모델을 올리지 않는다.
            wave = decode_audio(str(audio))
        except (av.error.InvalidDataError, av.error.EOFError, IndexError) as e:
            # EOFError 는 중간에 잘린 파일, IndexError 는 소리 트랙이 없는 파일이다. 파일 없음·메모리 부족 같은 환경 문제는 그대로 올려 재시도하게 한다.
            raise NotAudioError("소리로 읽을 수 없는 파일") from e
        if len(wave) == 0:
            raise NotAudioError("소리 길이가 0")

        diarized = bool(self._hf_token) and self._fits_diarization(wave)
        if diarized:
            # warm_up 없이 불려도(compare.py) 파이프라인을 받지 못하는 문제가 긴 변환 전에 드러나게 먼저 올린다.
            self._load_pipeline()

        result, _ = self._load_model(faster_whisper).transcribe(
            wave, language=language, beam_size=5, batch_size=4, without_timestamps=False
        )
        # 결과는 generator 라 끝까지 돌아야 변환이 끝난다.
        segments = [{"start": s.start, "end": s.end, "text": s.text} for s in result]

        if diarized and segments:  # 말이 없으면 화자를 나눌 것도 없다
            try:
                segments = assign_speakers(segments, self._speaker_turns(wave, speakers))
            except Exception as e:
                # 예외 글에는 회의 내용이 섞일 수 있어 종류만 남긴다.
                log.warning("화자 구분에 실패해 글만 남긴다 error=%s", type(e).__name__)
                diarized = False

        return TranscribeResult(diarized=diarized, utterances=segments_to_utterances(segments, diarized))
