#!/usr/bin/env sh
# 커밋의 web vitest 를 GitHub Actions 에서 4개로 나눠 도는 실행(web-vitest-shards.yml)을 띄운다(WP-3268).
# 풀테스트가 시작할 때 띄워 두면 web E2E 가 끝날 즈음 결과가 나와 있다 — 결과는 ci-vitest-result.sh 가 읽는다.
# 이미 쓸 수 있는 통과 결과가 있거나 같은 커밋의 실행이 돌고 있으면 띄우지 않는다.
# 최선 노력이다 — 어떤 경우에도 풀테스트를 막지 않게 언제나 종료 0(못 띄우면 결과 쪽이 vitest 를 직접 돈다).
#
#   sh scripts/husky/ci-vitest-dispatch.sh <40자 커밋 sha>

sha=$1
# 전체 sha 만 받는다 — 실행 이름이 40자 sha 와 정확히 같아야 결과를 찾고, 조회 식에 끼워 넣는 값이기도 하다.
case $sha in *[!0-9a-f]*) sha= ;; esac
[ ${#sha} -eq 40 ] || { echo "[ci-vitest] 40자 커밋 sha 가 아니라 나눈 실행을 띄우지 않는다"; exit 0; }
command -v gh >/dev/null 2>&1 || { echo "[ci-vitest] gh 가 없어 나눈 실행을 띄우지 못한다"; exit 0; }
. "$(dirname "$0")/ci-vitest-runs.sh"

# 조회 실패는 「결과 없음」처럼 보고 띄우기를 해 본다.
shard=$(shard_state "$sha") || shard='null null'
case $shard in
  'completed success') echo "[ci-vitest] 이 커밋의 나눈 실행이 이미 통과했다 — 띄우지 않는다"; exit 0 ;;
  # 실패한 실행이 있으면 결과 쪽은 main CI 를 보지 않으므로, main CI 가 통과여도 새로 띄운다.
  'completed failure') ;;
  ''|'null null'|completed\ *)
    main=$(main_ci_state "$sha") || main='null null'
    if [ "$main" = 'completed success' ]; then
      echo "[ci-vitest] main CI 가 이미 통과했다 — 나눈 실행을 띄우지 않는다"; exit 0
    fi
    ;;
  *) echo "[ci-vitest] 이 커밋의 나눈 실행이 돌고 있다($shard) — 띄우지 않는다"; exit 0 ;;
esac

if err=$(gh_limited workflow run web-vitest-shards.yml --ref main -f sha="$sha" 2>&1); then
  echo "[ci-vitest] web vitest 4분할 실행을 띄웠다($sha)"
else
  # 제한 시간에 끊기면 gh 는 아무 말도 남기지 않으므로 이유를 대신 적는다.
  [ "$?" != 124 ] || err="gh 가 ${GH_TIMEOUT_SECONDS}초 안에 응답하지 않았다"
  # 워크플로우가 아직 main 에 없거나 토큰 권한이 없는 경우 등 — 이유를 한 줄로 남긴다.
  echo "[ci-vitest] 나눈 실행을 띄우지 못했다 — 풀테스트는 계속한다: $(printf %s "$err" | tr '\n' ' ')"
fi
exit 0
