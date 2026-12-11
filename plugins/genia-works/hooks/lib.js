// genia-works mod 의 순수 함수 — $(mods API)를 쓰지 않아 node --test 로 따로 검증한다.

// 사용자에게 보이는 명령 표기 — 구현 전 실측(판정 8, A안: 명령 파일) 결과로 정한 한 곳. 웹 안내(pluginGuide.ts)도 같은 표기를 쓴다.
export const COMMANDS = { login: '/genia-works:login', as: '/genia-works:as', logout: '/genia-works:logout' }

// gw-keys list 출력("이름\tMM-DD" 줄들)을 목록으로.
export function parseKeyList(stdout) {
  return stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [name, added = ''] = l.split('\t')
      return { name, added }
    })
}

// 이 세션이 고른 AI 이름(세션 선택 > GENIA_WORKS_AS), 내 토큰(me·선택 없음)이면 빈 문자열 — 신원 판단은 이 한 곳에 둔다.
export function aiPick({ selected, as }) {
  const pick = selected || as || ''
  return pick === 'me' ? '' : pick
}

// 신원 문구 — 앞의 플러그인 이름(genia-works)은 Claude Code 가 붙이므로 여기서는 쓰지 않는다(두 번 나오던 결함).
//  헤더 스크립트와 같은 우선순위(세션 선택 > GENIA_WORKS_AS > 환경변수 토큰 > 내 토큰).
// keyMissing: 고른 이름의 키 파일이 없는 경우. 이때 서버는 "Bearer invalid" 로 받아 오류 문구가 오해를 부르므로 여기서 바로 알린다(판정 3).
// hasToken: 내 토큰이 어디에도 없는지(환경변수·플러그인 설정 모두 비어 있음) — false 로 명시하면 안내 문구를 낸다(생략하면 있는 것으로 본다).
export function identityLabel({ selected, as, hasEnvToken, keyMissing, hasToken }) {
  const pick = aiPick({ selected, as })
  if (pick) {
    return keyMissing ? `${pick} 키가 없습니다 — ${COMMANDS.login}` : pick
  }
  if (hasEnvToken) return '환경변수 토큰'
  return hasToken === false ? `내 토큰 없음 — /plugin configure genia-works@genia-works` : '내 토큰'
}

// 상태 줄에 실을 문구 — AI 신원을 쓰는 중(키가 없는 경우 포함)일 때만 보이고, 그 밖에는 undefined 로 지운다(WP-403).
//  Claude Code 가 상태 줄을 ⚠·노란색으로 그려 평소 상태까지 경고처럼 보였다. 사용자 결정: AI 사용 중 말고는 상태 줄을 쓰지 않는다.
export function statusLabel(input) {
  return aiPick(input) ? identityLabel(input) : undefined
}

// 비대화형(claude -p·SDK) 판정 — 이런 세션에서는 연결을 다시 붙일 수 없고($.command.run 불가) 패널도 못 그린다.
// 신호 둘: session.start 의 isInteractive(false 면 -p/SDK) 또는 명령 origin.kind === 'sdk'(-p 가 실행한 명령).
// interactive 가 아직 모르면(undefined) 대화형으로 본다 — 모르는데 막으면 대화형 사용자가 전환을 못 한다.
export function isHeadless({ interactive, origin }) {
  return interactive === false || origin?.kind === 'sdk'
}

export const HEADLESS_SWITCH = '이 세션에서는 바꿀 수 없습니다 — 띄울 때 GENIA_WORKS_AS 로 지정하세요'
export const HEADLESS_LOGIN = '로그인 화면은 대화형 세션에서만 열 수 있습니다 — 띄울 때 GENIA_WORKS_AS 로 지정하세요'

// ── 무인 AI 세션의 확인 창(WP-1398) ──
// Claude Code 는 bypassPermissions 에서도 파서가 위험한 rm 을 배제하지 못하는 Bash 명령(한 줄 함수 정의, "${3:-{\}}" 같은
// 중괄호 기본값, $(...)·; 로 길게 이은 줄 등)에 「Dangerous rm operation not ruled out … Do you want to proceed?」 창을 띄운다.
// work-loop 처럼 사람이 지켜보지 않는 AI 세션에서는 답할 사람이 없어 칸 전체가 멈춘다(백그라운드 하위 에이전트의 창도 본 세션에 뜬다).
// 실측(2.1.318): 이 창은 tool.check 의 ask 로 오고(하위 에이전트면 agentId 포함), mod 가 deny 로 바꾸면 창 없이 모델에게 사유가 돌아간다.
// classic.PermissionRequest 는 내장 플러그인이 mod 를 건너뛰어 쓸 수 없었고, mod 는 지금 권한 모드도 읽을 수 없다 —
// 그래서 무인 여부는 띄우는 쪽(agent-project·work-loop.sh)이 넣는 표시 GENIA_WORKS_UNATTENDED=1 로 안다.
// 무인 세션에서는 답 없는 ask 가 칸을 멈추게 하므로 도구와 상관없이 모든 ask 를 거절하되, 사유는 할 일에 맞게 둘로 나눈다.
// 절대 allow 로 바꾸지 않는다 — 안전 확인은 남긴다. 판정만 여기 두고 연결은 register.js.

// 셸 안전 확인: 명령 모양 때문에 걸린 것이라 나누거나 스크립트로 돌리면 창이 안 뜬다 — 고쳐 다시 하라고 알린다.
export const UNATTENDED_SHELL_DENY =
  '무인 AI 세션이라 이 확인 창에 답할 사람이 없어 Claude Code 의 셸 안전 확인을 거절했습니다(WP-1398). ' +
  '명령을 셸 함수 정의(f(){ …; })·복잡한 매개변수 확장(${…:-{…}} 등)·;·&& 로 길게 이은 한 줄 없이 단순한 명령 여러 개로 나누거나, ' +
  '스크립트 파일에 적어 그 파일을 실행하세요.'
// 그 밖의 ask(어느 도구든 — 사용자 ask 규칙·보호 경로·다른 플러그인 등): 사람이 확인하도록 걸린 것이라 우회하면 안 된다 — 멈추고 알리라고 한다.
export const UNATTENDED_PERSON_DENY =
  '이 작업은 사람의 확인이 필요해 무인 AI 세션에서는 실행할 수 없어 거절했습니다(WP-1398). ' +
  '다른 방법으로 우회하지 말고, 이 확인이 필요하다는 것을 이슈에 보고(차단됨·질문)하세요.'

// 거절을 따질 판정인지 — 실제 호출(toolUseId 있음 — 다른 플러그인의 질의는 건드리지 않는다)의 ask 일 때만.
// 대부분의 판정은 allow 라, 환경변수를 읽기 전에 이것부터 본다(자주 도는 길을 싸게).
export function isRealAsk({ toolUseId, verdict }) {
  return Boolean(toolUseId) && verdict?.decision === 'ask'
}

// AI 신원으로 띄운 세션인지 — 띄울 때 정한 GENIA_WORKS_AS 만 본다(세션 안에서 /genia-works:as 로 고른 이름은 보지 않는다).
// me 처리는 aiPick 과 같고, 앞뒤 공백을 뗀 뒤 이름 규칙(validName — gw-lib.sh 와 같다)에 맞는 값만 AI 로 본다.
export function isAiLaunch(as) {
  return validName(aiPick({ as: typeof as === 'string' ? as.trim() : '' }))
}

// 사람이 지켜보지 않는 AI 세션인지 — AI 신원으로 띄웠고 띄운 쪽이 무인 표시(GENIA_WORKS_UNATTENDED=1)를 넣었을 때.
// 표시 없이 띄운 세션(사람이 직접 띄운 AI 세션 포함)은 전처럼 창을 띄운다.
export function isUnattendedLaunch({ as, unattended }) {
  return unattended === '1' && isAiLaunch(as)
}

