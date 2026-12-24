"""변환 서버 설정 — 환경 변수에서 읽어 한 번 굳힌다.

키는 환경 변수로만 받고, 비어 있으면 서버를 띄우지 않는다(인증 없는 서버가 뜨는 사고를 막기 위해).
"""
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping

# 쓸 수 있는 변환 엔진 이름. whispermlx 는 Mac, faster-whisper 는 Linux CPU, fake 는 테스트용이다.
ENGINES = ("whispermlx", "faster-whisper", "fake")

# 기본 변환 모델 이름.
DEFAULT_MODEL = "large-v3-turbo"

# 화자 구분을 하는 녹음 길이 한도(분)의 기본값. pyannote 군집화 메모리가 길이의 제곱으로 늘어 Pod 가 죽는 것을 막는다.
DEFAULT_DIARIZE_MAX_MINUTES = 120


class ConfigError(RuntimeError):
    """설정이 잘못되어 서버를 시작할 수 없을 때 던진다."""


def default_cpu_threads() -> int:
    """CPU 엔진의 기본 스레드 수 — 이 프로세스가 쓸 수 있는 코어 수, 많아도 8."""
    # sched_getaffinity 는 컨테이너·taskset 의 cpuset 제한을 반영하지만 macOS 에는 없다.
    affinity = getattr(os, "sched_getaffinity", None)
    cores = len(affinity(0)) if affinity else os.cpu_count() or 1
    return min(8, cores)


@dataclass(frozen=True)
class Settings:
    """서버 동작 설정(불변)."""

    api_key: str = field(repr=False)  # 로그·예외에 키가 찍히지 않게 repr 에서 뺀다
    data_dir: Path
    engine: str  # ENGINES 중 하나
    model: str
    hf_token: str | None = field(repr=False)
    job_ttl_hours: int
    max_bytes: int
    cpu_threads: int = field(default_factory=default_cpu_threads)  # faster-whisper 엔진만 쓴다
    diarize_max_minutes: int = DEFAULT_DIARIZE_MAX_MINUTES  # faster-whisper 엔진만 쓴다

    def __post_init__(self) -> None:
        """키가 비면 만들지 못하게 한다 — 인증 없는 서버가 뜨는 사고를 어디서 만들든 막는다."""
        if not self.api_key.strip():
            raise ConfigError("STT_API_KEY 가 비어 있다")


def _str(env: Mapping[str, str], name: str, default: str | None = None) -> str | None:
    """문자열 환경 변수를 앞뒤 공백을 떼어 읽는다. 없거나 비었으면 기본값."""
    return (env.get(name) or "").strip() or default


def _int(env: Mapping[str, str], name: str, default: int) -> int:
    """정수 환경 변수를 읽는다. 비었으면 기본값, 숫자가 아니거나 1 미만이면 ConfigError."""
    raw = _str(env, name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as e:
        raise ConfigError(f"{name} 는 정수여야 한다") from e
    if value < 1:
        raise ConfigError(f"{name} 는 1 이상이어야 한다")
    return value


def load_settings(env: Mapping[str, str] | None = None) -> Settings:
    """환경 변수(없으면 os.environ)에서 설정을 만든다."""
    env = os.environ if env is None else env
    engine = _str(env, "STT_ENGINE", ENGINES[0])
    if engine not in ENGINES:
        raise ConfigError(f"STT_ENGINE 은 {'|'.join(ENGINES)} 중 하나여야 한다")
    return Settings(
        api_key=_str(env, "STT_API_KEY", ""),  # 비면 Settings 가 거부한다
        data_dir=Path(_str(env, "STT_DATA_DIR", "./data")),
        engine=engine,
        model=_str(env, "STT_MODEL", DEFAULT_MODEL),
        hf_token=_str(env, "STT_HF_TOKEN"),
        job_ttl_hours=_int(env, "STT_JOB_TTL_HOURS", 24),
        max_bytes=_int(env, "STT_MAX_BYTES", 1073741824),
        cpu_threads=_int(env, "STT_CPU_THREADS", default_cpu_threads()),
        diarize_max_minutes=_int(env, "STT_DIARIZE_MAX_MINUTES", DEFAULT_DIARIZE_MAX_MINUTES),
    )
