# genia-works 플러그인 sh 스크립트 공용 함수 — 각 스크립트가 source 한다(실행 파일 아님).
# 사용자 데이터는 플러그인 폴더(버전마다 바뀜)가 아니라 홈 ~/.genia-works 에 둔다.
GW_HOME="${HOME}/.genia-works"
GW_KEYS="$GW_HOME/keys"
GW_SESSIONS="$GW_HOME/sessions"
# 세션별 하트비트 상태 파일 폴더(WP-2353) — 파일 이름은 세션 선택 파일과 같은 세션 키(gw-session-key: "<pid>-<시작 시각>").
GW_HEARTBEATS="$GW_HOME/heartbeat"

# 이 파일(gw-lib.sh)이 있는 폴더(WP-1707) — 플러그인 자기 파일(../.claude-plugin/plugin.json)을 찾는 기준.
# POSIX sh 는 source 된 파일의 경로를 알려 주지 않으므로 차례로 본다: bash 면 BASH_SOURCE, 부른 스크립트($0) 폴더에
# gw-lib.sh 가 있으면 그 폴더(플러그인 scripts/ 의 스크립트), 아니면 부른 쪽이 정해 둔 GW_SCRIPTS(작업 공간 lib.sh·lib-codex.sh 가
# 플러그인 폴더를 찾아 정한 뒤 source 한다). 어느 것도 아니면 비워 둔다 — 그때는 플러그인 버전을 못 읽어 헤더만 빠진다.
# 나중에 부른 쪽이 cd 해도 어긋나지 않게 source 할 때 한 번 절대 경로로 굳힌다.
_GW_LIB_DIR=""
if [ -n "${BASH_SOURCE:-}" ] && [ -f "$BASH_SOURCE" ]; then
  _GW_LIB_DIR=$(cd "$(dirname "$BASH_SOURCE")" 2>/dev/null && pwd)
elif [ -f "$(dirname "$0")/gw-lib.sh" ]; then
  _GW_LIB_DIR=$(cd "$(dirname "$0")" 2>/dev/null && pwd)
elif [ -n "${GW_SCRIPTS:-}" ] && [ -f "$GW_SCRIPTS/gw-lib.sh" ]; then
  _GW_LIB_DIR=$(cd "$GW_SCRIPTS" 2>/dev/null && pwd)
fi

# 이름 검사 — 파일 이름으로 쓰므로 경로 조작(../, /)·공백·빈 값을 막는다.
# me 는 "내 토큰" 선택값(gw-session select me)이라 키 이름으로 쓰면 선택할 수 없으므로 예약한다.
gw_valid_name() {
  case "$1" in
    '' | . | .. | me | *[!A-Za-z0-9._@-]*) return 1 ;;
  esac
  return 0
}

# 프로세스 시작 시각을 늘 같은 모양으로 — 예: Thu_Oct_15_06_00_00_2026. 못 읽으면(프로세스 없음 등) 아무것도 내지 않고 1.
# 시작 시각 문자열은 지역 시간대(TZ·DST)에 따라 달라진다 — 세션 도중 시간대가 바뀌면 키가 어긋나
# 헤더가 {}(내 토큰)로 나가고 선택 파일이 지워져 신원이 조용히 뒤집힌다. 그래서 UTC·C 로캘로 고정한다.
gw_lstart() {
  _gw_ls=$(TZ=UTC0 LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null | tr -s ' :' '__' | sed 's/^_//;s/_$//')
  [ -n "$_gw_ls" ] || return 1
  printf '%s\n' "$_gw_ls"
}

# 프로세스 하나의 세션 키 "<pid>-<시작 시각>". pid 가 다시 쓰여도 시작 시각이 달라 키가 겹치지 않는다.
# 세션 선택 파일 이름(gw-session)과 work-loop 잠금(loop-lock)이 같은 키를 쓴다.
gw_proc_key() {
  _gw_ls=$(gw_lstart "$1") || return 1
  printf '%s-%s\n' "$1" "$_gw_ls"
}

# 키 파일 내용 검사 — 비어 있지 않고, 보이는 문자(공백·제어 문자 없음)만이며, JSON 을 깨는 따옴표·역슬래시가 없어야 한다.
# 헤더 스크립트(gw-headers)와 존재 확인(gw-keys has)이 같은 기준을 쓰도록 한곳에 둔다.
gw_key_ok() {
  case "$1" in
    '' | *[![:graph:]]* | *'"'* | *\\*) return 1 ;;
  esac
  return 0
}

# 키 읽기 — 이름이 유효하고 파일이 있고 첫 줄이 gw_key_ok 를 통과하면 키를 출력하고 0. 아니면 아무것도 내지 않고
# 이름이 틀렸거나 파일이 없으면 1, 파일은 있는데 키 형식이 아니면 2(gw-agent-projects 가 둘을 나눠 알린다).
# 헤더 스크립트·존재 확인(gw-keys has)·세션 선택이 같은 기준을 한 함수로 쓴다(호출 쪽에서 존재 확인만 할 때는 출력을 버린다).
gw_read_key() {
  gw_valid_name "$1" && [ -f "$GW_KEYS/$1" ] || return 1
  _gw_k=""
  { IFS= read -r _gw_k || true; } 2>/dev/null < "$GW_KEYS/$1"
  gw_key_ok "$_gw_k" || return 2
  printf '%s\n' "$_gw_k"
}

# 칸으로 띄울 수 있는 실행기 — claude(Claude Code)·genia(genia 확장, WP-1294)·codex(Codex 구동기, WP-1295)·opencode(OpenCode 구동기, WP-1410)·antigravity(Antigravity 구동기, WP-2913).
GW_LAUNCH_CLIS="claude genia codex opencode antigravity"

# 실행기 이름 검사 — AI 폴더 설정(agent-home set cli)과 칸 띄우기가 같은 기준을 쓴다.
gw_valid_cli() {
  [ -n "${1:-}" ] || return 1
  case " $GW_LAUNCH_CLIS " in *" $1 "*) return 0 ;; esac
  return 1
}

# 실행기(AI 를 돌리는 CLI) 실행 파일로 보이는 단어인지 — 「이 세션」 찾기가 쓴다(WP-1292).
#   claude — 네이티브(claude, …/claude, …/claude/versions/x)와 npm(node …/bin/claude)
#   genia  — 실행 스크립트(~/.local/bin/genia)가 exec 하는 ~/.genia/app/genia(bun 으로 묶은 실행 파일)
#   codex  — 네이티브(codex, …/codex)와 npm(node …/bin/codex.js)
#   opencode — 네이티브(opencode, …/opencode)와 npm(node …/bin/opencode — opencode-ai 의 실행 스크립트)
#   antigravity — 실행 파일 이름이 antigravity 또는 agy(…/agy, WP-2913)
gw_is_cli_word() {
  case "$1" in
    claude | */claude | */claude.exe | */claude/versions/*) return 0 ;;
    genia | */genia) return 0 ;;
    codex | */codex | */codex.js) return 0 ;;
    opencode | */opencode) return 0 ;;
    # Antigravity 는 실행 파일 이름이 antigravity 와 agy 둘 다 쓰인다.
    antigravity | */antigravity | agy | */agy) return 0 ;;
  esac
  return 1
}

