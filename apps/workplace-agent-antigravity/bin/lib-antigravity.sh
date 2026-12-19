# Antigravity 작업 공간 엔트리포인트의 전용 함수(WP-2914) — Claude Code 이미지의 lib.sh 를 먼저 읽고 이 파일을 뒤에 읽는다(같은 이름은 덮어쓴다).
# 공용(필수 확인·폴더·추가 CA·키·git·dind·프로젝트·감독·정리·adopt_plugin_scripts·use_baked_plugin·write_superpowers_agents_md·seed_login_file·bg_wait_timeout)은
# lib.sh 그대로, 여기에는 Antigravity(agy) 만의 일을 둔다:
#   - 플러그인 고르기(use_plugin) — 빌드 때 굳힌 genia-works(antigravity 구동기 포함)만 쓴다.
#   - 환경·전역 지시·로그인 시딩(antigravity_env·write_antigravity_agents_md·seed_login),
#     모델 목록 보고(report_models·agy_models_json), 사용량 보고(report_usage·agy_usage_json — Gemini 5시간·주간 사용량, WP-3042), 감독 회차 훅(before_supervise·can_launch·pane_blocked_reason — tick 은 lib.sh).
# Antigravity CLI(agy)는 이미지에 고정 버전으로 넣는다(Dockerfile) — Gen:iA Code 처럼 Pod 가 받지 않는다.
# Codex 이미지와 달리 로그인 동기화(sync_login)·추론 강도 맞추기는 없다 — Gemini 구독의 refresh token 은 재사용할 수 있어 서버로 되올릴 필요가 없고,
# 추론 강도는 모델 이름에 붙어 있다고 보아(예: …-high) 따로 넘기지 않는다. 칸의 agy 가 도는 동안 agy 를 더 띄우지 않는 검사(agy_panes_busy)는 Codex 와 같다
# — 두 agy 가 같은 토큰 파일·대화 DB 를 동시에 고치지 않게. 모델 목록 보고·busy 검사의 모양은 lib-codex.sh 와 같다(공용으로 올리는 것은 후속).
# 함수 안 변수는 local 로 둔다 — lib.sh 는 전역 변수를 쓰므로 이름이 겹쳐 서로 덮지 않게. 일부러 내보내는 값(GW_SCRIPTS·AI_DIR·GENIA_WORKS_MODEL)만 전역이다.
# Pod 계약은 docs/integrations/agent-pod-contract.md. 맥(bash 3.2)에서도 돌게 쓴다. 로그인 정보·키 원문은 로그·명령줄에 남기지 않는다.

AGY_PLUGIN_DIR=${AGY_PLUGIN_DIR:-/opt/genia/plugin/genia-works} # 빌드 때 굳힌 genia-works 플러그인(antigravity 구동기 포함)
AGY_BIN=${AGY_BIN:-agy}                                          # 로그인 상태·모델 목록을 물을 agy(테스트는 가짜로 바꾼다)
AGY_MODELS_INTERVAL=${AGY_MODELS_INTERVAL:-21600}                # 모델 목록 보고 간격(초) — 6시간
AGY_MODELS_RETRY=${AGY_MODELS_RETRY:-600}                        # 보고에 실패했을 때 다시 해 볼 때까지(초) — 회차(60초)마다 경고하지 않게
AGY_MODELS_TIMEOUT=${AGY_MODELS_TIMEOUT:-60}                     # agy models 를 기다리는 최대 초 — 넘으면 끊는다(감독이 멈추지 않게)
AGY_USAGE_INTERVAL=${AGY_USAGE_INTERVAL:-600}                    # 사용량 보고 간격(초) — 10분
AGY_USAGE_RETRY=${AGY_USAGE_RETRY:-600}                          # 사용량 보고에 실패했거나 칸이 도는 중일 때 다시 해 볼 때까지(초)
AGY_USAGE_TIMEOUT=${AGY_USAGE_TIMEOUT:-60}                       # agy usage 를 기다리는 최대 초 — 넘으면 끊는다(감독이 멈추지 않게)
AGY_STATUS_TIMEOUT=${AGY_STATUS_TIMEOUT:-30}                     # agy login --status 를 기다리는 최대 초 — 넘으면 로그인 안 됨으로 본다
AGY_VERSION_TIMEOUT=${AGY_VERSION_TIMEOUT:-20}                   # 부팅 때 agy --version 을 기다리는 최대 초 — 넘으면 답이 없는 것으로 보고 부팅을 잇는다
# using-superpowers 스킬 파일 — 이미지가 superpowers 를 ~/.agents/skills 아래에 둔다(전역 지시가 이 경로를 가리킨다).
AGY_SUPERPOWERS_SKILL=${AGY_SUPERPOWERS_SKILL:-$HOME/.agents/skills/superpowers/using-superpowers/SKILL.md}
# agy 의 구독 로그인 토큰 — 보관본 자리. 규칙은 lib.sh 의 seed_login_file, 영속 폴더는 antigravity_env 의 링크가 잇는다.
AGY_TOKEN="$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified"
# agy 1.5.32 는 첫 기동에서 위 토큰(-unified)과 -session 표식을 이 이름으로 옮기고 옛 두 파일을 지운다(migrate.go) — 옮긴 뒤에도 로그인이 살아 있으므로
# 칸 띄우기 판정(can_launch·pane_blocked_reason)은 두 이름 중 하나만 있어도 로그인으로 본다. 시딩(seed_login)은 보관본 이름에 심고, 옮긴 토큰은 지키거나 지우기만 한다.
AGY_TOKEN_MOVED="$HOME/.gemini/antigravity-cli/antigravity-oauth-token"

