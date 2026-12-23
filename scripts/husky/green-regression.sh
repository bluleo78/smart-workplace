#!/usr/bin/env sh
# 검토자(워크플로우 roles 의 lead)의 풀테스트 — `pnpm test:green` (WP-2708).
# green 워크트리(main 의 정한 커밋에 detach)에서 돌린다. 기준은 origin/green: green 은 이미 전체 검사를 통과한 커밋이라
#   그 뒤 바뀐 앱만 돌면 되고, web vitest 는 시작 커밋의 GitHub Actions 결과(4분할 실행 → main CI)로 대신한다(full-regression.sh 의 FULL_REGRESSION_BASE·FULL_REGRESSION_CI_VITEST).
# (WP-2708) 예전에는 이 명령이 .work-loop/project.md 3절에 있었다 — 플러그인이 그 파일을 읽지 않도록 저장소 스크립트로 뗐다.
# 규칙·범위·단계별 재개·실패 테스트 단독 재실행은 docs/ops/green-regression.md.
#
# 환경변수 — 이미 설정된 값(비어 있지 않은)은 덮어쓰지 않는다. 나머지 FULL_REGRESSION_* 는 full-regression.sh 머리 주석 참고.
#   FULL_REGRESSION_BASE      — 기본 origin/green
#   FULL_REGRESSION_CI_VITEST — 기본 1
#   FULL_REGRESSION_KEEP_GOING — 기본 1: 한 단계가 실패해도 끝까지 돌아 실패를 한 번에 드러낸다(WP-3272). 0 이면 첫 실패에서 멈춘다
#   GREEN_REGRESSION_TARGET   — 대신 실행할 스크립트(테스트 전용, 기본 같은 폴더의 full-regression.sh)
# 인자는 그대로 full-regression.sh 에 넘긴다.

set -e

HOOK_DIR=$(dirname "$0")

FULL_REGRESSION_BASE=${FULL_REGRESSION_BASE:-origin/green}
FULL_REGRESSION_CI_VITEST=${FULL_REGRESSION_CI_VITEST:-1}
FULL_REGRESSION_KEEP_GOING=${FULL_REGRESSION_KEEP_GOING:-1}
export FULL_REGRESSION_BASE FULL_REGRESSION_CI_VITEST FULL_REGRESSION_KEEP_GOING

exec sh "${GREEN_REGRESSION_TARGET:-$HOOK_DIR/full-regression.sh}" "$@"
