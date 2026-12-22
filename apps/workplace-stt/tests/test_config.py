"""설정 로딩 테스트 — 키가 없으면 시작을 거부하고, 기본값이 규격대로인지 확인한다."""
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
@pytest.mark.parametrize("name", ["STT_JOB_TTL_HOURS", "STT_MAX_BYTES"])
def test_non_positive_or_non_integer_rejected(name, value):
    """0·음수·정수가 아닌 값은 거부한다."""
    with pytest.raises(ConfigError):
        load_settings({"STT_API_KEY": "k", name: value})


def test_secrets_not_in_repr():
    """키와 HF 토큰이 repr(로그·예외 출력)에 나오지 않는다."""
    s = load_settings({"STT_API_KEY": "topsecret", "STT_HF_TOKEN": "hf_abc"})
    text = repr(s)
    assert "topsecret" not in text and "hf_abc" not in text