// 세션 하트비트(WP-2353) — 상태 파일(1줄 이슈 키, 2줄 마지막 하트비트 에포크 초)을 보고 지금 하트비트를 보낼 때인지 판정한다.
// 서버 권장 간격은 10분. 파일이 없거나(IDLE 뒤) 형식이 틀리면 보내지 않는다. 마지막 시각이 미래(시계 어긋남)면 0 으로 보고 보낸다 — 영영 멈추지 않게.
export const HEARTBEAT_INTERVAL_SEC = 600
export function shouldHeartbeat({ stateFileContent, nowSec, intervalSec = HEARTBEAT_INTERVAL_SEC }) {
  if (typeof stateFileContent !== 'string') return { send: false, key: '' }
  const [rawKey = '', rawLast = ''] = stateFileContent.split('\n').map((s) => s.trim())
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(rawKey)) return { send: false, key: '' }
  const parsed = /^\d+$/.test(rawLast) ? Number(rawLast) : 0
  const last = parsed > nowSec ? 0 : parsed
  return { send: nowSec - last >= intervalSec, key: rawKey }
}

// 긴 도구 호출 중 하트비트(WP-2369) — 도구 하나가 오래 도는 동안에도 공용 타이머가 울릴 때마다 하트비트를 보내기 위한 판정.
// 마지막으로 시작한 도구를 기준으로 하트비트는 최대 3시간까지만 보낸다(타이머가 10분 단위로 세므로 새 도구의 시작을 본 tick 이 기준) — 멈춘 도구가 영원히 살아 있는 것으로 보이면 서버의 「반응 없음」 판정이 무력해지기 때문.
export const HEARTBEAT_TOOL_MAX_SEC = 10800
// 타이머 경로는 shouldHeartbeat 의 intervalSec 를 (HEARTBEAT_INTERVAL_SEC - 이 값)으로 넘긴다 — 타이머가 조금 일찍 울려도 한 주기를 건너뛰지 않게.
export const HEARTBEAT_TICK_SLACK_SEC = 60
// runningSinceSec: 타이머(tick)가 마지막으로 새 도구의 시작을 본 시각(에포크 초, 도는 도구를 본 적이 없으면 0). 도구가 실제로 시작된 시각이 아니라 10분 단위로 센 값이다.
// 이 값이 양의 정수이고 지금보다 늦지 않으며 상한 안일 때만 참. 0·음수·NaN·미래(시계 역행)는 거짓 — 기준이 없거나 시각을 믿을 수 없으면 보내지 않는다.
export function toolBeatDue({ runningSinceSec, nowSec, maxSec = HEARTBEAT_TOOL_MAX_SEC }) {
  if (!Number.isInteger(runningSinceSec) || runningSinceSec <= 0) return false
  if (!Number.isFinite(nowSec) || nowSec < runningSinceSec) return false
  return nowSec - runningSinceSec <= maxSec
}

// ask 가 Claude Code Bash 도구 자신의 셸 안전 확인인지 — 판정의 출처 필드로 가른다(문구는 버전마다 바뀔 수 있어 보지 않는다).
// 실측(2.1.318): 셸 안전 확인 ask 는 reason 만 있고 rule·hook·plugin·setting 이 모두 없다. 사용자 ask 규칙은 rule,
// 다른 플러그인의 ask 는 plugin(엔진이 채움), classic 훅은 hook, 작업 폴더 밖 읽기 같은 설정 검사는 setting 이 붙는다.
export function isShellSafetyAsk({ tool, verdict }) {
  return tool === 'Bash' && verdict?.decision === 'ask' && !verdict.rule && !verdict.hook && !verdict.plugin && !verdict.setting
}

// 무인 세션의 ask 를 바꿀 거절 — 셸 안전 확인이면 「나누거나 스크립트로」, 그 밖이면 「사람 확인 필요 — 보고」.
// 원래 사유(verdict.reason)는 뒤에 붙여 무엇이 걸렸는지 알게 한다.
export function unattendedAskDeny({ tool, verdict }) {
  const base = isShellSafetyAsk({ tool, verdict }) ? UNATTENDED_SHELL_DENY : UNATTENDED_PERSON_DENY
  const why = typeof verdict?.reason === 'string' && verdict.reason ? ` (원래 사유: ${verdict.reason})` : ''
  return { decision: 'deny', reason: base + why }
}

// 키 저장소(~/.genia-works) 경로가 든 도구 입력인지 — 대화로 키가 새지 않게 막는다(우회는 막지 못함, README 에 명시).
// 경로 뒤에 올 수 있는 구분자: 경로 구분·끝·따옴표·공백·셸 연산자(;&|)<>).
export function isKeyPath(text) {
  if (!text.includes('.genia-works')) return false // 싼 선검사 — 대부분의 도구 입력은 여기서 끝난다
  return /\.genia-works(\/|\\|$|["'\s;&|)<>])/.test(text)
}

// 헤더 스크립트(gw-headers·gw-session-key)를 직접 실행하려는 Bash 명령인지 — gw-headers 는 활성 AI 키를 출력하므로 대화로 새게 된다.
// 명령 자리(맨 앞·줄바꿈·; & | ( ` $( 뒤, sh/bash/exec/env 같은 실행기·VAR=값 뒤)에 그 스크립트가 올 때만 실행으로 본다.
// cat·git diff·git add 처럼 인자로 이름만 나오는 명령은 막지 않는다(이 저장소에서 플러그인을 개발할 때 방해되지 않게).
// gw-set-key·gw-headers-x·my-gw-headers 는 해당 없음.
// 명령 자리 앞 구분자에 줄바꿈(\n·\r)을 포함한다 — 새 줄의 명령도 실행 자리다.
// 실행기 단어에 셸 키워드(then·do·else·elif·{·!·if·while·until)와 xargs 를 더해 `if x; then <스크립트>` 같은 자리도 잡는다(각각 뒤에 공백).
const CMD_POS = String.raw`(?:^|[;&|\n\r(\x60]|\$\()\s*(?:\w+=\S*\s+)*(?:(?:sh|bash|dash|zsh|ksh|exec|env|command|nohup|time|xargs|source|\.|then|do|else|elif|\{|!|if|while|until)\s+(?:-\S+\s+)*)*`
const HEADER_SCRIPT = String.raw`["']?(?:[^\s"';&|()<>\x60]*\/)?gw-(?:headers|session-key)["']?(?=$|[\s;&|)<>\x60])`
const HEADER_SCRIPT_CALL = new RegExp(CMD_POS + HEADER_SCRIPT)
export function isHeaderScriptCall(input) {
  const cmd = input && typeof input === 'object' ? input.command : undefined
  if (typeof cmd !== 'string') return false
  if (!cmd.includes('gw-headers') && !cmd.includes('gw-session-key')) return false // 싼 선검사 — 정규식은 이름이 보일 때만
  return HEADER_SCRIPT_CALL.test(cmd)
}

export const HEADER_SCRIPT_DENY = 'genia-works 헤더 스크립트는 직접 실행할 수 없습니다 — 신원 확인은 ' + COMMANDS.as

export const KEY_PATH_DENY = 'genia-works 키 저장소(~/.genia-works)는 열 수 없습니다. 신원 확인은 ' + COMMANDS.as + ' 를 쓰세요.'

// 도구 입력에서 경로·명령으로 쓰이는 필드의 문자열만 뽑는다 — 쓰는 내용(content·new_string 등)에 경로가 언급된 것까지 막지 않으려는 것.
const TARGET_FIELDS = ['file_path', 'path', 'notebook_path', 'pattern', 'glob', 'command']
export function toolTargets(input) {
  if (!input || typeof input !== 'object') return []
  return TARGET_FIELDS.map((k) => input[k]).filter((v) => typeof v === 'string')
}

// 세션 선택을 지우는 종료 사유 — /clear·/resume 은 같은 프로세스가 계속 돌아 지우면 연결과 어긋난다.
export const END_CLEARS = new Set(['prompt_input_exit', 'logout', 'other'])

// 가림 입력 — mod 의 Input 에는 가리기 옵션이 없어, 실제 값은 따로 들고 필드에는 ● 를 그린다(2026-10-15 결정).
// real: 지금까지의 실제 값, typed: 사람이 고친 뒤 필드 내용. 반환: 새 실제 값.
// 다시 그리기 전에 입력이 연달아 오면 필드에 방금 친 평문이 남아 있다 — 그 글자는 실제 값과 같은 글자이므로,
// 앞·뒤에서 「● 이거나 실제 글자와 같은」 구간을 공통 접두·접미로 보고 가운데(새로 바뀐 부분)만 typed 에서 가져온다.
// 피할 수 없는 모호함: 가운데 글자를 Backspace/Delete 로 지우면 끝에서 지운 것과 구별되지 않는다(키 확인에서 걸러진다).
export function applyMaskedInput(real, typed) {
  if (typed === '') return ''
  const same = (t, r) => t === '●' || t === r
  let p = 0
  while (p < typed.length && p < real.length && same(typed[p], real[p])) p++
  // 가운데(새로 바뀐 부분)에 ● 가 남으면 접두가 새로 친 글자를 삼킨 것(친 글자가 그 자리의 실제 글자와 같을 때) — 접두를 한 칸씩 물린다.
  for (;;) {
    const room = Math.min(typed.length, real.length) - p // 접두와 겹치지 않는 범위
    let s = 0
    while (s < room && same(typed[typed.length - 1 - s], real[real.length - 1 - s])) s++
    const middle = typed.slice(p, typed.length - s)
    if (p === 0 || !middle.includes('●')) return real.slice(0, p) + middle + real.slice(real.length - s)
    p--
  }
}

// 화면에 그릴 가림 문자열 — 실제 키 길이만큼 ● 이다.
export function maskOf(real) {
  return '●'.repeat(real.length)
}

// 키 확인용 MCP initialize — 게이트웨이가 /auth/me 로 조기 검증해 잘못된 키는 401 을 준다.
export function initializeBody() {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'genia-works-plugin', version: '0.1.0' } },
  })
}

