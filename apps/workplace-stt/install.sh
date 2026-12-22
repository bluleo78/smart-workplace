#!/usr/bin/env bash
# 사내 Mac(Apple Silicon)에 음성 변환 서버를 설치하고 로그인 때 자동으로 뜨게 한다.
# 다시 실행해도 안전하다 — 이미 있는 키(~/.config/genia-stt/env)는 그대로 둔다.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF_DIR="$HOME/.config/genia-stt"
ENV_FILE="$CONF_DIR/env"
LABEL="kr.iacloud.genia-stt"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/genia-stt.log"
PORT=6100

# 1) macOS·Apple Silicon 이 아니면 중단 — whispermlx 가 거기서만 돈다.
if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
  echo "macOS(Apple Silicon)에서만 설치할 수 있다." >&2
  exit 1
fi

# 2) uv·ffmpeg 확인 — 자동 설치는 하지 않고 안내만 한다.
if ! command -v uv >/dev/null 2>&1; then
  echo "uv 가 없다. 먼저 설치한다: brew install uv" >&2
  exit 1
fi
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "ffmpeg 가 없다. 먼저 설치한다: brew install ffmpeg" >&2
  exit 1
fi

# 3) 의존성 설치(잠금 파일 그대로).
cd "$APP_DIR"
uv sync --extra mac --frozen

# 4) 환경 파일 — 없을 때만 만든다. 키는 화면에 출력하지 않는다.
mkdir -p "$CONF_DIR"
if [ ! -f "$ENV_FILE" ]; then
  "$APP_DIR/scripts/write_env.sh" "$ENV_FILE" "$HOME/Library/Application Support/genia-stt"
fi
chmod 600 "$ENV_FILE"

# 5) 모델을 미리 받아 첫 변환이 오래 걸리지 않게 한다. 모델 이름은 환경 파일의 STT_MODEL(없으면 기본값)을 따른다.
MODEL="$(set -a; . "$ENV_FILE"; printf '%s' "${STT_MODEL:-large-v3-turbo}")"
STT_MODEL="$MODEL" uv run python -c "import os, whispermlx; whispermlx.load_model(os.environ['STT_MODEL'], device='cpu')"

# 6) LaunchAgent — 로그인 때 시작하고 죽으면 다시 띄운다.
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$APP_DIR/run.sh</string>
  </array>
  <key>WorkingDirectory</key><string>$APP_DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF

# 7) 이미 올라와 있으면 내리고 다시 올린다.
DOMAIN="gui/$(id -u)"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
# bootout 은 비동기라, 옛 작업이 사라질 때까지(최대 약 5초) 기다린 뒤 bootstrap 한다.
for _ in $(seq 1 10); do
  if ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
launchctl bootstrap "$DOMAIN" "$PLIST"

# 8) 뜰 때까지 기다리며 healthz 를 확인한다. 서버는 뜰 때 변환 모델을 먼저 올리므로(처음엔 수십 초~몇 분) 최대 5분 기다린다.
for _ in $(seq 1 300); do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
    echo "설치 완료 — http://127.0.0.1:$PORT/healthz 응답 확인"
    echo "키는 $ENV_FILE 에 있다(README 의 '키 보기' 참고)."
    exit 0
  fi
  sleep 1
done
echo "서버가 뜨지 않았다. 로그를 본다: $LOG" >&2
exit 1
