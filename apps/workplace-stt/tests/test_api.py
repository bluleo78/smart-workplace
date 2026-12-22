"""HTTP API 시험 — start_runner=False 로 처리기를 직접 돌려 결정적으로 확인한다."""
import dataclasses
import threading

import pytest
from fastapi.testclient import TestClient

from app.config import ConfigError, Settings
from app.main import create_app

KEY = "k"
AUTH = {"Authorization": f"Bearer {KEY}"}


def make_settings(tmp_path, **kw) -> Settings:
    base = Settings(
        api_key=KEY, data_dir=tmp_path, engine="fake", model="m", hf_token=None, job_ttl_hours=24, max_bytes=1000
    )
    return dataclasses.replace(base, **kw)


@pytest.fixture
def client(tmp_path):
    app = create_app(make_settings(tmp_path), start_runner=False)
    with TestClient(app) as c:
        yield c


def submit(client, key="a", body=b"audio", **params):
    return client.post("/v1/jobs", params=params, headers={**AUTH, "Idempotency-Key": key}, content=body)


def test_no_or_wrong_key_401(client):
    for headers in ({}, {"Authorization": "Bearer wrong"}):
        assert client.post("/v1/jobs", headers={**headers, "Idempotency-Key": "a"}, content=b"x").status_code == 401
        assert client.get("/v1/jobs/x", headers=headers).status_code == 401
        r = client.delete("/v1/jobs/x", headers=headers)
        assert r.status_code == 401
        assert r.json() == {"detail": {"code": "UNAUTHORIZED"}}


def test_submit_running_done(client):
    r = submit(client, language="ko", speakers=2)
    assert r.status_code == 202
    job_id = r.json()["id"]
    assert client.get(f"/v1/jobs/{job_id}", headers=AUTH).json()["status"] == "queued"
    client.app.state.store.claim_next()
    assert client.get(f"/v1/jobs/{job_id}", headers=AUTH).json()["status"] == "running"
    client.app.state.store.requeue_running()
    assert client.app.state.runner.run_once() is True
    body = client.get(f"/v1/jobs/{job_id}", headers=AUTH).json()
    assert body["status"] == "done"
    assert body["diarized"] is True
    assert set(body["utterances"][0]) == {"startMs", "endMs", "speaker", "text"}
    assert body["error"] is None


def test_same_idempotency_key_same_id(client):
    assert submit(client, key="same").json() == submit(client, key="same").json()


def test_two_jobs_processed_one_by_one(client):
    a = submit(client, key="a").json()["id"]
    b = submit(client, key="b").json()["id"]
    runner = client.app.state.runner
    assert runner.run_once() is True
    statuses = [client.get(f"/v1/jobs/{i}", headers=AUTH).json()["status"] for i in (a, b)]
    assert statuses == ["done", "queued"]
    assert runner.run_once() is True
    assert runner.run_once() is False


def test_restart_resumes_queued(tmp_path):
    settings = make_settings(tmp_path)
    with TestClient(create_app(settings, start_runner=False)) as c1:
        job_id = submit(c1).json()["id"]
    with TestClient(create_app(settings, start_runner=False)) as c2:
        assert c2.app.state.runner.run_once() is True
        assert c2.get(f"/v1/jobs/{job_id}", headers=AUTH).json()["status"] == "done"


def test_delete_removes_audio_and_result(client, tmp_path):
    job_id = submit(client).json()["id"]
    client.app.state.runner.run_once()
    assert client.delete(f"/v1/jobs/{job_id}", headers=AUTH).status_code == 204
    assert not (tmp_path / "jobs" / job_id).exists()
    assert client.get(f"/v1/jobs/{job_id}", headers=AUTH).status_code == 404


def test_unknown_id_404(client):
    r = client.get("/v1/jobs/nope", headers=AUTH)
    assert r.status_code == 404
    assert r.json() == {"detail": {"code": "NOT_FOUND"}}
    assert client.delete("/v1/jobs/nope", headers=AUTH).status_code == 404


def test_expired_jobs_purged(tmp_path):
    now = [1000.0]
    settings = make_settings(tmp_path)
    with TestClient(create_app(settings, start_runner=False, clock=lambda: now[0])) as c:
        job_id = submit(c).json()["id"]
        c.app.state.runner.run_once()  # 끝난 작업만 만료되므로 먼저 처리한다
        now[0] += 24 * 3600 + 1
        c.app.state.store.purge_expired(settings.job_ttl_hours)
        assert c.get(f"/v1/jobs/{job_id}", headers=AUTH).status_code == 404


def test_shutdown_keeps_store_open_while_runner_alive(tmp_path):
    """처리기가 시간 안에 안 멈추면 종료 때 저장소를 닫지 않는다."""
    app = create_app(make_settings(tmp_path), start_runner=False)
    runner = app.state.runner
    release = threading.Event()
    stuck = threading.Thread(target=release.wait, daemon=True)
    stuck.start()
    real_join = stuck.join
    stuck.join = lambda timeout=None: real_join(0.05)
    runner._thread = stuck
    with TestClient(app):
        pass
    assert app.state.store.get("0" * 32) is None  # 닫혔다면 ProgrammingError
    release.set()
    real_join()


def test_empty_key_refuses_start(tmp_path):
    with pytest.raises(ConfigError):
        create_app(make_settings(tmp_path, api_key=""), start_runner=False)


