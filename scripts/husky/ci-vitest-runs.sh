#!/usr/bin/env sh
# 커밋의 web vitest CI 상태를 읽는 함수(WP-3268) — ci-vitest-dispatch.sh·ci-vitest-result.sh 가 source 해 함께 쓴다.
# 두 함수 모두 stdout 에 「<status> <conclusion>」(진행 중이면 conclusion 이 비어 "in_progress "), 실행이 없으면 「null null」을 낸다.
# main_ci_state 는 실행 전체가 아니라 web vitest 를 기준으로 낸다(아래 함수 주석).
# gh 조회가 실패하면(제한 시간 초과 포함) 종료 1.

# seconds <값> <기본값> — 숫자만인 값의 앞자리 0 을 뗀 10진수, 아니면(비숫자·음수·여섯 자리 이상) 기본값. 다 0 이면 0.
# 여섯 자리 이상(27시간 넘게)은 셸 정수 범위를 넘을 수 있어 [ -ge ] 가 오류(거짓)가 되면 기다리는 루프가 끝나지 않는다.
# 앞자리 0 은 떼고 본다 — 그대로 두면 dash 산술이 08·09 를 8진수로 읽다 오류로 멈춘다(WP-2418 리뷰 후속).
seconds() {
  case $1 in ''|*[!0-9]*) echo "$2"; return ;; esac
  _s=${1#"${1%%[!0]*}"}
  case $_s in '') echo 0 ;; ??????*) echo "$2" ;; *) echo "$_s" ;; esac
}

# gh 호출 제한 시간(초, WP-3268) — 응답 없는 gh 가 풀테스트를(결과 읽기는 전역 테스트 락을 잡은 채) 멈춰 세우지 않게 한다.
# 잘못된 값과 0(timeout 은 0 을 「제한 없음」으로 본다)은 30 으로 되돌린다.
GH_TIMEOUT_SECONDS=$(seconds "${CI_VITEST_GH_TIMEOUT_SECONDS:-30}" 30)
[ "$GH_TIMEOUT_SECONDS" -ge 1 ] || GH_TIMEOUT_SECONDS=30

# gh_limited <gh 인자…> — 제한 시간을 둔 gh. 넘으면 종료 124 라 부른 쪽의 실패 경로를 그대로 탄다.
# timeout 명령이 없으면(macOS 기본) 제한 없이 gh 를 부른다.
gh_limited() {
  if command -v timeout >/dev/null 2>&1; then
    timeout "$GH_TIMEOUT_SECONDS" gh "$@"
  else
    gh "$@"
  fi
}

# shard_state <sha> — 4분할 실행(web-vitest-shards.yml) 중 이 커밋의 가장 최근 것.
# main 에서 띄운 실행만 센다(--branch main) — 워크플로우를 고친 브랜치에서 손으로 띄운 실행이 통과로 잡히면 안 된다.
# workflow_dispatch 실행은 커밋이 늘 main 이라 --commit 으로 못 거르므로 실행 이름(web vitest <sha>)이 정확히 같은 것을 고른다.
shard_state() {
  gh_limited run list --workflow web-vitest-shards.yml --event workflow_dispatch --branch main --limit 50 --json status,conclusion,displayTitle \
    --jq "[.[] | select(.displayTitle == \"web vitest $1\")][0] | \"\(.status) \(.conclusion)\"" 2>/dev/null || return 1
}

# main_ci_state <sha> — main push CI(ci.yml)의 web vitest 결과. 같은 커밋에 push 실행이 여럿이면(다시 돌림) 가장 최근 것을 본다.
# verify 는 web vitest 뒤에 패키지·scripts 테스트와 이미지 타입 검사도 돌아, 실행이 실패해도 web vitest 는 통과했을 수 있다(WP-3274).
# 그래서 성공 아닌 결론으로 끝난 실행은 「web vitest」 단계를 따로 본다 — 단계가 통과했으면 「completed success」,
# 아니면 「completed <실행 결론> · web vitest <단계 결론>」. 단계를 못 읽으면 실행 결론만 낸다.
# 단계 이름은 ci.yml 과 같아야 한다(scripts/package-tests-in-ci.test.mjs 가 이름을 지킨다).
main_ci_state() {
  _run=$(gh_limited run list --commit "$1" --workflow ci.yml --event push --limit 1 --json databaseId,status,conclusion \
    --jq '.[0] | "\(.status) \(.conclusion)|\(.databaseId)"' 2>/dev/null) || return 1
  _state=${_run%%|*}
  case $_run in
    'completed success|'*) ;;
    completed\ *'|'[0-9]*)
      _step=$(gh_limited run view "${_run##*|}" --json jobs \
        --jq '[.jobs[].steps[] | select(.name == "web vitest") | .conclusion][0] // ""' 2>/dev/null) || _step=
      case $_step in
        success) _state='completed success' ;;
        ?*) _state="$_state · web vitest $_step" ;;
      esac
      ;;
  esac
  echo "$_state"
}
