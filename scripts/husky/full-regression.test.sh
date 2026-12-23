#!/usr/bin/env sh
# 풀테스트 진짜 갈래 검증 (WP-3268) — 임시 git 저장소에서 full-regression.sh 를 FULL_REGRESSION_CMD 없이 돌려
#   1) 나눈 vitest 실행을 언제 띄우는지, 2) 결과에 따라 vitest 를 직접 도는지, 3) 단계별 시간·시간 요약이 찍히고 종료 코드가 그대로인지를 단언한다.
# PATH 앞에 가짜 gh·pnpm·node·sleep 을 둬 GitHub·빌드·테스트는 하나도 돌지 않는다(부른 순서는 한 파일에 남긴다).
# 락은 이미 잡은 것으로 본다(TEST_GATE_LOCK_HELD=1). 공유 기록을 건드리지 않게 PREPUSH_VERIFIED_FILE·FULL_REGRESSION_STAGES_FILE 은 임시 경로다.
#
# 사용: 리포지토리 루트에서 `sh scripts/husky/full-regression.test.sh`

set -e
HOOKS="$(cd "$(dirname "$0")" && pwd)"
. "$HOOKS/test-helpers.sh"

# 바깥 게이트(풀테스트·커밋 훅)가 남긴 값이 시험 대상에 새지 않게 끊는다.
unset FULL_REGRESSION_CMD FULL_REGRESSION_SCOPE FULL_REGRESSION_BASE FULL_REGRESSION_CI_VITEST FULL_REGRESSION_CI_VITEST_WAIT CI_VITEST_WAIT_SECONDS CI_VITEST_POLL_SECONDS
unset TEST_GATE_LOCK_HELD_PATH GENIA_WORKS_AGENT_DIR

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export TEST_GATE_LOCK_HELD=1
export PREPUSH_VERIFIED_FILE="$TMP/verified"
export FULL_REGRESSION_STAGES_FILE="$TMP/stages"
export CALLS="$TMP/calls"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

# ---- 가짜 도구 ----
mkdir "$TMP/bin"
# gh — 나눈 실행은 띄우기 전에는 없고, 띄운 뒤에는 SHARD_RESULT 다. main CI 실행은 늘 없다. GH_FAIL=1 이면 모두 실패한다.
cat > "$TMP/bin/gh" <<'EOF'
#!/bin/sh
echo "gh $1 $2" >> "$CALLS"
[ "${GH_FAIL:-0}" = 0 ] || { echo "HTTP 403"; exit 1; }
case "$*" in
  'workflow run'*) : > "$CALLS.dispatched" ;;
  *web-vitest-shards.yml*) if [ -e "$CALLS.dispatched" ]; then echo "$SHARD_RESULT"; else echo "null null"; fi ;;
  *) echo "null null" ;;
esac
EOF
# pnpm — 「pnpm test」(web vitest)는 VITEST_RC, 「pnpm test:e2e」는 E2E_RC 로 끝난다.
cat > "$TMP/bin/pnpm" <<'EOF'
#!/bin/sh
echo "pnpm $1" >> "$CALLS"
case "$1" in
  test) exit "${VITEST_RC:-0}" ;;
  test:e2e) exit "${E2E_RC:-0}" ;;
esac
EOF
printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/node"
printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/sleep"
chmod +x "$TMP/bin/gh" "$TMP/bin/pnpm" "$TMP/bin/node" "$TMP/bin/sleep"

