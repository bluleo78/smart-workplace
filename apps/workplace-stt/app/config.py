"""변환 서버 설정 — 환경 변수에서 읽어 한 번 굳힌다.

키는 환경 변수로만 받고, 비어 있으면 서버를 띄우지 않는다(인증 없는 서버가 뜨는 사고를 막기 위해).
"""
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping

# 쓸 수 있는 변환 엔진 이름. fake 는 테스트·Linux 용이다.
ENGINES = ("whispermlx", "fake")

# 기본 변환 모델 이름.
DEFAULT_MODEL = "large-v3-turbo"


class ConfigError(RuntimeError):
    """설정이 잘못되어 서버를 시작할 수 없을 때 던진다."""


@dataclass(frozen=True)
class Settings:
    """서버 동작 설정(불변)."""

    api_key: str = field(repr=False)  # 로그·예외에 키가 찍히지 않게 repr 에서 뺀다
    data_dir: Path
    engine: str  # "whispermlx" | "fake"
    model: str
    hf_token: str | None = field(repr=False)
    job_ttl_hours: int
    max_bytes: int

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
    )
