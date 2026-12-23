#!/usr/bin/env sh
# 전체 회귀(이미지 입력 타입 검사 → web vitest → web E2E 전체 → admin E2E → api gradle test — FULL_REGRESSION_CI_VITEST=1 이면 web vitest 는 web E2E 뒤) — pre-push 가 부르고, 워크트리에서 머지 전에 직접 돌려도 된다(`pnpm test:full`).
# 바뀐 곳(origin/main 기준)에 따라 단계를 줄인다(gate-scope.sh, WP-1208): web 만 → 타입 검사·web vitest·web E2E,
#   admin 만 → 타입 검사·admin E2E, web+admin → gradle 만 건너뜀, 그 밖은 전체.
# 끝까지 통과하면 지금 커밋의 트리 해시를 「검증 완료 트리」로 그 범위와 함께 기록한다 (WP-446).
#   같은 트리(스쿼시·--no-ff 머지해도 트리는 같다)를 push 할 때 pre-push 가 회귀를 다시 돌지 않는다.
#   회귀는 작업 트리를 검사하므로, 추적 파일이 커밋과 같고 커밋하지 않은 코드 파일(noncode.sh 규칙 밖의 추적 안 된 파일)이 없을 때만 기록한다.
# 환경변수:
#   PREPUSH_VERIFIED_FILE — 기록 파일 경로(기본: git common dir 의 workplace-prepush-verified-trees, 모든 워크트리 공유)
#   FULL_REGRESSION_CMD   — 회귀 대신 실행할 명령(테스트 전용 — 락 없이 실행). 공유 기록을 더럽히지 않게 PREPUSH_VERIFIED_FILE 이 함께 있어야 한다.
#                           고른 범위는 GATE_SCOPE 환경변수로 그 명령에 넘어간다.
#   FULL_REGRESSION_SCOPE — 범위를 판정하지 않고 이 값으로 돈다(full 로 전체를 강제할 때). full|web|admin|web+admin
#   FULL_REGRESSION_BASE  — 범위를 이 ref 와 갈라진 뒤 바꾼 코드 파일로 판정한다(기본 origin/main). 검토자 풀테스트는
#                           origin/green 을 준다 — green 은 이미 전체 검사를 통과한 커밋이라 그 뒤 바뀐 앱만 돌면 된다(WP-2003).
#                           이 값을 주었는데 그 뒤 바뀐 코드 파일이 없으면(문서만) 아무 단계도 돌지 않고 통과한다.
#   FULL_REGRESSION_STAGES_FILE — 단계별 통과 기록 파일(기본: git common dir 의 workplace-fullregression-stages, WP-2417). 테스트 전용 경로 지정용.
#                           단계 키는 typecheck·web-vitest·web-e2e·admin-e2e·api-gradle — 통과한 단계는 입력이 안 바뀌면 다음 회차에 건너뛴다(stage-record.sh).
#   FULL_REGRESSION_CI_VITEST — 1 이면 web vitest 를 돌리지 않고 시작 커밋의 GitHub Actions(4분할 실행 → main push CI `ci.yml`) 결과로
#                           대신한다(WP-2003). 시작 뒤 HEAD·작업 트리가 바뀌었으면 CI 결과를 쓰지 않고 직접 돈다. web E2E 가 끝난 뒤에 본다(E2E 약 17분 동안 CI 가 끝날 시간을 번다, WP-2418) —
#                           이미 통과면 건너뛰고, 실패·결과 없음·기다린 끝에도 진행 중이면 vitest 를 직접 돈다
#                           (실패도 CI 흔들림일 수 있어 직접 돌아 판정한다).
#                           main CI 는 커밋 뒤 늦게 끝나므로, web E2E 를 돌 회차는 락을 기다리기 전에 web vitest 4분할 실행을
#                           GitHub Actions 에 띄우고(ci-vitest-dispatch.sh, WP-3268) 그 결과를 먼저 본다 — 나눈 실행이 실패면 main CI 를 보지 않고 직접 돈다.
#   FULL_REGRESSION_CI_VITEST_WAIT — CI 가 아직 진행 중일 때 E2E 뒤에 더 기다리는 최대 초(기본 600, 0 이면 기다리지 않고 한 번만 본다).
# 시간 기록(WP-3268): 단계가 끝날 때마다 「단계 시간」 한 줄, 끝날 때(실패 포함) 락 대기·단계별·합계를 모은 「시간 요약」 한 줄을 찍는다.

