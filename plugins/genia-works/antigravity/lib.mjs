// genia-works 의 Antigravity(agy) 구동기·키 보호 hook 이 쓰는 순수 함수(WP-2913) — node --test 로 따로 검증한다.
// agy 는 `agy -p <프롬프트> --output-format stream-json` 으로 한 번씩 돌고, 이어 하려면 --conversation <id> 를 준다.
// MCP 서버 설정(mcp_config.json)과 hook(hooks.json)은 파일로만 받으므로 구동기가 그 파일을 써 준다(키가 든 파일이라 0600).
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { safePreview, tenantHeader, toolBlockReason } from '../genia/loop.js'

const SERVER = 'genia-works'

// JSON 객체(배열 아님)인지 — 설정 파일·stream-json 줄을 읽을 때 함께 쓴다.
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
// 설정 파일 글 — 사람이 읽기 좋게 들여 쓰고 끝에 줄바꿈.
const pretty = (o) => JSON.stringify(o, null, 2) + '\n'

/**
 * agy 인자 — 대화 id·모델이 있으면 -p 앞에 붙인다. 승인 없이 돌고(--dangerously-skip-permissions) 출력은 줄마다 JSON(stream-json).
 * 프롬프트는 늘 맨 끝(-p <프롬프트>)에 둔다.
 */
export function agyArgs({ conversation, model, prompt }) {
  const args = ['--output-format', 'stream-json', '--dangerously-skip-permissions']
  if (conversation) args.push('--conversation', conversation)
  if (model) args.push('--model', model)
  args.push('-p', prompt)
  return args
}

// 이미 있는 설정 파일 내용을 객체로 — 없거나 빈 파일이면 빈 객체(새 파일처럼 쓴다), 내용이 있는데 JSON 객체가 아니면 undefined
// (WP-2913 리뷰 — 사람이 손으로 고치다 깨진 파일을 덮어써 그 사람의 항목이 사라지지 않게).
// 깨진 내용이면 그 까닭을 담아 던진다 — 부르는 쪽(구동기)은 로그만 남기고 쓰지 않는다.
function parseExisting(text) {
  if (text == null || text.trim() === '') return {}
  const v = parseJson(text)
  if (!v) throw new Error('지금 파일이 JSON 객체로 읽히지 않아 그대로 둡니다 — 고치면 다음 회차에 씁니다')
  return v
}

/**
 * agy 의 mcp_config.json 내용 — 키는 Authorization 헤더에 직접 든다(agy 에 헤더 스크립트 자리가 없다). 그래서 이 파일은 0600 으로 쓰고
 * 키 보호 hook 이 읽기를 막는다. User-Agent 를 antigravity 로 두어 서버 작업 기록의 도구 이름이 알아볼 수 있게 한다.
 * 워크스페이스 헤더는 tenant 가 숫자일 때만(genia·Codex 와 같은 규칙).
 * existing(지금 파일 내용)이 있으면 mcpServers['genia-works'] 만 바꾸고 나머지(사람이 둔 다른 MCP 서버)는 둔다(WP-2913 리뷰).
 * existing 이 JSON 객체로 읽히지 않으면 던진다 — 쓰지 않는다.
 */
export function mcpConfigJson({ mcpUrl, key, version, tenant, existing }) {
  const config = parseExisting(existing)
  const servers = isObject(config.mcpServers) ? config.mcpServers : {}
  servers[SERVER] = {
    serverUrl: mcpUrl,
    headers: {
      Authorization: 'Bearer ' + key,
      'User-Agent': 'antigravity/genia-works-' + (version || '0'),
      ...tenantHeader(tenant),
    },
  }
  config.mcpServers = servers
  return pretty(config)
}

/**
 * 구동기가 끝날 때 mcp_config.json 에서 이 칸 키가 든 genia-works 항목만 뺀 내용(WP-2913 리뷰) — 칸이 멈춘 뒤 키가 디스크에 남지 않게.
 * 뺄 것이 없으면 undefined(파일을 건드리지 않는다).
 */
export function mcpConfigWithoutServer(existing) {
  const config = parseJson(existing ?? '')
  if (!config || !isObject(config.mcpServers) || !(SERVER in config.mcpServers)) return undefined
  delete config.mcpServers[SERVER]
  return pretty(config)
}