# ---- 저장소 준비 — 락 안쪽이 scripts/husky/… 를 상대 경로로 부르므로 스크립트를 복사해 커밋한다 ----
git init -q -b main "$TMP/work"
cd "$TMP/work"
mkdir -p scripts/husky apps/workplace-web/src
cp "$HOOKS"/*.sh scripts/husky/
printf 'a\n' > apps/workplace-web/src/a.ts
git add -A
git commit -qm init
git branch base
printf 'b\n' > apps/workplace-web/src/b.ts
git add -A
git commit -qm web

# run_fr — 가짜 도구로 풀테스트를 돌려 out(출력)·rc(종료 코드)·summary(시간 요약 줄)를 남긴다. 범위는 SCOPE(기본 web).
# KEEP_STAGES 를 주면 앞 회차의 통과 기록을 지우지 않고 이어 돈다.
run_fr() {
  rm -f "$CALLS" "$CALLS.dispatched"
  [ -n "${KEEP_STAGES:-}" ] || rm -f "$FULL_REGRESSION_STAGES_FILE"
  rc=0
  out=$(PATH="$TMP/bin:$PATH" FULL_REGRESSION_SCOPE="${SCOPE-web}" sh scripts/husky/full-regression.sh 2>&1) || rc=$?
  summary=$(printf '%s\n' "$out" | grep '시간 요약:' || true)
  calls=$(cat "$CALLS" 2>/dev/null || true)
}
# line_of <부른 명령> — 그 명령을 처음 부른 순번(안 불렀으면 빈 출력).
line_of() {
  grep -nx "$1" "$CALLS" | head -1 | cut -d: -f1
}
# count_of <부른 명령> — 그 명령을 부른 횟수.
count_of() {
  grep -cx "$1" "$CALLS" || true
}

# ---- 1) CI 모드 + 나눈 실행 성공 ----
export FULL_REGRESSION_CI_VITEST=1
export SHARD_RESULT='completed success'
run_fr
check "나눈 실행 성공 → 종료 0" "rc=$rc" "rc=0"
dispatched=$(line_of 'gh workflow run')
first_pnpm=$(grep -n '^pnpm ' "$CALLS" | head -1 | cut -d: -f1)
check "나눈 실행을 첫 pnpm 보다 먼저 띄운다" "$([ -n "$dispatched" ] && [ "$dispatched" -lt "$first_pnpm" ] && echo before || echo "$calls")" "before"
check "vitest 를 직접 돌지 않는다" "n=$(count_of 'pnpm test')" "n=0"
check "요약: 락 대기" "$summary" "락 대기 "
check "요약: typecheck" "$summary" "· typecheck "
check "요약: web-vitest" "$summary" "· web-vitest "
check "요약: web-e2e 와 CI 대기" "$summary" "· web-e2e "
check "요약: 그중 CI 대기" "$summary" "초(그중 CI 대기 " "vitest 직접"
check "요약: 합계" "$summary" "· 합계 " "(실패)"
check "단계마다 시간 줄" "$out" "[full-regression] 단계 시간: typecheck "

# ---- 2) 나눈 실행 실패 → 직접 돈다 ----
export SHARD_RESULT='completed failure'
run_fr
check "나눈 실행 실패 → 직접 돌아 종료 0" "rc=$rc" "rc=0"
check "vitest 를 한 번 직접 돈다" "n=$(count_of 'pnpm test')" "n=1"
check "요약에 직접 돈 시간" "$summary" ", vitest 직접 " "(실패)"

# ---- 3) 직접 돈 vitest 도 실패 → 종료 코드 그대로, 요약은 찍힌다 ----
export VITEST_RC=1
run_fr
check "vitest 실패 → 종료 1" "rc=$rc" "rc=1"
check "실패해도 요약이 찍힌다" "$summary" "· 합계 "
check "요약에 실패 표시" "$summary" "(실패)"
check "단계 시간 줄에 실패 표시" "$(printf '%s\n' "$out" | grep '단계 시간: web-e2e')" "(실패)"
unset VITEST_RC

# ---- 3-1) E2E 가 실패 → 그 종료 코드 그대로, CI 결과는 보지 않는다 ----
export E2E_RC=7
run_fr
check "E2E 실패 → 종료 코드 그대로" "rc=$rc" "rc=7"
check "E2E 실패 요약에는 CI 대기가 없다" "$summary" "(실패)" "CI 대기"
unset E2E_RC

# ---- 4) 띄우기 실패 + 조회 실패 → 직접 돈다 ----
export GH_FAIL=1
run_fr
check "gh 실패 → 직접 돌아 종료 0" "rc=$rc" "rc=0"
check "띄우지 못한 이유를 남긴다" "$out" "나눈 실행을 띄우지 못했다"
check "gh 실패 → vitest 직접" "n=$(count_of 'pnpm test')" "n=1"
unset GH_FAIL

# ---- 5) CI 모드가 아님 → gh 를 부르지 않는다 ----
unset FULL_REGRESSION_CI_VITEST
run_fr
check "CI 모드 아님 → 종료 0" "rc=$rc" "rc=0"
check "CI 모드 아님 → vitest 를 한 번 직접 돈다" "n=$(count_of 'pnpm test')" "n=1"
check "CI 모드 아님 → gh 를 부르지 않는다" "x$calls" "pnpm " "gh "
check "CI 모드 아님 → web-e2e 에 덧붙임이 없다" "$summary" "· web-e2e " "CI 대기"
export FULL_REGRESSION_CI_VITEST=1

# ---- 6) 작업 트리가 더러우면 띄우지 않는다 ----
printf 'dirty\n' >> apps/workplace-web/src/a.ts
run_fr
git checkout -q -- apps/workplace-web/src/a.ts
check "더러운 트리 → vitest 를 한 번 직접 돈다" "n=$(count_of 'pnpm test')" "n=1"
check "더러운 트리 → 띄우지 않는다" "x$calls" "pnpm " "gh workflow run"

# ---- 6-1) 앞 회차에 통과해 건너뛴 단계 → 요약에 건너뜀, 띄우지 않는다 ----
export SHARD_RESULT='completed success'
export FULL_REGRESSION_BASE=base
SCOPE=
run_fr
KEEP_STAGES=1
run_fr
unset KEEP_STAGES
check "건너뛴 회차 종료 0" "rc=$rc" "rc=0"
check "건너뛴 단계는 요약에 건너뜀" "$summary" "· typecheck 건너뜀 · web-vitest 건너뜀 · web-e2e 건너뜀 · 합계 "
check "web-e2e 를 건너뛰면 띄우지 않는다" "x$calls" "x" "gh "

# ---- 7) 시간 표기 ----
. "$HOOKS/duration.sh"
check "0초" "[$(format_duration 0)]" "[0초]"
check "45초" "[$(format_duration 45)]" "[45초]"
check "13분 40초" "[$(format_duration 820)]" "[13분 40초]"
check "75분 0초" "[$(format_duration 4500)]" "[75분 0초]"

finish