# 프로세스의 명령줄이 실행기로 보이는지 — 앞 두 단어만 본다(node …/bin/claude 처럼 둘째 단어일 수 있다).
# 위치 인자를 바꾸므로 하위 셸에서 돌린다(부르는 쪽의 $1… 를 건드리지 않게).
gw_is_cli_proc() (
  set -f
  # shellcheck disable=SC2046 — args 를 단어로 나눠 앞 두 단어만 본다.
  set -- $(ps -o args= -p "$1" 2>/dev/null)
  gw_is_cli_word "${1:-}" || gw_is_cli_word "${2:-}"
)

# 가장 가까운 실행기 조상 프로세스 번호(=「이 세션」) — 환경변수(CLAUDE_PID 등)는 부모 세션에서 상속돼 믿을 수 없어 ps 로 찾는다(3차 실험).
# 세션 신원 선택·work-loop 잠금(loop-lock)이 이 값으로 세션을 가른다.
gw_cli_pid() {
  # GW_START_PID 는 테스트 전용 훅(가짜 ps 표에서 시작 프로세스를 고정) — 운영에서는 설정하지 않는다.
  p="${GW_START_PID:-$PPID}"
  while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null; do
    if gw_is_cli_proc "$p"; then
      echo "$p"
      return 0
    fi
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done
  return 1
}

# 프로세스가 살아 있는지 — kill -0 이 성공하거나(다른 사용자 프로세스는 EPERM 으로 실패하므로) ps 가 그 pid 를 보여 주면 산 것으로 본다.
# GW_PRUNE_PS_ONLY 는 테스트 전용 훅(가짜 pid 가 진짜 프로세스와 겹치지 않게 kill 검사를 건너뛰고 가짜 ps 표만 본다) — 운영에서는 설정하지 않는다.
gw_pid_alive() {
  [ -n "${GW_PRUNE_PS_ONLY:-}" ] || ! kill -0 "$1" 2>/dev/null || return 0
  [ -n "$(ps -o pid= -p "$1" 2>/dev/null | tr -d ' ')" ]
}

# work-loop 잠금 값(<pid>-<시작 시각>)을 쥔 세션이 지금도 살아 있는지 — 살아 있으면 0, 아니면 1(WP-2398).
# work-loop 잠금 홀더 확인 — loop-lock 의 넘겨받기 판정(acquire)과 「칸이 도는가」 판정(status·정리 스크립트)이 함께 쓴다.
# pid 가 살아 있고 실행기이고 그 pid 의 지금 시작 시각이 값과 같아야 산 잠금이다 — pid 는 재사용되므로 시작 시각까지 본다.
# 값이 비었거나 pid 부분이 숫자가 아니면(예전 모양의 줄 포함) 산 잠금이 아니다.
gw_lock_holder_alive() {
  _gw_lh_pid=${1%%-*}
  case "$_gw_lh_pid" in
    '' | *[!0-9]*) return 1 ;;
  esac
  gw_pid_alive "$_gw_lh_pid" && gw_is_cli_proc "$_gw_lh_pid" \
    && [ "$(gw_proc_key "$_gw_lh_pid" 2>/dev/null)" = "$1" ]
}

# 끝난 세션의 선택 파일 정리 — 비정상 종료하면 mod 의 session.end 가 돌지 않으므로 헤더 스크립트가 접속 때마다 치운다.
# 프로세스가 끝났거나(pid 없음) 재사용됐을 때(시작 시각을 읽었고 다름)만 지운다.
# 시작 시각을 읽지 못하면(ps 일시 실패) pid 가 살아 있는 한 둔다 — 살아 있는 세션의 선택을 지우면 신원이 조용히 내 토큰으로 뒤집힌다.
gw_prune_sessions() {
  # 세션 선택 파일과 하트비트 상태 파일(WP-2353)은 같은 세션 키 이름이라 같은 기준으로 치운다.
  for f in "$GW_SESSIONS"/* "$GW_HEARTBEATS"/*; do
    [ -f "$f" ] || continue
    k=${f##*/}
    pid=${k%%-*}
    case "$pid" in '' | *[!0-9]*) rm -f "$f"; continue ;; esac
    if ! gw_pid_alive "$pid"; then rm -f "$f"; continue; fi
    cur=$(gw_proc_key "$pid" 2>/dev/null) || cur=""
    [ -z "$cur" ] || [ "$cur" = "$k" ] || rm -f "$f"
  done
}

# 이 세션의 하트비트 상태 파일 경로(WP-2353) — "$GW_HEARTBEATS/<세션 키>". 세션 키는 부르는 스크립트와 같은 폴더의 gw-session-key 가 낸다
# (세션 선택 파일과 같은 키 — 실행기 조상 프로세스 pid-시작 시각). 세션을 못 찾으면 아무것도 내지 않고 1.
# 파일 형식(두 줄): 1줄 = 지금 집은 이슈 키, 2줄 = 마지막 하트비트 에포크 초(아직 안 보냈으면 0).
# 쓰는 쪽은 gw-status(WORKING 이면 적고 IDLE 이면 지움), 읽는 쪽은 mod 의 tool.call 훅이다 — 훅도 gw-session-key 로 같은 키를 얻어 같은 경로를 만든다.
gw_heartbeat_file() {
  _gw_hk=$("$(dirname "$0")/gw-session-key" 2>/dev/null) || return 1
  [ -n "$_gw_hk" ] || return 1
  printf '%s/%s\n' "$GW_HEARTBEATS" "$_gw_hk"
}

# 하트비트 상태 파일을 적는다 — 사용: gw_heartbeat_write <이슈 키> <마지막 하트비트 에포크 초>. 세션을 못 찾거나 쓰지 못하면 1(부르는 쪽은 무시한다).
gw_heartbeat_write() {
  _gw_hf=$(gw_heartbeat_file) || return 1
  mkdir -p "$GW_HEARTBEATS" || return 1
  chmod 700 "$GW_HOME" "$GW_HEARTBEATS" || return 1
  gw_write_atomic "$_gw_hf" "$1
$2"
}

# 하트비트 상태 파일을 지운다 — 쉬는 중이면 하트비트를 보내지 않게. 세션을 못 찾거나 파일이 없으면 아무 일 없이 0.
gw_heartbeat_clear() {
  _gw_hf=$(gw_heartbeat_file) || return 0
  rm -f "$_gw_hf"
}

# 파일 원자적 교체 — 같은 폴더의 임시 파일에 쓰고 mv 한다(읽는 쪽이 반쯤 쓴 파일을 보지 않게).
gw_write_atomic() {
  dir=$(dirname "$1")
  tmp=$(mktemp "$dir/.tmp.XXXXXX") || return 1
  # 하나라도 실패하면 임시 파일을 남기지 않고 실패를 알린다.
  if printf '%s\n' "$2" > "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$1"; then
    return 0
  fi
  rm -f "$tmp"
  return 1
}

# 프로젝트 키 검사 — 폴더·tmux 칸 이름으로 쓰므로 영문·숫자·_·- 만(서버 키는 대문자·숫자라 늘 통과한다, WP-1053).
gw_valid_project_key() {
  case "$1" in '' | *[!A-Za-z0-9_-]*) return 1 ;; esac
  return 0
}

# 이슈 키 검사 — ^[A-Z][A-Z0-9_]*-[0-9]+$. 칸에 글자로 들어가는 값이라 느슨한 프로젝트 키 검사 대신 서버 이슈 키 모양만 받는다(WP-1459).
# 전역 변수를 만들지 않는다 — 값을 case 에서 바로 잘라 본다.
gw_valid_issue_key() {
  case "$1" in [A-Z]*-[0-9]*) ;; *) return 1 ;; esac
  case "${1%-*}" in *[!A-Z0-9_]*) return 1 ;; esac
  case "${1##*-}" in *[!0-9]*) return 1 ;; esac
  return 0
}