# 7 의 폴더 신뢰 훅(lib.sh) — agy 구동기는 --dangerously-skip-permissions 로 돌아 신뢰 물음이 없다. ~/.claude.json 은 쓰지 않는다.
trust_folders() { return 0; }

# 2. genia-works 플러그인 — 빌드 때 굳힌 것만 쓴다. 이미지와 플러그인이 같은 릴리스로 함께 빌드되므로 마켓플레이스에서 따로 받지 않는다.
#    칸 명령(agent-project 의 antigravity 분기 → gw-antigravity-loop)이 부르는 구동기(antigravity/driver.mjs)가 있어야 한다.
#    확인·고르기는 lib.sh 의 use_baked_plugin.
use_plugin() { use_baked_plugin "$AGY_PLUGIN_DIR" antigravity; }

# 3. Antigravity 환경 — agy 가 스스로 쓰는 로그인·대화 기록 폴더(~/.gemini/antigravity-cli)를 AI 폴더(/work, 영속) 아래로 잇는다
#    (agy 가 갱신한 로그인과 이어 받을 대화가 Pod 를 다시 만들어도 남게). ~/.gemini/config(이미지가 굳힌 플러그인·구동기가 쓰는 설정)는 건드리지 않는다.
#    실폴더가 있으면(이미지 빌드 중 생긴 것) 지우고, 옛 링크면 다시 건다 — 어느 쪽이든 이 Pod 의 AI 폴더를 가리키게.
#    칸이 쓰는 GENIA_WORKS_MODEL 도 여기서 내보낸다 — 구동기(antigravity/driver.mjs)가 agy 에 --model 로 넘기는 env 이고, tmux 서버(첫 칸)가 뜨기 전에
#    내보내야 칸이 물려받는다. config.model 이 모델 id 꼴일 때만(safe_model_id — 이상한 값이 명령줄로 흘러가지 않게), 비면 내보내지 않는다(agy 기본 모델).
antigravity_env() {
  local data="$AI_DIR/antigravity/cli" link="$HOME/.gemini/antigravity-cli" model
  mkdir -p "$data" && chmod 700 "$data" || return 1
  mkdir -p "$HOME/.gemini" || return 1
  # 이미 data 를 가리키는 링크가 아니면(없음·실폴더·다른 곳을 가리키는 링크) 지우고 다시 잇는다 — 없는 경로는 readlink 가 빈 값이다.
  if [ "$(readlink "$link" 2>/dev/null)" != "$data" ]; then
    rm -rf "$link" || return 1
    ln -s "$data" "$link" || return 1
  fi
  model=$(config_get '(.config.model // "") | tostring') || return 1
  if safe_model_id "$model"; then
    export GENIA_WORKS_MODEL=$model
  else
    unset GENIA_WORKS_MODEL
    [ -z "$model" ] || log "경고: 모델 값의 꼴이 이상해 넘기지 않습니다 — Antigravity 기본 모델로 띄웁니다"
  fi
  return 0
}

