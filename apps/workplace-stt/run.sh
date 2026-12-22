#!/usr/bin/env bash
# LaunchAgent 가 부르는 실행 스크립트 — 환경 파일(키 등)을 읽고 서버를 띄운다.
# 키를 plist 에 적지 않으려고 이렇게 나눴다.
set -euo pipefail

# launchd 는 PATH 가 짧아 Homebrew 의 uv·ffmpeg 를 못 찾는다 — 먼저 더한다.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$HOME/.config/genia-stt/env"

# 환경 파일이 없으면 이유를 알리고 멈춘다(set -e 의 모호한 실패 대신).
if [ ! -f "$ENV_FILE" ]; then
  echo "환경 파일이 없다: $ENV_FILE — install.sh 를 먼저 실행한다." >&2
  exit 1
fi

# 환경 파일의 변수를 모두 내보낸다.
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

cd "$APP_DIR"
exec uv run uvicorn app.main:app --host 127.0.0.1 --port 6100
