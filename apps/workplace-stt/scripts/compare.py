"""변환 품질·시간 비교용 스크립트 — 소리 파일 하나를 변환기로 돌려 전문과 측정값을 파일로 남긴다.

CLOVA 같은 다른 서비스 결과와 나란히 비교하려는 것이다. 서버(API 키)와 무관하게 변환기만 만든다.
회의 내용은 화면에 출력하지 않고 파일로만 쓴다(기본 위치는 저장소 밖 ~/stt-compare).
"""
import argparse
import json
import os
import resource
import sys
import time
from pathlib import Path

# 앱 패키지(app.*)를 어디서 실행해도 읽도록 앱 폴더를 경로에 더한다.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import DEFAULT_MODEL, ENGINES, load_settings  # noqa: E402
from app.transcribe import make_transcriber  # noqa: E402


def format_timestamp(ms: int) -> str:
    """밀리초를 HH:MM:SS 로 바꾼다(소수 이하는 버림)."""
    total = ms // 1000
    return f"{total // 3600:02d}:{total % 3600 // 60:02d}:{total % 60:02d}"


def max_rss_mb() -> float:
    """이 프로세스의 최대 메모리(MB). ru_maxrss 단위가 macOS 는 바이트, Linux 는 KB 라 나눈다."""
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    divisor = 1024 * 1024 if sys.platform == "darwin" else 1024
    return round(rss / divisor, 1)


def _line(u: dict) -> str:
    """발화 한 줄. 화자가 없으면(화자 구분 안 함) 화자 표시를 뺀다."""
    prefix = f"[{format_timestamp(u['startMs'])}]"
    if u.get("speaker") is not None:
        prefix += f" 화자 {u['speaker']}:"
    return f"{prefix} {u['text']}"


def main(argv: list[str] | None = None) -> int:
    """소리 파일을 변환해 <out>/<파일 이름>.<엔진>.txt 와 .json 을 쓴다(fake 는 whispermlx 이름을 쓴다)."""
    p = argparse.ArgumentParser(description="소리 파일을 변환해 전문과 측정값을 남긴다")
    p.add_argument("audio", type=Path, help="소리 파일")
    p.add_argument("--out", type=Path, default=Path.home() / "stt-compare", help="결과 폴더(기본 ~/stt-compare)")
    p.add_argument("--model", default=DEFAULT_MODEL)
    p.add_argument("--language", default="ko")
    p.add_argument("--speakers", type=int, default=None, help="화자 수(모르면 생략)")
    p.add_argument("--engine", choices=ENGINES, default=ENGINES[0])
    args = p.parse_args(argv)

    if not args.audio.is_file():
        print(f"파일이 없다: {args.audio.name}", file=sys.stderr)
        return 2

    # 서버와 같은 설정(화자 구분 토큰·스레드 수·길이 한도)으로 재도록 같은 길로 만든다. 요청을 받지 않으므로 키는 자리값이다.
    settings = load_settings(
        {**os.environ, "STT_API_KEY": "unused", "STT_ENGINE": args.engine, "STT_MODEL": args.model}
    )
    transcriber = make_transcriber(settings)

    started = time.perf_counter()
    result = transcriber.transcribe(args.audio, args.language, args.speakers)
    seconds = round(time.perf_counter() - started, 2)

    args.out.mkdir(parents=True, exist_ok=True)
    suffix = "whispermlx" if args.engine == "fake" else args.engine
    base = args.out / f"{args.audio.name}.{suffix}"  # 확장자가 겹치므로 문자열로 이어 붙인다
    Path(f"{base}.txt").write_text("\n".join(_line(u) for u in result.utterances) + "\n", encoding="utf-8")
    metrics = {
        "file": args.audio.name,
        "engine": args.engine,
        "model": args.model,
        "seconds": seconds,
        "maxRssMb": max_rss_mb(),
        "diarized": result.diarized,
        "utterances": len(result.utterances),
    }
    Path(f"{base}.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    # 전문은 출력하지 않고 측정값만 보여준다.
    print(json.dumps(metrics, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
