#!/usr/bin/env sh
# 지난 테스트 찌꺼기 정리 검증 (WP-2702) — 임시 git 저장소(+ bare 원격)에서
#   1) clear_test_residue 가 e2e 결과·api 임시 경로만 지우고(탐색·TC 스크린샷 폴더는 남기고) 옆 산출물은 남기는지, 2) 지울 것이 없으면 조용히 0 인지,
#   3) full-regression.sh 가 단계(가짜 회귀) 전에 끊긴 실행의 Playwright trace 를 지우는지, 4) 진짜 회귀가 도는 락 안쪽 스크립트도 첫 단계 전에
#   같은 정리를 부르는지(락 안쪽 스크립트를 떼어 첫 단계 앞까지만 돌려) 단언한다.
# 공유 기록을 건드리지 않게 PREPUSH_VERIFIED_FILE·FULL_REGRESSION_STAGES_FILE 은 늘 임시 경로다.
#
# 사용: 리포지토리 루트에서 `sh scripts/husky/test-residue.test.sh`

set -e
HOOKS="$(cd "$(dirname "$0")" && pwd)"
. "$HOOKS/test-helpers.sh"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export PREPUSH_VERIFIED_FILE="$TMP/verified"
export FULL_REGRESSION_STAGES_FILE="$TMP/stages"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

git init -q --bare "$TMP/remote.git"
git init -q -b main "$TMP/work"
cd "$TMP/work"
git remote add origin "$TMP/remote.git"
printf '.claude/worktrees/\n' > .git/info/exclude
mkdir -p apps/workplace-web/src
printf 'a\n' > apps/workplace-web/src/a.ts
git add -A
git commit -qm init
git push -q origin main
git fetch -q origin

# make_residue — 지워질 경로와 지워지면 안 되는 옆 파일을 만든다.
make_residue() {
  mkdir -p test-results/e2e test-results/e2e-admin test-results/exploratory/x test-results/tc/x apps/workplace-api/build/test-storage/worker-0 apps/workplace-api/build/test-transfer-tmp/worker-0
  mkdir -p apps/workplace-api/build/classes apps/workplace-web/playwright-report
  : > test-results/e2e/x
  : > test-results/e2e-admin/x
  : > test-results/e2e-report.json
  : > test-results/exploratory/x/keep
  : > test-results/tc/x/keep
  : > apps/workplace-api/build/test-storage/worker-0/x
  : > apps/workplace-api/build/test-transfer-tmp/worker-0/x
  : > apps/workplace-api/build/classes/keep
  : > apps/workplace-web/playwright-report/keep
}

# make_trace — 끊긴 실행이 남긴 Playwright trace 를 만든다.
make_trace() {
  mkdir -p test-results/e2e/.playwright-artifacts-0/traces
  : > test-results/e2e/.playwright-artifacts-0/traces/x
}

# ---- 1) 대상 경로는 지우고 옆 파일은 남긴다 ----
. "$HOOKS/test-residue.sh"
make_residue
out=$(clear_test_residue)
gone=
[ -e test-results/e2e ] || gone="$gone e2e"
[ -e test-results/e2e-admin ] || gone="$gone e2e-admin"
[ -e test-results/e2e-report.json ] || gone="$gone json"
[ -e apps/workplace-api/build/test-storage ] || gone="$gone storage"
[ -e apps/workplace-api/build/test-transfer-tmp ] || gone="$gone transfer"
check "대상 경로가 모두 사라진다" "$gone" "e2e e2e-admin json storage transfer"
check "탐색 스크린샷 폴더는 남는다" "$(ls test-results/exploratory/x)" "keep"
check "TC 스크린샷 폴더는 남는다" "$(ls test-results/tc/x)" "keep"
check "옆 파일(build/classes)은 남는다" "$(ls apps/workplace-api/build/classes)" "keep"
check "옆 파일(playwright-report)은 남는다" "$(ls apps/workplace-web/playwright-report)" "keep"
check "정리 안내가 나온다" "$out" "지난 테스트 찌꺼기 정리"

# ---- 2) 지울 것이 없으면 조용히 0 ----
rc=0
out=$(clear_test_residue) || rc=$?
check "지울 것이 없어도 종료 코드 0" "$rc" "0"
check "지울 것이 없으면 안내를 찍지 않는다" "x$out" "x" "지난 테스트 찌꺼기 정리"

# ---- 3) full-regression.sh 는 단계 전에 지난 trace 를 지운다 ----
make_trace
out=$(FULL_REGRESSION_SCOPE=full FULL_REGRESSION_CMD='echo RAN' sh "$HOOKS/full-regression.sh" 2>&1)
check "가짜 회귀가 돈다" "$out" "RAN"
check "정리 안내가 나온다" "$out" "지난 테스트 찌꺼기 정리"
check "끊긴 실행의 trace 가 사라진다" "$([ -e test-results/e2e/.playwright-artifacts-0/traces/x ] && echo exists || echo gone)" "gone"

# ---- 4) 락 안쪽 스크립트(실제 회귀 경로)도 단계 전에 clear_test_residue 를 부른다 (WP-2702 리뷰 후속) ----
# 3) 은 FULL_REGRESSION_CMD(가짜 회귀) 갈래만 지킨다 — 진짜 회귀는 run_locked sh -c '...' 안쪽에서 따로 부르므로,
# 락 안쪽 스크립트를 떼어 첫 단계 호출(gate_stage) 앞까지만 돌려 지난 trace 를 지우는지 본다(stage-record.test.sh 의 「run_stage」 케이스와 같은 방식으로 떼어 낸다).
awk '/run_locked sh -c/{f=1;next} f' "$HOOKS/full-regression.sh" > "$TMP/lk-inner.sh"
# 단계 이름에 기대지 않고 첫 gate_stage 호출 줄에서 자른다 — 앞에 단계가 더해져도 「첫 단계 전」이 그대로 지켜진다.
lk_n=$(grep -n '^ *gate_stage [a-z]' "$TMP/lk-inner.sh" | head -1 | cut -d: -f1)
[ -n "$lk_n" ] || { echo "락 안쪽 스크립트에서 첫 단계를 찾지 못했다(full-regression.sh 형식이 바뀜)"; exit 1; }
# 첫 단계 앞까지(단계 함수 정의·clear_test_residue 호출 포함) — 단계는 하나도 돌지 않는다.
head -n $((lk_n - 1)) "$TMP/lk-inner.sh" > "$TMP/lk-before-stages.sh"
echo 'echo REACHED_FIRST_STAGE' >> "$TMP/lk-before-stages.sh"
make_trace
out=$(HOOK_DIR="$HOOKS" GATE_SCOPE=full CLEAN_AT_START=1 HEAD_AT_START=$(git rev-parse HEAD) sh "$TMP/lk-before-stages.sh" 2>&1)
check "락 안쪽: 첫 단계 앞까지 도달한다" "$out" "REACHED_FIRST_STAGE"
check "락 안쪽: 끊긴 실행의 trace 가 사라진다" "$([ -e test-results/e2e/.playwright-artifacts-0/traces/x ] && echo exists || echo gone)" "gone"

finish