# 로그인 정보 시딩(계약 「로그인 정보」) — 보관본 $AGY_TOKEN(규칙은 lib.sh 의 seed_login_file). 토큰이 있으면 같은 이름의 -session 표식을 600 파일로 둔다
# (agy 가 이 표식으로 구독 로그인을 인식한다). 토큰을 새로 심은 부팅에서는 빈 파일로 다시 만들고, 같은 버전이면 agy 가 스스로 쓴 표식을 지킨다.
# 보관본을 지웠으면 표식도 지운다. 로그인이 없으면 agy 가 인증 오류로 끝나 work-loop 가 돌지 않으므로 can_launch 가 막는다.
# 연결을 새로 하면 runner 가 Pod 를 다시 만든다.
# agy 가 토큰을 옮긴 뒤(AGY_TOKEN_MOVED)의 규칙 — seed_login_file 은 보관본(-unified)이 없으면 다시 심으므로 그 앞에서 가른다:
#   1. 같은 버전(표식이 GENIA_LOGIN_VERSION 과 같음)이고 옮긴 토큰이 있으면 아무것도 심지 않고, 남은 보관본·-session 표식은 지운다 —
#      agy 가 갱신한 옮긴 토큰 옆에 옛 Secret 값이 남으면, 다음 Pod 에서 agy 가 다시 이전하며(이전 표시 ~/.gemini/config/.migrated 는 영속이 아니다)
#      옮긴 토큰을 옛 값으로 덮을 수 있다. 옛 이미지가 되심은 보관본·임시 조치의 심볼릭 링크도 여기서 걷힌다(링크면 링크만 지운다).
#      옮긴 이름이 링크면(-unified 를 가리키는 반대 방향 임시 조치) 이 길로 가지 않는다 — 링크를 따라 옮긴 토큰으로 보면 진짜 토큰(-unified)을 지운다.
#   2. 연결이 끊겼거나(마운트 없음·빔) 새로 연결됐으면(표식 없음·버전 다름) 옮긴 토큰을 지운다 — 남기면 끊은 로그인이 살아 있거나 옛 계정이 새 토큰을 가린다.
#      끊겼으면 먼저 지우고, 새로 연결됐으면 새 토큰이 -unified 에 놓인 뒤에만 지운다 — 쓰기가 실패하면(디스크 참 등) 살아 있던 로그인까지 잃지 않게.
#      새 토큰을 놓지 못해 옮긴 토큰을 남기면 이 Pod 는 이전 계정으로 돈다 — 경고를 남기고, 다음 부팅(표식이 아직 옛 버전)에 다시 심는다.
#      표식만 못 쓴 경우에도 새 토큰이 놓였으면 옮긴 토큰을 지운다 — 두 계정의 토큰이 함께 남지 않게.
seed_login() {
  local had=1 same=0 before after src="$GENIA_RUN_DIR/login-info" mark="$AI_DIR/state/login-version"
  # 같은 연결인지(마운트가 있고 표식이 GENIA_LOGIN_VERSION 과 같음) — seed_login_file 이 덮지 않는 조건과 같다.
  if [ -s "$src" ] && [ -f "$mark" ] && [ "$(cat "$mark" 2>/dev/null)" = "${GENIA_LOGIN_VERSION:-}" ]; then same=1; fi
  if [ "$same" = 1 ] && [ ! -L "$AGY_TOKEN_MOVED" ] && login_file_ready "$AGY_TOKEN_MOVED"; then
    rm -f "$AGY_TOKEN" "${AGY_TOKEN}-session"
    return 0
  fi
  [ -s "$src" ] || rm -f "$AGY_TOKEN_MOVED"
  login_file_ready "$AGY_TOKEN" || had=0
  before=$(cat "$mark" 2>/dev/null)
  seed_login_file "$AGY_TOKEN" Gemini
  after=$(cat "$mark" 2>/dev/null)
  # 새로 연결됐으면 새 토큰이 놓였는지 보고 그제야 옮긴 토큰을 지운다(위 규칙 2). $(…) 는 끝 줄바꿈을 떼므로 gw_write_atomic 이 붙인 줄바꿈과 상관없이 비교된다.
  if [ "$same" = 0 ] && [ -s "$src" ]; then
    if [ "$(cat "$AGY_TOKEN" 2>/dev/null)" = "$(cat "$src")" ]; then
      rm -f "$AGY_TOKEN_MOVED"
    elif [ -e "$AGY_TOKEN_MOVED" ]; then
      log "경고: 새 Gemini 로그인 정보를 놓지 못해 agy 가 옮긴 이전 로그인을 남깁니다 — 이 Pod 는 이전 계정으로 돌고, 다음 부팅에 다시 심습니다"
    fi
  fi
  if login_file_ready "$AGY_TOKEN"; then
    # 토큰을 새로 심었으면(보관본이 없었거나 login-version 이 바뀜 — 다른 구독 계정일 수 있다) 표식을 빈 600 파일로 다시 만든다(옛 내용 버림).
    # 같은 버전이라 토큰을 덮지 않았으면 이미 있는 표식은 그대로 두고(없을 때만 만든다) 권한만 600 으로 맞춘다.
    if [ "$had" = 0 ] || [ "$before" != "$after" ] || [ ! -e "${AGY_TOKEN}-session" ]; then
      (umask 077 && : > "${AGY_TOKEN}-session")
    fi
    chmod 600 "${AGY_TOKEN}-session"
  else
    rm -f "${AGY_TOKEN}-session"
  fi
  return 0
}

# 3b. 전역 지시(AGENTS.md) — superpowers 의 세션 시작 안내(using-superpowers)를 agy 에 싣는다. agy 는 superpowers 의 세션 시작 hook 을 돌리지
#     않으므로 ~/.gemini/AGENTS.md(전역 지시)에 짧은 지시를 매번 새로 쓴다. 본문과 스킬이 없을 때의 처리는 lib.sh 의 write_superpowers_agents_md 가
#     하고, 여기서는 Antigravity 의 경로와 스킬 부르기·도구 이름 대응 항목만 넘긴다.
write_antigravity_agents_md() {
  write_superpowers_agents_md "$HOME/.gemini/AGENTS.md" "$AGY_SUPERPOWERS_SKILL" \
    "- 어떤 일을 하든(질문에 답하기 전 포함) 맞는 스킬이 있는지 먼저 확인하고, 있으면 그 스킬 파일을 읽어 그 절차대로 한다.
- 스킬 안의 Claude Code 전용 도구 이름(Skill·Task 등)은 Antigravity 에서 같은 일을 하는 도구로 바꿔 쓴다 — using-superpowers 의 references/antigravity-tools.md 를 본다."
}