# 알림 종류 검사 — ^[A-Z][A-Z0-9_]*$ (예 ISSUE_CHAT_MENTION). 안내 글에 들어가므로 모양만 받는다(WP-1459).
gw_valid_event_kind() {
  case "$1" in [A-Z]*) ;; *) return 1 ;; esac
  case "$1" in *[!A-Z0-9_]*) return 1 ;; esac
  return 0
}

# 표시 파일(내용이 에포크 초 — 디바운스·안내 기록)의 나이 — 그 시각부터 지금까지 몇 초인지 낸다.
# 첫 낱말만 읽는다 — 「<초> <까닭>」 꼴(비우기 표시, WP-1714)도 같은 함수로 잰다.
# 파일이 없거나 비었거나 첫 낱말이 숫자가 아니면 아무것도 내지 않고 1(기록 없음으로 본다).
gw_stamp_age() {
  gw_sa_val=
  read -r gw_sa_val _ 2>/dev/null < "$1"
  case "$gw_sa_val" in '' | *[!0-9]*) return 1 ;; esac
  echo $(($(date +%s) - gw_sa_val))
}

# ISO-8601 시각 -> 에포크 초. 밀리초·나노초 꼬리는 자른다. 못 읽거나 빈 인자면 아무것도 내지 않고 1.
# GNU date 가 없으면(BSD) jq 로 읽는다 — jq fromdateiso8601 은 초 단위 Z 꼴만 읽으므로 먼저 그대로 읽고, 안 되면 끝의 오프셋(+09:00·-0500·+09)을
# 떼어 Z 로 읽고 오프셋만큼 뺀다(WP-2330 리뷰 후속 — 서버·노트가 +09:00 을 쓴다). 정규식이 없는 jq 빌드도 Z 꼴은 읽는다.
# GNU date -d 가 있으면 그것으로, 실패하면 jq 로 읽는다. 빈 인자는 GNU date -d "" 가 오늘 00:00 을 내므로 먼저 막는다. agent-events·gw-wake-check 가 함께 쓴다.
# 에포크 초 -> UTC ISO-8601(YYYY-MM-DDTHH:MM:SSZ) — gw_iso_to_epoch 의 반대. GNU date, BSD date(-r), jq 순으로 해 본다. 못 하면 1.
gw_epoch_to_iso() {
  case "$1" in '' | *[!0-9]*) return 1 ;; esac
  date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || jq -nr --argjson t "$1" '$t | todate' 2>/dev/null
}

