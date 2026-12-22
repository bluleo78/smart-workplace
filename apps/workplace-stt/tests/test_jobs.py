"""작업 저장소와 처리기 테스트 — 가짜 시계·가짜 변환기로 상태 전이와 정리를 확인한다."""
import threading
from pathlib import Path

import pytest

from app.jobs import JobRunner, JobStore
from app.transcribe import NotAudioError, TranscribeResult


class Clock:
    """테스트용 가짜 시계 — 원하는 만큼 시간을 보낸다."""

    def __init__(self):
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


def _writer(content: bytes = b"audio"):
    """create 에 넘길 소리 쓰기 함수와 호출 횟수 기록을 만든다."""
    calls: list[Path] = []

    def write(path: Path) -> None:
        calls.append(path)
        path.write_bytes(content)

    return write, calls


class OkTranscriber:
    """처리한 작업 순서를 기록하는 변환기 — 항상 성공."""

    name = "ok"

    def __init__(self, store: JobStore | None = None):
        self.store = store
        self.seen: list[str] = []
        self.statuses: list[dict[str, str]] = []

    def transcribe(self, audio: Path, language: str, speakers):
        job_id = audio.parent.name
        self.seen.append(job_id)
        if self.store is not None:
            # 처리 중에 다른 작업들의 상태를 엿본다.
            self.statuses.append({p.name: self.store.get(p.name).status for p in audio.parent.parent.iterdir()})
        return TranscribeResult(diarized=True, utterances=[{"startMs": 0, "endMs": 1, "speaker": 1, "text": "가"}])


class RaisingTranscriber:
    """지정한 예외를 던지는 변환기."""

    name = "raising"

    def __init__(self, exc: Exception):
        self.exc = exc

    def transcribe(self, audio, language, speakers):
        raise self.exc


class FirstFailsTranscriber:
    """첫 호출만 예외, 이후는 성공."""

    name = "first-fails"

    def __init__(self):
        self.n = 0

    def transcribe(self, audio, language, speakers):
        self.n += 1
        if self.n == 1:
            raise RuntimeError("boom")
        return TranscribeResult(diarized=False, utterances=[])


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def store(tmp_path, clock):
    s = JobStore(tmp_path, clock)
    yield s
    s.close()


def test_same_key_same_id(store):
    write, calls = _writer()
    first = store.create("k1", "ko", None, write)
    second = store.create("k1", "ko", None, write)
    assert first[1] is True
    assert second == (first[0], False)
    assert len(calls) == 1


def test_queued_running_done(store):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", 3, write)
    job = store.get(job_id)
    assert job.status == "queued" and job.speakers == 3 and job.language == "ko"
    claimed = store.claim_next()
    assert claimed.id == job_id and store.get(job_id).status == "running"
    assert store.claim_next() is None
    store.finish(job_id, True, [{"startMs": 0, "endMs": 5, "speaker": 1, "text": "안녕"}])
    done = store.get(job_id)
    assert done.status == "done" and done.diarized is True
    assert done.utterances == [{"startMs": 0, "endMs": 5, "speaker": 1, "text": "안녕"}]


def test_one_at_a_time(store, clock):
    write, _ = _writer()
    a, _ = store.create("a", "ko", None, write)
    clock.now += 1
    b, _ = store.create("b", "ko", None, write)
    transcriber = OkTranscriber(store)
    runner = JobRunner(store, transcriber)

    assert runner.run_once() is True
    # 첫 호출은 A 하나만 처리하고 B 는 그대로 대기한다.
    assert store.get(a).status == "done"
    assert store.get(b).status == "queued"
    # A 를 처리하는 동안 B 는 queued 였다.
    assert transcriber.statuses[0][b] == "queued"
    assert transcriber.statuses[0][a] == "running"

    assert runner.run_once() is True
    assert store.get(b).status == "done"
    assert transcriber.seen == [a, b]
    assert runner.run_once() is False


def test_restart_resumes(tmp_path, clock):
    first = JobStore(tmp_path, clock)
    write, _ = _writer()
    job_id, _ = first.create("k", "ko", None, write)
    first.claim_next()
    assert first.get(job_id).status == "running"
    first.close()

    reopened = JobStore(tmp_path, clock)
    assert reopened.requeue_running() == 1
    assert reopened.get(job_id).status == "queued"
    assert JobRunner(reopened, OkTranscriber()).run_once() is True
    assert reopened.get(job_id).status == "done"
    reopened.close()


def test_delete_removes_files(store, tmp_path):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", None, write)
    assert store.delete(job_id) is True
    assert store.get(job_id) is None
    assert not (tmp_path / "jobs" / job_id).exists()
    assert store.delete(job_id) is False


def test_delete_while_running_discards_result(store, tmp_path):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", None, write)
    store.claim_next()
    assert store.delete(job_id) is True
    store.finish(job_id, True, [{"startMs": 0, "endMs": 1, "speaker": 1, "text": "x"}])
    store.fail(job_id, "ENGINE_ERROR", True)
    assert store.get(job_id) is None
    assert not (tmp_path / "jobs" / job_id).exists()