# agy 가 로그인돼 있는지 — `agy login --status` 가 AGY_STATUS_TIMEOUT 초 안에 종료 0 이면 0. 출력·stderr 는 버린다(무엇이 섞일지 모른다).
# 로그인 안 됨은 종료 1(실측), 답이 없으면 시간 제한으로 끊겨 128 이상 — 둘 다 로그인 안 됨으로 본다.
agy_signed_in() {
  bg_wait_timeout "$AGY_STATUS_TIMEOUT" "$AGY_BIN" login --status >/dev/null 2>&1 </dev/null
}

# 부팅 때 agy 가 실제로 도는지 — `agy --version` 의 첫 줄을 내보낸다(답이 없거나 실패하면 빈 줄). AGY_VERSION_TIMEOUT 초 안에 끝나야 한다 —
# agy 가 멈추면 엔트리포인트가 여기서 막혀 칸을 영영 띄우지 못하기 때문이다(PR #2884 리뷰 후속).
agy_version_line() {
  bg_wait_timeout "$AGY_VERSION_TIMEOUT" "$AGY_BIN" --version 2>/dev/null </dev/null | head -n 1
}

# 한 감독 회차(SUPERVISE_TICKS)에서는 agy_signed_in 을 한 번만 부른다 — before_supervise·tick 의 can_launch·pane_blocked_reason 이 같은 회차에서 각자 부르면
# agy 를 두세 번 띄우고, agy 가 멈추면 한 회차가 시간 제한의 몇 배로 늘기 때문이다. 결과를 회차 번호와 함께 남기고 같은 회차면 그 값을 다시 쓴다(다음 회차에 다시 판정).
# 회차 밖(부팅 중·테스트의 직접 호출 — SUPERVISE_TICKS 가 0)에는 캐시하지 않는다.
# 한 번 로그인이 확인된 뒤에는(AGY_SIGNED_EVER) 잠깐의 실패로 막지 않는다:
#   - 칸의 agy 가 도는 중이면(agy_panes_busy) 묻지 않고 로그인된 것으로 본다 — 같은 토큰 파일·대화 DB 를 쓰는 agy 를 하나 더 띄우지 않게(로그인이
#     풀렸으면 칸의 구동기 회차가 스스로 실패한다). 이 검사와 `login --status` 사이에 칸이 agy 를 막 띄우는 짧은 틈은 남는다 — Codex 와 같은
#     설계이고, 두 agy 가 실제로 토큰을 함께 고치는지는 구독 로그인이 있어야 재므로 WP-2903 의 토큰 갱신 확인에서 본다.
#   - 묻기가 실패해도 AGY_STATUS_FAILS_LIMIT(3)번 잇달아 실패할 때까지는 로그인된 것으로 본다 — 네트워크·부하로 한 번 늦은 것 때문에 칸 살피기를
#     건너뛰고 관리 화면에 「막힘」을 깜빡이지 않게. 처음(한 번도 확인되지 않음)에는 한 번 실패로 막는다.
#   - 「잇달아」는 성공 없이, 앞 실패에서 AGY_STATUS_FAILS_WINDOW 초 안에 다시 실패한 것이다. 칸이 도는 회차(묻지 않음)는 세기를 바꾸지 않는다 —
#     칸이 돈다는 것만으로는 로그인이 살아 있는지 모르고(풀린 로그인도 OAuth 를 60초쯤 기다리며 돈다), 그 회차가 세기를 지우면 막힘이 숨는다.
#     대신 긴 칸 작업으로 벌어진 떨어진 실패는 시간 창으로 거른다(PR #2884 리뷰 후속).
AGY_STATUS_FAILS_LIMIT=${AGY_STATUS_FAILS_LIMIT:-3}
AGY_SIGNED_TICK=""
AGY_SIGNED_RC=1
AGY_SIGNED_EVER=0
AGY_STATUS_FAILS=0
AGY_STATUS_FAILS_WINDOW=${AGY_STATUS_FAILS_WINDOW:-600} # 이 초 안에 이어진 실패만 잇단 실패로 센다(칸이 도는 회차는 묻지 않아 실패 사이가 벌어진다)
AGY_STATUS_LAST_FAIL=""                                # 마지막으로 login --status 가 실패한 때(SECONDS)
agy_signed_in_once_per_tick() {
  if [ "${SUPERVISE_TICKS:-0}" -gt 0 ] && [ "$AGY_SIGNED_TICK" = "$SUPERVISE_TICKS" ]; then
    return "$AGY_SIGNED_RC"
  fi
  if [ "$AGY_SIGNED_EVER" = 1 ] && agy_panes_busy; then
    AGY_SIGNED_RC=0
  elif agy_signed_in; then
    AGY_SIGNED_RC=0
    AGY_SIGNED_EVER=1
    AGY_STATUS_FAILS=0
  else
    # 마지막 실패에서 AGY_STATUS_FAILS_WINDOW 초 넘게 지났으면 잇단 실패가 아니다 — 세기를 새로 한다(사이에 긴 칸 작업이 낀 떨어진 실패).
    if [ -n "$AGY_STATUS_LAST_FAIL" ] && [ $((SECONDS - AGY_STATUS_LAST_FAIL)) -gt "$AGY_STATUS_FAILS_WINDOW" ]; then
      AGY_STATUS_FAILS=0
    fi
    AGY_STATUS_LAST_FAIL=$SECONDS
    AGY_STATUS_FAILS=$((AGY_STATUS_FAILS + 1))
    if [ "$AGY_SIGNED_EVER" = 1 ] && [ "$AGY_STATUS_FAILS" -lt "$AGY_STATUS_FAILS_LIMIT" ]; then
      log "경고: agy login --status 가 실패했습니다($AGY_STATUS_FAILS/$AGY_STATUS_FAILS_LIMIT) — 잇달아 $AGY_STATUS_FAILS_LIMIT 번 실패하면 칸을 멈춥니다"
      AGY_SIGNED_RC=0
    else
      AGY_SIGNED_RC=1
    fi
  fi
  AGY_SIGNED_TICK=${SUPERVISE_TICKS:-0}
  return "$AGY_SIGNED_RC"
}