// 이름 규칙 — scripts/gw-lib.sh 의 gw_valid_name 과 같다(예약 이름 me 도 거부).
export function validName(name) {
  return /^[A-Za-z0-9._@-]+$/.test(name) && name !== '.' && name !== '..' && name !== 'me'
}

// AI 키 형식 — 게이트웨이 헤더 스크립트가 받는 문자만(ak_ + 영숫자·_-).
export function validKey(key) {
  return /^ak_[A-Za-z0-9_-]+$/.test(key)
}

// 같은 genia-works 서버인지 — origin 이 같고 경로가 끝의 '/' 하나를 뗀 뒤 같을 때만 같은 서버로 본다(/mcp == /mcp/).
// /mcp/readonly·/mcp/x/issue·/mcpfoo 는 다른 서버다: 삭제는 되돌릴 수 없고, 가림은 같은 주소에서만 확인됐다.
export function sameServer(a, b) {
  try {
    const x = new URL(a)
    const y = new URL(b)
    const path = (u) => u.pathname.replace(/\/$/, '')
    return x.origin === y.origin && path(x) === path(y)
  } catch {
    return false
  }
}

// 원문에 서버 호스트가 글자로 나오는지 — 큰 JSON 을 파싱하기 전의 싼 선검사. 주소를 해석할 수 없으면 판단하지 않고 true(정상 경로로 이어 간다).
export function mentionsHost(raw, serverUrl) {
  try {
    return raw.toLowerCase().includes(new URL(serverUrl).host.toLowerCase())
  } catch {
    return true
  }
}

// ~/.claude.json 에서 이 플러그인을 가리는 수동 등록 찾기 — 사용자 범위(mcpServers)와 이 프로젝트의 로컬 범위.
// 프로젝트 .mcp.json(커밋되는 파일)은 여기서 다루지 않는다(경고만).
export function findManualRegistrations(claudeJson, projectRoot, serverUrl) {
  const out = []
  for (const [name, config] of Object.entries(claudeJson?.mcpServers ?? {})) {
    if (config?.url && sameServer(config.url, serverUrl)) out.push({ scope: 'user', name, config })
  }
  const local = claudeJson?.projects?.[projectRoot]?.mcpServers ?? {}
  for (const [name, config] of Object.entries(local)) {
    if (config?.url && sameServer(config.url, serverUrl)) out.push({ scope: 'local', name, config })
  }
  return out
}

// 수동 등록이 AI 키(Bearer ak_…)로 연결돼 있는지 — 이런 등록을 지우면 그 프로젝트의 신원이 사람으로 바뀌고 키도 잃는다.
// 헤더 이름은 대소문자를 가리지 않는다. 키 값은 돌려주지 않는다.
export function isAiKeyRegistration(config) {
  for (const [k, v] of Object.entries(config?.headers ?? {})) {
    if (k.toLowerCase() === 'authorization' && typeof v === 'string' && /bearer\s+ak_/i.test(v)) return true
  }
  return false
}

// 프롬프트에 든 genia-works 키·토큰 모양 — 내 토큰은 swp_, AI 키는 ak_ 뒤에 base62 32바이트(약 43자).
// 앞 글자는 보지 않는다 — URL 인코딩(%20swp_…)·JSON 이스케이프(\nak_…)처럼 영문·숫자 바로 뒤에 붙은 키도 잡기 위해서다.
// 대가로 받아들인 오탐: 이름이 ak·swp 로 끝나는 식별자 뒤에 영문·숫자 32자 이상이 오면(예: break_<32자+>, leak_<32자+>) 걸린다.
// 문서·테스트의 짧은 가짜(ak_FAKE_ABC123 등)는 32자 미만이라 걸리지 않는다.
// sk-ant-oat01-… 은 claude setup-token(WP-1337) — start-agent 패널에만 넣고 대화에는 넣지 않는다.
// setup-token 모양 — validClaudeToken·KEY_LIKE·gw-claude-token set 이 같은 규칙(sk-ant-oat01- 뒤 20자 이상)을 쓴다.
const CLAUDE_TOKEN_BODY = 'sk-ant-oat01-[A-Za-z0-9_-]{20,}'
export const KEY_LIKE = new RegExp('(?:swp|ak)_[A-Za-z0-9]{32,}|' + CLAUDE_TOKEN_BODY)

// 텍스트에 키·토큰 모양이 있으면 true — 키 값은 돌려주지 않는다(메시지·로그에 되울리지 않게).
export function containsSecretKey(text) {
  return typeof text === 'string' && (text.includes('ak_') || text.includes('swp_') || text.includes('sk-ant-')) && KEY_LIKE.test(text) // 싼 선검사 — 정규식은 접두가 보일 때만
}

// claude setup-token 모양인지(WP-1337) — KEY_LIKE 와 같은 규칙. 값은 돌려주지 않는다.
const CLAUDE_TOKEN_RE = new RegExp('^' + CLAUDE_TOKEN_BODY + '$')
export function validClaudeToken(token) {
  return CLAUDE_TOKEN_RE.test(token)
}