gw_iso_to_epoch() {
  [ -n "$1" ] || return 1
  gw_ie_clean=$(printf '%s' "$1" | sed 's/\.[0-9]*//')
  gw_ie_e=$(date -u -d "$gw_ie_clean" +%s 2>/dev/null) || gw_ie_e=$(jq -nr --arg d "$gw_ie_clean" '
    ($d | fromdateiso8601)? // ($d
      | capture("^(?<b>[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(?<s>[-+])(?<h>[0-9]{2})(:?(?<m>[0-9]{2}))?$")
      | (.b + "Z" | fromdateiso8601) - ((.h | tonumber) * 3600 + ((.m // "0") | tonumber) * 60) * (if .s == "+" then 1 else -1 end))' 2>/dev/null) || return 1
  case "$gw_ie_e" in '' | *[!0-9]*) return 1 ;; esac
  printf '%s\n' "$gw_ie_e"
}

# AI 폴더(start-agent 의 <홈>/<AI 이름>) 검사 — 있는 폴더이고 이름이 AI 이름 규칙(gw_valid_name)을 지키면 절대 경로를 내고 0.
# 폴더 이름이 그 칸의 신원(GENIA_WORKS_AS)·tmux 세션 이름이 되므로 me·공백 든 이름은 받지 않는다(WP-1053).
gw_ai_dir() {
  [ -d "$1" ] && gw_valid_name "$(basename "$1")" && gw_real_dir "$1"
}

# AI 폴더의 저장소 검사 — 폴더 $1 이 프로젝트 키 $2 의 <AI 폴더>/repos/<프로젝트 키> 꼴(start-agent 가 clone 하는 자리)이면 0. 출력 없음.
# 심볼릭 링크로 불려도 실제 경로로 판정한다(gw_real_dir). 사람 저장소는 이 꼴이 아니라 모든 워크트리가 work-loop 의 것이 아니다 —
# 이 꼴일 때만 notes 없는·접미사 워크트리도 AI 의 것으로 본다(WP-2705). 사람의 ~/repos/WP 와 가르려고 셋을 더 본다:
# 폴더 이름이 받은 프로젝트 키와 정확히 같고, 그 AI 폴더(gw_ai_dir)에 start-agent·Pod entrypoint 가 남기는 일반 파일 agent.conf 가 있어야 한다.
gw_ai_repo() {
  gw_valid_project_key "$2" || return 1
  _gw_ar_d=$(gw_real_dir "$1" 2>/dev/null) || return 1
  [ "${_gw_ar_d##*/}" = "$2" ] || return 1
  _gw_ar_p=${_gw_ar_d%/*}
  [ "${_gw_ar_p##*/}" = repos ] || return 1
  _gw_ar_a=$(gw_ai_dir "${_gw_ar_p%/*}") || return 1
  [ -f "$_gw_ar_a/agent.conf" ]
}

# 저장소 $1(MAIN) 의 .git/info/exclude 에 로컬 설계 폴더 두 줄(docs/superpowers/·.superpowers/)을 넣는다(WP-2707).
# AI 가 만드는 설계·계획·원장 파일이 git status 에 untracked 로 떠, 그 파일 때문에 worktree-sweep 이 워크트리를 dirty 로 보아 끝난 이슈의 워크트리가 정리되지 않던 일을 막는다.
# info/exclude 는 저장소마다 로컬이라 추적 파일(.gitignore)을 건드리지 않는다. 이미 있는 같은 줄(줄 전체 일치)은 더하지 않아 몇 번 불러도 한 줄씩이다.
# stdout 은 비어 있다. 저장소가 아니거나 쓰지 못하면 stderr 한 줄 + 1 — 부르는 쪽은 결과를 무시하고 진행한다.
gw_git_exclude() {
  # <MAIN> 자신이 저장소 최상위여야 한다 — 저장소 밖 폴더면 git 이 위쪽의 다른 저장소(예: 홈을 담은 dotfiles 저장소)를 찾아 그 exclude 를 고치게 된다.
  if [ ! -e "$1/.git" ] || ! _gw_ge_p=$(git -C "$1" rev-parse --git-path info/exclude 2>/dev/null); then
    echo "저장소가 아닙니다: $1" >&2
    return 1
  fi
  case "$_gw_ge_p" in
    /*) ;;
    *) _gw_ge_p="$1/$_gw_ge_p" ;;
  esac
  # 매 sync·정리마다 불리므로 폴더가 이미 있으면 mkdir 을 띄우지 않는다.
  if [ ! -d "${_gw_ge_p%/*}" ]; then
    mkdir -p "${_gw_ge_p%/*}" 2>/dev/null || { echo "info 폴더를 만들 수 없습니다: $_gw_ge_p" >&2; return 1; }
  fi
  # 끝 줄바꿈 없이 끝나는 파일이면 새 줄이 앞 줄에 붙지 않게 줄바꿈부터 더한다.
  if [ -s "$_gw_ge_p" ] && [ -n "$(tail -c 1 "$_gw_ge_p")" ]; then
    printf '\n' 2>/dev/null >> "$_gw_ge_p" || { echo "exclude 를 쓸 수 없습니다: $_gw_ge_p" >&2; return 1; }
  fi
  for _gw_ge_l in docs/superpowers/ .superpowers/; do
    if ! grep -qxF -- "$_gw_ge_l" "$_gw_ge_p" 2>/dev/null; then
      printf '%s\n' "$_gw_ge_l" 2>/dev/null >> "$_gw_ge_p" || { echo "exclude 를 쓸 수 없습니다: $_gw_ge_p" >&2; return 1; }
    fi
  done
}

# 폴더의 실제 절대 경로(심볼릭 링크를 푼 — tmux 가 알려 주는 칸 폴더와 같은 모양). CDPATH 가 있으면 cd 가 경로를 찍어 값이 두 줄이 되므로 끈다.
gw_real_dir() {
  (CDPATH='' cd -- "$1" && pwd -P)
}

# 실패 한 줄을 stderr 에 내고 1 을 돌려준다 — gw_check_main 이 까닭마다 바로 끝내는 데 쓴다.
_gw_cm_fail() {
  echo "MAIN 이 저장소의 main 폴더 절대 경로가 아닙니다: $1 ($2)" >&2
  return 1
}

# <MAIN> 인자 검사(WP-3038) — 저장소 main 작업 폴더의 절대 경로여야 한다. 한 실행기가 글자 "MAIN" 을 그대로 넘겨
# 저장소 아래 MAIN/.work-loop 이 생긴 적이 있어, 파일을 만들기 전에 잘못된 값을 거절한다.
# 통과(0)는 출력 없음. 실패(1)는 stderr 한 줄(까닭: 절대 경로가 아님·폴더가 없음·git 저장소가 아님·main 폴더가 아님(워크트리·하위 폴더)).
# 판정: 값이 / 로 시작하는 폴더이고, git 한 번 호출(--git-dir·--git-common-dir·--show-toplevel 세 줄)이 성공하며,
# git-dir 이 common-dir 과 같고(연결된 워크트리가 아님) show-toplevel 이 값과 같은 실제 경로(하위 폴더가 아님)일 때 통과한다 — 심볼릭 링크로 불러도 실제 경로로 견준다.
# 「git 저장소가 아님」일 때는 git 이 낸 stderr 첫 줄을 ' — ' 로 까닭 뒤에 붙인다(dubious ownership 같은 원인을 알아보게).
# 판정은 genia/loop.js mainDirOf 와 같은 규칙 — 함께 고친다.
# 전제: --path-format=absolute 는 git 2.31 이상이 필요하다(gw-status·procedure-check 도 같은 전제) — 옛 git 은 그 옵션을 글자 그대로 되돌려 주므로
# 그것을 보면 「git 2.31 이상 필요」로 거절한다. --separate-git-dir 클론·서브모듈(.git 이 파일)도 작업 폴더 기준으로 판정하므로 통과한다.
# 성공 때는 stdout 만 읽는다 — git 이 경고(읽을 수 없는 전역 gitconfig 등)만 내고 성공해도 진짜 MAIN 을 거절하지 않게. stderr 는 실패 까닭에만 쓴다.
# GIT_DIR·GIT_WORK_TREE·GIT_COMMON_DIR·GIT_INDEX_FILE 은 부른 셸에서 지운다 — git 훅 안에서 불려도 그 저장소가 아니라 받은 값을 판정하고,
# 검사 뒤 스크립트의 git 명령(git -C <MAIN> …)도 다른 저장소가 아니라 MAIN 을 다루게 하려는 것이다(이 함수를 부르는 스크립트는 모두 MAIN 만 다룬다).
gw_check_main() {
  case $1 in
    /*) ;;
    *) _gw_cm_fail "$1" "절대 경로가 아님"; return 1 ;;
  esac
  [ -d "$1" ] || { _gw_cm_fail "$1" "폴더가 없음"; return 1; }
  unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE
  # 성공 때는 stdout 만 읽는다. 실패(드묾)일 때만 한 번 더 불러 stderr 첫 줄을 까닭으로 쓴다 — 늘 임시 파일을 만들지 않게.
  if ! _gw_cm_out=$(git -C "$1" rev-parse --path-format=absolute --git-dir --git-common-dir --show-toplevel 2>/dev/null); then
    _gw_cm_err=$(git -C "$1" rev-parse --git-dir 2>&1 >/dev/null | sed -n 1p)
    _gw_cm_fail "$1" "git 저장소가 아님 — ${_gw_cm_err:-git rev-parse 실패}"
    return 1
  fi
  {
    IFS= read -r _gw_cm_gd
    IFS= read -r _gw_cm_cd
    IFS= read -r _gw_cm_tl
  } <<EOF
$_gw_cm_out
EOF
  # 옛 git 은 --path-format 을 글자 그대로 되돌려 주어 세 줄 중 하나라도 / 로 시작하지 않는다(loop.js mainDirOf 와 같은 판정).
  _gw_cm_old=""
  for _gw_cm_l in "$_gw_cm_gd" "$_gw_cm_cd" "$_gw_cm_tl"; do
    case $_gw_cm_l in
      /*) ;;
      *) _gw_cm_old=1 ;;
    esac
  done
  if [ -n "$_gw_cm_old" ]; then
    _gw_cm_fail "$1" "git 2.31 이상 필요"
    return 1
  fi
  # git-dir 과 common-dir 은 같은 저장소 안의 값이라 git 이 준 문자열 그대로 견준다(다르면 연결된 워크트리).
  if [ "$_gw_cm_gd" != "$_gw_cm_cd" ]; then
    _gw_cm_fail "$1" "main 폴더가 아님(워크트리·하위 폴더)"
    return 1
  fi
  # show-toplevel 은 값 그대로 같으면 통과, 다를 때만 실제 경로로 풀어 견준다(심볼릭 링크 경로 통과).
  [ "$_gw_cm_tl" = "$1" ] && return 0
  _gw_cm_tl=$(gw_real_dir "$_gw_cm_tl" 2>/dev/null) || _gw_cm_tl=""
  _gw_cm_me=$(gw_real_dir "$1" 2>/dev/null) || _gw_cm_me=""
  if [ -z "$_gw_cm_tl" ] || [ "$_gw_cm_tl" != "$_gw_cm_me" ]; then
    _gw_cm_fail "$1" "main 폴더가 아님(워크트리·하위 폴더)"
    return 1
  fi
  return 0
}

# 경로 $1 이 있고(끊어진 심볼릭 링크도 있는 것으로 본다) 마지막으로 바뀐 지 $2 분이 넘었으면 0 — 나이 판정을 한 곳에 둔다
# (잠금의 「주인 없이 1분」, 정리의 「임시 워크트리 24시간」). 없는 경로는 find 를 띄우지 않고 1. find 는 링크를 따라가지 않으므로 링크 자신의 시각을 본다.
gw_older_than_min() {
  { [ -e "$1" ] || [ -L "$1" ]; } || return 1
  [ -n "$(find "$1" -maxdepth 0 -mmin "+$2" 2>/dev/null)" ]
}

# 경로 $1 이 마지막으로 바뀐 지 $2 분이 안 됐으면 0 — gw_older_than_min 의 짝인 긍정 판정이다. find 가 경로를 -mmin 안으로 찾았을 때만 참이라 없는 경로·find 실패·시각을 못 읽는 경우는 모두 1(「최근 아님」)이다.
# 「낡지 않음」(! gw_older_than_min)으로 읽으면 이런 실패가 최근으로 읽혀 안 좋은 쪽(죽은 작업을 가리는 쪽)으로 기운다 — 최근이어야 뭔가를 하는 판정은 이 쪽을 쓴다(WP-2715 리뷰 후속).
gw_newer_than_min() {
  [ -n "$(find "$1" -maxdepth 0 -mmin "-$2" 2>/dev/null)" ]
}

# 경로가 마지막으로 바뀐 지 1분이 넘었으면 0 — 잠금의 「주인 없이 1분」 판정(gw_older_than_min 1).
gw_older_than_1min() {
  gw_older_than_min "$1" 1
}

# 잠금 주인 값(gw_proc_key 의 「pid-시작 시각」, ps 가 시각을 못 읽었으면 pid 만)이 아직 살아 있으면 0.
# 키는 pid 가 다른 프로세스에 다시 쓰여도 시작 시각이 달라 맞지 않는다 — 다시 쓰인 pid 를 산 것으로 보지 않는다.
# ps 자체가 실패해(fork 한도 등) 키를 못 만들면 죽었다고 단정하지 않고 pid 가 있는지(kill -0)로 본다 — 산 잠금을 지우는 것보다 기다리는 편이 안전하다.
gw_owner_alive() {
  _gw_oa_pid=${1%%-*}
  case "$1" in
    *-*)
      _gw_oa_key=$(gw_proc_key "$_gw_oa_pid") || { gw_pid_alive "$_gw_oa_pid"; return; }
      [ "$_gw_oa_key" = "$1" ]
      ;;
    *) gw_pid_alive "$1" ;;
  esac
}

# 잠금(또는 넘겨받기 표지) 폴더를 넘겨받아도 되면 0 — 주인 값이 있으면 그 주인이 죽었을 때, 없으면(주인을 적기 전에 죽음) 폴더가 1분 넘었을 때.
# 사용: gw_owner_stale <폴더> <주인 값>. 잠금·표지·표지 안 다시 확인이 같은 기준을 쓰게 한 곳에 둔다.
gw_owner_stale() {
  if [ -n "$2" ]; then
    ! gw_owner_alive "$2"
  else
    gw_older_than_1min "$1"
  fi
}

# 지금 이 셸 프로세스의 pid — ( … ) 하위 셸 안에서도 그 하위 셸의 것. $$ 는 하위 셸에서 바깥 셸 pid 라,
# 하위 셸이 죽어도 바깥이 살아 있으면 산 것으로 보여 넘겨받기 표지를 영영 못 치운다.
# 명령 치환 안에서 exec 한 sh 의 부모가 곧 이 셸이다(exec 이라 사이에 낀 프로세스가 없다).
gw_self_pid() {
  exec sh -c 'echo "$PPID"'
}

# 지금 이 셸 프로세스의 키(gw_proc_key — ps 가 시작 시각을 못 읽으면 pid 만)를 전역 _gw_self_key 에 담는다. 넘겨받기 표지의 주인으로 적는다.
# 출력으로 돌려주지 않는 까닭: $(gw_self_key) 로 받으면 그 명령 치환 하위 셸(곧 끝남)의 키가 나와, 표지 주인이 처음부터 죽은 것으로 보인다.
gw_self_key() {
  _gw_sk_pid=$(gw_self_pid)
  # fork 가 막혀 pid 를 못 얻으면 빈 키 대신 $$ — 빈 주인은 「주인 없음」으로 읽혀 산 표지가 1분 동안 막힌다.
  [ -n "$_gw_sk_pid" ] || _gw_sk_pid=$$
  _gw_self_key=$(gw_proc_key "$_gw_sk_pid") || _gw_self_key=$_gw_sk_pid
}

# 넘겨받기 표지 경로 — <폴더>.tk-<넘겨받을 주인 값>. 주인 값을 파일 이름에 쓸 수 있는 글자로 바꾼다(키는 원래 영숫자·_·- 뿐).
gw_takeover_path() {
  _gw_tp_v=$2
  case "$_gw_tp_v" in
    *[!A-Za-z0-9_-]*) _gw_tp_v=$(printf '%s' "$_gw_tp_v" | tr -c 'A-Za-z0-9_-' '_') ;;
  esac
  printf '%s.tk-%s\n' "$1" "$_gw_tp_v"
}

# 죽은(또는 주인 없는) 잠금 폴더 넘겨받기 — 사용: gw_dir_lock_takeover <폴더> <처음 본 owner 값 — 주인 없음이면 빈 문자열> [<깊이>].
# 지웠거나 이미 없으면 0, 넘겨받기 표지를 못 잡았거나 그 사이 상태가 달라져 지우지 않았으면 1. 끝나면 늘 내 표지를 푼다.
# 왜 표지 안에서 다시 읽나: "죽었다"는 판단과 rm -rf 사이에 다른 대기자가 먼저 넘겨받아 새 잠금을 잡았을 수 있다. 낡은 판단으로 rm -rf 하면
# 방금 산 남의 잠금을 지워 둘이 함께 잡게 되므로, 표지 안에서 owner 가 처음 본 값과 같고 그 주인이 여전히 죽었을 때만 지운다
# (ps 가 한 번 실패해 산 주인을 죽었다고 본 판단도 여기서 거른다). 주인 없음은 여전히 주인 없이 1분 넘었을 때만.
# 왜 표지 이름에 주인 값을 넣나: 주인 키(pid·시작 시각)는 다시 나오지 않으므로 그 표지는 같은 죽은 주인을 본 대기자끼리만 다툰다.
# 먼저 끝낸 쪽 뒤에 늦게 표지를 잡은 쪽은 다시 읽은 owner 가 새 주인이라 지우지 않는다 — 표지를 되돌려 놓을 일이 없다.
# 표지를 쥔 쪽이 죽었으면(표지에 적힌 키가 죽음) 같은 방법으로 표지를 한 단계 아래에서 넘겨받는다. 깊이는 3까지.
# 남은 틈: 표지 mkdir 과 키 적기 사이에 죽은 표지는 1분 뒤에야 치운다(그동안 기다릴 횟수 0 인 호출은 바쁨).
gw_dir_lock_takeover() {
  [ "${3:-0}" -lt 3 ] || return 1
  _gw_tk=$(gw_takeover_path "$1" "$2")
  if ! mkdir "$_gw_tk" 2>/dev/null; then
    # 다른 대기자가 표지를 쥐었다 — 살아 있으면 곧 넘겨받아 잡는다(바쁨이 맞다). 죽었으면 표지를 넘겨받는다.
    _gw_tk_held=$(cat "$_gw_tk/owner" 2>/dev/null)
    gw_owner_stale "$_gw_tk" "$_gw_tk_held" || return 1
    gw_dir_lock_takeover "$_gw_tk" "$_gw_tk_held" $((${3:-0} + 1)) || return 1
    # 안쪽 호출이 _gw_tk 같은 전역을 덮었다(POSIX sh 에는 local 이 없다) — 인자에서 다시 만든다.
    _gw_tk=$(gw_takeover_path "$1" "$2")
    mkdir "$_gw_tk" 2>/dev/null || return 1
  fi
  gw_self_key
  _gw_tk_me=$_gw_self_key
  echo "$_gw_tk_me" > "$_gw_tk/owner"
  _gw_tk_rc=1
  if [ ! -e "$1" ] && [ ! -L "$1" ]; then
    # 잠금 자리가 이미 비었다 — 주인이 막 풀고 나간 것. 지울 것이 없고 바쁨도 아니므로 0 으로 돌려 호출부가 mkdir 을 다시 시도하게 한다.
    # (폴더가 아닌 것 — 일반 파일·링크 — 이 남아 있으면 비지 않은 것으로 보고 아래 주인 없음 판정으로 지운다. 빈 것으로 보면 mkdir 실패와 함께 끝없이 돈다)
    _gw_tk_rc=0
  elif [ "$(cat "$1/owner" 2>/dev/null)" = "$2" ]; then
    if gw_owner_stale "$1" "$2"; then
      # 지우지 못했으면(권한 등) 1 로 남겨 호출부가 일반 대기(횟수·sleep)로 가게 한다 — 0 이면 무한히 돈다.
      rm -rf "$1" && _gw_tk_rc=0
    fi
  fi
  # 내 표지일 때만 푼다(표지 안의 일은 몇 ms 라 대개 내 것이다).
  if [ "$(cat "$_gw_tk/owner" 2>/dev/null)" = "$_gw_tk_me" ]; then
    rm -rf "$_gw_tk"
  fi
  return $_gw_tk_rc
}

# 폴더 잠금 — mkdir(한 쪽만 성공)로 잡고 안에 잡은 프로세스(gw_proc_key — pid 와 시작 시각)를 적는다(WP-1053).
# 사용: gw_dir_lock <폴더> [<기다릴 횟수 — 0.1초씩>] — 잡으면 0(스크립트가 끝날 때 저절로 푼다), 못 잡으면 1.
# 횟수가 없거나 숫자가 아니면 0(기다리지 않음)이다.
# 잡은 프로세스가 끝났거나 pid 가 다른 프로세스에 다시 쓰였으면 넘겨받는다 — 나이로 짐작하지 않아 오래 걸리는 clone 의 잠금을 뺏지 않는다.
# 적기 전에 죽어 주인이 없는 잠금은 1분이 지나면 넘겨받는다. 한 스크립트에 잠금은 하나다.
gw_dir_lock() {
  # 기다릴 횟수 정규화 — 산술 확장 $((...)) 은 앞자리 0 을 8진수로 읽어 "08" 에서 오류가 나고 잠금을 못 잡은 채 죽는다.
  # 그래서 숫자만이 아니면 0 으로 보고, 앞자리 0 은 매개변수 확장으로 떼어 10진수로 만든다(프로세스를 띄우지 않는다).
  # 앞뒤 공백·탭·줄바꿈(" 5")은 떼고 읽는다 — 호출부가 변수를 따옴표로 넘기며 붙는 공백 때문에 기다리지 않고 바로 포기하지 않게.
  _gw_tries=${2:-0}
  _gw_tries=${_gw_tries#"${_gw_tries%%[![:space:]]*}"}
  _gw_tries=${_gw_tries%"${_gw_tries##*[![:space:]]}"}
  case "$_gw_tries" in
    *[!0-9]*) _gw_tries=0 ;;
  esac
  _gw_tries=${_gw_tries#"${_gw_tries%%[!0]*}"}
  _gw_tries=${_gw_tries:-0}
  # 내 키는 mkdir 앞에서 만든다 — mkdir 로 잡은 뒤 ps 를 부르면 owner 가 빈 틈이 수십 ms 로 늘어난다. 그 틈에 죽으면 주인 없는 잠금이 남아
  # 1분 동안(gw_owner_stale 의 주인 없음 판정) 다른 호출이 모두 바쁨이 되므로 틈을 짧게 둔다.
  # ps 가 시작 시각을 못 읽으면 pid 만 적는다(그때는 살아 있는지로만 본다).
  # 전역(_gw_lock_key·_gw_lock_dir)에는 잡은 뒤에야 넣는다(WP-2434) — 잡지 못한 시도가 이미 잡은 내 잠금의 키를 덮어 EXIT trap 이 내 잠금을 못 풀게 되는 것을 막는다.
  # gw_self_key 로 만든다 — 하위 셸 ( … ) 안이면 그 하위 셸의 키가 된다(WP-2713). $$ 는 바깥 셸이라 하위 셸이 죽어도 주인이 살아 있어 넘겨받지 못한다.
  # 명령 치환 $(gw_self_key) 로 받지 않는다(치환 하위 셸의 키가 된다) — 전역 _gw_self_key 로 읽는다.
  _gw_self_key=
  gw_self_key 2>/dev/null
  _gw_try_key=$_gw_self_key
  # 키를 못 만들었거나 비면(ps·fork 실패) $$ 로 — 빈 키는 빈 owner 와 같아 「적은 뒤 다시 읽기」가 쓰기 실패를 못 가린다.
  [ -n "$_gw_try_key" ] || _gw_try_key=$$
  while ! mkdir "$1" 2>/dev/null; do
    _gw_owner=$(cat "$1/owner" 2>/dev/null)
    if gw_owner_stale "$1" "$_gw_owner"; then
      gw_dir_lock_takeover "$1" "$_gw_owner" && continue
    fi
    [ "$_gw_tries" -gt 0 ] || return 1
    _gw_tries=$((_gw_tries - 1))
    sleep 0.1
  done
  printf '%s\n' "$_gw_try_key" > "$1/owner" 2>/dev/null
  # 적은 뒤 다시 읽어 내 키인지 본다 — 디스크 가득처럼 printf 가 0 을 돌려주고도 내용이 빠질 수 있다(종료 코드만 보면 빈 owner 잠금이 남는다).
  if [ "$(cat "$1/owner" 2>/dev/null)" != "$_gw_try_key" ]; then
    # owner 를 못 적었다 — 주인 없는 잠금은 1분간 남에게 바쁨이 되므로 그대로 두지 않고 지운 뒤 실패로 돌려준다(WP-2434).
    # 다시 읽어 비어 있을 때만 지운다 — 그 사이 누가 넘겨받아 owner 를 적었으면 그 잠금은 남의 것이다.
    if [ -z "$(cat "$1/owner" 2>/dev/null)" ]; then
      rm -rf "$1"
    fi
    return 1
  fi
  _gw_lock_key=$_gw_try_key
  _gw_lock_dir=$1
  # 끝날 때 owner 가 내 키일 때만 지운다 — 다른 프로세스의 키로 바뀌었으면(오래 걸려 잠금을 넘겨받혔다) 새 주인의 잠금을 지우지 않는다(WP-2425).
  # owner 가 비었거나 없는 것도 내 잠금이 아니다 — 넘겨받는 쪽이 비운 채 새 주인을 적는 중일 수 있어 지우면 그 잠금이 깨진다(WP-2434).
  trap 'gw_dir_unlock' EXIT
}

# gw_dir_lock 으로 잡은 잠금을 끝나기 전에 푼다(EXIT trap 도 이것을 부른다) — 반복에서 키마다 잡고 바로 풀 때 쓴다(agent-sweep, WP-2706).
# owner 가 내 키일 때만 지운다 — 다른 프로세스의 키로 바뀌었으면 새 주인의 잠금이다(WP-2425). 비었거나 없어도 내 것이 아니다(WP-2434).
# if 로 써서 set -e 아래에서도 trap 이 중간에 끊기지 않는다.
gw_dir_unlock() {
  if [ -n "${_gw_lock_dir:-}" ] && [ "$(cat "$_gw_lock_dir/owner" 2>/dev/null)" = "${_gw_lock_key:-}" ]; then
    rm -rf "$_gw_lock_dir"
  fi
}

# tmux 세션·창 이름 — tmux 는 이름의 . 과 : 를 _ 로 바꿔 저장한다. 미리 바꿔 두어야 다시 부를 때 세션·칸 찾기가 맞는다.
# agent-window(칸)와 agent-events(감시 창)가 같은 세션을 찾고 같은 잠금(gw_session_lock)을 쓰도록 한곳에 둔다(WP-1252).
gw_tmux_name() { printf '%s' "$1" | tr '.:' '__'; }

# AI 의 tmux 세션 잠금 — 사용: gw_session_lock <세션(gw_tmux_name 으로 바꾼 이름)>. 잡으면 0, 10초(0.1초 × 100) 안에 못 잡으면 1.
# 같은 세션을 동시에 다루면(세션이 없을 때 둘이 함께 new-session, 칸 여럿이 함께 감시 창을 띄우기 등) 칸·창이 겹친다 —
# agent-window 와 agent-events 가 반드시 같은 경로로 잠가야 하므로(한쪽만 바뀌면 잠금이 갈라진다) 경로는 여기서만 정한다.
gw_session_lock() {
  gw_dir_lock "${TMPDIR:-/tmp}/gw-agent-window-$(id -u)-$1.lock" 100
}

# 새 tmux 칸·창에 넘길 환경 — 새 칸은 이 셸이 아니라 이미 떠 있는 tmux 서버의 환경을 물려받아서, 서버를 다른 셸에서 띄웠으면
# claude·gh 가 PATH 에 없거나 운영이 아닌 서버 주소·워크스페이스가 빠질 수 있다 — 이 셸의 값을 넘긴다(없는 값은 빼고).
# agent-window(work-loop 칸)와 agent-events(감시 창)가 같은 목록을 쓰도록 한곳에 둔다(따로 두었더니 워크스페이스가 한쪽에만 있었다).
# GENIA_AGENT_GENERATION 같은 Pod 고정 값은 엔트리포인트가 띄운 tmux 서버의 환경으로 칸까지 가므로 넣지 않는다.
# 펼치지 않은 식이다 — 사용: eval "set -- env $GW_TMUX_ENV \"\$@\"" (eval 이 따옴표 안에서 펼쳐 값의 공백·따옴표가 깨지지 않는다).
# shellcheck disable=SC2016,SC2034 # 일부러 펼치지 않는다(부르는 쪽의 eval 이 그때의 값으로 펼친다) — source 하는 스크립트가 쓴다.
GW_TMUX_ENV='"PATH=$PATH" ${GENIA_WORKS_API_URL:+"GENIA_WORKS_API_URL=$GENIA_WORKS_API_URL"} ${GENIA_WORKS_TENANT:+"GENIA_WORKS_TENANT=$GENIA_WORKS_TENANT"}'

# AI 별 setup-token 파일(WP-1334) — 작업 디스크(AI 폴더·TMPDIR, Pod 에서는 노드에 남는다)가 아닌 사용자 데이터 폴더(홈 아래 — Pod 에서는
# 컨테이너와 함께 사라진다)에 둔다. 넣고 지우는 것은 gw-claude-token(start-agent 패널)과 agent-project start(셸의 CLAUDE_CODE_OAUTH_TOKEN —
# Pod 는 Secret 에서 받는다), 칸에서 읽는 것은 gw-claude-run 이다.
gw_claude_token_file() {
  printf '%s/agents/%s/claude-token' "$GW_HOME" "$1"
}

# 그 AI 의 사용자 데이터 폴더(GW_HOME/agents/<이름>)를 남이 못 보게(700) 마련한다 — 기억한 홈·setup-token 이 여기 있다.
gw_agent_data_dir() {
  mkdir -p "$GW_HOME/agents/$1" && chmod 700 "$GW_HOME" "$GW_HOME/agents" "$GW_HOME/agents/$1"
}

# setup-token 이 들 수 있는 환경 변수를 지운다(WP-1334) — tmux 를 부르기 전에 써서, 처음 뜨는 tmux 서버가 이 셸의 토큰을 물려받아
# 사람의 다른 tmux 창과 토큰 없이 다시 띄운 칸에 남기지 않게 한다. claude 칸은 agent-project 가 적은 파일을 gw-claude-run 이 읽어 넣는다.
gw_scrub_claude_token() {
  unset CLAUDE_CODE_OAUTH_TOKEN
}

# 프로젝트 키 목록 정규화 — 「wp, hr」 같은 인자를 공백 없는 대문자 「WP,HR」 로(서버 페이로드의 키와 맞춘다). gw-events·agent-events tail 공용.
gw_project_list() {
  printf '%s' "$1" | tr -d ' ' | tr '[:lower:]' '[:upper:]'
}

# 이슈 키가 프로젝트 목록(gw_project_list 의 「WP,HR」)의 것인지 — 프로젝트는 이슈 키의 앞부분(WP-12 → WP). 줄마다 부르므로 프로세스를 띄우지 않는다.
gw_issue_in_projects() {
  case ",$2," in *",${1%-*},"*) return 0 ;; esac
  return 1
}

# 이 세션의 신원 이름 — 세션 선택(gw-session) > GENIA_WORKS_AS. 없거나 me 면 아무것도 내지 않는다(내 토큰).
# 헤더 스크립트와 알림 구독(gw-events)이 같은 신원을 쓰도록 한곳에 둔다(WP-720). 부르는 스크립트와 같은 폴더의 gw-session-key 를 쓴다.
gw_identity() {
  _gw_name=""
  _gw_sk=$("$(dirname "$0")/gw-session-key" 2>/dev/null) && [ -f "$GW_SESSIONS/$_gw_sk" ] && _gw_name=$(head -n1 "$GW_SESSIONS/$_gw_sk")
  [ -n "$_gw_name" ] || _gw_name="${GENIA_WORKS_AS:-}"
  [ "$_gw_name" = me ] && _gw_name=""
  printf '%s' "$_gw_name"
}

# 이 세션 신원의 AI 키 — gw_identity 가 정한 이름의 키를 gw_read_key 기준으로 낸다. 신원이 없거나(내 토큰) 키가 없거나 깨졌으면
# 아무것도 내지 않고 0 이 아닌 값. 알림 구독(gw-events)·상태 보고(gw-status)가 같은 방식으로 키를 읽도록 한곳에 둔다.
gw_identity_key() {
  _gw_id=$(gw_identity)
  [ -n "$_gw_id" ] || return 1
  gw_read_key "$_gw_id"
}

# REST API 주소 — GENIA_WORKS_API_URL(예: http://localhost:6160/api/v1), 없으면 운영 주소. 끝의 / 는 뗀다(…/api/v1//events 가 되지 않게).
# 알림 구독(gw-events)과 프로젝트 읽기(gw-agent-projects)가 같은 서버를 보도록 한곳에 둔다(WP-1046).
gw_api_url() {
  _gw_api="${GENIA_WORKS_API_URL:-https://genia-works.iacloud.kr/api/v1}"
  while [ "${_gw_api%/}" != "$_gw_api" ]; do _gw_api=${_gw_api%/}; done
  printf '%s' "$_gw_api"
}

# 일할 워크스페이스 id — Works 가 띄운 AI 는 runner 가 GENIA_WORKS_TENANT 를 넣는다(WP-1250). 여러 워크스페이스에 속한 AI 는
# 이것을 X-On-Behalf-Of-Tenant 로 밝혀야 서버가 워크스페이스를 정한다. 숫자일 때만 내고(헤더·curl 설정을 깨지 않게) 아니면 아무것도 내지 않는다.
gw_tenant() {
  case "${GENIA_WORKS_TENANT:-}" in '' | *[!0-9]*) return 1 ;; esac
  printf '%s' "$GENIA_WORKS_TENANT"
}

# Pod 정체(컨테이너 metadata.uid) — runner 가 downward API 로 넣는 env GENIA_AGENT_POD_UID 를 한 줄로 낸다(WP-1968).
# 정체는 시계와 무관해서 옛/새 Pod 를 가른다 — 옛 Pod 의 늦은 보고도 지금 Pod 의 정체와 다르면 걸러진다(시각이 어긋나도 정체는 어긋나지 않는다).
# 없으면 빈 값(아무것도 내지 않는다) — 서버는 없는 값을 그대로 믿는다(옛 이미지). 늘 종료 0 이다 — gw-pod-start 와 같은 약속이라,
# 부르는 쪽(gw-status·gw-boot)의 「보고 실패해도 일을 계속」을 깨지 않는다.
gw_pod_uid() {
  printf '%s' "${GENIA_AGENT_POD_UID:-}"
}

# curl 설정(표준 입력으로 넘김) — 인증 헤더를 명령줄 인자(ps 에 보인다)·출력에 드러내지 않는다. 사용: gw_curl_auth "$key" | curl --config - …
# GENIA_WORKS_TENANT 가 있으면 워크스페이스 헤더 줄을 덧붙인다(없으면 지금과 같다).
gw_curl_auth() {
  printf 'header = "Authorization: Bearer %s"\n' "$1"
  _gw_t=$(gw_tenant) && printf 'header = "X-On-Behalf-Of-Tenant: %s"\n' "$_gw_t"
  # 이 플러그인 버전(WP-1707) — 서버가 AI 마다 기록해 관리 화면에 「업데이트 필요」를 보인다. 못 읽으면 헤더만 뺀다(요청은 그대로).
  _gw_pv=$(gw_plugin_version) && printf 'header = "X-Genia-Plugin-Version: %s"\n' "$_gw_pv"
  return 0
}

# 이 플러그인의 설치된 버전(WP-1707) — 이 파일 폴더(_GW_LIB_DIR, scripts/) 기준 ../.claude-plugin/plugin.json 의 version.
# 부른 스크립트($0)가 아니라 gw-lib.sh 자신을 기준으로 해서, 플러그인 밖(작업 공간 lib.sh 등)에서 source 해도 같은 값을 낸다.
# jq 없이 sed 로 읽는다(gw-plugin-version 과 같은 방식). 점으로 나눈 숫자(^[0-9]+(\.[0-9]+)*$ — API·릴리스 검사와 같은 규칙),
# 32자 이하일 때만 한 줄을 내고 0 — 못 읽거나 형식이 아니면 아무것도 내지 않고 1.
# 형식을 묶는 것은 curl 설정 줄(따옴표·줄바꿈)을 깨거나 다른 헤더를 끼워 넣지 못하게, 또 서버가 버리는 「1..2」 같은 값을 보내지 않게 하려는 것이다.
gw_plugin_version() {
  [ -n "$_GW_LIB_DIR" ] || return 1
  _gw_pj="$_GW_LIB_DIR/../.claude-plugin/plugin.json"
  [ -f "$_gw_pj" ] || return 1
  _gw_v=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$_gw_pj" | head -n 1)
  [ -n "$_gw_v" ] && [ "${#_gw_v}" -le 32 ] || return 1
  printf '%s' "$_gw_v" | grep -Eq '^[0-9]+(\.[0-9]+)*$' || return 1
  printf '%s\n' "$_gw_v"
}

# REST 한 번 부르기 — 키를 gw_curl_auth 로 표준 입력에 넣고, 본문 뒤에 상태 코드를 한 줄 덧붙여 받아 나눈다.
# 사용: gw_api_request <키> <연결 제한 초> <전체 제한 초> <curl 인자…> — 결과는 GW_CODE(닿지 못하면 000 또는 빈 값)·GW_BODY 에 둔다.
# 결과를 전역 변수로 돌려주므로 $(…) 안에서 부르지 않는다. 닿지 않는 서버에 매달리지 않게 시간을 묶는다.
gw_api_request() {
  _gw_rk=$1
  _gw_ct=$2
  _gw_mt=$3
  shift 3
  _gw_out=$(gw_curl_auth "$_gw_rk" |
    curl -s --connect-timeout "$_gw_ct" --max-time "$_gw_mt" --config - -w '\n%{http_code}' "$@" 2>/dev/null)
  GW_CODE=${_gw_out##*
}
  GW_BODY=${_gw_out%
*}
}

# 저장소의 Playwright 버전(WP-1683) — gw_playwright_version <저장소 폴더>. pnpm-lock.yaml 의 패키지 줄(정확한 버전)을 먼저, 없으면 package.json 의
# 고정 버전(^·~·=·v 는 뗀다). 「x.y.z」 한 줄과 0, 못 찾으면 아무것도 내지 않고 1. 이미지 엔트리포인트(lib.sh playwright_version — 받을 브라우저 버전)와
# browser-prune(지키는 버전 — 홈 아래 모든 저장소)이 같은 규칙으로 읽도록 한곳에 둔다.
# 세 자리(x.y.z)가 아니면(^1.50·1 등) 못 읽은 것으로 본다 — 「1.50」 으로 받으면 npm 이 범위를 풀어 1.50.1 을 받아, 받은 것과 지키는 버전이 어긋난다.
gw_playwright_version() {
  _gw_pv=""
  if [ -f "$1/pnpm-lock.yaml" ]; then
    _gw_pv=$(grep -m 1 -oE "^  '?(@playwright/test|playwright)@[0-9]+\.[0-9]+\.[0-9]+" "$1/pnpm-lock.yaml" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+$')
  fi
  if [ -z "$_gw_pv" ] && [ -f "$1/package.json" ]; then
    _gw_pv=$(jq -r '((.devDependencies // {}) + (.dependencies // {})) | (.["@playwright/test"] // .playwright // empty)' "$1/package.json" 2>/dev/null |
      sed -E 's/^[~^=v]+//')
  fi
  # 두 경로 모두 정확한 세 자리 버전만 받는다(lockfile 은 정규식이 이미 세 자리다).
  printf '%s\n' "$_gw_pv" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+' || _gw_pv=""
  [ -n "$_gw_pv" ] || return 1
  printf '%s\n' "$_gw_pv"
}

# 이 컴퓨터의 Playwright 브라우저 폴더(WP-1683) — Playwright 자신의 기본값과 같은 규칙: PLAYWRIGHT_BROWSERS_PATH, 없으면 macOS 는
# ~/Library/Caches/ms-playwright, 그 밖은 ${XDG_CACHE_HOME:-~/.cache}/ms-playwright. 값이 0 이면 브라우저를 패키지 안(node_modules)에 두는
# 설정이라 정리할 공용 폴더가 없다 — 아무것도 내지 않고 1. browser-prune 이 --dir 없이 불렸을 때(호스트의 start-agent) 쓴다.
gw_browsers_dir() {
  case "${PLAYWRIGHT_BROWSERS_PATH:-}" in
    0) return 1 ;;
    '') ;;
    *)
      printf '%s\n' "$PLAYWRIGHT_BROWSERS_PATH"
      return 0
      ;;
  esac
  if [ "$(uname -s)" = Darwin ]; then
    printf '%s\n' "$HOME/Library/Caches/ms-playwright"
  else
    printf '%s\n' "${XDG_CACHE_HOME:-$HOME/.cache}/ms-playwright"
  fi
}