def _done_job(store, key):
    """작업을 만들어 done 까지 보낸다."""
    write, _ = _writer()
    job_id, _ = store.create(key, "ko", None, write)
    store.claim_next()
    store.finish(job_id, True, [])
    return job_id


def test_purge_counts_from_finished_at(store, clock, tmp_path):
    job_id = _done_job(store, "k")
    clock.now += 23 * 3600
    assert store.purge_expired(24) == 0
    assert store.get(job_id) is not None
    clock.now += 3600 + 1  # 끝난 뒤 합계 24h+1s
    assert store.purge_expired(24) == 1
    assert store.get(job_id) is None
    assert not (tmp_path / "jobs" / job_id).exists()


def test_purge_done_uses_finish_time_not_creation(store, clock):
    write, _ = _writer()
    old_id, _ = store.create("old", "ko", None, write)
    store.claim_next()
    clock.now += 7 * 3600  # 만든 뒤 7h 에 끝낸다
    store.finish(old_id, True, [])
    clock.now += 23 * 3600  # 만든 지 30h, 끝난 지 23h
    assert store.purge_expired(24) == 0
    clock.now += 2 * 3600  # 끝난 지 25h
    assert store.purge_expired(24) == 1


def test_purge_keeps_queued_even_if_old(store, clock):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", None, write)
    clock.now += 100 * 3600
    assert store.purge_expired(24) == 0
    assert store.get(job_id).status == "queued"


def test_purge_failed_after_ttl(store, clock):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", None, write)
    store.claim_next()
    store.fail(job_id, "ENGINE_ERROR", True)
    clock.now += 25 * 3600
    assert store.purge_expired(24) == 1


def test_crash_loop_marked_failed_on_third_restart(store):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", None, write)
    for _ in range(2):
        assert store.claim_next().id == job_id
        assert store.requeue_running() == 1  # 아직 3번째 전이라 되돌린다
    assert store.claim_next().id == job_id  # 3번째 시작
    assert store.requeue_running() == 0
    job = store.get(job_id)
    assert job.status == "failed"
    assert job.error == {"code": "ENGINE_CRASHED", "retryable": False}


def test_create_after_failed_makes_new_job(store, tmp_path):
    write, _ = _writer(b"old")
    old_id, _ = store.create("k", "ko", None, write)
    store.claim_next()
    store.fail(old_id, "ENGINE_ERROR", True)
    write2, _ = _writer(b"new")
    new_id, created = store.create("k", "ko", None, write2)
    assert created is True
    assert new_id != old_id
    assert store.get(old_id) is None
    assert not (tmp_path / "jobs" / old_id).exists()
    assert store.get(new_id).status == "queued"
    assert store.audio_path(new_id).read_bytes() == b"new"


def test_create_same_key_non_failed_keeps_id(store):
    write, _ = _writer()
    queued_id, _ = store.create("q", "ko", None, write)
    assert store.create("q", "ko", None, write) == (queued_id, False)
    store.claim_next()
    assert store.create("q", "ko", None, write) == (queued_id, False)  # running
    store.finish(queued_id, True, [])
    assert store.create("q", "ko", None, write) == (queued_id, False)  # done


def test_done_with_missing_or_corrupt_result_reads_as_failed(store, tmp_path):
    job_id = _done_job(store, "k")
    result = tmp_path / "jobs" / job_id / "result.json"
    result.write_text("{깨짐", encoding="utf-8")
    assert store.get(job_id).error == {"code": "ENGINE_ERROR", "retryable": True}
    assert store.get(job_id).status == "failed"
    result.unlink()
    job = store.get(job_id)
    assert job.status == "failed"
    assert job.error == {"code": "ENGINE_ERROR", "retryable": True}


def test_purge_skips_running(store, clock):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", None, write)
    store.claim_next()
    clock.now += 48 * 3600
    assert store.purge_expired(24) == 0
    assert store.get(job_id).status == "running"


def test_failure_does_not_stop_runner(store, clock):
    write, _ = _writer()
    a, _ = store.create("a", "ko", None, write)
    clock.now += 1
    b, _ = store.create("b", "ko", None, write)
    runner = JobRunner(store, FirstFailsTranscriber())
    assert runner.run_once() is True
    failed = store.get(a)
    assert failed.status == "failed"
    assert failed.error == {"code": "ENGINE_ERROR", "retryable": True}
    assert runner.run_once() is True
    assert store.get(b).status == "done"


def test_not_audio_failed_not_retryable(store):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", None, write)
    JobRunner(store, RaisingTranscriber(NotAudioError("x"))).run_once()
    job = store.get(job_id)
    assert job.status == "failed"
    assert job.error == {"code": "NOT_AUDIO", "retryable": False}