# 칸의 agy 가 도는지 — 구동기(antigravity/driver.mjs)는 `agy --output-format stream-json --dangerously-skip-permissions … -p <프롬프트>` 로 부른다.
# 이 컨테이너에서 그 인자로 agy 를 띄우는 것은 칸뿐이다. 패턴은 테스트가 바꾼다.
AGY_PANE_PATTERN=${AGY_PANE_PATTERN:-(agy|antigravity)[^ ]* .*--output-format stream-json}
agy_panes_busy() {
  pgrep -f -- "$AGY_PANE_PATTERN" >/dev/null 2>&1
}

# agy 의 구독 로그인 토큰이 있는지 — 보관본 이름(-unified) 또는 agy 가 옮긴 이름(AGY_TOKEN_MOVED) 중 하나가 내용이 있는 파일이면 0.
agy_token_ready() {
  login_file_ready "$AGY_TOKEN" || login_file_ready "$AGY_TOKEN_MOVED"
}

# 칸을 띄울 수 있는지(lib.sh tick 의 훅) — 토큰(보관본 또는 agy 가 옮긴 것)이 있고 agy 가 로그인됐다고 답할 때만. 아니면 칸도 알림 감시 창도 띄우지 않고 모델 목록도 묻지 않는다.
can_launch() { agy_token_ready && agy_signed_in_once_per_tick; }

# 막힌 이번 회차의 까닭을 다시 판정한다(lib.sh tick 의 훅) — 토큰이 없는지, 있는데 agy 가 로그인을 인정하지 않는지를 사유로 적는다.
# 둘 다 아니면 풀렸다 — 사유 파일은 남기고 1 을 돌려, 다음 회차의 pane_report_ok_once 가 ok 를 보고한 뒤 지우게 한다(lib.sh 주석).
pane_blocked_reason() {
  if ! agy_token_ready; then
    pane_blocked "경고: Gemini(Antigravity) 로그인 정보가 연결되지 않았습니다 — 관리 화면에서 연결하세요(연결 전에는 칸을 띄우지 않습니다)"
    return 0
  fi
  if ! agy_signed_in_once_per_tick; then
    pane_blocked "경고: Antigravity 로그인이 확인되지 않습니다(agy login --status 실패) — 관리 화면에서 로그인 정보를 다시 연결하세요"
    return 0
  fi
  return 1
}

# 감독 회차마다 칸 살피기 전(lib.sh tick 의 훅) — 띄울 수 있으면 때가 된 모델 목록 보고(report_models)와 사용량 보고(report_usage). 첫 회차에는 칸이 아직 없고,
# start_projects(저장소 받기)가 길어도 화면의 모델 선택지가 일찍 채워진다. 늘 0.
before_supervise() {
  if can_launch; then
    report_models
    report_usage
  fi
  return 0
}

# agy models 출력(텍스트) → gw-models 본문 {"models":[{"id","label","efforts":[]}]} — agy_models_json <원문 파일>.
# 로그인한 실제 출력을 본 적이 없어(WP-2903 에서 확인) 흔한 목록 모양을 받되 모델 id 꼴만 고른다:
#   - 색 제어 문자(ESC [ … 글자)와 줄 앞뒤 공백을 떼고, 줄 앞 목록 표시(`* `·`- `·`• `·`1. `·`1) `)도 뗀다.
#   - 첫 낱말에서 `models/` 앞붙이를 떼고, 그 낱말이 ^[a-z0-9][a-z0-9._-]*$ 이면서 영문 소문자와 `-` 를 하나 이상 포함하고 `..` 이 없으면 모델 id 다
#     (gemini-4-neon-high 처럼 — `loading...`·`no models available`·`123` 같은 안내·숫자 줄은 걸러진다. `Fetching …`·`Error: …` 는 대문자라 걸러진다).
#   - 첫 낱말은 공백이나 `:` 앞까지다. 나머지(앞 공백과 -·: 구분자를 뗀 것)가 label 이고 없으면 id. 같은 id 는 처음 것만.
# 모델이 하나도 없으면 실패(1) — 빈 목록을 보내 Works 의 선택지를 지우지 않게.
# shellcheck disable=SC2016 # jq 프로그램이라 셸이 풀지 않게 작은따옴표로 둔다.
AGY_MODELS_JQ='[ inputs
    | gsub("\u001b\\[[0-9;]*[A-Za-z]"; "")
    | gsub("^\\s+|\\s+$"; "")
    | sub("^([*\u2022-]|[0-9]+[.)])\\s+"; "")
    | select(length > 0)
    | capture("^(?<id>[^\\s:]+)(?<rest>.*)$")
    | .id |= sub("^models/"; "")
    | select((.id | test("^[a-z0-9][a-z0-9._-]*$")) and (.id | test("[a-z]")) and (.id | test("-")) and ((.id | test("\\.\\.")) | not))
    | (.rest | sub("^[\\s:-]+"; "")) as $label
    | { id: .id, label: (if $label == "" then .id else $label end), efforts: [] } ]
  | reduce .[] as $m ([]; if any(.[]; .id == $m.id) then . else . + [$m] end)
  | if length > 0 then { models: . } else error("empty") end'