/**
 * agy 의 hooks.json 내용 — 모든 도구 호출 전에 키 보호 guard 를 부른다.
 * existing 이 있으면 우리 묶음('gw-guard')만 바꾸고 다른 묶음(사람·다른 도구가 둔 hook)은 둔다 — agy hooks.json 은 묶음 이름이 열쇠다.
 * existing 이 JSON 객체로 읽히지 않으면 던진다 — 쓰지 않는다(그러면 구동기는 키 파일도 쓰지 않는다).
 */
export function hooksJson(guardCommand, existing) {
  const hooks = parseExisting(existing)
  hooks['gw-guard'] = { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: guardCommand, timeout: 10 }] }] }
  return pretty(hooks)
}

// JSON 글을 객체로 — JSON 이 아니거나(경고 줄 등) 객체가 아니면 undefined.
function parseJson(text) {
  try {
    const v = JSON.parse(text)
    return isObject(v) ? v : undefined
  } catch {
    return undefined
  }
}

/**
 * stream-json 한 줄을 한 번만 해석한다 — 구동기는 줄마다 이것을 부르고 결과를 아래 세 추출 함수에 넘긴다(줄마다 세 번 JSON.parse 하지 않게).
 * 추출 함수는 줄 글을 받아도 된다(테스트·단독 사용).
 */
export function parseEvent(line) {
  return parseJson(line)
}
const eventOf = (lineOrEvent) => (typeof lineOrEvent === 'string' ? parseJson(lineOrEvent) : lineOrEvent)

/** stream-json 한 줄에서 대화 id — init 이벤트의 conversation_id 또는 result 이벤트의 result.conversation_id. 없으면 undefined. */
export function conversationIdFrom(line) {
  const e = eventOf(line)
  if (e?.event === 'init' && typeof e.conversation_id === 'string') return e.conversation_id
  if (e?.event === 'result' && typeof e.result?.conversation_id === 'string') return e.result.conversation_id
  return undefined
}

/** stream-json 한 줄에서 마지막 답 — result 이벤트의 result.response(문자열일 때). */
export function responseFrom(line) {
  const e = eventOf(line)
  if (e?.event === 'result' && typeof e.result?.response === 'string') return e.result.response
  return undefined
}

/**
 * stream-json 한 줄에서 허용된 진행 필드만 요약한다 — 도구 이름과 답변 글만 보고, 도구 인자(parameters·tool_info)는 읽지 않는다
 * (명령·경로에 비밀이 있을 수 있어서). 미리보기는 safePreview 로 민감값을 가린다.
 */
export function progressSummaryFrom(line) {
  const step = eventOf(line)?.step_update
  if (!isObject(step)) return undefined
  if (step.step_type === 'tool' && typeof step.tool_name === 'string') return '도구: ' + safePreview(step.tool_name)
  if (step.step_type === 'agent_response') {
    const text = [step.text, step.content].find((v) => typeof v === 'string')
    if (text !== undefined) return '답변: ' + safePreview(text)
  }
  return undefined
}

/**
 * 회차 감독(TurnWatch)에 알릴 도구 호출 이벤트(WP-3005) — 도구 호출 단계(step_update 의 step_type 이 tool)면 { kind: 'tool' }, 아니면 undefined.
 * 도구 인자는 믿고 읽을 수 없어 같은 명령 반복은 세지 않는다 — 종류만 알린다. 이미 읽은 이벤트 객체(parseEvent)를 받는다.
 */
export function turnEventOf(event) {
  return event?.step_update?.step_type === 'tool' ? { kind: 'tool' } : undefined
}

/**
 * 키 보호 hook 판정 — agy PreToolUse 입력({ toolCall: { name, args } })을 받아 막을 이유 또는 undefined.
 * 판정 규칙은 genia·Codex 와 같고, antigravity 일 때만 agy 설정·구독 토큰 파일을 더 막는다(loop.js 의 toolBlockReason).
 */
export function guardDecision(hookInput) {
  const call = hookInput?.toolCall
  return toolBlockReason(String(call?.name ?? '').toLowerCase(), argsObject(call?.args), { cli: 'antigravity' })
}

