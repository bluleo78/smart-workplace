"""변환 서버 HTTP API — 작업 제출·조회·삭제와 상태 확인.

모든 /v1 경로는 `Authorization: Bearer <키>` 가 있어야 한다. 회의 내용(전문·소리)과 키는 로그에 남기지 않는다.
"""
import hmac
import logging
import os
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Callable

from starlette.concurrency import run_in_threadpool
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response

from app.config import Settings, load_settings
from app.jobs import JobRunner, JobStore
from app.transcribe import SUPPORTED_LANGUAGES, Transcriber, make_transcriber

log = logging.getLogger(__name__)

# 만료 작업을 정리하는 주기(초).
PURGE_INTERVAL_SECONDS = 3600

# 업로드를 디스크에 쓸 때 모아 두었다 한 번에 쓰는 크기(바이트).
_FLUSH_BYTES = 1024 * 1024


def _error(status: int, code: str) -> HTTPException:
    """`{"detail":{"code":...}}` 모양의 오류 응답을 만든다."""
    return HTTPException(status_code=status, detail={"code": code})


async def _spool(request: Request, path: Path, max_bytes: int) -> int:
    """요청 본문을 path 에 쓰고 받은 바이트 수를 돌려준다. max_bytes 를 넘으면 413.

    청크를 모았다가 약 1 MiB 마다 한 번씩 스레드 풀에서 쓴다 — 쓰기 호출 수를 줄이면서 이벤트 루프를 막지 않는다.
    """
    total = 0
    buf = bytearray()
    f = await run_in_threadpool(open, path, "wb")
    try:
        async for chunk in request.stream():
            total += len(chunk)
            if total > max_bytes:
                raise _error(413, "TOO_LARGE")
            buf += chunk
            if len(buf) >= _FLUSH_BYTES:
                await run_in_threadpool(f.write, bytes(buf))
                buf.clear()
        if buf:
            await run_in_threadpool(f.write, bytes(buf))
    finally:
        await run_in_threadpool(f.close)
    return total


