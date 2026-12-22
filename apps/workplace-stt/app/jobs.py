"""작업 저장소와 처리기 — 변환 작업을 SQLite 와 작업 폴더에 두고 하나씩 처리한다.

표(jobs)는 `<data>/jobs.db`, 소리와 결과는 `<data>/jobs/<id>/{audio,result.json}` 에 둔다.
재시작해도 이어 하도록 상태를 모두 디스크에 남기고, 회의 내용(전문·소리)은 로그에 남기지 않는다(id·예외 종류만).
"""
import json
import logging
import re
import shutil
import sqlite3
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from app.transcribe import NotAudioError, Transcriber

log = logging.getLogger(__name__)

# 작업 id 모양(uuid4 hex). 경로로 쓰이므로 `.`·`..` 같은 값이 폴더 삭제로 이어지지 않게 이 모양만 받는다.
_JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")


def _is_valid_job_id(job_id: str) -> bool:
    """작업 id 로 쓸 수 있는 모양인지 확인한다."""
    return _JOB_ID_RE.fullmatch(job_id) is not None


# 작업이 시작(claim)될 수 있는 최대 횟수. 이만큼 시작하고도 running 으로 남으면 충돌 작업으로 본다.
MAX_ATTEMPTS = 3


@dataclass
class Job:
    """작업 한 건. 결과(diarized·utterances)는 done 일 때만, error 는 failed 일 때만 채워진다."""

    id: str
    status: str  # queued | running | done | failed
    language: str
    speakers: int | None
    created_at: float
    diarized: bool | None = None
    utterances: list[dict] | None = None
    error: dict | None = None