// 도구 인자를 객체로(WP-2913 리뷰) — args 가 JSON 글로 오면 풀어 본다. 풀리지 않는 글이면 그 글 전체를 명령 자리(CommandLine)에 두어
// 키 저장소·비밀 경로·헤더 스크립트 검사를 그대로 받게 한다(글이라고 검사를 건너뛰면 막을 호출이 지나간다).
function argsObject(args) {
  if (typeof args !== 'string') return args
  return parseJson(args) ?? { CommandLine: args }
}

/**
 * 같은 HOME 에서 도는 구동기 표시(WP-2913 리뷰) — 한 AI 의 여러 프로젝트 칸이 같은 ~/.gemini/config/mcp_config.json 을 쓰므로,
 * 한 칸이 끝날 때 다른 칸이 아직 돌면 키 항목을 빼지 않는다. dir 아래에 pid 이름의 빈 파일을 둔다.
 * 내 표시를 남기기 전에 센 「살아 있는 다른 구동기가 있는지」를 돌려준다 — 없으면 구동기는 앞 구동기가 강제 종료(SIGKILL 등)로
 * 남긴 키 항목을 시작할 때 지운다(WP-2913 리뷰 2차).
 */
export function registerDriver(dir, pid = process.pid) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const others = liveOthers(dir, pid)
  writeFileSync(join(dir, String(pid)), '')
  return others
}


/**
 * 내 표시를 지우고 살아 있는 다른 구동기가 남았는지 돌려준다. 죽은 프로세스의 표시는 함께 지운다.
 * pid 가 다른 프로세스에 다시 쓰였으면 살아 있다고 보아 키를 남긴다 — 다음에 끝나는 칸이나 다음 회차가 정리한다(키를 빼서 다른 칸이 MCP 없이 도는 것보다 낫다).
 */
export function unregisterDriver(dir, pid = process.pid) {
  // 내 표시를 먼저 지운 뒤 센다 — 칸들이 한꺼번에 끝나도 늦게 센 칸은 앞 칸의 표시가 이미 지워져 있어, 마지막 칸이 늘 키를 뺀다.
  rmSync(join(dir, String(pid)), { force: true })
  return liveOthers(dir, pid)
}

// dir 의 표시 가운데 살아 있는 다른 프로세스(self 는 빼고)가 있는지 — 죽은 프로세스의 표시는 지운다. 폴더를 읽지 못하면 false.
function liveOthers(dir, self) {
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return false
  }
  let alive = false
  for (const name of names) {
    if (!/^[0-9]+$/.test(name) || Number(name) === self) continue
    if (isAlive(Number(name))) alive = true
    else rmSync(join(dir, name), { force: true })
  }
  return alive
}

// 프로세스가 살아 있는지 — 신호 0 은 보내지 않고 확인만 한다. 권한 없음(EPERM)은 다른 사용자의 살아 있는 프로세스다.
function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e?.code === 'EPERM'
  }
}

/**
 * 비밀이 든 파일을 쓴다 — 폴더를 만들고, 같은 폴더의 임시 파일(0600)에 쓴 뒤 rename 으로 바꿔 끼운다(읽는 쪽이 반쯤 쓴 파일을 보지 않게).
 * rename 은 새 inode 로 바꿔 끼우므로 기존 파일의 느슨한 권한은 남지 않는다. 새로 만드는 폴더는 0700, 쓰기·rename 이 실패하면 임시 파일을 지우고 다시 던진다.
 */
export function writePrivateFile(path, text) {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = join(dir, `.${process.pid}.${Date.now()}.tmp`)
  try {
    writeFileSync(tmp, text, { mode: 0o600 })
    renameSync(tmp, path)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

/**
 * 한 회차가 끝난 뒤 이어 갈 대화 — 회차가 실패(종료 코드 0 아님·신호 종료)했으면 대화 id 가 보였어도 undefined(다음엔 새 대화로 —
 * 문맥이 넘치거나 지워진 대화를 계속 붙잡지 않게 — WP-2913 리뷰 2차. opencode nextSession 은 출력 없이 끝난 실패면 세션을 두지만, agy 는 실패한 회차를 모두 새 대화로), 성공이면 새 대화 id, 없으면 지금 대화.
 */
export function nextConversation({ id, code, current }) {
  if (code !== 0) return undefined
  return id ?? current
}
