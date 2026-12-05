#!/usr/bin/env sh
# 커밋의 main push CI(.github/workflows/ci.yml — 전체 lint·typecheck·웹 vitest)가 이미 통과했는지 한 번 본다(WP-2003).
# 검토자 풀테스트(full-regression.sh, FULL_REGRESSION_CI_VITEST=1)가 web vitest 를 직접 도는 대신 쓴다 — 같은 커밋에서
# CI 가 이미 통과했으면 풀테스트에서 다시 돌지 않아 15분 안팎을 줄인다.
# 기본은 한 번만 본다(기다리지 않는다): 머지가 이어지면 main CI 가 밀려 30분을 기다려도 안 끝난 적이 있다(cd973d058).
# CI_VITEST_WAIT_SECONDS 를 주면 진행 중일 때만 그 시간까지 CI_VITEST_POLL_SECONDS(기본 30)마다 다시 본다(WP-2418).
# 실행 없음·실패·조회 실패는 기다려도 바뀌지 않으므로 기다리지 않고 바로 직접 돈다.
# CI 실패도 직접 돈다: CI 의 web vitest 는 가끔 흔들려(useMailTrash 등) 그것만으로 풀테스트를 실패시키지 않는다.
#
#   [CI_VITEST_WAIT_SECONDS=600] [CI_VITEST_POLL_SECONDS=30] sh scripts/husky/ci-vitest-result.sh <커밋 sha>
#
# 종료 코드: 0 = CI 통과(vitest 를 건너뛴다) · 2 = 그 밖(진행 중(시간 초과 포함)·실패·실행 없음·gh 없음·조회 실패) — 부른 쪽이 vitest 를 직접 돈다.

sha=$1
[ -n "$sha" ] || { echo "[ci-vitest] 사용법: ci-vitest-result.sh <커밋 sha>" >&2; exit 2; }
command -v gh >/dev/null 2>&1 || { echo "[ci-vitest] gh 가 없어 CI 결과를 볼 수 없다 — vitest 를 직접 돈다"; exit 2; }

wait=${CI_VITEST_WAIT_SECONDS:-0}
poll=${CI_VITEST_POLL_SECONDS:-30}
# 잘못된 값(비숫자·음수·0·셸 산술을 넘는 큰 수)으로 풀테스트가 끝없이 멈추지 않게 기본값으로 되돌린다.
# 여섯 자리 이상(27시간 넘게)은 셸 정수 범위를 넘을 수 있어 [ -ge ] 가 오류(거짓)가 되면 루프가 끝나지 않는다.
# 앞자리 0 은 떼고 본다 — 그대로 두면 dash 산술이 08·09 를 8진수로 읽다 오류로 멈춘다(WP-2418 리뷰 후속).
# seconds <값> <기본값> — 숫자만인 값의 앞자리 0 을 뗀 10진수, 아니면(비숫자·여섯 자리 이상) 기본값. 다 0 이면 0.
seconds() {
  case $1 in ''|*[!0-9]*) echo "$2"; return ;; esac
  _s=${1#"${1%%[!0]*}"}
  case $_s in '') echo 0 ;; ??????*) echo "$2" ;; *) echo "$_s" ;; esac
}
wait=$(seconds "$wait" 0)
poll=$(seconds "$poll" 30)
[ "$poll" -ge 1 ] || poll=30
waited=0

# 조회·판정을 반복한다 — 진행 중이고 기다릴 시간이 남았을 때만 poll 초 쉬고 다시 본다.
while :; do
  # 같은 커밋에 push 실행이 여럿이면(다시 돌림) 가장 최근 것을 본다.
  if ! out=$(gh run list --commit "$sha" --workflow ci.yml --event push --limit 1 --json status,conclusion --jq '.[0] | "\(.status) \(.conclusion)"' 2>/dev/null); then
    # 첫 조회 실패는 gh 로그인·권한 문제일 수 있어 바로 직접 돈다. 이미 진행 중을 보고 기다리는 중이면
    # 한 번의 네트워크·속도 제한 실패로 기다림을 버리지 않게 진행 중처럼 보고 남은 시간 안에서 다시 본다.
    if [ "$waited" -eq 0 ]; then
      echo "[ci-vitest] CI 조회 실패 — vitest 를 직접 돈다"; exit 2
    fi
    out='조회 실패'
  fi
  case "$out" in
    'completed success') echo "[ci-vitest] main CI 통과 — web vitest 를 다시 돌지 않는다"; exit 0 ;;
    ''|'null null') echo "[ci-vitest] $sha 의 main push CI 실행이 없다 — vitest 를 직접 돈다"; exit 2 ;;
    completed\ *) echo "[ci-vitest] main CI 실패($out) — 흔들림일 수 있어 vitest 를 직접 돈다(gh run list --commit $sha 로 확인)"; exit 2 ;;
  esac
  # 여기는 진행 중(또는 기다리는 중의 조회 실패) — 시간이 없으면 직접 돈다.
  if [ "$waited" -ge "$wait" ]; then
    if [ "$wait" -gt 0 ]; then
      echo "[ci-vitest] ${wait}초 기다려도 CI 가 끝나지 않았다($out) — vitest 를 직접 돈다"
    else
      echo "[ci-vitest] CI 가 아직 끝나지 않았다($out) — 기다리지 않고 vitest 를 직접 돈다"
    fi
    exit 2
  fi
  # 마지막 쉼은 남은 시간만큼으로 줄인다 — 그렇지 않으면 WAIT=1·POLL=30 이 30초를 쉬어 정한 기다림을 넘는다(WP-2418 리뷰 후속).
  nap=$poll
  [ "$nap" -le $((wait - waited)) ] || nap=$((wait - waited))
  echo "[ci-vitest] CI 가 아직 끝나지 않았다($out) — ${nap}초 뒤 다시 본다(${waited}/${wait}초)"
  sleep "$nap"
  waited=$((waited + nap))
done