def test_missing_idempotency_key_400(client):
    r = client.post("/v1/jobs", headers=AUTH, content=b"x")
    assert r.status_code == 400
    assert r.json()["detail"]["code"] == "MISSING_IDEMPOTENCY_KEY"


def test_too_large_413_no_leftover(tmp_path):
    with TestClient(create_app(make_settings(tmp_path, max_bytes=10), start_runner=False)) as c:
        r = submit(c, body=b"x" * 11)
        assert r.status_code == 413
        assert r.json()["detail"]["code"] == "TOO_LARGE"
        assert list((tmp_path / "tmp").iterdir()) == []
        assert list((tmp_path / "jobs").iterdir()) == []


def test_empty_body_400_no_leftover(tmp_path):
    with TestClient(create_app(make_settings(tmp_path), start_runner=False)) as c:
        r = submit(c, body=b"")
        assert r.status_code == 400
        assert r.json()["detail"]["code"] == "EMPTY_BODY"
        assert list((tmp_path / "tmp").iterdir()) == []


def test_duplicate_key_leaves_no_temp(client, tmp_path):
    submit(client, key="d")
    submit(client, key="d")
    assert list((tmp_path / "tmp").iterdir()) == []


def test_invalid_speakers_422(client):
    assert submit(client, speakers=0).status_code == 422


def test_healthz_no_auth(client):
    assert client.get("/healthz").json() == {"ok": True, "engine": "fake"}


@pytest.mark.parametrize("bad", ["%2E", "..", "ABC", "x" * 33, "0" * 31])
def test_invalid_job_id_404_and_other_jobs_untouched(client, tmp_path, bad):
    job_id = submit(client).json()["id"]
    assert client.delete(f"/v1/jobs/{bad}", headers=AUTH).status_code == 404
    assert client.get(f"/v1/jobs/{bad}", headers=AUTH).status_code == 404
    assert (tmp_path / "jobs" / job_id).is_dir()
    assert client.get(f"/v1/jobs/{job_id}", headers=AUTH).status_code == 200


def test_invalid_language_422(client):
    for lang in ("KO", "korean", "k", "ko1"):
        assert submit(client, language=lang).status_code == 422
    assert submit(client, key="ok", language="en").status_code == 202


@pytest.mark.parametrize("lang", ["kor", "xx", "zz"])
def test_unknown_language_code_422_not_queued(client, tmp_path, lang):
    """모양은 맞아도 엔진이 모르는 언어 코드는 접수하지 않는다 — 처리해도 다시 해도 실패할 뿐이다(WP-3235 리뷰 후속)."""
    r = submit(client, key=lang, language=lang)
    assert r.status_code == 422
    assert r.json() == {"detail": {"code": "UNSUPPORTED_LANGUAGE"}}
    assert list((tmp_path / "jobs").iterdir()) == []


class _BrokenEngine:
    """기동 때 엔진을 불러오지 못하는 변환기(mac extra 미설치·없는 모델 흉내)."""

    name = "broken"

    def warm_up(self) -> None:
        raise ImportError("whispermlx")

    def transcribe(self, audio, language, speakers):  # pragma: no cover — 불리면 안 된다
        raise AssertionError("기동에 실패했는데 변환이 불렸다")


def test_engine_warm_up_failure_refuses_start(tmp_path):
    """엔진을 불러오지 못하면 서버가 뜨지 않고, 열었던 저장소는 닫는다 — 작업마다 재시도 가능한 실패로 쌓이지 않게."""
    import sqlite3

    app = create_app(make_settings(tmp_path), transcriber=_BrokenEngine(), start_runner=False)
    with pytest.raises(ImportError):
        with TestClient(app):
            pass
    with pytest.raises(sqlite3.ProgrammingError):  # 닫힌 연결
        app.state.store.get("0" * 32)


def test_startup_keeps_tmp_newer_than_lifespan_start(tmp_path, monkeypatch):
    """기동 정리는 lifespan 이 잡은 기동 시각보다 앞선 임시 파일만 지운다 — 정리 스레드가 늦게 돌아도 그 사이 업로드는 남는다."""
    import os
    import time

    now = time.time()
    tmp = tmp_path / "tmp"
    tmp.mkdir(parents=True)
    old = tmp / "old-upload"
    old.write_bytes(b"x")
    os.utime(old, (now - 200, now - 200))
    fresh = tmp / "uploading"  # 기동(now - 100) 뒤, 정리 스레드가 돌기 전에 들어온 업로드
    fresh.write_bytes(b"x")
    os.utime(fresh, (now - 50, now - 50))
    import types

    import app.main as main_mod

    # lifespan 이 기동 시각을 now - 100 으로 잡게 한다(정리 스레드가 늦게 돌아도 그 시각이 기준이어야 한다).
    monkeypatch.setattr(main_mod, "time", types.SimpleNamespace(time=lambda: now - 100))
    app = create_app(make_settings(tmp_path), start_runner=False)
    with TestClient(app) as c:
        assert c.app.state.first_purge.wait(5)
        assert not old.exists()
        assert fresh.exists()


def test_startup_clears_tmp(tmp_path):
    leftover = tmp_path / "tmp" / "old-upload"
    leftover.parent.mkdir(parents=True)
    leftover.write_bytes(b"x")
    with TestClient(create_app(make_settings(tmp_path), start_runner=False)) as c:
        assert c.app.state.first_purge.wait(5)  # 비우기는 백그라운드 정리 루프가 첫 바퀴에 한다
        assert not leftover.exists()
        assert (tmp_path / "tmp").is_dir()