def test_create_failure_leaves_nothing(store, tmp_path):
    def bad(path: Path) -> None:
        path.write_bytes(b"half")
        raise OSError("disk")

    with pytest.raises(OSError):
        store.create("k", "ko", None, bad)
    assert list((tmp_path / "jobs").iterdir()) == []
    # 같은 키로 다시 만들 수 있다.
    write, _ = _writer()
    assert store.create("k", "ko", None, write)[1] is True


def test_concurrent_same_key_creates_one_job(store):
    write, calls = _writer()
    barrier = threading.Barrier(2)
    results = []

    def go():
        barrier.wait()
        results.append(store.create("same", "ko", None, write))

    threads = [threading.Thread(target=go) for _ in range(2)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert len({r[0] for r in results}) == 1
    assert sorted(r[1] for r in results) == [False, True]
    assert len(calls) == 1


def test_delete_invalid_id_touches_nothing(store, tmp_path):
    write, _ = _writer()
    job_id, _ = store.create("k", "ko", None, write)
    for bad in (".", "..", "", "../jobs"):
        assert store.delete(bad) is False
    assert store.delete("0" * 32) is False  # 모양은 맞지만 없는 id
    assert (tmp_path / "jobs" / job_id).is_dir()
    assert store.get(job_id) is not None


def test_runner_stop_then_start_again(store):
    runner = JobRunner(store, OkTranscriber())
    runner.start()
    runner.stop()
    assert runner._thread is None
    assert not runner._stopping.is_set()
    runner.start()
    assert runner._thread is not None and runner._thread.is_alive()
    runner.stop()


def test_runner_is_alive(store):
    runner = JobRunner(store, OkTranscriber())
    assert runner.is_alive() is False
    runner.start()
    assert runner.is_alive() is True
    runner.stop()
    assert runner.is_alive() is False


def test_runner_stop_timeout_keeps_thread(store):
    runner = JobRunner(store, OkTranscriber())
    release = threading.Event()
    stuck = threading.Thread(target=release.wait, daemon=True)
    stuck.start()
    runner._thread = stuck
    real_join = stuck.join
    stuck.join = lambda timeout=None: real_join(0.05)  # 시간 안에 못 끝나는 경우를 빠르게 흉내
    runner.stop()
    assert runner._thread is stuck  # 남겨 둬서 start() 가 두 번째 처리기를 띄우지 못한다
    before = runner._thread
    runner.start()
    assert runner._thread is before
    release.set()
    real_join()


def test_lost_result_marks_row_failed_and_same_key_makes_new_job(store, tmp_path, clock):
    """결과 파일을 잃은 done 작업은 조회 때 행도 failed 가 되고, 같은 키로 다시 보내면 새 작업이 된다(WP-3235 리뷰 후속)."""
    job_id = _done_job(store, "k")
    (tmp_path / "jobs" / job_id / "result.json").unlink()
    clock.now += 10
    assert store.get(job_id).status == "failed"
    write, calls = _writer()
    new_id, created = store.create("k", "ko", None, write)
    assert created is True
    assert new_id != job_id
    assert len(calls) == 1
    assert store.get(job_id) is None  # 잃은 작업은 지워졌다


def test_missing_result_same_key_makes_new_job_without_get(store, tmp_path):
    """조회 없이 바로 같은 키로 다시 보내도 결과 파일이 없는 done 작업은 새로 만든다."""
    job_id = _done_job(store, "k")
    (tmp_path / "jobs" / job_id / "result.json").unlink()
    write, _ = _writer()
    new_id, created = store.create("k", "ko", None, write)
    assert created is True
    assert new_id != job_id


def test_lost_result_row_failed_is_purged_after_ttl(store, tmp_path, clock):
    """failed 로 고친 행은 고친 때부터 ttl 이 지나면 정리된다."""
    job_id = _done_job(store, "k")
    (tmp_path / "jobs" / job_id / "result.json").unlink()
    store.get(job_id)
    clock.now += 25 * 3600
    assert store.purge_expired(24) == 1
    assert store.get(job_id) is None



def test_transient_read_error_keeps_done_row(store, tmp_path, monkeypatch):
    """결과 파일 일시 읽기 오류(EMFILE 등)는 그 응답만 실패로 보이고, 행·결과는 그대로라 같은 키는 기존 작업을 준다."""
    job_id = _done_job(store, "k")
    real = Path.read_text

    def flaky(self, *a, **kw):
        if self.name == "result.json":
            raise OSError(24, "Too many open files")
        return real(self, *a, **kw)

    monkeypatch.setattr(Path, "read_text", flaky)
    assert store.get(job_id).error == {"code": "ENGINE_ERROR", "retryable": True}
    monkeypatch.setattr(Path, "read_text", real)
    assert store.get(job_id).status == "done"
    write, calls = _writer()
    assert store.create("k", "ko", None, write) == (job_id, False)
    assert calls == []
    assert (tmp_path / "jobs" / job_id / "result.json").is_file()
