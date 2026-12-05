#!/usr/bin/env sh
# 무거운 테스트 게이트(vitest·E2E·gradle) 저장소 전역 직렬화 헬퍼 — pre-commit/pre-push 가 source 한다.
# - 여러 워크트리/세션이 동시에 게이트를 돌리면 CPU 가 초과 구독돼 타임아웃성 flaky 와 시스템 전체
#   부하를 낳는다. Playwright globalSetup 락(e2e/global-lock.ts)은 webServer 기동·preview 빌드보다
#   늦게 잡히고 vitest·gradle 은 덮지 못하므로, 게이트 단계 전체를 여기서 한 번 더 감싼다.
# - 락 파일은 git common dir 에 둬 모든 워크트리가 같은 락을 공유한다.
# - AI 폴더(GENIA_WORKS_AGENT_DIR)가 있으면 락이 저장소를 넘어 AI 폴더에 하나다 — 플러그인 gw-test-lock 과 같은 파일(WP-2414).
#   (WP-1811 — 한 AI 폴더에서 저장소 둘의 게이트가 겹쳐 OOM.)
#   같은 AI 폴더의 다른 저장소(WD 등) 락 스크립트도 정확히 `$GENIA_WORKS_AGENT_DIR/.test-gate.lock` 을 써야 서로 겹치지 않는다 — 경로를 바꾸면 그쪽·플러그인 gw-test-lock 도 함께 바꾼다(WP-1811).
# - macOS 는 flock(1) 이 기본 미탑재 — 실제 실행 직전에만 확인한다(brew install flock). 플러그인 gw-test-lock 은 flock 이 없으면 perl 로 잡는다.

# 경로는 심볼릭 링크를 푼 실제 경로(cd -P·pwd -P)로 만든다 — 아래 재진입 표시가 경로 문자열을 견주므로, 같은 파일이
# 다른 철자(심볼릭 링크·상대 경로·끝 /)로 나오면 자기 락을 기다려 멈추거나, 다른 파일이 같은 철자로 나와 건너뛰게 된다(WP-1811 리뷰 후속).
# AI 폴더는 경로를 만들기 전에 먼저 만든다 — 없으면 cd -P 가 실패해 날 철자로 경로가 나오고, 그 뒤 폴더가 생기면
# 안쪽 호출은 푼 경로를 얻어 재진입 표시와 어긋나 자기 락을 기다리며 멈춘다(WP-2414 리뷰 후속). flock 이 잠금 파일을 만들 폴더도 이것이 마련한다
# (git common dir 은 늘 있다). 만들지 못하면 flock 이 알린다.
if [ -n "${GENIA_WORKS_AGENT_DIR:-}" ]; then
  mkdir -p "$GENIA_WORKS_AGENT_DIR" 2>/dev/null || true
  TEST_GATE_LOCK="$(CDPATH='' cd -P "$GENIA_WORKS_AGENT_DIR" 2>/dev/null && pwd -P || printf '%s' "$GENIA_WORKS_AGENT_DIR")/.test-gate.lock"
else
  TEST_GATE_LOCK="$(CDPATH='' cd -P "$(git rev-parse --git-common-dir)" && pwd -P)/workplace-test-gate.lock"
fi

# run_locked <명령...> — 락을 잡은 채 명령을 실행하고, 다른 세션이 잡고 있으면 풀릴 때까지 대기한다.
run_locked() {
  # 이미 이 락 안에서 도는 중이면(run-locked.sh 로 감싼 명령이 게이트·커밋을 부름) 다시 잡지 않고 바로 실행한다 —
  # 같은 파일을 새 fd 로 다시 잡으면 바깥 락이 풀리지 않아 영영 기다린다(WP-1811).
  # 표시는 둘이다: TEST_GATE_LOCK_HELD=1(「락 안」 — 옛 스크립트가 보는 값이라 늘 그대로 물려준다)과
  # TEST_GATE_LOCK_HELD_PATH(잡은 락의 경로). 경로 표시가 있으면 같은 경로일 때만 건너뛴다 — AI 폴더가 없을 때(저장소별 락)
  # 감싼 명령이 다른 저장소의 게이트를 부르면 그쪽 락은 다른 파일이라 그대로 잡는다(WP-1811 리뷰 후속).
  # 경로 표시 없이 `1` 만 있으면(옛 스크립트가 바깥) 옛 동작대로 건너뛴다 — 기다리면 같은 락을 쥔 바깥 때문에 멈춘다.
  if [ -n "${TEST_GATE_LOCK_HELD_PATH:-}" ]; then
    if [ "$TEST_GATE_LOCK_HELD_PATH" = "$TEST_GATE_LOCK" ]; then
      "$@"
      return
    fi
  elif [ "${TEST_GATE_LOCK_HELD:-}" = 1 ]; then
    "$@"
    return
  fi
  command -v flock >/dev/null 2>&1 || {
    echo "[test-lock] flock 명령이 없습니다. 'brew install flock' 후 다시 시도하세요." >&2
    exit 1
  }
  # 즉시 획득 못 하면 대기 중임을 알린다(조용히 멈춘 것처럼 보이지 않게).
  if ! flock -n "$TEST_GATE_LOCK" true; then
    echo "[test-lock] 다른 세션이 테스트 게이트 실행 중 — 대기합니다 (락: $TEST_GATE_LOCK)"
  fi
  # 잡은 뒤 한 줄 알린다 — 로그에 대기 줄만 있고 이 줄이 없으면 아직 락을 기다리는 게이트다(묶음으로 다시 띄울 수 있다, WP-1208).
  # 안쪽에서 같은 락으로 다시 run_locked 를 불러도 멈추지 않게 표시를 물려준다 — `1` 은 이 커밋 전 스크립트(=1 만 보고
  # 건너뜀)를 쓰는 안쪽 게이트가 같은 락을 다시 잡아 멈추지 않게 그대로 두고, 경로는 새 변수로 따로 넘긴다(WP-1811 리뷰 후속).
  # -o: 잠금 fd 를 명령에 물려주지 않는다 — 명령이 남긴 데몬·백그라운드 프로세스가 잠금을 쥐고 남아 다음 게이트가 영영 기다리지 않게(WP-2414).
  TEST_GATE_LOCK_HELD=1 TEST_GATE_LOCK_HELD_PATH="$TEST_GATE_LOCK" flock -o "$TEST_GATE_LOCK" sh -c 'echo "[test-lock] 락 획득 — 게이트 실행"; exec "$@"' sh "$@"
}