agy_models_json() {
  jq -nRc "$AGY_MODELS_JQ" < "$1" 2>/dev/null || return 1 # jq 의 error("empty") 는 5 로 끝난다 — 실패는 1 로 맞춘다
}

# 모델 목록을 한 번 받아 Works 에 알린다 — 실패면 사유를 경고 한 줄로 남기고 0 이 아닌 값.
#   agy 는 AGY_MODELS_TIMEOUT 초 안에 끝나야 한다(bg_wait_timeout) — 감독 회차가 여기서 멈추면 칸을 띄우지도 살피지도 못한다.
#   agy 의 stderr 는 버린다(오류 문구에 무엇이 섞일지 모른다) — 실패는 종료 코드와 목록 모양만. 받은 목록·본문은 /work/tmp 의 600 파일로만 다룬다.
#   옛 플러그인(gw-models 없음)이면 알릴 곳이 없어 agy 를 띄우지 않고 한 번만 경고한 뒤 성공으로 친다.
#   gw-models 는 늘 0 으로 끝나고 실패 사유를 stderr 한 줄로만 낸다(비밀 없음) — 그 줄이 있으면 로그에 옮기고 실패로 친다(6시간 기다리지 않게).
#   마지막 성공 시각을 $AI_DIR/state/models-reported 에 적는다(밖에서 볼 수 있게).
agy_models_report_once() {
  local gw="$GW_SCRIPTS/gw-models" raw body err rc
  # 옛 플러그인 — 알릴 곳이 없으니 목록을 받지 않는다(Codex 와 달리 받은 목록으로 할 다른 일이 없다). 경고는 한 번만.
  if [ ! -x "$gw" ]; then
    if [ -z "${AGY_MODELS_WARNED:-}" ]; then
      log "경고: 이 플러그인 버전에는 gw-models 가 없습니다 — Antigravity 모델 목록을 Works 에 알리지 못합니다"
      AGY_MODELS_WARNED=1
    fi
    return 0
  fi
  raw=$(umask 077 && mktemp "$GENIA_WORK/tmp/agy-models.XXXXXX") || {
    log "경고: 모델 목록을 받을 임시 파일을 $GENIA_WORK/tmp 에 만들지 못했습니다 — $AGY_MODELS_RETRY 초 뒤 다시 합니다"
    return 1
  }
  body="$raw.body"
  err="$raw.err"
  rc=0
  bg_wait_timeout "$AGY_MODELS_TIMEOUT" "$AGY_BIN" models > "$raw" 2>/dev/null </dev/null || rc=$?
  if [ "$rc" != 0 ]; then
    log "경고: Antigravity 모델 목록을 읽지 못했습니다(agy 종료 코드 $rc — 128 이상은 $AGY_MODELS_TIMEOUT 초 제한으로 끊은 것) — $AGY_MODELS_RETRY 초 뒤 다시 합니다"
  elif ! (umask 077 && agy_models_json "$raw" > "$body"); then
    rc=1
    log "경고: Antigravity 모델 목록의 형식이 다르거나 비었습니다(로그인이 안 됐을 수 있습니다) — $AGY_MODELS_RETRY 초 뒤 다시 합니다"
  else
    # 신원은 이 AI — 엔트리포인트 셸에는 칸과 달리 GENIA_WORKS_AS 가 없어 여기서 넘긴다(키는 gw-models 가 키 저장소에서 읽는다). stdout 은 버린다.
    GENIA_WORKS_AS="$GENIA_AGENT_NAME" "$gw" < "$body" >/dev/null 2> "$err"
    if [ -s "$err" ]; then
      rc=1
      log "경고: $(head -n 1 "$err") — $AGY_MODELS_RETRY 초 뒤 다시 합니다"
    else
      date +%s > "$AI_DIR/state/models-reported" 2>/dev/null
      log "Antigravity 모델 목록을 알렸습니다($(jq '.models | length' "$body" 2>/dev/null)개)"
    fi
  fi
  rm -f "$raw" "$body" "$err"
  return "$rc"
}