// start-agent 인자를 단어로 — 큰따옴표로 감싼 값(옛 호출의 --queue "AI 개발팀")은 한 단어로 본다.
function argWords(text) {
  return [...text.matchAll(/"[^"]*"|\S+/g)].map((m) => m[0])
}

// start-agent 인자에서 AI 이름(값을 받는 옵션 --queue·--cli 의 값이 아닌, -- 로 시작하지 않는 첫 단어)·실행기(--cli)와
// 나머지(옵션들 — 스킬에 그대로 넘긴다)를 나눈다. 이름은 어느 자리에 와도 찾는다(--cli genia kodi).
// --queue 는 옛 호출 호환 — 값만 건너뛴다(WP-2708, 대기열 라벨은 더 이상 쓰지 않는다).
export function splitAgentArgs(args) {
  const words = argWords((args ?? '').trim())
  let name = ''
  let cli = ''
  const rest = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (w === '--queue' || w === '--cli') {
      if (w === '--cli') cli = words[i + 1] ?? ''
      rest.push(w)
      if (i + 1 < words.length) rest.push(words[++i])
    } else if (!name && !w.startsWith('-')) {
      name = w
    } else {
      rest.push(w)
    }
  }
  return { name, cli, rest: rest.join(' ') }
}

// 패널에서 고른 뒤 스킬로 넘길 인자 — 로그인이 바뀌었으면 돌던 칸도 새 로그인으로 뜨게 --restart 를 붙인다(이미 있으면 그대로).
export function agentRunArgs({ name, rest, changed }) {
  const hasRestart = /(^|\s)--restart(\s|$)/.test(rest)
  return [name, changed && !hasRestart ? '--restart' : '', rest].filter(Boolean).join(' ')
}

// 프롬프트가 어디서 왔는지 가른다(WP-1714) — work-loop 반복(loop)·백그라운드 완료 알림(notice)·그 밖은 사람이 쓴 글(human).
// 화면으로는 사람 글을 알 수 없어 들어온 프롬프트 글로 판정한다. 앞 공백은 무시한다.
export function promptKind(text) {
  const t = String(text ?? '').trimStart();
  if (t.startsWith('/loop /genia-works:work-loop')) return 'loop';
  // agent-events 가 일하는 칸에 치는 안내(do_notice)도 사람 글이 아니다 — human 으로 세면 알림마다 2시간 동안 비우지 못한다.
  if (t.startsWith('<task-notification>') || t.startsWith('[genia-works 알림]')) return 'notice';
  return 'human';
}

// ───── 무거운 테스트 명령 판정·감싸기 (WP-2415) ─────
// 세션이 직접 돌리는 pnpm test·vitest·gradlew test 등은 여러 세션이 겹치면 컴퓨터를 먹통으로 만든다.
// 이런 명령을 gw-test-lock 으로 감싸 한 번에 하나씩 돌게 하려고 가르는 순수 함수들이다(노드 API 없음).

// 명령을 따옴표 밖의 && || ; | |& & 줄바꿈으로 조각낸다 — 따옴표 안 글은 조각을 가르지 않는다.
// 리다이렉션의 &(2>&1, &>)는 구분자가 아니다. 따옴표는 그대로 남겨 다음 단계(낱말 나누기)가 벗긴다.
// 조각마다 { text, sep, end } 를 준다 — sep 은 조각 뒤 구분자('&&'·'&' 등, 끝이면 ''), end 는 구분자 바로 뒤 위치.
// sep 으로 백그라운드 &(감싸지 않음)와 앞쪽 `cd x &&`(감싸기 밖에 둠)를 가린다.
// 같은 훑기에서 따옴표 밖 << (heredoc·here-string <<<)도 찾아 heredoc 로 함께 준다 — heredoc 본문은 줄바꿈으로 조각나
// 「명령」처럼 보이므로(`cat > run.sh <<EOF` 의 본문 pnpm test) 아예 감싸지 않으려고 쓴다. 명령을 한 번만 훑으려고 합쳤다.
// 따옴표 밖 # 는 낱말 머리(맨 앞·공백·;&|() 바로 뒤)일 때만 주석이고 줄 끝까지 버린다 —
// `pnpm test # unit & e2e` 의 & 를 백그라운드로 오판하지 않게. $# ·${#x} 처럼 낱말 가운데의 # 는 주석이 아니다.
// $( … )·$(( … ))·백틱 안은 통째로 한 덩어리로 넘긴다 — 안의 ; | & << 는 바깥 구분자·heredoc 이 아니다(`n=$((1<<2)); pnpm test`).
function scanSegments(command) {
  const segs = [];
  let heredoc = false;
  let cur = '';
  let q = '';
  const s = String(command ?? '');
  // 지금 글자가 낱말 머리인가 — 맨 앞·공백·진짜 연산자(; & | ( ) < >) 바로 뒤일 때만 참.
  // 치환이 끝난 ) 바로 뒤(`$((1))#`)나 따옴표 뒤는 낱말 가운데라 # 가 주석이 아니다.
  let atWord = true;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      atWord = false;
      // 큰따옴표 안의 $( … )·백틱도 안쪽 따옴표가 바깥 따옴표를 닫지 않게 통째로 건너뛴다.
      const e = q === '"' ? substEnd(s, i) : -1;
      if (e >= 0) { cur += s.slice(i, e + 1); i = e; continue; }
      cur += ch;
      if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else if (ch === q) q = '';
      continue;
    }
    if (ch === '\\' && i + 1 < s.length) { cur += ch + s[++i]; atWord = false; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; atWord = false; continue; }
    const e = substEnd(s, i);
    if (e >= 0) { cur += s.slice(i, e + 1); i = e; atWord = false; continue; }
    if (ch === '#' && atWord) {
      // 줄바꿈은 남겨 다음 반복에서 구분자로 본다.
      while (i + 1 < s.length && s[i + 1] !== '\n') i++;
      continue;
    }
    if (ch === '<' && s[i + 1] === '<') heredoc = true;
    const isSep = ch === ';' || ch === '|' || ch === '\n'
      || (ch === '&' && s[i - 1] !== '>' && s[i - 1] !== '<' && s[i + 1] !== '>');
    if (isSep) {
      let sep = ch;
      // && · || 는 한 구분자, |& 는 「stderr 까지 잇는 파이프」라 백그라운드 & 가 아니다.
      if ((ch === '&' || ch === '|') && s[i + 1] === ch) { sep = ch + ch; i++; }
      else if (ch === '|' && s[i + 1] === '&') { sep = '|&'; i++; }
      segs.push({ text: cur, sep, end: i + 1 });
      cur = '';
      atWord = true;
      continue;
    }
    cur += ch;
    atWord = /[\s&()<>]/.test(ch);
  }
  segs.push({ text: cur, sep: '', end: s.length });
  return { segs, heredoc };
}

// s[i] 에서 명령 치환·산술 확장($( … )·$(( … )))이나 백틱이 시작하면 그 닫는 글자의 위치, 아니면 -1.
// 안쪽 따옴표·백슬래시·중첩 괄호를 센다. 닫히지 않으면 끝까지(s.length - 1)를 한 덩어리로 본다 — 반쯤 열린 글을 구분자로 쪼개지 않게.
function substEnd(s, i) {
  if (s[i] === '`') {
    let j = i + 1;
    while (j < s.length && s[j] !== '`') j += s[j] === '\\' ? 2 : 1;
    return Math.min(j, s.length - 1);
  }
  if (s[i] !== '$' || s[i + 1] !== '(') return -1;
  let depth = 0;
  let q = '';
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (q) {
      if (c === '\\' && q === '"') j++;
      else if (c === q) q = '';
      continue;
    }
    if (c === '\\') { j++; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === '`') { j = substEnd(s, j); continue; }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  return s.length - 1;
}

