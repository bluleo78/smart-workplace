#!/usr/bin/env sh
# 커밋의 web vitest 가 GitHub Actions 에서 이미 통과했는지 본다(WP-2003·WP-3268).
# 검토자 풀테스트(full-regression.sh, FULL_REGRESSION_CI_VITEST=1)가 web vitest 를 직접 도는 대신 쓴다 — 15분 안팎을 줄인다.
# 4분할 실행(web-vitest-shards.yml, ci-vitest-dispatch.sh 가 띄움)을 먼저 보고, 그다음 main push CI(ci.yml)를 본다 — 실행이 실패·취소여도 web vitest 단계가 통과했으면 성공으로 본다(ci-vitest-runs.sh).
#   나눈 실행 성공        → 통과
#   나눈 실행 실패        → main CI 를 보지 않고 직접 돈다
#   나눈 실행 진행·대기 중 → main CI 가 성공이면 통과, 아니면(실패·없음·조회 실패 포함) 남은 시간만큼 기다린다
#   없음·취소·그 밖·조회 실패(바로 한 번 다시 봐도) → main CI 로만 판정한다
# 단, 진행·대기 중을 한 번 본 뒤의 나눈 실행 조회 실패는 여전히 진행 중으로 본다(기다림 시간 한도 안에서).
# 기본은 한 번만 본다(기다리지 않는다): 머지가 이어지면 main CI 가 밀려 30분을 기다려도 안 끝난 적이 있다(cd973d058).
# CI_VITEST_WAIT_SECONDS 를 주면 진행 중일 때만 그 시간까지 CI_VITEST_POLL_SECONDS(기본 30)마다 다시 본다(WP-2418).
# main CI 로만 판정할 때 실행 없음·실패·조회 실패는 기다려도 바뀌지 않으므로 기다리지 않고 바로 직접 돈다.
# CI 실패도 직접 돈다: CI 의 web vitest 는 가끔 흔들려(useMailTrash 등) 그것만으로 풀테스트를 실패시키지 않는다.
#
#   [CI_VITEST_WAIT_SECONDS=600] [CI_VITEST_POLL_SECONDS=30] sh scripts/husky/ci-vitest-result.sh <커밋 sha>
#
# 종료 코드: 0 = CI 통과(vitest 를 건너뛴다) · 2 = 그 밖(진행 중(시간 초과 포함)·실패·실행 없음·gh 없음·조회 실패) — 부른 쪽이 vitest 를 직접 돈다.

sha=$1
[ -n "$sha" ] || { echo "[ci-vitest] 사용법: ci-vitest-result.sh <커밋 sha>" >&2; exit 2; }
command -v gh >/dev/null 2>&1 || { echo "[ci-vitest] gh 가 없어 CI 결과를 볼 수 없다 — vitest 를 직접 돈다"; exit 2; }
. "$(dirname "$0")/ci-vitest-runs.sh"

# 잘못된 값(비숫자·음수·0·셸 산술을 넘는 큰 수)으로 풀테스트가 끝없이 멈추지 않게 기본값으로 되돌린다.
wait=$(seconds "${CI_VITEST_WAIT_SECONDS:-0}" 0)
poll=$(seconds "${CI_VITEST_POLL_SECONDS:-30}" 30)
[ "$poll" -ge 1 ] || poll=30
# 기다린 시간은 시작 시각부터 잰다 — 쉰 시간만 세면 gh 가 느릴 때 전역 테스트 락을 정한 시간보다 훨씬 오래 쥔다.
started=$(date +%s)
# main CI 가 도는 것을 본 적이 있는가 — 있을 때만 main CI 조회 실패를 진행 중처럼 보고 기다린다.
main_seen=0

# 나눈 실행이 도는 것을 본 적이 있는가 — 있으면 뒤의 조회 실패에 기다림을 버리지 않는다(WP-3268).
shard_seen=0

# 조회·판정을 반복한다 — 진행 중이고 기다릴 시간이 남았을 때만 poll 초 쉬고 다시 본다.
while :; do
  # 나눈 실행을 먼저 본다. 아직 도는 것을 못 봤을 때의 조회 실패는 한 번 바로 다시 보고, 또 실패하면 나눈 실행이 없는 것처럼 main CI 판정으로 넘긴다.
  shard=$(shard_state "$sha") || { [ "$shard_seen" = 0 ] && shard=$(shard_state "$sha"); } || shard='조회 실패'
  shard_running=0
  case "$shard" in
    'completed success') echo "[ci-vitest] 나눈 실행 통과 — web vitest 를 다시 돌지 않는다"; exit 0 ;;
    'completed failure') echo "[ci-vitest] 나눈 실행 실패 — vitest 를 직접 돈다(gh run list --workflow web-vitest-shards.yml 로 확인)"; exit 2 ;;
    '조회 실패') shard_running=$shard_seen ;;
    ''|'null null'|completed\ *) ;;
    *) shard_running=1; shard_seen=1 ;;
  esac
  if ! out=$(main_ci_state "$sha"); then
    # 첫 조회 실패는 gh 로그인·권한 문제일 수 있어 바로 직접 돈다. 이미 진행 중을 보고 기다리는 중이면
    # 한 번의 네트워크·속도 제한 실패로 기다림을 버리지 않게 진행 중처럼 보고 남은 시간 안에서 다시 본다.
    if [ "$main_seen" = 0 ] && [ "$shard_running" = 0 ]; then
      echo "[ci-vitest] CI 조회 실패 — vitest 를 직접 돈다"; exit 2
    fi
    out='조회 실패'
  fi
  [ "$out" != 'completed success' ] || { echo "[ci-vitest] main CI 의 web vitest 통과 — web vitest 를 다시 돌지 않는다"; exit 0; }
  case "$out" in '조회 실패'|''|'null null'|completed\ *) ;; *) main_seen=1 ;; esac
  if [ "$shard_running" = 1 ]; then
    # 나눈 실행이 돌고 있으면 main CI 의 실패·없음·조회 실패는 끝낼 까닭이 아니다 — 나눈 실행을 기다린다.
    out="나눈 실행 $shard, main CI $out"
  else
    case "$out" in
      ''|'null null') echo "[ci-vitest] $sha 의 main push CI 실행이 없다 — vitest 를 직접 돈다"; exit 2 ;;
      completed\ *) echo "[ci-vitest] main CI 실패($out) — 흔들림일 수 있어 vitest 를 직접 돈다(gh run list --commit $sha 로 확인)"; exit 2 ;;
    esac
  fi
  # 여기는 진행 중(또는 기다리는 중의 조회 실패) — 시간이 없으면 직접 돈다.
  waited=$(($(date +%s) - started))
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
done
