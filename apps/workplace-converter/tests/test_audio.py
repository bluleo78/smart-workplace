"""`POST /convert/audio` 테스트 — 녹음 파일을 m4a 로 바꾼다(WP-3231).

앞부분(슬롯·크기·임시 파일 정리)은 ffmpeg 없이 가짜 변환 함수로 돌고, `engine` 마커 테스트는 실제 ffmpeg 로
만든 시험 소리를 쓴다(컨테이너 test 타깃에서만 실행).
"""
import json
import shutil
import subprocess
import sys
import tracemalloc

import pytest
from fastapi.testclient import TestClient

from app import config, main
from app.engines import audio, proc
from app.errors import ConvertError

AUTH = {"Authorization": "Internal secret"}
URL = "/convert/audio"


@pytest.fixture
def client():
    return TestClient(main.app)


@pytest.fixture
def work(tmp_path, monkeypatch):
    """변환 임시 폴더를 테스트 전용 빈 폴더로 바꾼다 — 끝난 뒤 비었는지 확인한다."""
    d = tmp_path / "audio-tmp"
    d.mkdir()
    monkeypatch.setattr(config, "AUDIO_TMP_DIR", str(d))
    return d


def _assert_clean(work):
    """임시 파일이 남지 않았고 변환 슬롯이 풀렸다."""
    assert list(work.iterdir()) == []
    assert audio.acquire()
    audio.release()


def _fake_convert(seen: dict):
    """원본을 기록하고 가짜 m4a 를 쓰는 변환 함수."""
    def fake(src, out, deadline):
        seen["data"] = src.read_bytes()
        out.write_bytes(b"m4a-bytes")
        return 1234
    return fake


def test_success_returns_m4a_and_duration_then_cleans(client, work, monkeypatch):
    seen: dict = {}
    monkeypatch.setattr(audio, "convert", _fake_convert(seen))
    r = client.post(URL, content=b"source", headers=AUTH)
    assert r.status_code == 200
    assert r.content == b"m4a-bytes"
    assert r.headers["content-type"] == "audio/mp4"
    assert r.headers["x-duration-ms"] == "1234"
    assert seen["data"] == b"source"
    _assert_clean(work)


def test_requires_internal_token(client, work):
    assert client.post(URL, content=b"x").status_code == 401


@pytest.mark.parametrize("error,status,code", [
    (ConvertError(422, "NOT_AUDIO"), 422, "NOT_AUDIO"),
    (ConvertError(504, "TIMEOUT"), 504, "TIMEOUT"),
    (RuntimeError("boom"), 500, "INTERNAL"),
])
def test_failure_cleans_up(client, work, monkeypatch, error, status, code):
    def fail(src, out, deadline):
        out.write_bytes(b"partial")
        raise error

    monkeypatch.setattr(audio, "convert", fail)
    r = client.post(URL, content=b"x", headers=AUTH)
    assert r.status_code == status
    assert r.json() == {"detail": {"code": code}}
    _assert_clean(work)


def test_busy_rejects_before_reading_body(client, work):
    """변환 중 두 번째 요청은 본문을 읽기 전에 429 — 1GB 본문이 겹쳐 볼륨이 차지 않게."""
    pulled = []

    def body():
        pulled.append(1)
        yield b"x"

    assert audio.acquire()
    try:
        r = client.post(URL, content=body(), headers=AUTH)
    finally:
        audio.release()
    assert r.status_code == 429
    assert r.json() == {"detail": {"code": "BUSY"}}
    # 본문을 안 읽은 연결은 다시 쓰지 않게 닫는다
    assert r.headers["connection"] == "close"
    assert pulled == []


@pytest.mark.parametrize("chunked", [False, True])
def test_body_is_streamed_to_disk(client, work, monkeypatch, chunked):
    """상한 초과는 413 이고 받다 만 파일이 남지 않는다(길이 선언이 없어도 실제 길이로 검사)."""
    called = []
    monkeypatch.setattr(audio, "convert", lambda *a: called.append(1))
    monkeypatch.setattr(config, "AUDIO_MAX_BYTES", 10)
    content = iter([b"x" * 6, b"x" * 6]) if chunked else b"x" * 11
    r = client.post(URL, content=content, headers=AUTH)
    assert r.status_code == 413
    assert r.json() == {"detail": {"code": "TOO_LARGE"}}
    assert called == []
    _assert_clean(work)


def test_stale_work_dirs_are_removed(work):
    """컨테이너만 재시작되면 볼륨에 남는 이전 작업 폴더를 지운다 — 다른 파일은 건드리지 않는다."""
    (work / "audio-dead").mkdir()
    (work / "audio-dead" / "in").write_bytes(b"x")
    (work / "keep").mkdir()
    audio.remove_stale()
    assert [p.name for p in work.iterdir()] == ["keep"]