set -e

# CI 결과를 E2E 뒤에 더 기다리는 최대 초 — 안쪽 sh -c 가 쓰도록 export 한다.
FULL_REGRESSION_CI_VITEST_WAIT=${FULL_REGRESSION_CI_VITEST_WAIT:-600}
export FULL_REGRESSION_CI_VITEST_WAIT

HOOK_DIR=$(dirname "$0")
. "$HOOK_DIR/noncode.sh"
. "$HOOK_DIR/gate-scope.sh"
. "$HOOK_DIR/verified-trees.sh"
. "$HOOK_DIR/stage-record.sh"
. "$HOOK_DIR/test-residue.sh"

if [ -n "$FULL_REGRESSION_CMD" ] && [ -z "$PREPUSH_VERIFIED_FILE" ]; then
  echo "[full-regression] FULL_REGRESSION_CMD 는 테스트 전용 — PREPUSH_VERIFIED_FILE 없이 쓰면 공유 기록에 가짜 통과가 남는다" >&2
  exit 1
fi

# 작업 트리가 커밋과 같은가 — 추적 파일 변경 없음 + 커밋하지 않은 코드 파일 없음(빠뜨린 git add 로 통과하는 경우를 막는다).
matches_commit() {
  git diff --quiet HEAD -- && [ -z "$(code_files "$(git -c core.quotePath=false ls-files --others --exclude-standard)")" ]
}

# 회귀 시작 시점의 트리 — 추적 파일이 커밋과 다르면 기록하지 않는다(검사한 것이 커밋 트리가 아니므로).
TREE=$(git rev-parse 'HEAD^{tree}')
CLEAN_AT_START=1
matches_commit || CLEAN_AT_START=0

# 돌릴 범위 — 기록·pre-push 와 같은 기준(origin/main 과 갈라진 뒤 바꾼 코드 파일). origin/main 이 없으면 전체.
BASE_REF=${FULL_REGRESSION_BASE:-refs/remotes/origin/main}
if [ -n "$FULL_REGRESSION_SCOPE" ]; then
  GATE_SCOPE=$FULL_REGRESSION_SCOPE
elif git rev-parse --verify --quiet "$BASE_REF" >/dev/null; then
  # 기준을 따로 준 풀테스트(green)에서 그 뒤 바뀐 코드 파일이 없으면 돌 것이 없다 — 문서만 바뀐 회차.
  if [ -n "$FULL_REGRESSION_BASE" ] && _fr_mb=$(git merge-base "$BASE_REF" HEAD 2>/dev/null) &&
    [ -z "$(code_files "$(git -c core.quotePath=false diff --name-only --no-renames "$_fr_mb" HEAD)")" ]; then
    echo "[full-regression] 범위: 없음 — $FULL_REGRESSION_BASE 뒤 바뀐 코드 파일이 없어 돌 단계가 없다(통과)"
    exit 0
  fi
  GATE_SCOPE=$(gate_scope "$BASE_REF" HEAD)
else
  GATE_SCOPE=full
fi
case "$GATE_SCOPE" in
  full) STAGES="이미지 타입 검사 · web e2e 타입 검사 · web vitest · web E2E · admin E2E · api gradle" ;;
  web) STAGES="이미지 타입 검사 · web e2e 타입 검사 · web vitest · web E2E (admin E2E·gradle 건너뜀)" ;;
  admin) STAGES="이미지 타입 검사 · admin E2E (web vitest·web E2E·gradle 건너뜀)" ;;
  web+admin) STAGES="이미지 타입 검사 · web e2e 타입 검사 · web vitest · web E2E · admin E2E (gradle 건너뜀)" ;;
  *) echo "[full-regression] 알 수 없는 범위 '$GATE_SCOPE' — full|web|admin|web+admin" >&2; exit 1 ;;
esac
export GATE_SCOPE
if [ "$FULL_REGRESSION_CI_VITEST" = 1 ]; then STAGES="$STAGES — web vitest 는 web E2E 뒤 GitHub Actions 결과로 대신(최대 ${FULL_REGRESSION_CI_VITEST_WAIT}초 기다림)"; fi
export FULL_REGRESSION_CI_VITEST
echo "[full-regression] 범위: $GATE_SCOPE (기준 $BASE_REF) — $STAGES"

