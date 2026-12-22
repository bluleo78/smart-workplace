#!/usr/bin/env bash
# 환경 파일을 만든다 — install.sh 가 부르고, 시험도 같은 스크립트를 부른다.
# 이 파일은 run.sh 가 셸로 읽으므로(source) 값은 모두 작은따옴표로 감싼다(공백·$·"·` 가 있어도 깨지지 않게, 값 속 작은따옴표는 '\'' 로 이스케이프).
# 사용: write_env.sh <환경 파일 경로> <데이터 폴더>   — 키는 무작위로 만들며 출력하지 않는다.
set -euo pipefail

ENV_FILE="$1"
DATA_DIR="$2"

# 작은따옴표 안에 넣을 수 있게 값 속 ' 를 '\'' 로 바꾼다.
QUOTE="'\\''"
QUOTED_DIR="'${DATA_DIR//\'/$QUOTE}'"

umask 077
{
  echo "STT_API_KEY='$(openssl rand -hex 32)'"
  echo "STT_ENGINE='whispermlx'"
  echo "STT_DATA_DIR=$QUOTED_DIR"
  echo "# 화자 구분을 쓰려면 Hugging Face 토큰을 아래에 적는다(값은 작은따옴표로 감싼다, README 참고)."
  echo "# STT_HF_TOKEN=''"
} > "$ENV_FILE"