def test_stderr_is_not_buffered_in_memory(tmp_path, caplog):
    """깨진 파일이 프레임마다 오류를 찍어도 stderr 를 메모리에 모으지 않고 앞·끝부분만 남긴다."""
    noisy = "import sys\nfor _ in range(20000): sys.stderr.write('e' * 1024)\nsys.exit(1)"
    tracemalloc.start()
    try:
        with pytest.raises(ConvertError) as e:
            audio._run([sys.executable, "-c", noisy], tmp_path, proc.Deadline(60))
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert e.value.code == "NOT_AUDIO"
    assert peak < 4 * 1024 * 1024  # 자식은 약 20MB 를 썼다
    assert 0 < caplog.text.count("e" * 100) and len(caplog.text) < 5000


def _run_failing(tmp_path, message: str) -> ConvertError:
    """stderr 에 message 를 남기고 양수 코드(1)로 끝나는 프로세스를 돌려 나온 오류를 돌려준다."""
    code = f"import sys; sys.stderr.write({message!r}); sys.exit(1)"
    with pytest.raises(ConvertError) as e:
        audio._run([sys.executable, "-c", code], tmp_path, proc.Deadline(60))
    return e.value


@pytest.mark.parametrize("message", [
    "[aac @ 0x55] Cannot allocate memory",
    "Error writing trailer of out.m4a: No space left on device",
    "input: Input/output error",
])
def test_resource_failure_with_positive_code_is_retryable(tmp_path, message):
    """ffmpeg 는 메모리·디스크 문제에도 양수 코드로 끝난다 — 정상 녹음이 NOT_AUDIO 로 굳지 않게 503."""
    error = _run_failing(tmp_path, message)
    assert (error.status, error.code) == (503, "UNAVAILABLE")


def test_resource_error_after_many_warnings_is_retryable(tmp_path):
    """디코드 경고가 잔뜩 찍힌 뒤에 나온 자원 오류도 놓치지 않는다 — stderr 끝부분도 본다."""
    error = _run_failing(tmp_path, "[aac @ 0x55] decode error\n" * 1000 + "Cannot allocate memory\n")
    assert (error.status, error.code) == (503, "UNAVAILABLE")


@pytest.mark.parametrize("size", [100, 500, 800, 1000])
def test_short_stderr_is_passed_once_and_whole(tmp_path, size):
    """앞·끝 보관분이 겹치지 않는다 — 1000바이트까지는 그대로 한 번만 넘긴다."""
    message = "".join(str(i % 10) for i in range(size))
    seen: list = []

    def on_fail(rc, stderr):
        seen.append(stderr)
        return ConvertError(422, "NOT_AUDIO")

    code = f"import sys; sys.stderr.write({message!r}); sys.exit(1)"
    with pytest.raises(ConvertError):
        proc.run_capped([sys.executable, "-c", code], timeout=60, cwd=tmp_path, on_fail=on_fail)
    assert seen == [message.encode()]


def test_bad_input_with_positive_code_is_not_audio(tmp_path):
    error = _run_failing(tmp_path, "input: Invalid data found when processing input")
    assert (error.status, error.code) == (422, "NOT_AUDIO")


STREAMS = b'{"streams": [{"codec_type": "audio"}]}'


@pytest.mark.parametrize("outputs,status,code", [
    ([b'{"streams": [{"codec'], 503, "UNAVAILABLE"),
    ([STREAMS, b"", b'{"format": {"dura'], 503, "UNAVAILABLE"),
    ([STREAMS, b"", b""], 503, "UNAVAILABLE"),
    # 온전한 출력에 길이가 없으면 소리가 없는 것이다
    ([STREAMS, b"", b'{"format": {}}'], 422, "NOT_AUDIO"),
    ([STREAMS, b"", b'{"format": {"duration": "N/A"}}'], 422, "NOT_AUDIO"),
])
def test_cut_off_probe_output_is_retryable(client, work, monkeypatch, outputs, status, code):
    """디스크가 차면 ffprobe 는 성공(0)으로 끝나고 출력만 잘린다 — 입력 탓(422)도 코드 결함(500)도 아니다."""
    remaining = iter(outputs)
    monkeypatch.setattr(proc, "run_capped", lambda *a, **k: next(remaining))
    r = client.post(URL, content=b"x", headers=AUTH)
    assert r.status_code == status
    assert r.json() == {"detail": {"code": code}}
    _assert_clean(work)


# ---- 실제 ffmpeg ----

def _ffmpeg(*args) -> None:
    subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *map(str, args)], check=True)


SINE = ["-f", "lavfi", "-i", "sine=frequency=440:duration=3"]


def _make(tmp_path, name, *args) -> bytes:
    """3초 sine 을 name 형식으로 만든다."""
    out = tmp_path / name
    _ffmpeg(*SINE, *args, out)
    return out.read_bytes()


def _stream(tmp_path, data: bytes) -> dict:
    """응답 m4a 를 ffprobe 로 읽어 첫 스트림 정보를 돌려준다."""
    p = tmp_path / "result.m4a"
    p.write_bytes(data)
    cp = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(p)],
                        check=True, capture_output=True)
    streams = json.loads(cp.stdout)["streams"]
    assert len(streams) == 1
    return streams[0]