class JobStore:
    """작업 표와 작업 폴더를 함께 다룬다.

    SQLite 연결 하나를 여러 스레드(요청·처리기)가 쓰므로 모든 접근을 잠금 하나로 직렬화한다.
    파일 쓰기·삭제도 같은 잠금 안에서 해서, 삭제와 처리 완료가 겹쳐도 폴더가 되살아나지 않게 한다.
    """

    def __init__(self, data_dir: Path, clock: Callable[[], float] = time.time):
        self._root = Path(data_dir)
        self._jobs_dir = self._root / "jobs"
        self._jobs_dir.mkdir(parents=True, exist_ok=True)
        self._clock = clock
        self._lock = threading.Lock()
        self._db = sqlite3.connect(str(self._root / "jobs.db"), check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        with self._lock:
            self._db.execute(
                "CREATE TABLE IF NOT EXISTS jobs ("
                "id TEXT PRIMARY KEY, idem_key TEXT UNIQUE NOT NULL, status TEXT NOT NULL, "
                "language TEXT NOT NULL, speakers INTEGER, created_at REAL NOT NULL, "
                "diarized INTEGER, error_code TEXT, error_retryable INTEGER, "
                "finished_at REAL, attempts INTEGER NOT NULL DEFAULT 0)"
            )
            self._db.commit()

    def close(self) -> None:
        """SQLite 연결을 닫는다(테스트·종료 때 파일 핸들을 남기지 않으려는 것)."""
        with self._lock:
            self._db.close()

    def _dir(self, job_id: str) -> Path:
        return self._jobs_dir / job_id

    def audio_path(self, job_id: str) -> Path:
        """작업의 소리 파일 경로."""
        return self._dir(job_id) / "audio"

    def result_path(self, job_id: str) -> Path:
        """작업의 결과 파일 경로."""
        return self._dir(job_id) / "result.json"

    def _drop(self, where: str, params: tuple = ()) -> list[str]:
        """조건에 맞는 행을 지우고 그 id 들을 돌려준다. 잠금을 쥔 채 불러야 한다.

        폴더는 지우지 않는다 — 호출자가 잠금을 놓은 뒤 지운다(행이 먼저 사라지므로 finish 가 폴더를 되살리지 못한다).
        """
        ids = [r["id"] for r in self._db.execute(f"SELECT id FROM jobs WHERE {where}", params)]
        if ids:
            marks = ",".join("?" * len(ids))
            self._db.execute(f"DELETE FROM jobs WHERE id IN ({marks})", ids)
            self._db.commit()
        return ids

    def _rmdirs(self, ids: list[str]) -> None:
        """작업 폴더들을 지운다. 잠금 밖에서 부른다."""
        for job_id in ids:
            shutil.rmtree(self._dir(job_id), ignore_errors=True)

    def create(
        self, idem_key: str, language: str, speakers: int | None, write_audio: Callable[[Path], None]
    ) -> tuple[str, bool]:
        """작업을 만든다. 같은 멱등 키가 있으면 (기존 id, False) 를 주고 소리는 쓰지 않는다.

        같은 키의 작업이 failed 면 그 작업(행·폴더)을 지우고 새 id 로 다시 만든다 — 실패한 작업을 새 소리로 재시도하게 한다.
        소리를 폴더에 다 쓴 뒤에야 행을 넣는다 — 중간에 실패하면 폴더만 지우면 되고, 반쯤 쓴 작업이 처리되지 않는다.
        """
        while True:
            with self._lock:
                existing = self._db.execute("SELECT id, status FROM jobs WHERE idem_key = ?", (idem_key,)).fetchone()
                if existing is None:
                    return self._insert(idem_key, language, speakers, write_audio), True
                # 실패했거나, done 인데 결과 파일이 없으면 다시 만든다 — 같은 키 재시도가 실제로 새 작업이 되게(WP-3235 리뷰 후속).
                # 잠금 안에서는 있는지만 본다(큰 결과를 잠금 쥔 채 읽지 않게). 깨진 파일은 get 이 행을 failed 로 고친다.
                redo = existing["status"] == "failed" or (
                    existing["status"] == "done" and not self.result_path(existing["id"]).is_file()
                )
                if not redo:
                    return existing["id"], False
                stale = self._drop("id = ?", (existing["id"],))
            self._rmdirs(stale)  # 잠금 밖에서 지운 뒤 다시 확인한다(그 사이 같은 키가 들어올 수 있다).

    def _insert(
        self, idem_key: str, language: str, speakers: int | None, write_audio: Callable[[Path], None]
    ) -> str:
        """새 작업 폴더에 소리를 쓰고 행을 넣는다. 잠금을 쥔 채 불러야 한다."""
        job_id = uuid.uuid4().hex
        folder = self._dir(job_id)
        folder.mkdir(parents=True)
        try:
            write_audio(self.audio_path(job_id))
            self._db.execute(
                "INSERT INTO jobs (id, idem_key, status, language, speakers, created_at) "
                "VALUES (?, ?, 'queued', ?, ?, ?)",
                (job_id, idem_key, language, speakers, self._clock()),
            )
            self._db.commit()
        except BaseException:
            self._db.rollback()
            shutil.rmtree(folder, ignore_errors=True)
            raise
        return job_id

    def _read_result(self, job_id: str) -> list[dict] | None:
        """결과 파일(발화 목록)을 읽는다. 파일이 없거나 깨졌으면(잃은 결과) None.

        그 밖의 OSError(열린 파일 수 초과 같은 일시 오류)는 그대로 올린다 — 일시 오류로 멀쩡한 결과를 잃은 것으로 보면
        행을 failed 로 바꾸고 재접수 때 폴더까지 지워 다시 변환하게 된다.
        """
        try:
            return json.loads(self.result_path(job_id).read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return None

    def _to_job(self, row: sqlite3.Row) -> tuple[Job, bool]:
        """행에서 Job 을 만든다. done 이면 결과 파일을 읽으므로 잠금 밖에서 불러도 된다.

        둘째 값은 「결과를 잃었다」(done 행인데 결과 파일이 없거나 깨짐)다 — get 이 그 행을 failed 로 고칠 때 쓴다.
        결과를 읽지 못하면 예외로 올리지 않고 재시도 가능한 실패로 보여준다. 일시 읽기 오류는 잃은 것으로 보지 않는다.
        """
        job = Job(
            id=row["id"],
            status=row["status"],
            language=row["language"],
            speakers=row["speakers"],
            created_at=row["created_at"],
        )
        lost = False
        if row["status"] == "done":
            try:
                job.utterances = self._read_result(job.id)
                lost = job.utterances is None
            except OSError as e:
                log.error("결과 파일 읽기 오류 job=%s error=%s", job.id, type(e).__name__)
            if job.utterances is None:
                job.status = "failed"
                job.error = {"code": "ENGINE_ERROR", "retryable": True}
            else:
                job.diarized = bool(row["diarized"])
        elif row["status"] == "failed":
            job.error = {"code": row["error_code"], "retryable": bool(row["error_retryable"])}
        return job, lost

    def get(self, job_id: str) -> Job | None:
        """작업을 읽는다. 없거나 id 모양이 틀리면 None. 행만 잠금 안에서 복사하고 결과 파일은 밖에서 읽는다.

        결과를 잃은 done 행은 failed 로 고쳐 둔다 — 보이는 상태와 행이 같아야 같은 키 재접수가 새 작업이 되고 만료 정리도 맞다.
        """
        if not _is_valid_job_id(job_id):
            return None
        with self._lock:
            row = self._db.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            return None
        job, lost = self._to_job(row)
        if lost:
            log.error("결과 파일 없음·깨짐 job=%s", job_id)
            self.fail(job_id, "ENGINE_ERROR", True, only_if="done")
        return job

    def delete(self, job_id: str) -> bool:
        """행과 폴더를 지운다. 처리 중이어도 지운다(처리가 끝나도 되살아나지 않는다). 있었으면 True.

        id 모양이 틀리거나 행이 없으면 아무것도 지우지 않는다(`.` 같은 id 로 다른 작업 폴더를 지우지 못하게).
        """
        if not _is_valid_job_id(job_id):
            return False
        with self._lock:
            ids = self._drop("id = ?", (job_id,))
        self._rmdirs(ids)
        return bool(ids)

    def claim_next(self) -> Job | None:
        """가장 오래된 queued 작업을 running 으로 바꿔 돌려준다. 없으면 None."""
        with self._lock:
            row = self._db.execute(
                "SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1"
            ).fetchone()
            if row is None:
                return None
            self._db.execute("UPDATE jobs SET status = 'running', attempts = attempts + 1 WHERE id = ?", (row["id"],))
            self._db.commit()
            return Job(
                id=row["id"],
                status="running",
                language=row["language"],
                speakers=row["speakers"],
                created_at=row["created_at"],
            )

    def finish(self, job_id: str, diarized: bool, utterances: list[dict]) -> None:
        """결과를 저장하고 done 으로 바꾼다. 그 사이 지워진 작업이면 아무것도 하지 않는다."""
        with self._lock:
            if self._db.execute("SELECT 1 FROM jobs WHERE id = ?", (job_id,)).fetchone() is None:
                return
            # 임시 파일에 쓴 뒤 바꿔치기해서 반쯤 쓴 결과가 보이지 않게 한다.
            target = self.result_path(job_id)
            tmp = target.with_suffix(".tmp")
            tmp.write_text(json.dumps(utterances, ensure_ascii=False), encoding="utf-8")
            tmp.replace(target)
            self._db.execute(
                "UPDATE jobs SET status = 'done', diarized = ?, finished_at = ? WHERE id = ?",
                (1 if diarized else 0, self._clock(), job_id),
            )
            self._db.commit()

    def fail(self, job_id: str, code: str, retryable: bool, only_if: str | None = None) -> None:
        """작업을 failed 로 바꾼다. 지워진 작업이면 아무것도 하지 않는다(UPDATE 가 0행).

        only_if 를 주면 그 상태일 때만 바꾼다(결과를 잃은 done 행 고치기가 그사이 바뀐 행을 덮지 않게).
        """
        sql = "UPDATE jobs SET status = 'failed', error_code = ?, error_retryable = ?, finished_at = ? WHERE id = ?"
        params: tuple = (code, 1 if retryable else 0, self._clock(), job_id)
        if only_if is not None:
            sql += " AND status = ?"
            params += (only_if,)
        with self._lock:
            self._db.execute(sql, params)
            self._db.commit()

    def requeue_running(self) -> int:
        """기동 때 running 으로 남은 작업을 queued 로 되돌려 이어서 처리한다. 되돌린 수.

        이미 MAX_ATTEMPTS 번 시작했는데도 running 으로 남았다면 처리 중 프로세스를 죽이는 작업으로 보고
        되돌리지 않고 ENGINE_CRASHED(재시도 불가)로 실패시킨다 — 재시작 무한 반복을 끊는다.
        """
        with self._lock:
            self._db.execute(
                "UPDATE jobs SET status = 'failed', error_code = 'ENGINE_CRASHED', error_retryable = 0, "
                "finished_at = ? WHERE status = 'running' AND attempts >= ?",
                (self._clock(), MAX_ATTEMPTS),
            )
            cur = self._db.execute("UPDATE jobs SET status = 'queued' WHERE status = 'running'")
            self._db.commit()
            return cur.rowcount

    def purge_expired(self, ttl_hours: int) -> int:
        """끝난(done·failed) 지 ttl 시간이 지난 작업을 지운다. queued·running 은 건드리지 않는다. 지운 수."""
        with self._lock:
            cutoff = self._clock() - ttl_hours * 3600
            ids = self._drop("status IN ('done', 'failed') AND finished_at < ?", (cutoff,))
        self._rmdirs(ids)
        return len(ids)


class JobRunner:
    """queued 작업을 한 번에 하나씩 변환하는 처리기. 데몬 스레드 하나가 돈다."""

    def __init__(self, store: JobStore, transcriber: Transcriber):
        self._store = store
        self._transcriber = transcriber
        self._wake = threading.Event()
        self._stopping = threading.Event()
        self._thread: threading.Thread | None = None

    def run_once(self) -> bool:
        """작업 하나를 처리한다. 처리했으면 True, 대기 작업이 없으면 False.

        변환기 예외는 작업 실패로 기록하고 삼킨다 — 한 건의 실패가 다음 작업을 막지 않게 한다.
        """
        job = self._store.claim_next()
        if job is None:
            return False
        try:
            result = self._transcriber.transcribe(self._store.audio_path(job.id), job.language, job.speakers)
            self._store.finish(job.id, result.diarized, result.utterances)
        except NotAudioError:
            log.warning("소리가 아닌 파일 job=%s", job.id)
            self._store.fail(job.id, "NOT_AUDIO", False)
        except Exception as e:  # 내용이 섞일 수 있어 메시지는 남기지 않고 종류만 기록한다.
            log.error("변환 실패 job=%s error=%s", job.id, type(e).__name__)
            self._store.fail(job.id, "ENGINE_ERROR", True)
        return True

    def _loop(self) -> None:
        """대기 작업이 없으면 깨울 때까지 쉬고, 있으면 계속 처리한다."""
        while not self._stopping.is_set():
            try:
                worked = self.run_once()
            except Exception as e:  # 저장소 오류로 스레드가 죽지 않게 한다.
                log.error("처리기 오류 error=%s", type(e).__name__)
                worked = False
            if not worked:
                self._wake.wait(timeout=5)
                self._wake.clear()

    def start(self) -> None:
        """처리 스레드를 띄운다."""
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="job-runner", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """처리 스레드를 멈추고 기다린다.

        스레드가 끝났을 때만 정리한다 — 시간 안에 못 끝났으면 _thread 를 남겨 start() 가 두 번째 처리기를 띄우지 못하게 한다.
        """
        self._stopping.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout=10)
            if not self._thread.is_alive():
                self._thread = None
                self._stopping.clear()  # 다시 start() 할 수 있게 되돌린다.

    def is_alive(self) -> bool:
        """처리 스레드가 아직 돌고 있는지. 종료 때 저장소를 닫아도 되는지 판단하는 데 쓴다."""
        return self._thread is not None and self._thread.is_alive()

    def wake(self) -> None:
        """새 작업이 들어왔음을 알린다."""
        self._wake.set()