# 모델 목록 보고 — 로그인한 구독이 받는 모델 목록(계정마다 다르다)을 Works 에 알린다(agy_models_report_once).
# 언제: 띄울 수 있는 첫 감독 회차에 칸을 띄우기 전(before_supervise — tick 이 supervise_once 보다 먼저 부른다), 그 뒤 AGY_MODELS_INTERVAL
#   (6시간)마다. 실패하면 AGY_MODELS_RETRY(10분) 뒤(회차마다 경고하지 않게).
# 칸의 agy 가 도는 동안은 묻지 않고 AGY_MODELS_RETRY 뒤 다시 본다 — 같은 토큰 파일·대화 DB 를 두 agy 가 동시에 갱신하다 토큰 파일이 깨지지 않게
#   (refresh token 은 재사용할 수 있지만 파일 쓰기가 겹치는 것은 다른 문제다). 구동기는 work-loop 한 번을 부르는 동안만 agy 를 띄우므로 쉬는 틈이 생긴다.
# 시각은 셸의 SECONDS(시작 뒤 초)로 잰다 — 회차(60초)마다 date 를 띄우지 않게.
AGY_MODELS_NEXT=0
report_models() {
  [ "$SECONDS" -ge "$AGY_MODELS_NEXT" ] || return 0
  if agy_panes_busy; then
    log "칸의 agy 가 도는 중이라 모델 목록 묻기를 $AGY_MODELS_RETRY 초 미룹니다(토큰 파일 갱신이 겹치지 않게)"
    AGY_MODELS_NEXT=$((SECONDS + AGY_MODELS_RETRY))
  elif agy_models_report_once; then
    AGY_MODELS_NEXT=$((SECONDS + AGY_MODELS_INTERVAL))
  else
    AGY_MODELS_NEXT=$((SECONDS + AGY_MODELS_RETRY))
  fi
  return 0
}

# agy usage --json 출력 → gw-usage 본문 한 줄 {"fiveHour":{"usedPercent","resetsAt"?,"secondaryUsedPercent"?,"secondaryResetsAt"?},"weekly":{…}} — agy_usage_json <원문 파일>.
# 규칙(WP-3042):
#   - .status 가 "SUCCESS" 가 아니면 실패. command.data.groups 에 name 이 "Gemini Models" 인 계열이 없어도 실패.
#   - 창 매핑은 "5h" → fiveHour, "weekly" → weekly. remaining_fraction 이 0~1 숫자가 아닌 버킷은 무시한다(범위 밖 값을 서버에 보내지 않게).
#   - usedPercent = (1 - remaining_fraction) × 100 을 소수 둘째 자리로 반올림. resetsAt 은 reset_time 이 UTC ISO-8601 시각(예 2026-12-19T23:51:13Z, 소수 초 허용)으로 읽힐 때만 싣는다(안 쓴 창에는 없다).
#     꼴을 정규식으로 먼저 보고(strptime 은 자릿수 모자람·앞뒤 공백을 받아 준다) 다시 시각 글자로 바꿔 같을 때만 받는다(2월 30일·60초 같은 없는 시각을 거른다).
#     형식이 다른 값(빈 글자·오프셋·다른 꼴)은 그 칸만 빼고 보낸다 — 서버의 Instant 파싱이 실패하면 보고 전체가 400 이 되어 10분마다 실패하기 때문이다.
#   - secondary* 는 name 에 "Claude" 가 든 계열(Claude and GPT models)의 같은 창 값 — 화면의 title 로만 쓰이고 판정에는 안 쓰인다.
#   - Gemini 계열 창이 하나도 안 나오면 실패 — 빈 값을 보내 마지막 값을 흐리지 않게. 깨진 JSON·빈 출력도 실패(1).
# shellcheck disable=SC2016 # jq 프로그램이라 셸이 풀지 않게 작은따옴표로 둔다.
AGY_USAGE_JQ='def valid_bucket($w): select(.window == $w and (.remaining_fraction | type) == "number" and .remaining_fraction >= 0 and .remaining_fraction <= 1);
  def first_bucket($groups; $w): [ $groups[] | (.buckets // [])[] | valid_bucket($w) ] | first;
  def pct: (((1 - .remaining_fraction) * 10000) | round) / 100;
  def iso_utc: type == "string"
    and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]+)?Z$")
    and (sub("\\.[0-9]+Z$"; "Z") as $s | ($s | try (fromdateiso8601 | todateiso8601) catch null) == $s);
  def reset($key): if (.reset_time | iso_utc) then { ($key): .reset_time } else {} end;
  if .status != "SUCCESS" then error("status") else . end
  | [ .command.data.groups[]? ] as $groups
  | [ $groups[] | select(.name == "Gemini Models") ] as $gemini
  | [ $groups[] | select((.name | type) == "string" and (.name | contains("Claude"))) ] as $claude
  | def window($w):
      first_bucket($gemini; $w) as $g
      | first_bucket($claude; $w) as $c
      | if $g == null then null
        else { usedPercent: ($g | pct) } + ($g | reset("resetsAt"))
          + (if $c == null then {} else { secondaryUsedPercent: ($c | pct) } + ($c | reset("secondaryResetsAt")) end)
        end;
    { fiveHour: window("5h"), weekly: window("weekly") }
  | with_entries(select(.value != null))
  | if length > 0 then . else error("empty") end'