def _post(client, data):
    return client.post(URL, content=data, headers=AUTH)


@pytest.mark.engine
def test_webm_to_m4a(client, work, tmp_path):
    r = _post(client, _make(tmp_path, "a.webm"))
    assert r.status_code == 200
    assert abs(int(r.headers["x-duration-ms"]) - 3000) < 100
    stream = _stream(tmp_path, r.content)
    assert stream["codec_name"] == "aac"
    assert stream["channels"] == 1
    _assert_clean(work)


@pytest.mark.engine
def test_webm_without_duration_is_ok(client, work, tmp_path):
    """브라우저 녹음처럼 길이 정보가 없는 webm(파이프 출력)도 받는다 — 길이는 결과 m4a 로 잰다."""
    cp = subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", *SINE, "-c:a", "libopus", "-f", "webm",
                         "pipe:1"], check=True, capture_output=True)
    r = _post(client, cp.stdout)
    assert r.status_code == 200
    assert abs(int(r.headers["x-duration-ms"]) - 3000) < 100


@pytest.mark.engine
@pytest.mark.parametrize("name", ["a.mp3", "a.m4a", "a.wav", "a.ogg", "a.flac", "a.aac"])
def test_each_format_is_accepted(client, work, tmp_path, name):
    r = _post(client, _make(tmp_path, name))
    assert r.status_code == 200
    assert abs(int(r.headers["x-duration-ms"]) - 3000) < 200


def _assert_not_audio(response, work):
    assert response.status_code == 422
    assert response.json() == {"detail": {"code": "NOT_AUDIO"}}
    _assert_clean(work)


@pytest.mark.engine
def test_text_named_mp3_is_422(client, work):
    _assert_not_audio(_post(client, "회의록 글 파일입니다\n".encode() * 100), work)


@pytest.mark.engine
def test_video_is_422(client, work, tmp_path):
    data = _make(tmp_path, "v.mp4", "-f", "lavfi", "-i", "testsrc=duration=3:size=64x64:rate=5",
                 "-c:v", "mpeg4", "-c:a", "aac")
    _assert_not_audio(_post(client, data), work)


@pytest.mark.engine
def test_video_without_sound_is_422(client, work, tmp_path):
    out = tmp_path / "v.mp4"
    _ffmpeg("-f", "lavfi", "-i", "testsrc=duration=1:size=64x64:rate=5", "-c:v", "mpeg4", out)
    _assert_not_audio(_post(client, out.read_bytes()), work)


@pytest.mark.engine
def test_cover_art_is_ok(client, work, tmp_path):
    """앨범 그림(attached_pic)은 영상 트랙이 아니다."""
    cover = tmp_path / "cover.png"
    _ffmpeg("-f", "lavfi", "-i", "color=c=red:size=64x64", "-frames:v", "1", cover)
    data = _make(tmp_path, "a.mp3", "-i", cover, "-map", "0:a", "-map", "1:v", "-c:v", "copy",
                 "-id3v2_version", "3", "-disposition:v", "attached_pic")
    r = _post(client, data)
    assert r.status_code == 200
    assert _stream(tmp_path, r.content)["codec_type"] == "audio"


@pytest.mark.engine
def test_too_long_is_422(client, work, tmp_path, monkeypatch):
    monkeypatch.setattr(config, "AUDIO_MAX_SEC", 2)
    r = _post(client, _make(tmp_path, "a.wav"))
    assert r.status_code == 422
    assert r.json() == {"detail": {"code": "TOO_LONG"}}
    _assert_clean(work)


@pytest.mark.engine
def test_truncated_m4a_is_422(client, work, tmp_path):
    """moov 가 끝에 있는 m4a 를 앞부분만 남기면 읽을 수 없다."""
    data = _make(tmp_path, "a.m4a")
    cut = data[: len(data) // 2]
    assert b"moov" not in cut
    _assert_not_audio(_post(client, cut), work)


@pytest.mark.engine
def test_playlist_cannot_read_other_files(client, work, tmp_path, monkeypatch):
    """다른 파일을 가리키는 재생 목록(ffconcat)은 소리로 받지 않는다 — 형식 허용 목록이 막는다.

    절대 경로는 concat 이 스스로 거부하므로, 작업 폴더에 실제로 있는 파일을 상대 이름으로 가리킨다.
    """
    secret = tmp_path / "secret.wav"
    _ffmpeg(*SINE, secret)
    playlist = b"ffconcat version 1.0\nfile secret.wav\n"
    # 대조: 제한 없이 열면 이 목록은 다른 파일의 소리를 읽어 낸다
    control = tmp_path / "list"
    control.write_bytes(playlist)
    subprocess.run(["ffprobe", "-v", "error", str(control)], check=True)

    new_work_dir = audio.new_work_dir

    def with_neighbor():
        d = new_work_dir()
        shutil.copy(secret, d / "secret.wav")
        return d

    monkeypatch.setattr(audio, "new_work_dir", with_neighbor)
    _assert_not_audio(_post(client, playlist), work)
