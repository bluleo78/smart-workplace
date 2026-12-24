"""설정 로딩 테스트 — 키가 없으면 시작을 거부하고, 기본값이 규격대로인지 확인한다."""
import os

import pytest

from app.config import ConfigError, load_settings


def test_empty_key_refuses_start():
    """공백뿐인 키는 비어 있는 것으로 보고 시작을 거부한다."""
    with pytest.raises(ConfigError):
        load_settings({"STT_API_KEY": "  "})


def test_missing_key_refuses_start():
    """키 환경 변수가 없으면 시작을 거부한다."""
    with pytest.raises(ConfigError):
        load_settings({})


def test_defaults():
    """키만 주면 나머지는 기본값이다."""
    s = load_settings({"STT_API_KEY": " secret "})
    assert s.api_key == "secret"
    assert s.engine == "whispermlx"
    assert s.model == "large-v3-turbo"
    assert s.job_ttl_hours == 24
    assert s.max_bytes == 1073741824
    assert s.hf_token is None
    assert str(s.data_dir) == "data"


def test_unknown_engine_rejected():
    """알 수 없는 엔진 이름은 거부한다."""
    with pytest.raises(ConfigError):
        load_settings({"STT_API_KEY": "k", "STT_ENGINE": "nope"})


@pytest.mark.parametrize("value", ["0", "-5", "abc", "1.5"])
@pytest.mark.parametrize("name", ["STT_JOB_TTL_HOURS", "STT_MAX_BYTES", "STT_CPU_THREADS", "STT_DIARIZE_MAX_MINUTES"])
def test_non_positive_or_non_integer_rejected(name, value):
    """0·음수·정수가 아닌 값은 거부한다."""
    with pytest.raises(ConfigError):
        load_settings({"STT_API_KEY": "k", name: value})


def test_secrets_not_in_repr():
    """키와 HF 토큰이 repr(로그·예외 출력)에 나오지 않는다."""
    s = load_settings({"STT_API_KEY": "topsecret", "STT_HF_TOKEN": "hf_abc"})
    text = repr(s)
    assert "topsecret" not in text and "hf_abc" not in text


@pytest.mark.parametrize("cores, expected", [(4, 4), (64, 8)])
def test_cpu_threads_default_follows_usable_cores(monkeypatch, cores, expected):
    """기본 스레드 수는 이 프로세스가 쓸 수 있는 코어 수이고 8을 넘지 않는다."""
    monkeypatch.setattr(os, "sched_getaffinity", lambda pid: set(range(cores)), raising=False)
    assert load_settings({"STT_API_KEY": "k"}).cpu_threads == expected


def test_cpu_threads_default_without_affinity(monkeypatch):
    """sched_getaffinity 가 없는 OS(macOS)는 전체 코어 수를 쓴다."""
    monkeypatch.delattr(os, "sched_getaffinity", raising=False)
    monkeypatch.setattr(os, "cpu_count", lambda: 2)
    assert load_settings({"STT_API_KEY": "k"}).cpu_threads == 2


def test_cpu_threads_explicit():
    assert load_settings({"STT_API_KEY": "k", "STT_CPU_THREADS": "12"}).cpu_threads == 12


def test_diarize_max_minutes_default_and_explicit():
    """화자 구분을 하는 녹음 길이 한도는 기본 120분이다."""
    assert load_settings({"STT_API_KEY": "k"}).diarize_max_minutes == 120
    assert load_settings({"STT_API_KEY": "k", "STT_DIARIZE_MAX_MINUTES": "1"}).diarize_max_minutes == 1
