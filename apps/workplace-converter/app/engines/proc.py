"""외부 변환 프로세스 실행 헬퍼. 타임아웃·비정상 종료를 변환 오류 계약(ConvertError)으로 바꾼다."""
import logging
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable

from ..errors import ConvertError, convert_failed

log = logging.getLogger(__name__)


def _timeout() -> ConvertError:
    """마감 초과 기본 오류 — 504 TIMEOUT."""
    return ConvertError(504, "TIMEOUT")


class Deadline:
    """요청 1건의 공통 마감 시각. 여러 단계(rhwp·rsvg, soffice 기동·헬퍼)가 시간 예산 하나를 나눠 쓰게 한다.

    단계마다 각자 TIMEOUT_SEC 를 쓰면 합계가 상한을 넘으므로, 다음 단계 타임아웃은 항상 남은 시간으로 준다.
    """

    def __init__(self, seconds: float, on_expire: Callable[[], ConvertError] = _timeout) -> None:
        self._end = time.monotonic() + seconds
        # 예산이 바닥났을 때 던질 오류(기본 504). soffice 는 '기동이 예산을 다 씀'을 503 으로 알린다.
        self._on_expire = on_expire

    def left(self) -> float:
        """남은 시간(초, 음수 없이). 예외를 던지지 않는다 — 대기 시간 상한을 깎을 때 쓴다."""
        return max(self._end - time.monotonic(), 0.0)

    def remaining(self, min_left: float = 0.0) -> float:
        """남은 시간을 돌려준다. 다 썼거나 min_left 보다 적으면(다음 단계가 타임아웃이 뻔하면) on_expire 오류."""
        left = self._end - time.monotonic()
        if left <= 0 or left < min_left:
            raise self._on_expire()
        return left


def run(cmd: list[str], timeout: float, cwd: Path,
        on_fail: Callable[[int], ConvertError] | None = None) -> subprocess.CompletedProcess:
    """cmd 를 cwd 에서 실행하고 완료 결과를 돌려준다.

    - 타임아웃: subprocess.run 이 자식 프로세스를 kill 한 뒤 TimeoutExpired 를 던지므로 504 TIMEOUT 으로 바꾼다.
    - 비정상 종료(returncode != 0): 기본은 손상 파일 등 변환 불가로 보고 422 CONVERT_FAILED.
      on_fail 을 주면 종료코드 → 오류 매핑을 호출자가 정한다(UNO 헬퍼: 2=입력 문제 422, 그 외=인프라 503).
    stdin 은 닫아 대화형 프롬프트(예: 암호 입력)에서 멈추지 않게 한다.
    """
    try:
        cp = subprocess.run(cmd, cwd=cwd, timeout=timeout, capture_output=True,
                            stdin=subprocess.DEVNULL, check=False)
    except subprocess.TimeoutExpired as e:
        log.warning("변환 프로세스 타임아웃 cmd=%s timeout=%s", cmd[0], timeout)
        raise _timeout() from e
    if cp.returncode != 0:
        # stderr 앞부분만 남겨 원인 추적은 하되 로그가 문서 내용으로 넘치지 않게 한다
        log.warning("변환 프로세스 실패 cmd=%s rc=%d stderr=%s",
                    cmd[0], cp.returncode, cp.stderr[:500].decode("utf-8", "replace"))
        raise on_fail(cp.returncode) if on_fail else convert_failed()
    return cp


# run_capped 가 남기는 stderr 앞부분·끝부분 각각의 바이트 수
STDERR_KEEP_BYTES = 500


def _drain(stream, head: bytearray, tail: bytearray) -> None:
    """stream 을 끝까지 읽어 버리되 앞 STDERR_KEEP_BYTES 는 head 에, 그 뒤의 끝부분은 tail 에 남긴다.

    파이프가 차서 자식이 멈추지 않게 계속 읽는다. tail 은 버린 부분이 있는지 알 수 있게 1바이트 더 둔다.
    """
    for chunk in iter(lambda: stream.read(65536), b""):
        room = STDERR_KEEP_BYTES - len(head)
        head += chunk[:room]
        tail += chunk[room:]
        del tail[:-(STDERR_KEEP_BYTES + 1)]


def _kept(head: bytearray, tail: bytearray) -> bytes:
    """보관한 앞·끝부분을 합친다. 가운데를 버렸을 때만 생략 표시를 넣는다(이어진 문구는 끊지 않는다)."""
    if len(tail) > STDERR_KEEP_BYTES:
        return bytes(head) + b"\n...\n" + bytes(tail[1:])
    return bytes(head + tail)


def run_capped(cmd: list[str], timeout: float, cwd: Path, on_fail: Callable[[int, bytes], ConvertError]) -> bytes:
    """run 과 같되 stderr 를 메모리·디스크에 쌓지 않고, 표준 출력 바이트를 돌려준다.

    stderr 양이 입력에 비례하는 경우용(ffmpeg 는 깨진 1GB 파일에서 프레임마다 오류를 찍을 수 있다).
    표준 출력은 cwd 의 임시 파일로 받는다. on_fail 은 종료코드와 stderr 앞·끝부분을 받는다.
    """
    head, tail = bytearray(), bytearray()
    with tempfile.TemporaryFile(dir=cwd) as out:
        with subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.PIPE) as p:
            drain = threading.Thread(target=_drain, args=(p.stderr, head, tail), daemon=True)
            drain.start()
            try:
                p.wait(timeout=timeout)
            except subprocess.TimeoutExpired as e:
                log.warning("변환 프로세스 타임아웃 cmd=%s timeout=%s", cmd[0], timeout)
                raise _timeout() from e
            finally:
                # 시간 초과·중단이면 죽인다 — 그래야 파이프가 닫혀 읽기 스레드가 끝난다
                p.kill()
                drain.join()
        if p.returncode != 0:
            stderr = _kept(head, tail)
            log.warning("변환 프로세스 실패 cmd=%s rc=%d stderr=%s",
                        cmd[0], p.returncode, stderr.decode("utf-8", "replace"))
            raise on_fail(p.returncode, stderr)
        out.seek(0)
        return out.read()