// 조각 글을 따옴표를 따라 한 번 훑어 deny 규칙을 가릴 수 있는 두 위험을 함께 준다 — { hides, redirect }.
// hides: 실제 명령을 도는 치환($( … )·백틱·<( … )·>( … ))이나 따옴표 밖 ANSI-C 따옴표 $'…'·지역화 따옴표 $"…".
//   작은따옴표 안은 글 그대로라 빼고 보지만, 큰따옴표 안의 ' 는 글자일 뿐이라 따옴표를 열지 않는다(`echo "'$(git push)'"` 의 치환은 실제로 돈다).
//   $'…' 는 \' 같은 이스케이프로 따옴표 경계를 바꿔 이 판정의 조각 나누기를 어긋나게 하므로 아예 감싸지 않는다.
//   순수 산술 $(( … )) 는 명령을 돌리지 않아 괜찮다(안에 $( 나 백틱이 있으면 그건 잡는다).
//   허용 조각(VAR=값·echo·필터·테스트 인자)에 숨은 `x=$(git push)` 가 감싼 명령 속으로 들어가 deny 규칙을 피하지 못하게 쓴다.
// redirect: 따옴표 밖 출력 리다이렉션(> · >> · &> · >|) — 파일을 쓰는 일은 deny 규칙이 노릴 수 있다.
//   버리기(>/dev/null)와 fd 복제(2>&1·>&2·>&-)는 파일을 쓰지 않아 빼고 본다.
//   대상 낱말이 /dev/null 이 아니면 건너뛰지 않고 이어 훑는다 — 대상 낱말 안의 치환(`>x$(git push)`)도 hides 로 잡게.
function unquotedRisks(text) {
  const s = String(text);
  let hides = false;
  let redirect = false;
  let q = '';
  for (let i = 0; i < s.length && !(hides && redirect); i++) {
    const c = s[i];
    if (q === "'") { if (c === "'") q = ''; continue; }
    if (c === '\\') { i++; continue; }
    if (q === '"' && c === '"') { q = ''; continue; }
    if (!q && (c === "'" || c === '"')) { q = c; continue; }
    if (!q && c === '$' && (s[i + 1] === "'" || s[i + 1] === '"')) hides = true;
    if (c === '`') hides = true;
    if (!q && (c === '<' || c === '>') && s[i + 1] === '(') hides = true;
    if (c === '$' && s[i + 1] === '(') {
      if (s[i + 2] !== '(') hides = true;
      else i += 2;
      continue;
    }
    if (q || c !== '>') continue;
    let j = i + 1;
    if (s[j] === '>' || s[j] === '|') j++;
    if (s[j] === '&' && /[0-9-]/.test(s[j + 1] ?? '')) { i = j + 1; continue; }
    if (s[j] === '&') j++;
    while (s[j] === ' ' || s[j] === '\t') j++;
    let k = j;
    while (k < s.length && !/[\s;&|<>]/.test(s[k])) k++;
    if (s.slice(j, k) === '/dev/null') i = k - 1;
    else redirect = true;
  }
  return { hides, redirect };
}

// 조각 배열만 필요한 호출자용 — scanSegments 의 segs.
function splitSegments(command) {
  return scanSegments(command).segs;
}

// 한 조각을 따옴표를 존중해 낱말로 나눈다 — 따옴표 안 글은 따옴표를 벗겨 한 낱말로 둔다.
// 백슬래시+줄바꿈(줄 잇기)은 bash 처럼 둘 다 버린다(따옴표 밖·큰따옴표 안) — 낱말 '\n' 이 남아 `cd x && \<줄바꿈> pnpm test` 를 놓치지 않게.
// $( … )·백틱은 공백이 있어도 한 낱말 안에 그대로 둔다(`n=$(echo a b)` 가 낱말 셋으로 쪼개지지 않게).
function splitWords(segment) {
  const words = [];
  let cur = '';
  let has = false;
  let q = '';
  const s = segment;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      // 큰따옴표 안의 $( … )·백틱은 scanSegments 처럼 통째로 둔다 — 안쪽 " 가 바깥 따옴표를 닫지 않게.
      const e = q === '"' ? substEnd(s, i) : -1;
      if (e >= 0) { cur += s.slice(i, e + 1); i = e; continue; }
      if (ch === q) q = '';
      else if (ch === '\\' && q === '"' && s[i + 1] === '\n') i++;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { q = ch; has = true; continue; }
    if (ch === '\\' && s[i + 1] === '\n') { i++; continue; }
    if (ch === '\\' && i + 1 < s.length) { cur += s[++i]; has = true; continue; }
    const e = substEnd(s, i);
    if (e >= 0) { cur += s.slice(i, e + 1); i = e; has = true; continue; }
    if (/\s/.test(ch)) {
      if (has) { words.push(cur); cur = ''; has = false; }
      continue;
    }
    cur += ch;
    has = true;
  }
  if (has) words.push(cur);
  return words;
}

function baseName(w) {
  return String(w ?? '').replace(/\/+$/, '').split('/').pop();
}

// 앞의 VAR=값·env(와 그 VAR=값)·time·셸 키워드(do·then·else·if·while·until·!)·nohup·exec·command·nice·timeout 은 건너뛰고 실제 명령 낱말부터 돌려준다.
// for/if 몸통(`for f in a; do pnpm test; done`)·조건(`if pnpm test; then`)과 `timeout 600 pnpm test` 처럼 앞에 붙은 낱말 뒤의 테스트도 잡으려는 것.
// sudo 는 넣지 않는다 — 다른 사용자로 도는 명령은 잠금 파일·환경이 달라 감싸도 뜻이 맞지 않는다.
const PLAIN_PREFIX = new Set(['time', 'do', 'then', 'else', 'if', 'while', 'until', '!', 'nohup', 'exec', 'command']);
// timeout 의 옵션 중 값을 따로 받는 것(-s SIG, -k 시간) — 값까지 건너뛴다.
const TIMEOUT_VALUE_OPTS = new Set(['-s', '--signal', '-k', '--kill-after']);
// env 의 옵션 중 값을 따로 받는 것(-u VAR, -C 폴더, -P 경로) — 값까지 건너뛴다. -i·-S·--unset=VAR·-- 등은 한 낱말.
const ENV_VALUE_OPTS = new Set(['-u', '--unset', '-C', '--chdir', '-P']);
function stripPrefixWords(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || PLAIN_PREFIX.has(w)) { i++; continue; }
    if (w === 'env') {
      // env [옵션…] [VAR=값…] 명령 — 옵션을 건너뛰고, VAR=값은 위 줄이 다음 반복에서 건너뛴다(`env -u CI pnpm test`).
      i++;
      while (i < words.length && words[i].startsWith('-')) i += ENV_VALUE_OPTS.has(words[i]) ? 2 : 1;
      continue;
    }
    if (w === 'nice') {
      // nice [-n N | -nN | -N | --adjustment=N] 명령
      i++;
      while (i < words.length && words[i].startsWith('-')) i += words[i] === '-n' || words[i] === '--adjustment' ? 2 : 1;
      continue;
    }
    if (w === 'timeout') {
      // timeout [옵션…] 시간 명령 — 옵션 다음 첫 낱말이 시간(600·10m 등)이라 그것까지 건너뛴다.
      i++;
      while (i < words.length && words[i].startsWith('-')) i += TIMEOUT_VALUE_OPTS.has(words[i]) ? 2 : 1;
      i++;
      continue;
    }
    break;
  }
  return words.slice(i);
}

