#!/usr/bin/env bash
# genia-works work-loop 실행기 — AI 신원을 고르고(필수)
# 자동 압축 임계값을 낮춘 Claude Code 세션에서 `/loop /genia-works:work-loop <프로젝트>` 를 띄운다.
#
# 사용법: ./work-loop.sh [-a <AI 이름>] [-p <프로젝트 키>] [-C <저장소 폴더>] [-c <압축 %>]
#   -a  AI 이름(~/.genia-works/keys 에 등록한 것). 없으면 목록에서 고른다
#   -p  프로젝트 키(기본 WP)
#   -C  work-loop 를 돌릴 저장소 폴더(기본 이 스크립트가 있는 저장소). 저장소 하나에는 work-loop 하나만 돈다
#   -c  CLAUDE_AUTOCOMPACT_PCT_OVERRIDE 값(기본 40, 기본 임계값보다 낮출 때만 효과)
# GH_TOKEN 등 다른 환경변수는 그대로 넘어간다(PR 흐름 준비는 플러그인 README 「PR 흐름 준비」).
set -euo pipefail

KEYS_DIR="$HOME/.genia-works/keys"
agent="" project="WP" repo="$(cd "$(dirname "$0")" && pwd)" pct="40"

usage() { sed -n '5,10p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

while getopts "a:p:C:c:q:Qh" opt; do
  case "$opt" in
    a) agent="$OPTARG" ;;
    p) project="$OPTARG" ;;
    C) repo="$OPTARG" ;;
    c) pct="$OPTARG" ;;
    q|Q) ;; # 폐기된 대기열 옵션(WP-2708) — 예전 호출이 깨지지 않게 받고 무시한다
    h) usage 0 ;;
    *) usage 2 ;;
  esac
done

# 압축 %는 1~100 정수만 받는다(문서 범위)
[[ "$pct" =~ ^[0-9]+$ ]] && (( pct >= 1 && pct <= 100 )) || { echo "압축 % 는 1~100 사이 정수여야 합니다: $pct" >&2; exit 2; }

# 저장소 확인 — work-loop 는 git 저장소의 main 작업 폴더를 기준으로 돈다
repo=$(cd "$repo" && git rev-parse --show-toplevel 2>/dev/null) || { echo "git 저장소가 아닙니다: $repo" >&2; exit 2; }

# 1. AI 선택 — 등록된 키 파일 이름이 곧 AI 이름(gw-keys list 와 같은 기준: me 예약, 허용 문자만)
agents=()
if [[ -d "$KEYS_DIR" ]]; then
  for f in "$KEYS_DIR"/*; do
    n=${f##*/}
    [[ -f "$f" && "$n" != "me" && "$n" =~ ^[A-Za-z0-9._@-]+$ ]] && agents+=("$n")
  done
fi
(( ${#agents[@]} > 0 )) || { echo "등록된 AI 키가 없습니다. claude 에서 /genia-works:login 으로 먼저 등록하세요" >&2; exit 2; }

if [[ -n "$agent" ]]; then
  [[ " ${agents[*]} " == *" $agent "* ]] || { echo "등록되지 않은 AI 입니다: $agent (등록: ${agents[*]})" >&2; exit 2; }
else
  echo "실행할 AI 를 고르세요:"
  PS3="번호> "
  select a in "${agents[@]}"; do
    [[ -n "${a:-}" ]] && { agent="$a"; break; }
    echo "목록의 번호를 고르세요"
  done
  [[ -n "$agent" ]] || exit 1
fi

# 2. 실행
cmd="/loop /genia-works:work-loop $project"

echo
echo "AI: $agent · 프로젝트: $project · 자동 압축: ${pct}%"
echo "폴더: $repo"
echo "명령: $cmd"
echo

cd "$repo"
export GENIA_WORKS_AS="$agent"
export CLAUDE_AUTOCOMPACT_PCT_OVERRIDE="$pct"
# 사람이 지켜보지 않는 세션이라는 표시 — genia-works 플러그인이 확인 창(ask)을 창 대신 거절로 바꾼다(WP-1398).
export GENIA_WORKS_UNATTENDED=1
exec claude --permission-mode bypassPermissions "$cmd"
