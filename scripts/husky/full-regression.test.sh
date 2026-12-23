#!/usr/bin/env sh
# 풀테스트 진짜 갈래 검증 (WP-3268) — 임시 git 저장소에서 full-regression.sh 를 FULL_REGRESSION_CMD 없이 돌려
#   1) 나눈 vitest 실행을 언제 띄우는지, 2) 결과에 따라 vitest 를 직접 도는지, 3) 단계별 시간·결과 요약이 찍히고 종료 코드가 그대로인지,
#   4) 끝까지 돌기(FULL_REGRESSION_KEEP_GOING=1)가 실패 뒤 단계도 돌고 첫 실패의 종료 코드를 지키는지(WP-3272)를 단언한다.
# PATH 앞에 가짜 gh·pnpm·node·sleep 을 둬 GitHub·빌드·테스트는 하나도 돌지 않는다(부른 순서는 한 파일에 남긴다).
# 락은 이미 잡은 것으로 본다(TEST_GATE_LOCK_HELD=1). 공유 기록을 건드리지 않게 PREPUSH_VERIFIED_FILE·FULL_REGRESSION_STAGES_FILE 은 임시 경로다.
#
# 사용: 리포지토리 루트에서 `sh scripts/husky/full-regression.test.sh`

set -e
HOOKS="$(cd "$(dirname "$0")" && pwd)"
. "$HOOKS/test-helpers.sh"

# 바깥 게이트(풀테스트·커밋 훅)가 남긴 값이 시험 대상에 새지 않게 끊는다.
unset FULL_REGRESSION_CMD FULL_REGRESSION_SCOPE FULL_REGRESSION_BASE FULL_REGRESSION_CI_VITEST FULL_REGRESSION_CI_VITEST_WAIT CI_VITEST_WAIT_SECONDS CI_VITEST_POLL_SECONDS
unset FULL_REGRESSION_KEEP_GOING PLAYWRIGHT_HTML_OPEN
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
# pnpm — 「pnpm test」(web vitest)는 VITEST_RC, 「pnpm test:e2e」는 E2E_RC, 「pnpm typecheck:e2e」는 TYPECHECK_E2E_RC 로 끝난다.
# DIRTY_IN_E2E=1 이면 E2E 도중 작업 트리를 바꾼다(WORK 저장소의 추적 파일에 한 줄 덧붙임).
# 「pnpm --filter @smart-workplace/mcp-tools-shared build」는 「pnpm build-shared」로 적고 BUILD_SHARED_RC, 「pnpm test:packages」는 PACKAGES_RC 로 끝난다(WP-3333).
# admin 폴더의 test:e2e 는 「pnpm admin-e2e」로 적고 ADMIN_E2E_RC 로 끝난다.
# E2E 두 종류가 받은 PLAYWRIGHT_HTML_OPEN 은 $CALLS.html 에 남긴다.
cat > "$TMP/bin/pnpm" <<'EOF'
#!/bin/sh
[ "$1" != test:e2e ] || echo "html=[$PLAYWRIGHT_HTML_OPEN]" >> "$CALLS.html"
if [ "$1" = test:e2e ] && [ "$(basename "$PWD")" = workplace-admin ]; then
  echo "pnpm admin-e2e" >> "$CALLS"
  exit "${ADMIN_E2E_RC:-0}"
fi
if [ "$*" = "--filter @smart-workplace/mcp-tools-shared build" ]; then
  echo "pnpm build-shared" >> "$CALLS"
  exit "${BUILD_SHARED_RC:-0}"
fi
echo "pnpm $1" >> "$CALLS"
case "$1" in
  test) exit "${VITEST_RC:-0}" ;;
  test:packages) exit "${PACKAGES_RC:-0}" ;;
  test:e2e)
    # INT_IN_E2E=1 이면 E2E 도중 Ctrl-C 를 흉내 낸다 — 락 안쪽 셸(과 그 서브셸)과 자신에게 INT 를 보내고, 자신은 받아 처리해 INT_E2E_RC 로 끝난다.
    # 프로세스 그룹에는 보내지 않는다: 안쪽 스크립트를 명령줄에 든 조상만 위로 이어지는 동안 모아, 바깥 셸부터 보낸다(서브셸이 먼저 죽으면 경합).
    if [ "${INT_IN_E2E:-0}" = 1 ]; then
      trap 'exit "${INT_E2E_RC:-130}"' INT
      pids=
      p=$PPID
      while ps -ww -o args= -p "$p" | grep -q print_time_summary; do
        pids="$p $pids"
        p=$(ps -o ppid= -p "$p" | tr -d ' ')
      done
      for p in $pids; do kill -INT "$p" && echo "int-sent" >> "$CALLS"; done
      kill -INT $$
    fi
    [ "${DIRTY_IN_E2E:-0}" = 0 ] || echo dirty >> "$WORK/apps/workplace-web/src/a.ts"
    exit "${E2E_RC:-0}"
    ;;
  typecheck:e2e) exit "${TYPECHECK_E2E_RC:-0}" ;;