// 패키지 매니저 옵션 중 값을 따로 받는 것 — 값까지 건너뛴다(`npm --workspace web test`·`npm -w web test` 의 web 은 스크립트가 아니다).
const PM_VALUE_OPTS = new Set(['--filter', '-F', '-C', '--dir', '--prefix', '--workspace', '-w']);
// pnpm 의 -w 는 --workspace-root(값 없는 깃발)라 값을 건너뛰면 `pnpm -w test` 의 test 를 놓친다 — pnpm 에서만 -w 를 깃발로 본다.
const PNPM_FLAG_OPTS = new Set(['-w']);
// npx·pnpx·bunx 의 -p/--package <패키지> — 값은 설치할 패키지라 실행할 명령이 아니다(`npx -p @playwright/test playwright test`).
const RUNNER_CMDS = new Set(['npx', 'pnpx', 'bunx']);
const RUNNER_VALUE_OPTS = new Set(['-p', '--package']);

// 옵션을 건너뛴 첫 위치 인자의 위치(없으면 -1). cmd 가 pnpm 이면 -w 는 값을 받지 않고, npx 류면 -p 는 값을 받는다.
function firstPositional(args, cmd = '') {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (PM_VALUE_OPTS.has(a) && !(cmd === 'pnpm' && PNPM_FLAG_OPTS.has(a))) { i++; continue; }
    if (RUNNER_CMDS.has(cmd) && RUNNER_VALUE_OPTS.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    return i;
  }
  return -1;
}

function isTestScript(name) {
  return name === 'test' || String(name).startsWith('test:');
}

// gradle 작업 이름 — test·check(와 :app:test 같은 하위 프로젝트 작업)는 테스트를 돌린다. build 는 check 를 거쳐 test 를 돌린다.
function isGradleTestTask(w) {
  return w === 'test' || w === 'check' || w.endsWith(':test') || w.endsWith(':check');
}
function isGradleBuildTask(w) {
  return w === 'build' || w.endsWith(':build');
}

// gradle 낱말 — -x·--exclude-task(·--exclude-task=값) 의 값은 「뺄 작업」, 나머지 옵션 아닌 낱말은 실행할 작업.
// 명시한 test·check 는 늘 무겁고, build 는 test·check 를 빼지 않았을 때만 무겁다(`build -x test`·`build -x check` 는 테스트를 돌리지 않는다).
function heavyGradle(args) {
  const tasks = [];
  const excluded = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-x' || a === '--exclude-task') { if (i + 1 < args.length) excluded.push(args[++i]); continue; }
    if (a.startsWith('--exclude-task=')) { excluded.push(a.slice('--exclude-task='.length)); continue; }
    if (a.startsWith('-')) continue;
    tasks.push(a);
  }
  if (tasks.some(isGradleTestTask)) return true;
  return tasks.some(isGradleBuildTask) && !excluded.some(isGradleTestTask);
}

// turbo [run] <작업…> — 작업 이름 중 test 로 시작하는 것이 있으면 무겁다(turbo run test·turbo test:e2e·turbo run build test).
function heavyTurbo(args) {
  const tasks = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (PM_VALUE_OPTS.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    tasks.push(a);
  }
  const list = tasks[0] === 'run' ? tasks.slice(1) : tasks;
  return list.some((t) => t.startsWith('test'));
}

// 실제 명령 낱말(접두어를 뗀 것)이 무거운 테스트인지.
function heavyWords(words) {
  if (!words.length) return false;
  const cmd = baseName(words[0]);
  const rest = words.slice(1);
  if (cmd === 'vitest') return true;
  if (cmd === 'playwright') {
    const i = firstPositional(rest);
    return i >= 0 && rest[i] === 'test';
  }
  if (cmd === 'gradlew' || cmd === 'gradle') return heavyGradle(rest);
  if (cmd === 'turbo') return heavyTurbo(rest);
  if (RUNNER_CMDS.has(cmd)) {
    const i = firstPositional(rest, cmd);
    return i >= 0 && heavyWords(rest.slice(i));
  }
  if (cmd === 'pnpm' || cmd === 'npm' || cmd === 'yarn' || cmd === 'bun') {
    const i = firstPositional(rest, cmd);
    if (i < 0) return false;
    const p = rest[i];
    const after = rest.slice(i + 1);
    // t 는 test 의 줄임(pnpm t·npm t 등).
    if (isTestScript(p) || p === 't') return true;
    // run·run-script 뒤에도 옵션이 올 수 있다(`pnpm run --filter web test`·`pnpm run -r test`) — 옵션을 건너뛴 첫 낱말이 스크립트.
    if (p === 'run' || p === 'run-script') {
      const j = firstPositional(after, cmd);
      return j >= 0 && isTestScript(after[j]);
    }
    if (p === 'exec' || p === 'dlx') return heavyWords(after);
    // yarn workspace <이름> <명령…> — 이름 뒤를 yarn 명령으로 다시 본다(yarn workspace web test).
    if (cmd === 'yarn' && p === 'workspace') return after.length > 1 && heavyWords(['yarn', ...after.slice(1)]);
    if (p === 'turbo') return heavyWords(rest.slice(i));
    return p === 'vitest' || (p === 'playwright' && heavyWords(rest.slice(i)));
  }
  return false;
}

// 잠금 스크립트 이름과 그것을 돌리는 셸 — 잠근 조각(`run-locked.sh …`·`sh run-locked.sh …`·`… sh -c '<글>'`)을 가를 때 쓴다.
const LOCKERS = new Set(['run-locked.sh', 'gw-test-lock']);
const SHELLS = new Set(['sh', 'bash']);

// 이미 잠근 조각이면 잠금이 감싼 안쪽 명령 낱말을, 아니면 null — run-locked.sh·gw-test-lock 이 첫 낱말(또는 `sh run-locked.sh …` 처럼 셸 바로 뒤)인 조각.
// 조각마다 따진다: 바깥 gw-test-lock 안에서 run-locked.sh·gw-test-lock 을 다시 불러도 멈추지 않는다 —
// 두 스크립트는 같은 규칙으로 같은 잠금 파일 경로를 만들고, 바깥이 물려준 재진입 표시(TEST_GATE_LOCK_HELD_PATH=그 경로,
// 옛 표시 TEST_GATE_LOCK_HELD=1)를 보면 다시 잡지 않고 바로 실행한다. 그래서 잠근 조각이 섞여 있어도 나머지 무거운 조각을 함께 감싼다.
// 안쪽 낱말은 감쌀지 판정(shouldWrapTestCommand)이 다시 본다 — `run-locked.sh git push` 처럼 잠금 속에 숨긴 명령도 deny 규칙에서 가려지기 때문이다.
function lockedInner(words) {
  if (!words.length) return null;
  const cmd = baseName(words[0]);
  if (LOCKERS.has(cmd)) return words.slice(1);
  if (SHELLS.has(cmd) && words.length > 1 && LOCKERS.has(baseName(words[1]))) return words.slice(2);
  return null;
}

// bg-job start 조각인가 — 이것이 어디든 있으면 명령 전체를 감싸지 않는다. 감싼 셸 안에서 띄운 백그라운드 게이트는
// 바깥 잠금의 재진입 표시를 물려받아 잠금을 다시 잡지 않는데, 바깥 잠금은 감싼 셸이 끝나면 풀리므로 잠금 없이 계속 돈다.
function bgJobStart(words) {
  return words.length > 1 && baseName(words[0]) === 'bg-job' && words[1] === 'start';
}

// 저장소 추가 패턴은 이 길이(글자 수) 이하의 조각에만 맞춘다 — 저장소가 넣은 정규식이 긴 글에서 폭주(ReDoS)해 도구 호출을 붙잡지 않게.
// 512 — 앵커 없는 중첩 반복 패턴도 이 길이면 도구 호출을 눈에 띄게 붙잡지 않는다(저장소에는 ^ 로 시작하는 단순한 패턴을 권한다).
export const EXTRA_PATTERN_MAX_LEN = 512;

