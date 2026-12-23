#!/usr/bin/env sh
# green-regression.sh 검증 (WP-2708) — full-regression.sh 자리에 환경변수·인자를 찍는 가짜 스크립트를 두고(GREEN_REGRESSION_TARGET)
#   1) 기본값 FULL_REGRESSION_BASE=origin/green·FULL_REGRESSION_CI_VITEST=1 이 넘어가는지,
#   끝까지 돌기 FULL_REGRESSION_KEEP_GOING=1 도(WP-3272),
#   2) 미리 설정한 값은 덮어쓰지 않는지, 3) 인자가 그대로 전달되는지 단언한다.
#
# 사용: 리포지토리 루트에서 `sh scripts/husky/green-regression.test.sh`

set -e
HOOKS="$(cd "$(dirname "$0")" && pwd)"
. "$HOOKS/test-helpers.sh"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 가짜 대상 — 받은 환경변수와 인자를 한 줄로 찍는다(값이 없으면 빈 칸).
cat > "$TMP/fake-full-regression.sh" <<'EOF'
#!/usr/bin/env sh
echo "BASE=[$FULL_REGRESSION_BASE] CI_VITEST=[$FULL_REGRESSION_CI_VITEST] KEEP_GOING=[$FULL_REGRESSION_KEEP_GOING] ARGS=[$*]"
EOF

# 시험 환경에 이미 설정된 값이 새어 들어오지 않게 비운다.
unset FULL_REGRESSION_BASE FULL_REGRESSION_CI_VITEST FULL_REGRESSION_KEEP_GOING

out=$(GREEN_REGRESSION_TARGET="$TMP/fake-full-regression.sh" sh "$HOOKS/green-regression.sh")
check "기본값: origin/green 기준·CI vitest 사용" "$out" "BASE=[origin/green] CI_VITEST=[1] KEEP_GOING=[1] ARGS=[]"

out=$(GREEN_REGRESSION_TARGET="$TMP/fake-full-regression.sh" FULL_REGRESSION_BASE=origin/main sh "$HOOKS/green-regression.sh")
check "미리 설정한 FULL_REGRESSION_BASE 는 덮어쓰지 않는다" "$out" "BASE=[origin/main] CI_VITEST=[1]" "origin/green"

out=$(GREEN_REGRESSION_TARGET="$TMP/fake-full-regression.sh" FULL_REGRESSION_CI_VITEST=0 sh "$HOOKS/green-regression.sh")
check "미리 설정한 FULL_REGRESSION_CI_VITEST=0 은 덮어쓰지 않는다" "$out" "BASE=[origin/green] CI_VITEST=[0]" "CI_VITEST=[1]"

out=$(GREEN_REGRESSION_TARGET="$TMP/fake-full-regression.sh" FULL_REGRESSION_KEEP_GOING=0 sh "$HOOKS/green-regression.sh")
check "미리 설정한 FULL_REGRESSION_KEEP_GOING=0 은 덮어쓰지 않는다" "$out" "KEEP_GOING=[0]" "KEEP_GOING=[1]"

out=$(GREEN_REGRESSION_TARGET="$TMP/fake-full-regression.sh" sh "$HOOKS/green-regression.sh" --foo "a b")
check "인자가 그대로 전달된다" "$out" "ARGS=[--foo a b]"

# 기본 대상은 같은 폴더의 full-regression.sh 다 — 머리 주석이 아니라 코드가 그 이름을 가리키는지 본다.
src=$(grep -v '^[[:space:]]*#' "$HOOKS/green-regression.sh")
check "기본 대상은 full-regression.sh" "$src" "full-regression.sh"

finish