# 단계별 통과 기록으로 줄이기(WP-2417) — 범위에 든 단계마다 돌지 건너뛸지 STAGE_RUN_<키>(1=돔, 0=안 돔)로 정한다.
#   범위를 FULL_REGRESSION_SCOPE 로 강제했거나 작업 트리가 커밋과 달랐으면 기록을 보지 않고 범위대로 돈다(커밋하지 않은 입력이 있을 수 있다).
#   FULL_REGRESSION_CMD 는 단계를 직접 돌지 않으므로 결정만 환경변수로 넘기고 기록은 건드리지 않는다.
HEAD_AT_START=$(git rev-parse HEAD)
export HEAD_AT_START CLEAN_AT_START HOOK_DIR
FULL_REGRESSION_STAGES_FILE=$STAGES_FILE
export FULL_REGRESSION_STAGES_FILE
STAGE_LINE=
for _fr_k in typecheck web-vitest web-e2e admin-e2e api-gradle; do
  case "$_fr_k" in
    typecheck) _fr_in=1 ;;
    web-vitest|web-e2e) case "+$GATE_SCOPE+" in *"+web+"*) _fr_in=1 ;; *) _fr_in=0 ;; esac; [ "$GATE_SCOPE" != full ] || _fr_in=1 ;;
    admin-e2e) case "+$GATE_SCOPE+" in *"+admin+"*) _fr_in=1 ;; *) _fr_in=0 ;; esac; [ "$GATE_SCOPE" != full ] || _fr_in=1 ;;
    api-gradle) if [ "$GATE_SCOPE" = full ]; then _fr_in=1; else _fr_in=0; fi ;;
  esac
  _fr_run=$_fr_in
  _fr_label=돔
  if [ "$_fr_in" -eq 0 ]; then
    _fr_label="범위 밖"
  elif [ -z "$FULL_REGRESSION_SCOPE" ] && [ "$CLEAN_AT_START" -eq 1 ] && ! stage_needed "$_fr_k" "$HEAD_AT_START"; then
    _fr_run=0
    _fr_label="건너뜀(기준 $(printf %.7s "$STAGE_SKIP_BASE"))"
  fi
  _fr_up=$(printf %s "$_fr_k" | tr a-z- A-Z_)
  eval "STAGE_RUN_$_fr_up=$_fr_run"
  eval "export STAGE_RUN_$_fr_up"
  STAGE_LINE="$STAGE_LINE $_fr_k=$_fr_label"
done
echo "[full-regression] 단계:$STAGE_LINE"

if [ -n "$FULL_REGRESSION_CMD" ]; then
  # 가짜 회귀도 진짜와 같이 명령 전에 지난 테스트 찌꺼기를 지운다(WP-2702).
  clear_test_residue
  sh -c "$FULL_REGRESSION_CMD"