// 서브셸·그룹 괄호( (cd x && pnpm test) , { pnpm test; } )는 낱말에서 떼고 판정한다.
function unwrap(ws) {
  return ws.map((w) => w.replace(/^[({]+/, '').replace(/[)};]+$/, '')).filter((w) => w !== '');
}

// 문자열·RegExp 가 섞인 패턴 목록을 RegExp 로 — 깨진 문자열은 버린다. 훅은 세션마다 한 번 컴파일해 RegExp 로 넘긴다.
export function compileTestPatterns(patterns) {
  // 이미 모두 RegExp 인 배열(훅이 세션마다 한 번 컴파일한 것·판정 안에서 넘겨받은 것)은 그대로 돌려준다 — 판정마다 배열을 새로 만들지 않게.
  if (Array.isArray(patterns) && patterns.every((p) => p instanceof RegExp)) return patterns;
  const regs = [];
  for (const p of patterns ?? []) {
    if (p instanceof RegExp) { regs.push(p); continue; }
    if (typeof p !== 'string') continue;
    try { regs.push(new RegExp(p)); } catch { /* 깨진 패턴은 무시 */ }
  }
  return regs;
}

// 명령을 조각으로 훑어 판정 재료를 만든다 — 감쌀 수 없는 명령(heredoc·백그라운드 &·bg-job start)이면 null.
// 따옴표 밖 백그라운드 & 가 어디든 하나라도 있으면 null — `pnpm test | tee log &`·`{ pnpm test; } &` 처럼 파이프·그룹째 백그라운드로 보내면
// 감싼 셸이 곧바로 끝나 잠금이 바로 풀린다. 어느 조각이 백그라운드인지 가리기보다 통째로 넘기는 편이 안전하다(리다이렉션 &>·>&·2>&1 과 |& 는 백그라운드가 아니다).
// 따옴표 밖 << (heredoc·here-string)가 있으면 null — heredoc 본문 줄이 명령 조각으로 잘못 읽혀(`cat > run.sh <<EOF` 본문의 pnpm test) 엉뚱한 명령을 감싼다.
// 조각마다 { text, sep(뒤 구분자), prev(앞 구분자), full(괄호만 뗀 낱말), words(접두어 뗀 낱말), cmd(명령 이름), inner(잠금 속 낱말 — 잠근 조각이 아니면 null), heavy } 를 준다. 빈 조각도 남긴다.
// extraPatterns 는 저장소가 더하는 정규식(문자열 또는 RegExp) — 조각의 낱말을 공백으로 이은 글에 맞춘다(EXTRA_PATTERN_MAX_LEN 이하 조각만).
function analyzeTestCommand(command, extraPatterns) {
  // 명령을 한 번만 훑어 heredoc·백그라운드 판정과 낱말 나누기에 같이 쓴다.
  const { segs: raw, heredoc } = scanSegments(command);
  if (heredoc) return null;
  // 빈 조각(`{ pnpm test; } &` 의 `}`)도 구분자는 봐야 하므로 걸러 내기 전의 조각으로 본다.
  if (raw.some((s) => s.sep === '&')) return null;
  const regs = compileTestPatterns(extraPatterns);
  const heavy = (words) => {
    if (heavyWords(words)) return true;
    const text = words.join(' ');
    return text.length <= EXTRA_PATTERN_MAX_LEN && regs.some((r) => r.test(text));
  };
  const segs = raw.map((s, k) => {
    const full = unwrap(splitWords(s.text));
    const words = stripPrefixWords(full);
    const inner = lockedInner(words);
    const cmd = words.length ? baseName(words[0]) : '';
    return { text: s.text, sep: s.sep, prev: k > 0 ? raw[k - 1].sep : '', full, words, cmd, inner, heavy: inner === null && words.length > 0 && heavy(words) };
  });
  if (segs.some((s) => bgJobStart(s.words))) return null;
  return segs;
}

// 잠그지 않은 무거운 테스트 조각이 하나라도 든 명령이면 true. 이미 잠근 조각(run-locked.sh·gw-test-lock)은 무겁게 세지 않는다 — 두 번 감싸지 않는다.
// 감쌀 수 없는 명령(heredoc·백그라운드 &·bg-job start)은 false. 감쌀지 여부는 shouldWrapTestCommand 가 정한다(테스트 아닌 조각까지 따진다).
export function heavyTestCommand(command, extraPatterns = []) {
  const segs = analyzeTestCommand(command, extraPatterns);
  return !!segs && segs.some((s) => s.heavy);
}

// 무거운 테스트 출력을 파이프로 받아 거르기만 하는 명령 — 감싼 셸 안에 같이 넣어도 deny 규칙이 노릴 만한 일을 하지 않는다.
// sed·awk 는 넣지 않는다 — 스크립트로 파일을 쓰거나(sed w·awk print >) 명령을 돌릴 수 있다(awk system()). tee 는 로그 남기기가 흔해 둔다.
const OUTPUT_FILTERS = new Set(['tail', 'head', 'grep', 'rg', 'tee', 'cat', 'wc', 'sort', 'uniq', 'cut', 'tr', 'less', 'more', 'nl']);
// 어디 있어도 되는 아무 일 없는 명령.
const NOOP_CMDS = new Set(['true', ':', 'echo']);
// 제어문의 홀로 선 낱말 — 조각 하나가 이것뿐이면 아무 일도 하지 않는다(while·if·until 머리는 접두어로 떼고 나머지를 본다).
// do·then·else 는 PLAIN_PREFIX 에도 있어 뒤에 명령이 붙으면(`do pnpm test`) 접두어로 떼이고, 홀로 서면 낱말이 비어 여기서 허용한다. done·fi 는 접두어가 아니라 명령 자리에서 본다.
const CONTROL_WORDS = new Set(['do', 'done', 'then', 'else', 'fi']);

// 감싼 셸에 같이 넣어도 되는 변수 대입인가 — PATH·GIT_*·LD_*·DYLD_* 는 뒤 명령이 무엇을 돌릴지 바꾸므로 뺀다.
function safeAssignment(w) {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(w);
  return !!m && m[1] !== 'PATH' && !/^(GIT_|LD_|DYLD_)/.test(m[1]);
}

// 안쪽 명령 문자열을 다시 판정할 때의 깊이 상한 — run-locked.sh sh -c '… run-locked.sh sh -c …' 처럼 끝없이 겹친 글에 붙잡히지 않게.
const WRAP_JUDGE_MAX_DEPTH = 3;

// 파이프로 앞 출력을 받는 구분자.
const PIPES = new Set(['|', '|&']);

// 이 조각이 앞 무거운 조각(또는 그 뒤에 이은 필터)의 출력을 파이프로 받는 출력 필터인가.
function pipedFilter(s, ctx) {
  return ctx.pipeOpen && PIPES.has(s.prev) && OUTPUT_FILTERS.has(s.cmd);
}

// 조각 하나가 감싼 셸에 같이 들어가도 되는가 — 규칙은 shouldWrapTestCommand 설명.
// ctx: { regs, depth, atStart(아직 set 말고는 명령이 없었나 — set 은 맨 앞에서만), pipeOpen(앞 조각 출력을 필터가 받아도 되나) }
function segmentAllowed(s, ctx) {
  const risk = unquotedRisks(s.text);
  if (risk.hides) return false;
  const filter = pipedFilter(s, ctx);
  // 무거운 조각과 tee 는 리다이렉션(로그 남기기)도 된다.
  if (s.heavy || (filter && s.cmd === 'tee')) return true;
  if (s.inner) return lockedInnerOk(s.inner, ctx.regs, ctx.depth);
  if (risk.redirect) return false;
  if (filter || NOOP_CMDS.has(s.cmd)) return true;
  // 낱말이 없는 조각(`}`·빈 조각)이나 VAR=값·홀로 선 do/then/else 만 있는 조각.
  if (!s.words.length) return s.full.every((w) => safeAssignment(w) || CONTROL_WORDS.has(w));
  if (s.words.length === 1 && CONTROL_WORDS.has(s.cmd)) return true;
  // for 변수 in 낱말… (in 이 없으면 위치 인자를 돈다)
  if (s.cmd === 'for') return s.words.length === 2 || (s.words.length >= 3 && s.words[2] === 'in');
  if (s.cmd === 'cd') return s.words.length === 2;
  return ctx.atStart && s.cmd === 'set';
}