agy_usage_json() {
  jq -ce "$AGY_USAGE_JQ" < "$1" 2>/dev/null || return 1 # 파싱 실패(2)·error(5)·출력 없음(4) 모두 1 로 맞춘다
}

# 사용량을 한 번 받아 Works 에 알린다 — 실패면 사유를 경고 한 줄로 남기고 0 이 아닌 값. agy_models_report_once 와 같은 모양이다.
#   agy usage --json 은 AGY_USAGE_TIMEOUT 초 안에 끝나야 한다(bg_wait_timeout). stderr 는 버린다(무엇이 섞일지 모른다) — 실패는 종료 코드와 모양만.
#   받은 원문·본문은 $GENIA_WORK/tmp 의 600 파일로만 다루고 끝나면 지운다. 본문에는 창별 값만 있다(토큰·로그인 정보 없음).
#   옛 플러그인(gw-usage 없음)이면 알릴 곳이 없어 agy 를 띄우지 않고 한 번만 경고한 뒤 성공으로 친다.
#   gw-usage 는 늘 0 으로 끝나고 실패 사유를 stderr 한 줄로만 낸다(비밀 없음) — 그 줄이 있으면 로그에 옮기고 실패로 친다(10분 뒤 다시 하게).
agy_usage_report_once() {
  local gw="$GW_SCRIPTS/gw-usage" raw body err rc
  if [ ! -x "$gw" ]; then
    if [ -z "${AGY_USAGE_WARNED:-}" ]; then
      log "경고: 이 플러그인 버전에는 gw-usage 가 없습니다 — Antigravity 사용량을 Works 에 알리지 못합니다"
      AGY_USAGE_WARNED=1
    fi
    return 0
  fi
  raw=$(umask 077 && mktemp "$GENIA_WORK/tmp/agy-usage.XXXXXX") || {
    log "경고: 사용량을 받을 임시 파일을 $GENIA_WORK/tmp 에 만들지 못했습니다 — $AGY_USAGE_RETRY 초 뒤 다시 합니다"
    return 1
  }
  body="$raw.body"
  err="$raw.err"
  rc=0
  bg_wait_timeout "$AGY_USAGE_TIMEOUT" "$AGY_BIN" usage --json > "$raw" 2>/dev/null </dev/null || rc=$?
  if [ "$rc" != 0 ]; then
    log "경고: Antigravity 사용량을 읽지 못했습니다(agy 종료 코드 $rc — 128 이상은 $AGY_USAGE_TIMEOUT 초 제한으로 끊은 것) — $AGY_USAGE_RETRY 초 뒤 다시 합니다"
  elif ! (umask 077 && agy_usage_json "$raw" > "$body"); then
    rc=1
    log "경고: Antigravity 사용량의 형식이 다르거나 비었습니다(로그인이 안 됐거나 Gemini 계열이 없을 수 있습니다) — $AGY_USAGE_RETRY 초 뒤 다시 합니다"
  else
    # 신원은 이 AI — 엔트리포인트 셸에는 GENIA_WORKS_AS 가 없어 여기서 넘긴다(키는 gw-usage 가 키 저장소에서 읽는다). stdout 은 버린다.
    (umask 077 && GENIA_WORKS_AS="$GENIA_AGENT_NAME" "$gw" < "$body" >/dev/null 2> "$err")
    if [ -s "$err" ]; then
      rc=1
      log "경고: $(head -n 1 "$err") — $AGY_USAGE_RETRY 초 뒤 다시 합니다"
    else
      log "Antigravity 사용량을 알렸습니다"
    fi
  fi
  rm -f "$raw" "$body" "$err"
  return "$rc"
}

# 사용량 보고 — 묶인 Gemini 구독의 5시간·주간 사용량을 Works 에 알린다(agy_usage_report_once). 관리자 AI 계정 표의 막대·상태가 이 값으로 채워진다.
# 언제: 띄울 수 있는 첫 감독 회차, 그 뒤 AGY_USAGE_INTERVAL(10분)마다. 실패하면 AGY_USAGE_RETRY 뒤.
# 칸의 agy 가 도는 동안은 묻지 않고 AGY_USAGE_RETRY 뒤 다시 본다 — agy usage 가 토큰 파일을 고쳐 쓰는지 이 환경에서 확인할 수 없어
#   모델 목록 보고와 같이 안전한 쪽(칸이 쉬는 틈에만)으로 한다. 구동기는 work-loop 한 번을 부르는 동안만 agy 를 띄우므로 쉬는 틈이 생긴다.
AGY_USAGE_NEXT=0
report_usage() {
  [ "$SECONDS" -ge "$AGY_USAGE_NEXT" ] || return 0
  if agy_panes_busy; then
    log "칸의 agy 가 도는 중이라 사용량 묻기를 $AGY_USAGE_RETRY 초 미룹니다(토큰 파일 갱신이 겹치지 않게)"
    AGY_USAGE_NEXT=$((SECONDS + AGY_USAGE_RETRY))
  elif agy_usage_report_once; then
    AGY_USAGE_NEXT=$((SECONDS + AGY_USAGE_INTERVAL))
  else
    AGY_USAGE_NEXT=$((SECONDS + AGY_USAGE_RETRY))
  fi
  return 0
}
