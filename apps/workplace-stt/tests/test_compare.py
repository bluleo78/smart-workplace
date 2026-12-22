"""비교 스크립트(scripts/compare.py) 시험 — 가짜 엔진으로 결과 파일 모양만 확인한다."""
import importlib.util
import json
from pathlib import Path

_PATH = Path(__file__).resolve().parent.parent / "scripts" / "compare.py"


def _load():
    """scripts 는 패키지가 아니므로 경로로 모듈을 읽는다."""
    spec = importlib.util.spec_from_file_location("stt_compare", _PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_compare_writes_transcript_and_metrics(tmp_path):
    compare = _load()
    audio = tmp_path / "meeting.m4a"
    audio.write_bytes(b"not-really-audio")
    out = tmp_path / "out"

    assert compare.main([str(audio), "--out", str(out), "--engine", "fake"]) == 0

    txt = (out / "meeting.m4a.whispermlx.txt").read_text(encoding="utf-8")
    assert txt.splitlines()[0].startswith("[00:00:00] 화자 1: ")
    metrics = json.loads((out / "meeting.m4a.whispermlx.json").read_text(encoding="utf-8"))
    assert isinstance(metrics["seconds"], (int, float))
    assert isinstance(metrics["maxRssMb"], (int, float))
    assert metrics["utterances"] == 2
    assert metrics["engine"] == "fake"


def test_format_timestamp():
    assert _load().format_timestamp(3723500) == "01:02:03"