def create_app(
    settings: Settings | None = None,
    transcriber: Transcriber | None = None,
    start_runner: bool = True,
    clock: Callable[[], float] = time.time,
) -> FastAPI:
    """앱을 만든다. 설정이 잘못되면(키 없음 등) ConfigError 로 시작하지 않는다.

    start_runner=False 면 처리 스레드를 띄우지 않아, 테스트가 app.state.runner.run_once() 로 결정적으로 돌린다.
    clock 은 저장소에 넘겨 만료 시험에서 시간을 건너뛰게 한다(임시 파일 정리는 mtime 과 견주므로 실제 시각을 쓴다).
    """
    settings = settings or load_settings()  # 키가 비면 Settings 가 ConfigError 로 거부한다
    transcriber = transcriber or make_transcriber(settings)
    store = JobStore(settings.data_dir, clock=clock)
    runner = JobRunner(store, transcriber)
    tmp_dir = Path(settings.data_dir) / "tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    stop_purge = threading.Event()

    first_purge = threading.Event()  # 첫 정리가 끝났음을 알린다(테스트가 결정적으로 기다리는 용도)

    def purge_loop(started: float) -> None:
        """기동 직후 임시 파일을 비우고 만료 작업을 정리한 뒤, 1시간마다 다시 정리한다(running 은 저장소가 건너뛴다).

        started 는 lifespan 이 요청을 받기 전에 잡은 기동 시각이다 — 이 스레드 안에서 잡으면 그 사이 들어온 업로드의
        임시 파일까지 지워 500 이 난다(WP-3235 리뷰 후속).
        """
        # 비정상 종료로 남은 업로드 임시 파일을 비운다. 기동 뒤 들어온 업로드의 파일은 건드리지 않는다.
        for leftover in list(tmp_dir.iterdir()):
            try:
                if leftover.stat().st_mtime < started:
                    leftover.unlink()
            except OSError:
                pass
        while True:
            try:
                store.purge_expired(settings.job_ttl_hours)
            except Exception as e:
                log.error("정리 실패 error=%s", type(e).__name__)
            first_purge.set()
            if stop_purge.wait(PURGE_INTERVAL_SECONDS):
                return

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        purger: threading.Thread | None = None
        try:
            # 엔진을 먼저 불러 둔다 — 설치·모델 설정이 잘못됐으면 여기서 실패해 서버가 뜨지 않는다(작업마다 재시도 실패로 쌓이지 않게).
            # 실패해도 아래 finally 가 저장소를 닫는다.
            await run_in_threadpool(transcriber.warm_up)
            # 재시작 이어 하기: 처리 중이던 작업을 되돌리고 처리기를 띄운다. 정리는 백그라운드 루프가 바로 시작한다.
            store.requeue_running()
            started = time.time()  # 요청을 받기 전에 잡는다 — 이보다 앞선 임시 파일만 지난 기동의 찌꺼기다
            purger = threading.Thread(target=purge_loop, args=(started,), name="job-purger", daemon=True)
            purger.start()
            if start_runner:
                runner.start()
            yield
        finally:
            stop_purge.set()
            if purger is not None:
                purger.join(timeout=10)  # 정리 중에 저장소를 닫지 않게 기다린다.
            runner.stop()
            if runner.is_alive():
                # 변환이 끝나지 않았으면 연결을 닫지 않는다 — 처리 스레드가 닫힌 DB 를 만지지 않게 한다.
                log.warning("처리기가 시간 안에 멈추지 않아 저장소를 닫지 않는다")
            else:
                store.close()

    app = FastAPI(title="workplace-stt", lifespan=lifespan)
    app.state.store = store
    app.state.runner = runner
    app.state.first_purge = first_purge

    def require_key(authorization: str | None = Header(default=None)) -> None:
        """Bearer 키를 상수 시간으로 비교한다. 아니면 401."""
        prefix = "Bearer "
        given = authorization[len(prefix):] if authorization and authorization.startswith(prefix) else None
        if given is None or not hmac.compare_digest(given.encode(), settings.api_key.encode()):
            raise _error(401, "UNAUTHORIZED")

    @app.get("/healthz")
    def healthz() -> dict:
        """인증 없는 생존 확인."""
        return {"ok": True, "engine": transcriber.name}

    @app.post("/v1/jobs", status_code=202, dependencies=[Depends(require_key)])
    async def submit(
        request: Request,
        language: str = Query(default="ko", pattern=r"^[a-z]{2,3}$"),
        speakers: int | None = Query(default=None, ge=1),
        idempotency_key: str | None = Header(default=None),
    ) -> dict:
        """본문 소리를 받아 작업을 만든다. 같은 Idempotency-Key 면 같은 id 를 돌려준다."""
        key = (idempotency_key or "").strip()
        if not key:
            raise _error(400, "MISSING_IDEMPOTENCY_KEY")
        if language not in SUPPORTED_LANGUAGES:
            # 엔진이 모르는 언어는 처리해도 실패할 뿐이라 접수하지 않는다(재시도해도 소용없음).
            raise _error(422, "UNSUPPORTED_LANGUAGE")
        # 저장소 잠금 밖에서 임시 파일로 먼저 받는다 — 큰 업로드가 다른 요청을 막지 않게 한다.
        temp = tmp_dir / uuid.uuid4().hex
        try:
            total = await _spool(request, temp, settings.max_bytes)
            if total == 0:
                raise _error(400, "EMPTY_BODY")
            job_id, created = await run_in_threadpool(
                store.create, key, language, speakers, lambda dest: os.replace(temp, dest)
            )
        finally:
            temp.unlink(missing_ok=True)  # 옮겨졌으면 이미 없다. 실패·중복 키면 여기서 지운다.
        if created:
            runner.wake()
        return {"id": job_id}

    @app.get("/v1/jobs/{job_id}", dependencies=[Depends(require_key)])
    def get_job(job_id: str) -> dict:
        """작업 상태와(끝났으면) 결과를 돌려준다. 없거나 id 모양이 틀리면 404."""
        job = store.get(job_id)
        if job is None:
            raise _error(404, "NOT_FOUND")
        return {
            "id": job.id,
            "status": job.status,
            "diarized": job.diarized,
            "utterances": job.utterances or [],
            "error": job.error,
        }

    @app.delete("/v1/jobs/{job_id}", status_code=204, dependencies=[Depends(require_key)])
    def delete_job(job_id: str) -> Response:
        """작업과 소리·결과를 지운다."""
        if not store.delete(job_id):
            raise _error(404, "NOT_FOUND")
        return Response(status_code=204)

    return app


# `uvicorn app.main:app` 용. import 때 환경 변수에서 설정을 읽는다.
app = create_app()