else
  # 게이트 전체를 저장소 전역 락 하나로 감싼다 — 워크트리 간 동시 실행이 겹치면 여기서 대기 (WP-98).
  # 단계별로 락을 잡으면 사이사이 다른 세션이 끼어들어 한 게이트가 길게 늘어지므로 통째로 잡는다.
  . "$HOOK_DIR/test-lock.sh"
  # web vitest 4분할 실행은 락을 기다리기 전에 띄운다(WP-3268) — 락 대기·web E2E 동안 GitHub 가 돌아 둔다.
  # CI 모드이고, 작업 트리가 커밋 그대로이며(그래야 그 커밋의 결과를 쓴다), web E2E 를 돌 때(결과를 읽는 곳)만 띄운다.
  if [ "$FULL_REGRESSION_CI_VITEST" = 1 ] && [ "$CLEAN_AT_START" = 1 ] && [ "$STAGE_RUN_WEB_E2E" = 1 ]; then
    # 띄우기는 최선 노력이다 — 스크립트가 0 이 아니게 끝나도 set -e 로 풀테스트를 멈추지 않는다.
    sh "$HOOK_DIR/ci-vitest-dispatch.sh" "$HEAD_AT_START" || true
  fi
  # 락을 청한 시각 — 안쪽이 락 대기 시간과 합계를 여기서부터 센다(WP-3268).
  LOCK_REQUESTED_AT=$(date +%s)
  export LOCK_REQUESTED_AT
  run_locked sh -c '
    set -e
    # 락을 잡자마자 대기 시간을 셈한다(WP-3268) — 청한 시각이 없으면(안쪽만 떼어 돌리는 테스트) 0.
    INNER_STARTED_AT=$(date +%s)
    LOCK_REQUESTED_AT=${LOCK_REQUESTED_AT:-$INNER_STARTED_AT}
    . "$HOOK_DIR/duration.sh"
    . "$HOOK_DIR/stage-record.sh"
    . "$HOOK_DIR/noncode.sh"
    . "$HOOK_DIR/test-residue.sh"
    # 지금 HEAD·작업 트리가 회귀를 시작한 그 커밋과 같은가 — 락을 기다리는 동안이나 단계 도중 커밋·편집이 있었으면 기록·건너뛰기를 믿지 않는다.
    same_tree() {
      [ "$CLEAN_AT_START" = 1 ] && [ "$(git rev-parse HEAD)" = "$HEAD_AT_START" ] && git diff --quiet HEAD -- &&
        [ -z "$(code_files "$(git -c core.quotePath=false ls-files --others --exclude-standard)")" ]
    }
    # 범위에 든 앱인가 — full 이면 모두.
    want() { [ "$GATE_SCOPE" = full ] || case "+$GATE_SCOPE+" in *"+$1+"*) return 0 ;; *) return 1 ;; esac; }
    # 시간 요약 줄에 모을 값(WP-3268) — 단계가 끝날 때마다 run_stage 가 덧붙인다.
    TIME_SUMMARY="락 대기 $(format_duration $((INNER_STARTED_AT - LOCK_REQUESTED_AT)))"
    # 락 안쪽이 끝날 때(EXIT trap — 단계 실패로 끝나도) 한 줄로 찍는다. 종료 코드는 건드리지 않게 늘 성공으로 마친다.
    print_time_summary() {
      echo "[full-regression] 시간 요약: $TIME_SUMMARY · 합계 $(format_duration $(($(date +%s) - LOCK_REQUESTED_AT)))" || true
    }
    # run_stage <단계> <함수> — 단계별 통과 기록(WP-2417)을 지키며 단계를 돈다.
    #   STAGE_RUN_<단계> 가 0 이면 앞 회차에 통과했고 입력이 안 바뀐 단계라 건너뛴다. 돌면 결과를 기록한다(작업 트리가 깨끗했을 때만).
    #   실패하면 fail 을 기록하고 같은 종료 코드로 끝낸다 — 다음 회차에 그 단계는 늘 돈다.
    run_stage() {
      _rs_name=$1; shift
      _rs_up=$(printf %s "$_rs_name" | tr a-z- A-Z_)
      eval "_rs_go=\${STAGE_RUN_$_rs_up:-1}"
      # 건너뛰기 결정은 락 밖에서 HEAD_AT_START 기준으로 냈다 — 그 뒤 트리가 바뀌었으면 결정이 낡았으니 돈다.
      _rs_same=0
      same_tree && _rs_same=1
      if [ "$_rs_go" = 0 ] && [ "$_rs_same" = 1 ]; then
        echo "[full-regression] 건너뜀: $_rs_name (앞 회차에 통과, 입력 불변)"
        TIME_SUMMARY="$TIME_SUMMARY · $_rs_name 건너뜀"
        return 0
      fi
      _rs_rc=0
      # 단계 함수가 시간 뒤에 덧붙일 설명(web-e2e 의 CI 대기·vitest 직접)을 여기 담는다(WP-3268).
      STAGE_TIME_NOTE=
      _rs_started=$(date +%s)
      "$@" || _rs_rc=$?
      _rs_time=$(format_duration $(($(date +%s) - _rs_started)))
      _rs_failed=
      [ "$_rs_rc" = 0 ] || _rs_failed="(실패)"
      echo "[full-regression] 단계 시간: $_rs_name $_rs_time$_rs_failed"
      TIME_SUMMARY="$TIME_SUMMARY · $_rs_name $_rs_time$STAGE_TIME_NOTE$_rs_failed"
      # 단계를 돈 뒤에도 같은 커밋·같은 트리일 때만 기록한다 — 도중에 바뀌었으면 다른 트리를 검사한 결과를 시작 커밋의 통과로 남기게 된다.
      if [ "$_rs_same" = 1 ] && same_tree; then
        # 기록은 최선 노력이다 — 기록 파일을 못 써도(읽기 전용 등) 통과한 회귀를 중단시키지 않는다.
        if [ "$_rs_rc" = 0 ]; then stage_record pass "$_rs_name" "$HEAD_AT_START" || true; else stage_record fail "$_rs_name" "$HEAD_AT_START" || true; fi
      fi
      return "$_rs_rc"
    }
    # 이미지 빌드와 같은 입력(.dockerignore 로 테스트 파일·src/test/ 를 뺌)으로 web·admin·collab 타입 검사(1분 안팎, WP-1026).
    # 테스트 아닌 파일이 src/test/ 를 import 하면 로컬·CI typecheck 는 통과하고 이미지 빌드만 깨진다(v0.9.24) — PR 전에 잡는다.
    stage_typecheck() {
      node scripts/image-typecheck.mjs || return $?
    }
    # e2e 타입 검사 + web 단위·페이지 테스트. 함수 안에서는 set -e 가 꺼지므로 단계마다 || return 으로 실패를 돌려준다.
    stage_web_vitest() {
      # e2e 타입 검사 — e2e 목이 앱 타입과 어긋나면 E2E 를 돌리기 전에 실패시킨다(WP-1835)
      (cd apps/workplace-web && pnpm typecheck:e2e) || return $?
      # web 단위·페이지 테스트(vitest 전체, 3분 안팎) — E2E 보다 먼저 돌려 순수 로직 회귀를 빠르게 실패시킨다 (WP-79).
      # 페이지 테스트는 pre-commit 이 빼고 돌므로 여기가 유일한 게이트다 (WP-995)
      # 풀테스트(FULL_REGRESSION_CI_VITEST=1)는 vitest 를 여기서 빼고 E2E 뒤에 GitHub Actions 결과로 대신한다(아래) — 그래야 E2E 시간만큼 CI 가 끝날 시간을 번다(WP-2418).
      if [ "$FULL_REGRESSION_CI_VITEST" != 1 ]; then
        (cd apps/workplace-web && pnpm test) || return $?
      fi
    }
    # web 전체 E2E 는 preview 서버(빌드 결과물 서빙)로 실행 — 워커 4 기준 dev 13.3분 → 7.9분 (WP-76)
    # 재시도로 통과한 flaky 를 git common dir 의 누적 로그에 남긴다(모든 워크트리 공유, WP-225).
    # 실패해도 기록은 남기고 게이트 결과는 그대로 돌려준다.
    stage_web_e2e() {
      FLAKY_LOG="$(cd "$(git rev-parse --git-common-dir)" && pwd)/workplace-e2e-flaky.tsv"
      REPORT_JSON="$(pwd)/test-results/e2e-report.json"
      rm -f "$REPORT_JSON"
      e2e_status=0
      (cd apps/workplace-web && PLAYWRIGHT_JSON_OUTPUT_FILE="$REPORT_JSON" E2E_SERVER=preview pnpm test:e2e --reporter=html,json) || e2e_status=$?
      node scripts/e2e-flaky-record.mjs "$REPORT_JSON" "$FLAKY_LOG" || true
      [ "$e2e_status" -eq 0 ] || return "$e2e_status"
      # E2E 뒤에 같은 커밋의 GitHub Actions 웹 vitest 결과(4분할 실행 → main CI)를 본다 — 진행 중이면 정한 초까지 기다리고, 통과면 vitest 를 건너뛴다(WP-2418).
      # 통과가 아니면(실패·없음·시간 초과) 예전처럼 직접 돈다. stage_web_vitest 가 CI 모드에서 뺀 vitest 를 이 단계가 맡는다.
      # 기다리는 동안도 게이트 락을 잡고 있다 — 락을 풀었다 다시 잡으면 그 사이 끼어든 다른 게이트(수십 분)만큼 이 풀테스트가 늘어나므로,
      # 최대 FULL_REGRESSION_CI_VITEST_WAIT 초의 빈 기다림을 감수한다(그래도 vitest 직접 실행 15분 안팎보다 짧다).
      # CI 결과는 시작 커밋(HEAD_AT_START)의 것만, 지금 트리가 그 커밋 그대로일 때만(same_tree) 믿는다 — E2E 도중 HEAD 가 바뀌었거나
      # 커밋 안 한 변경이 있으면 CI 가 그 코드를 돈 적이 없으니 vitest 를 직접 돈다(WP-2418 리뷰 후속).
      if [ "$FULL_REGRESSION_CI_VITEST" = 1 ]; then
        ci=2
        ci_started=$(date +%s)
        if same_tree; then
          ci=0; CI_VITEST_WAIT_SECONDS="$FULL_REGRESSION_CI_VITEST_WAIT" sh scripts/husky/ci-vitest-result.sh "$HEAD_AT_START" || ci=$?
        else
          echo "[full-regression] 시작 뒤 HEAD·작업 트리가 바뀌어 CI 결과를 쓰지 않고 web vitest 를 직접 돈다"
        fi
        # 요약에 web-e2e 시간 중 CI 를 기다린 몫과 vitest 를 직접 돈 몫을 따로 적는다(WP-3268).
        ci_waited=$(format_duration $(($(date +%s) - ci_started)))
        STAGE_TIME_NOTE="(그중 CI 대기 $ci_waited)"
        if [ "$ci" != 0 ]; then
          vitest_started=$(date +%s)
          vitest_status=0
          (cd apps/workplace-web && pnpm test) || vitest_status=$?
          STAGE_TIME_NOTE="(그중 CI 대기 $ci_waited, vitest 직접 $(format_duration $(($(date +%s) - vitest_started))))"
          [ "$vitest_status" = 0 ] || return "$vitest_status"
        fi
      fi
      return 0
    }
    stage_admin_e2e() {
      (cd apps/workplace-admin && pnpm test:e2e) || return $?
    }
    # 게이트는 통과/실패만 필요 — test 의 finalizedBy 로 매번 도는 JaCoCo 리포트 생성은 제외 (WP-76),
    # 리포트를 안 만드니 계측 에이전트도 끈다(-PnoCoverage, WP-1028).
    # 포크는 기본과 같은 2 — AI Pod 16Gi 에서 3 은 데몬 포함 약 12.5GiB 로 다른 작업과 겹치면 OOM(WP-1811)
    stage_api_gradle() {
      (cd apps/workplace-api && ./gradlew test -PnoCoverage -PtestForks=2 -x generateJooq -x jacocoTestReport --build-cache --configuration-cache) || return $?
    }
    # 락을 잡은 뒤 단계 전에 지난 테스트 찌꺼기를 지운다 — 락 밖에서 지우면 같은 워크트리의 다른 게이트 실행 결과를 지울 수 있다(WP-2702).
    # 여기부터는 통과하든 단계가 실패하든 시간 요약을 남긴다(WP-3268) — Ctrl-C·SIGTERM 으로 끊기면 dash 는 EXIT trap 을 돌지 않아 남지 않는다.
    trap print_time_summary EXIT
    clear_test_residue
    run_stage typecheck stage_typecheck
    if want web; then
      run_stage web-vitest stage_web_vitest
      run_stage web-e2e stage_web_e2e
    fi
    if want admin; then run_stage admin-e2e stage_admin_e2e; fi
    # api gradle 은 전체 범위에서만 — web·admin 만 바꾼 변경은 api 동작을 바꾸지 않는다.
    if [ "$GATE_SCOPE" = full ]; then run_stage api-gradle stage_api_gradle; fi
  '
fi

# 회귀 도중 커밋·체크아웃이 바뀌었거나 작업 트리가 커밋과 달랐으면 기록하지 않는다.
if [ "$CLEAN_AT_START" -eq 1 ] && [ "$(git rev-parse 'HEAD^{tree}')" = "$TREE" ] && matches_commit; then
  record_verified "$TREE" "$GATE_SCOPE"
  echo "[full-regression] 통과 — 검증 완료 트리 기록 $(printf %.12s "$TREE") (범위 $GATE_SCOPE)"
else
  echo "[full-regression] 통과 — 작업 트리가 커밋과 달라 검증 완료 트리로 기록하지 않음"
fi