esac
EOF
# node — 이미지 타입 검사만 IMAGE_TYPECHECK_RC 로 끝나고 나머지(flaky 기록)는 성공한다.
cat > "$TMP/bin/node" <<'EOF'
#!/bin/sh
[ "$1" != scripts/image-typecheck.mjs ] || exit "${IMAGE_TYPECHECK_RC:-0}"
exit 0
EOF
printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/sleep"
chmod +x "$TMP/bin/gh" "$TMP/bin/pnpm" "$TMP/bin/node" "$TMP/bin/sleep"

# ---- 저장소 준비 — 락 안쪽이 scripts/husky/… 를 상대 경로로 부르므로 스크립트를 복사해 커밋한다 ----
export WORK="$TMP/work"
git init -q -b main "$TMP/work"
cd "$TMP/work"
# root 는 빈 커밋 — 여기를 기준으로 잡으면 뒤의 모든 파일이 바뀐 것이라 범위가 full 이 된다.
git commit -qm root --allow-empty
git branch root
mkdir -p scripts/husky apps/workplace-web/src apps/workplace-admin apps/workplace-api
cp "$HOOKS"/*.sh scripts/husky/
printf 'a\n' > apps/workplace-web/src/a.ts
printf 'a\n' > apps/workplace-admin/a.ts
# 가짜 gradlew — 부른 것을 남기고 GRADLE_RC 로 끝난다.
cat > apps/workplace-api/gradlew <<'EOF'
#!/bin/sh
echo "gradlew" >> "$CALLS"
exit "${GRADLE_RC:-0}"
EOF
chmod +x apps/workplace-api/gradlew
git add -A
git commit -qm init
git branch base
printf 'b\n' > apps/workplace-web/src/b.ts
git add -A
git commit -qm web

# run_fr — 가짜 도구로 풀테스트를 돌려 out(출력)·rc(종료 코드)·summary(결과·시간 요약 줄)를 남긴다. 범위는 SCOPE(기본 web).
# KEEP_STAGES 를 주면 앞 회차의 통과 기록을 지우지 않고 이어 돈다.
run_fr() {
  rm -f "$CALLS" "$CALLS.dispatched" "$CALLS.html"
  [ -n "${KEEP_STAGES:-}" ] || rm -f "$FULL_REGRESSION_STAGES_FILE"
  rc=0
  out=$(PATH="$TMP/bin:$PATH" FULL_REGRESSION_SCOPE="${SCOPE-web}" sh scripts/husky/full-regression.sh 2>&1) || rc=$?
  summary=$(printf '%s\n' "$out" | grep '시간 요약:' || true)
  calls=$(cat "$CALLS" 2>/dev/null || true)
}
# seg <단계> — 시간 요약 줄에서 그 단계 칸만 떼어 낸다.
seg() {
  printf '%s\n' "$summary" | awk -F ' · ' -v k="$1" '{ for (i = 1; i <= NF; i++) if (index($i, k " ") == 1) print $i }'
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
check "요약: web-e2e 칸에는 덧붙임이 없다" "$(seg web-e2e)" "web-e2e " "CI 대기"
check "요약: web-vitest 그중 CI 대기" "$(seg web-vitest)" "초(그중 CI 대기 " "vitest 직접"
# CI 모드는 E2E 를 먼저 돌아 GitHub 가 끝날 시간을 번 뒤 web-vitest 단계(e2e 타입 검사 + 판정)를 돈다(WP-3272).
e2e_at=$(line_of 'pnpm test:e2e')
tc_at=$(line_of 'pnpm typecheck:e2e')
check "CI 모드 → web E2E 뒤에 e2e 타입 검사" "$([ -n "$e2e_at" ] && [ -n "$tc_at" ] && [ "$e2e_at" -lt "$tc_at" ] && echo ordered || echo "$calls")" "ordered"
check "요약: 합계" "$summary" "· 합계 " " 실패 "
check "단계마다 시간 줄" "$out" "[full-regression] 단계 시간: typecheck "

# ---- 2) 나눈 실행 실패 → 직접 돈다 ----
export SHARD_RESULT='completed failure'
run_fr
check "나눈 실행 실패 → 직접 돌아 종료 0" "rc=$rc" "rc=0"
check "vitest 를 한 번 직접 돈다" "n=$(count_of 'pnpm test')" "n=1"
check "요약의 web-vitest 칸에 직접 돈 시간" "$(seg web-vitest)" ", vitest 직접 " " 실패 "

# ---- 3) 직접 돈 vitest 도 실패 → 종료 코드 그대로, 요약은 찍힌다 ----
export VITEST_RC=1
run_fr
check "vitest 실패 → 종료 1" "rc=$rc" "rc=1"
check "실패해도 요약이 찍힌다" "$summary" "· 합계 "
check "요약에 실패 표시" "$summary" "· web-vitest 실패 "
check "단계 시간 줄에 실패 표시" "$(printf '%s\n' "$out" | grep '단계 시간: web-vitest')" "(실패)"
check "vitest 만 실패 → web-e2e 칸은 통과" "$(seg web-e2e)" "web-e2e 통과 " " 실패 "
unset VITEST_RC

# ---- 3-1) E2E 가 실패 → 그 종료 코드 그대로, CI 결과는 보지 않는다 ----
export E2E_RC=7
run_fr
check "E2E 실패 → 종료 코드 그대로" "rc=$rc" "rc=7"
check "E2E 실패 요약에는 CI 대기가 없다" "$summary" "· web-e2e 실패 " "CI 대기"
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
check "CI 모드 아님 → 덧붙임이 없다" "$summary" "· web-vitest " "CI 대기"
tc_at=$(line_of 'pnpm typecheck:e2e')
vt_at=$(line_of 'pnpm test')
e2e_at=$(line_of 'pnpm test:e2e')
check "CI 모드 아님 → e2e 타입 검사 · vitest · E2E 순서" "$([ -n "$tc_at" ] && [ -n "$vt_at" ] && [ -n "$e2e_at" ] && [ "$tc_at" -lt "$vt_at" ] && [ "$vt_at" -lt "$e2e_at" ] && echo ordered || echo "$calls")" "ordered"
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
check "건너뛴 단계는 요약에 건너뜀" "$summary" "· typecheck 건너뜀 · web-e2e 건너뜀 · web-vitest 건너뜀 · 합계 "
check "web-vitest 를 건너뛰면 띄우지 않는다" "x$calls" "x" "gh "

# ---- 6-2) vitest 만 실패 → web-e2e 는 통과, web-vitest 는 fail 로 따로 기록한다(WP-3272) ----
# stages — 단계 통과 기록 파일 내용.
export SHARD_RESULT='completed failure'
export VITEST_RC=1
run_fr
stages=$(cat "$FULL_REGRESSION_STAGES_FILE")
check "vitest 만 실패 → 종료 1" "rc=$rc" "rc=1"
check "web-e2e 는 pass 기록" "$stages" "pass web-e2e "
check "web-vitest 는 fail 기록" "$stages" "fail web-vitest " "pass web-vitest "
unset VITEST_RC

# ---- 6-3) 이어 돌면 E2E 는 건너뛰고 web-vitest 만 — 나눈 실행을 띄우고 그 결과를 쓴다 ----
export SHARD_RESULT='completed success'
KEEP_STAGES=1
run_fr
unset KEEP_STAGES
check "재개 회차 종료 0" "rc=$rc" "rc=0"
check "E2E 를 다시 돌지 않는다" "n=$(count_of 'pnpm test:e2e')" "n=0"
check "web-vitest 만 돌아도 나눈 실행을 띄운다" "n=$(count_of 'gh workflow run')" "n=1"
check "나눈 실행 결과를 써 직접 돌지 않는다" "n=$(count_of 'pnpm test')" "n=0"
check "요약: web-e2e 건너뜀" "$summary" "· web-e2e 건너뜀"

# ---- 6-4) E2E 실패로 vitest 를 판정하지 못한 회차는 web-vitest 를 통과로 남기지 않는다(WP-3272) ----
export E2E_RC=7
run_fr
unset E2E_RC
check "E2E 실패 → 종료 코드 그대로(재개 준비)" "rc=$rc" "rc=7"
check "web-vitest 통과 기록이 없다" "x$(cat "$FULL_REGRESSION_STAGES_FILE")" "fail web-e2e " "pass web-vitest "
unset FULL_REGRESSION_CI_VITEST
KEEP_STAGES=1
run_fr
unset KEEP_STAGES
export FULL_REGRESSION_CI_VITEST=1
check "CI 모드가 아닌 다음 회차에서 vitest 를 돈다" "n=$(count_of 'pnpm test')" "n=1"

# ---- 6-5) E2E 도중 작업 트리가 바뀜 → CI 결과를 쓰지 않고 직접 돌며 기록하지 않는다 ----
export DIRTY_IN_E2E=1
run_fr
unset DIRTY_IN_E2E
git checkout -q -- apps/workplace-web/src/a.ts
check "도중 변경 → vitest 직접" "n=$(count_of 'pnpm test')" "n=1"
check "도중 변경 → web-vitest 기록 없음" "x$(cat "$FULL_REGRESSION_STAGES_FILE" 2>/dev/null)" "x" " web-vitest "

# ---- 6-6) e2e 타입 검사 실패 → 그 종료 코드로 web-vitest 실패, vitest 판정은 하지 않는다 ----
export TYPECHECK_E2E_RC=5
run_fr
unset TYPECHECK_E2E_RC
check "타입 검사 실패 → 종료 코드 그대로" "rc=$rc" "rc=5"
check "타입 검사 실패 → web-vitest fail 기록" "$(cat "$FULL_REGRESSION_STAGES_FILE")" "fail web-vitest "
check "타입 검사 실패 → CI 대기 없음" "$(seg web-vitest)" "web-vitest 실패 " "CI 대기"

# ---- 7) 끝까지 돌기(WP-3272) — 여섯 단계가 모두 실패해도 끝까지 돌고, 종료 코드는 첫 실패의 것 ----
SCOPE=full
export SHARD_RESULT='completed failure'
export FULL_REGRESSION_KEEP_GOING=1
export IMAGE_TYPECHECK_RC=5 PACKAGES_RC=6 E2E_RC=7 VITEST_RC=1 ADMIN_E2E_RC=3 GRADLE_RC=4
run_fr
unset IMAGE_TYPECHECK_RC PACKAGES_RC E2E_RC VITEST_RC ADMIN_E2E_RC GRADLE_RC
check "모두 실패 → 종료 코드는 첫 실패" "rc=$rc" "rc=5"
check "모두 실패 → E2E·vitest·admin·gradle 까지 부른다" "e=$(count_of 'pnpm test:e2e') v=$(count_of 'pnpm test') a=$(count_of 'pnpm admin-e2e') g=$(count_of 'gradlew')" "e=1 v=1 a=1 g=1"
check "실패한 단계 줄" "$out" "[full-regression] 실패한 단계: typecheck packages web-e2e web-vitest admin-e2e api-gradle"
check "요약: 여섯 단계 모두 실패" "$summary" "· typecheck 실패 " " 통과 "
check "요약: api-gradle 실패" "$(seg api-gradle)" "api-gradle 실패 "

# ---- 7-1) E2E 만 실패 → 뒤 단계를 돌고, 검증 완료 트리는 기록하지 않는다 ----
SCOPE=
export FULL_REGRESSION_BASE=root
export SHARD_RESULT='completed success'
export E2E_RC=7
rm -f "$PREPUSH_VERIFIED_FILE"
run_fr
unset E2E_RC
check "E2E 만 실패 → 종료 코드 그대로" "rc=$rc" "rc=7"
check "E2E 만 실패 → admin·gradle 을 돈다" "a=$(count_of 'pnpm admin-e2e') g=$(count_of 'gradlew')" "a=1 g=1"
check "끝까지 돌기 → web·admin E2E 가 리포트 서버를 띄우지 않는다" "$(sort -u "$CALLS.html" | tr '\n' ' ')n=$(wc -l < "$CALLS.html" | tr -d ' ')" "html=[never] n=2"
check "요약: web-e2e 실패" "$summary" "· web-e2e 실패 "
check "요약: api-gradle 통과" "$summary" "· api-gradle 통과 "
check "실패 뒤에는 검증 완료 트리 파일이 없다" "$([ -e "$PREPUSH_VERIFIED_FILE" ] && echo exists || echo none)" "none"
check "실패 뒤에는 기록 안내가 없다" "$out" "실패한 단계: web-e2e" "검증 완료 트리 기록"

# ---- 7-2) 다시 띄우면 실패한 web-e2e 만 돈다 ----
KEEP_STAGES=1
run_fr
unset KEEP_STAGES
check "재개 회차 종료 0" "rc=$rc" "rc=0"
check "E2E 만 부른다" "[$calls]" "[pnpm test:e2e]"
check "web-vitest 를 건너뛰면 나눈 실행을 띄우지 않는다" "x$calls" "x" "gh workflow run"
check "나머지는 건너뜀" "$summary" "· typecheck 건너뜀 · packages 건너뜀 · web-e2e 통과 "
check "뒤 단계도 건너뜀" "$summary" "· web-vitest 건너뜀 · admin-e2e 건너뜀 · api-gradle 건너뜀 · 합계 "
check "성공 회차에는 실패한 단계 줄이 없다" "$out" "결과·시간 요약:" "실패한 단계"

# ---- 7-3) e2e 타입 검사만 실패 → vitest 판정까지 하고 web-vitest 는 fail ----
SCOPE=full
export SHARD_RESULT='completed failure'
export TYPECHECK_E2E_RC=2
run_fr
unset TYPECHECK_E2E_RC
check "타입 검사 실패 → vitest 도 돈다" "n=$(count_of 'pnpm test')" "n=1"
check "타입 검사 실패 → 종료 코드는 타입 검사의 것" "rc=$rc" "rc=2"
check "타입 검사 실패 → web-vitest fail 기록" "$(cat "$FULL_REGRESSION_STAGES_FILE")" "fail web-vitest " "pass web-vitest "

# ---- 7-4) 끝까지 돌기가 꺼져 있으면(없음·0) 첫 실패에서 멈춘다 ----
export SHARD_RESULT='completed success'
export E2E_RC=7
unset FULL_REGRESSION_KEEP_GOING
run_fr
check "KEEP_GOING 없음 → 종료 코드 그대로" "rc=$rc" "rc=7"
check "KEEP_GOING 없음 → 리포트 열기 설정을 건드리지 않는다" "$(cat "$CALLS.html")" "html=[]"
check "KEEP_GOING 없음 → 뒤 단계를 돌지 않는다" "a=$(count_of 'pnpm admin-e2e') g=$(count_of 'gradlew')" "a=0 g=0"
export FULL_REGRESSION_KEEP_GOING=0
run_fr
check "KEEP_GOING=0 → 종료 코드 그대로" "rc=$rc" "rc=7"
check "KEEP_GOING=0 → 뒤 단계를 돌지 않는다" "a=$(count_of 'pnpm admin-e2e') g=$(count_of 'gradlew')" "a=0 g=0"
unset E2E_RC FULL_REGRESSION_KEEP_GOING

# ---- 7-5) 끝까지 돌기여도 Ctrl-C 로 끊으면 다음 단계로 가지 않는다(WP-3272) ----
# 자식(pnpm)이 INT 를 스스로 처리하고 끝나면 bash 는 trap 이 없을 때 INT 를 무시하고 이어 돈다 — sh 가 bash 인 환경(macOS)도 확인한다.
mkdir "$TMP/bashsh"
SH_KINDS=sh
if command -v bash >/dev/null 2>&1; then
  ln -s "$(command -v bash)" "$TMP/bashsh/sh"
  SH_KINDS="sh bash"
fi
# 시험을 띄운 쪽이 INT 를 무시하게 해 두었으면(비대화 셸의 백그라운드 실행) 셸이 trap 할 수 없어 확인할 수 없다.
int_rc=0
sh -c 'trap "exit 9" INT; kill -INT $$; exit 0' || int_rc=$?
if [ "$int_rc" != 9 ]; then
  echo "건너뜀: INT 를 무시하는 환경이라 Ctrl-C 시험을 돌 수 없다"
  SH_KINDS=
fi
SCOPE=full
export FULL_REGRESSION_CI_VITEST=1
export FULL_REGRESSION_KEEP_GOING=1
export SHARD_RESULT='completed success'
export INT_IN_E2E=1
ORIG_PATH=$PATH
for kind in $SH_KINDS; do
  [ "$kind" != bash ] || PATH="$TMP/bashsh:$ORIG_PATH"
  for child_rc in 130 1; do
    export INT_E2E_RC=$child_rc
    run_fr
    label="$kind, 자식 종료 $child_rc"
    check "$label: 안쪽 셸에 INT 를 보냈다" "$calls" "int-sent"
    check "$label: 끊으면 종료 130" "rc=$rc" "rc=130"
    check "$label: admin·gradle 을 부르지 않는다" "a=$(count_of 'pnpm admin-e2e') g=$(count_of 'gradlew')" "a=0 g=0"
    check "$label: web-vitest 도 돌지 않는다" "n=$(count_of 'pnpm typecheck:e2e')" "n=0"
    check "$label: 끊긴 web-e2e 는 통과로 남지 않는다" "x$(cat "$FULL_REGRESSION_STAGES_FILE")" "pass typecheck " "pass web-e2e "
    check "$label: 요약에 끊긴 단계가 남는다" "$summary" "· web-e2e 중단 · 합계 "
  done
  PATH=$ORIG_PATH
done
unset INT_IN_E2E INT_E2E_RC FULL_REGRESSION_KEEP_GOING

# ---- 7-6) packages 만 실패(WP-3333) → 그 종료 코드로 뒤 단계를 돌고 fail 기록, 다시 띄우면 packages 만 돈다 ----
SCOPE=full
export FULL_REGRESSION_BASE=root
export FULL_REGRESSION_CI_VITEST=1
export SHARD_RESULT='completed success'
export FULL_REGRESSION_KEEP_GOING=1
export PACKAGES_RC=6
rm -f "$PREPUSH_VERIFIED_FILE"
run_fr
unset PACKAGES_RC
check "packages 실패 → 종료 코드 그대로" "rc=$rc" "rc=6"
check "packages 실패 → 뒤 단계를 돈다" "g=$(count_of 'gradlew')" "g=1"
check "packages 실패 → fail 기록" "$(cat "$FULL_REGRESSION_STAGES_FILE")" "fail packages "
check "packages 실패 → 검증 완료 트리 파일이 없다" "$([ -e "$PREPUSH_VERIFIED_FILE" ] && echo exists || echo none)" "none"
SCOPE=
KEEP_STAGES=1
run_fr
unset KEEP_STAGES
check "packages 재개 회차 종료 0" "rc=$rc" "rc=0"
check "packages 재개 → 빌드와 패키지 테스트만 부른다" "[$(printf '%s\n' "$calls" | tr '\n' ',')]" "[pnpm build-shared,pnpm test:packages,]"

# ---- 7-7) 공유 패키지 빌드 실패(WP-3333) → 낡은 dist 로 테스트하지 않고 그 코드로 실패 ----
SCOPE=full
export BUILD_SHARED_RC=8
run_fr
unset BUILD_SHARED_RC
check "빌드 실패 → 종료 코드 그대로" "rc=$rc" "rc=8"
check "빌드 실패 → 패키지 테스트를 돌지 않는다" "n=$(count_of 'pnpm test:packages')" "n=0"
check "빌드 실패 → packages fail 기록" "$(cat "$FULL_REGRESSION_STAGES_FILE")" "fail packages "

# ---- 7-8) 끝까지 돌기가 꺼져 있으면 packages 실패에서 멈춘다(WP-3333) ----
unset FULL_REGRESSION_KEEP_GOING
export PACKAGES_RC=6
run_fr
unset PACKAGES_RC
check "KEEP_GOING 없음 → packages 종료 코드 그대로" "rc=$rc" "rc=6"
check "KEEP_GOING 없음 → packages 뒤 E2E 를 돌지 않는다" "n=$(count_of 'pnpm test:e2e')" "n=0"

# ---- 7-9) 범위별 packages(WP-3333) — web 은 돌지 않고 admin 은 빌드 뒤에 돈다 ----
SCOPE=web
run_fr
check "web 범위 → 종료 0" "rc=$rc" "rc=0"
check "web 범위 → packages 를 돌지 않는다" "b=$(count_of 'pnpm build-shared') p=$(count_of 'pnpm test:packages')" "b=0 p=0"
SCOPE=admin
run_fr
check "admin 범위 → 종료 0" "rc=$rc" "rc=0"
check "admin 범위 → packages 를 한 번 돈다" "p=$(count_of 'pnpm test:packages')" "p=1"
build_at=$(line_of 'pnpm build-shared')
pkg_at=$(line_of 'pnpm test:packages')
check "공유 패키지 빌드가 패키지 테스트보다 먼저" "$([ -n "$build_at" ] && [ -n "$pkg_at" ] && [ "$build_at" -lt "$pkg_at" ] && echo ordered || echo "$calls")" "ordered"

# ---- 8) 시간 표기 ----
. "$HOOKS/duration.sh"
check "0초" "[$(format_duration 0)]" "[0초]"
check "45초" "[$(format_duration 45)]" "[45초]"
check "13분 40초" "[$(format_duration 820)]" "[13분 40초]"
check "75분 0초" "[$(format_duration 4500)]" "[75분 0초]"

finish