// 조각들이 모두 허용인가.
function segmentsAllowed(segs, regs, depth) {
  const ctx = { regs, depth, atStart: true, pipeOpen: false };
  for (const s of segs) {
    if (!segmentAllowed(s, ctx)) return false;
    // 다음 조각의 필터는 무거운 조각 또는 그 뒤에 이은 필터의 출력만 받을 수 있다.
    ctx.pipeOpen = s.heavy || pipedFilter(s, ctx);
    // set·cd 는 「맨 앞」을 끝내지 않는다(`cd a && set -o pipefail; pnpm test`).
    if (s.words.length && s.cmd !== 'set' && s.cmd !== 'cd') ctx.atStart = false;
  }
  return true;
}

// 잠근 조각의 안쪽 명령이 허용(무겁거나 허용 조각뿐)인가 — `sh -c '<글>'`·`bash -c '<글>'` 이면 그 글을, 아니면 낱말을 이은 글을 같은 규칙으로 본다.
// 낱말을 이으면 따옴표가 사라지지만, 그 때문에 생기는 오판은 감싸지 않는 쪽(안전한 놓침)이다. regs 는 컴파일된 것을 그대로 내려 보낸다.
function lockedInnerOk(inner, regs, depth) {
  if (!inner.length || depth >= WRAP_JUDGE_MAX_DEPTH) return false;
  const text = SHELLS.has(baseName(inner[0])) && inner[1] === '-c' && inner.length >= 3 ? inner[2] : inner.join(' ');
  const segs = analyzeTestCommand(text, regs);
  return !!segs && segmentsAllowed(segs, regs, depth + 1);
}

// 훅이 이 명령을 gw-test-lock 으로 감싸도 되는가.
// 권한 검사(tool.check)는 감싼 명령(`gw-test-lock bash -c '<원래 명령>'`)을 보므로, 테스트 아닌 조각이 섞인 채 감싸면
// `pnpm test && git push` 의 git push 가 따옴표 안에 숨어 설정의 deny 규칙(Bash(git push:*) 등)에 걸리지 않는다.
// 그래서 잠그지 않은 무거운 조각이 있고 모든 조각이 아래 중 하나일 때만 감싼다 — 그 밖의 조각이 하나라도 있으면 감싸지 않는다(잠금 없이 도는 안전한 놓침).
//   (a) 무거운 테스트 조각(출력 리다이렉션도 된다)
//   (b) 이미 잠근 조각 — 잠금이 감싼 안쪽 명령도 이 규칙으로 허용될 때만(`run-locked.sh git push` 는 안 된다)
//   (c) 무거운 조각(또는 그 뒤 필터)의 출력을 | ·|& 로 받는 출력 필터(OUTPUT_FILTERS)
//   (d) 맨 앞 set 조각(`set -o pipefail;`), true·:·echo, VAR=값뿐인 조각(PATH·GIT_*·LD_*·DYLD_* 제외), 빈 조각(`{ … }` 의 괄호)
//   (e) 제어문 — for 변수 in 낱말…, 홀로 선 do·done·then·else·fi, 어디서든 cd <낱말 하나>(`(cd x && pnpm test)` 의 괄호는 뗀다)
// (c)~(e) 의 조각(tee 제외)은 따옴표 밖 출력 리다이렉션(> >> &> >|)이 있으면 안 된다 — >/dev/null·2>&1 같은 fd 복제만 된다(`echo x > ~/.bashrc`).
// 어느 조각이든 실제 명령 치환($( … )·백틱·<( … ))이나 $'…'·$"…" 가 있으면 감싸지 않는다 — `x=$(git push); pnpm test` 처럼 치환 속 명령도 deny 규칙에서 숨기 때문이다.
export function shouldWrapTestCommand(command, extraPatterns = []) {
  const regs = compileTestPatterns(extraPatterns);
  const segs = analyzeTestCommand(command, regs);
  // 대부분의 Bash 호출은 테스트가 아니다 — 잠그지 않은 무거운 조각이 없으면 조각별 안전 검사 전에 끝낸다.
  if (!segs || !segs.some((s) => s.heavy)) return false;
  return segmentsAllowed(segs, regs, 0);
}

// 셸 낱말을 작은따옴표로 감싼다 — 안의 ' 는 '\'' 로 끊어 잇는다. 경로·명령 어디에 $·`·" 가 있어도 글 그대로 간다.
function shellQuote(text) {
  return `'${String(text).replace(/'/g, `'\\''`)}'`;
}

// 명령 앞쪽의 `cd <낱말> &&` 조각들을 떼어 낸다 — { prefix, rest }. 없으면 prefix ''.
// 낱말이 정확히 cd 와 하나뿐이고 && 로 이어진 조각만 뗀다(cd -P x·cd x; 등은 그대로 둔다).
export function splitCdPrefix(command) {
  const s = String(command ?? '');
  let end = 0;
  for (const seg of splitSegments(s)) {
    const words = splitWords(seg.text);
    if (seg.sep !== '&&' || words.length !== 2 || words[0] !== 'cd') break;
    end = seg.end;
  }
  return { prefix: s.slice(0, end), rest: s.slice(end) };
}

// 명령을 테스트 잠금 스크립트로 감싼다 — `'<root>/scripts/gw-test-lock' <shell> -c '<명령>'`. 경로·명령 모두 작은따옴표로 이스케이프한다.
// shell 은 훅이 세션마다 고른다(bash 가 있으면 bash, 없으면 sh) — Pod 의 sh 는 dash 라 `&>`·`set -o pipefail` 이 깨진다.
// 앞쪽 `cd x &&` 는 감싸기 밖에 둔다 — 안에 넣으면 셸이 끝나며 cd 가 사라져 다음 Bash 호출의 작업 폴더가 바뀌지 않는다.
// 단 떼고 남은 명령이 여전히 무거울 때만 뗀다(extraPatterns 는 판정 때와 같은 것을 넘긴다). 아니면 통째로 감싼다.
export function wrapWithTestLock(command, pluginRoot, shell = 'sh', extraPatterns = []) {
  const sh = /^[A-Za-z0-9_./-]+$/.test(String(shell)) ? shell : 'sh';
  const lock = shellQuote(`${pluginRoot}/scripts/gw-test-lock`);
  const wrap = (cmd) => `${lock} ${sh} -c ${shellQuote(cmd)}`;
  const { prefix, rest } = splitCdPrefix(command);
  if (prefix && heavyTestCommand(rest, extraPatterns)) return `${prefix.trimEnd()} ${wrap(rest.trim())}`;
  return wrap(command);
}

// .genia/test-lock.json 글에서 저장소 추가 패턴을 뽑는다 — 문자열 항목만, 그 밖은 [].
// 정규식 검사는 하지 않는다 — 깨진 패턴은 compileTestPatterns 가 한 곳에서 버린다.
export function parseTestLockConfig(text) {
  if (typeof text !== 'string') return [];
  let data;
  try { data = JSON.parse(text); } catch { return []; }
  const list = data && data.heavyTestPatterns;
  if (!Array.isArray(list)) return [];
  return list.filter((p) => typeof p === 'string');
}
