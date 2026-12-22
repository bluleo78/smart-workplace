"""녹음 파일 → m4a(AAC 모노 64kbps) 변환(WP-3231). ffprobe 로 내용을 판정하고 ffmpeg 로 바꾼다.

동시 1건: 원본이 1GB 까지라 겹치면 임시 볼륨이 찬다. 그래서 다른 엔진과 달리 main 이 본문을 받기 **전에** 슬롯을
잡고(acquire), 응답을 다 보내고 임시 파일을 지운 뒤(finish) 놓는다.
형식은 확장자가 아니라 내용으로 판정하며, 입력은 로컬 파일 프로토콜과 허용한 컨테이너 형식으로만 연다 —
업로드한 파일이 재생 목록(ffconcat·m3u8)인 척 서버의 다른 파일이나 외부 주소를 읽지 못하게 한다.
"""
import json
import shutil
import tempfile
import threading
from pathlib import Path

from .. import config
from ..errors import ConvertError, unavailable
from . import proc

# 요청별 임시 폴더 접두어 — 기동 때 이 접두어의 잔여 폴더만 지운다
PREFIX = "audio-"
# 받는 컨테이너 형식(mp3·m4a·wav·webm·ogg·flac·aac)의 ffmpeg demuxer 이름
FORMATS = "mp3,mov,wav,matroska,ogg,flac,aac"
# 입력을 열 때 공통으로 붙이는 제한
_INPUT_LIMITS = ["-protocol_whitelist", "file", "-format_whitelist", FORMATS]
# ffmpeg 실패 시 남은 공간이 이보다 적으면 디스크 부족으로 본다
_MIN_FREE_BYTES = 10 * 1024 * 1024
# ffmpeg 가 양수 코드로 끝나도 입력 탓이 아닌 오류 문구(ENOMEM·ENOSPC·EIO) — 디스크는 실패 뒤 비워질 수 있어 문구도 본다
_RESOURCE_ERRORS = (b"Cannot allocate memory", b"No space left", b"Input/output error")

_SLOT = threading.Lock()


def acquire() -> bool:
    """변환 슬롯을 기다리지 않고 잡는다. 이미 쓰는 중이면 False."""
    return _SLOT.acquire(blocking=False)


def release() -> None:
    """잡은 변환 슬롯을 놓는다."""
    _SLOT.release()


def _root() -> str:
    """임시 파일 루트 — 운영은 디스크 볼륨(/audio-tmp), 지정이 없으면 TMPDIR."""
    return config.AUDIO_TMP_DIR or config.tmp_root()


def new_work_dir() -> Path:
    """요청 1건의 임시 폴더를 만든다."""
    return Path(tempfile.mkdtemp(prefix=PREFIX, dir=_root()))


def finish(work: Path | None) -> None:
    """요청을 끝낸다 — 임시 폴더를 지우고 슬롯을 놓는다."""
    try:
        if work is not None:
            shutil.rmtree(work, ignore_errors=True)
    finally:
        release()


def remove_stale() -> None:
    """이전 프로세스가 강제 종료돼 볼륨에 남은 작업 폴더를 지운다(emptyDir 는 컨테이너 재시작에 남는다). 기동 때만 부른다."""
    for d in Path(_root()).glob(f"{PREFIX}*"):
        shutil.rmtree(d, ignore_errors=True)


def _not_audio() -> ConvertError:
    """소리 없음·영상 트랙·깨짐·지원하지 않는 형식 — 같은 입력은 다시 해도 같다."""
    return ConvertError(422, "NOT_AUDIO")


def _run(cmd: list[str], work: Path, deadline: proc.Deadline) -> bytes:
    """ffmpeg·ffprobe 를 실행하고 표준 출력을 돌려준다.

    시그널 종료(OOM 등)·메모리·디스크 문제는 입력 탓이 아니므로 503 — 정상 녹음이 영구 실패로 굳지 않게 한다.
    """
    def on_fail(rc: int, stderr: bytes) -> ConvertError:
        if rc < 0 or any(m in stderr for m in _RESOURCE_ERRORS) or shutil.disk_usage(work).free < _MIN_FREE_BYTES:
            return unavailable()
        return _not_audio()

    try:
        return proc.run_capped(cmd, timeout=deadline.remaining(), cwd=work, on_fail=on_fail)
    except OSError as e:
        # 실행 파일 없음 등
        raise unavailable() from e


def _probe(path: Path, entries: str, limits: list[str], work: Path, deadline: proc.Deadline) -> dict:
    out = _run([config.FFPROBE_BIN, "-v", "error", *limits, "-show_entries", entries, "-of", "json", str(path)],
               work, deadline)
    try:
        return json.loads(out)
    except ValueError as e:
        # 성공으로 끝난 ffprobe 의 JSON 이 깨진 것은 디스크가 차서 출력이 잘린 것이다 — 입력 탓이 아니다
        raise unavailable() from e


def convert(src: Path, out: Path, deadline: proc.Deadline) -> int:
    """src 를 m4a(out)로 바꾸고 결과 길이(ms)를 돌려준다. 실패는 ConvertError(422·503·504)."""
    work = src.parent
    info = _probe(src, "stream=codec_type:stream_disposition=attached_pic", _INPUT_LIMITS, work, deadline)
    streams = info.get("streams", [])
    # 앨범 그림(attached_pic)은 영상 트랙으로 세지 않는다
    video = any(s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")
                for s in streams)
    if video or not any(s.get("codec_type") == "audio" for s in streams):
        raise _not_audio()
    # -t: 1GB 저비트레이트 원본(수백 시간)이 결과 파일을 한없이 키우지 않게, 상한을 살짝 넘긴 데서 자른다
    _run([config.FFMPEG_BIN, "-nostdin", "-hide_banner", "-loglevel", "error", *_INPUT_LIMITS, "-i", str(src),
          "-map", "0:a:0", "-vn", "-ac", "1", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart",
          "-t", str(config.AUDIO_MAX_SEC + 1), str(out)], work, deadline)
    # 길이는 결과 파일로 잰다 — 브라우저 녹음 webm 은 길이 정보가 없고 raw aac·일부 mp3 는 추정값이다
    try:
        duration_ms = round(float(_probe(out, "format=duration", [], work, deadline)["format"]["duration"]) * 1000)
    except (KeyError, ValueError):
        raise _not_audio() from None
    if duration_ms <= 0:
        raise _not_audio()
    if duration_ms > config.AUDIO_MAX_SEC * 1000:
        raise ConvertError(422, "TOO_LONG")
    return duration_ms
