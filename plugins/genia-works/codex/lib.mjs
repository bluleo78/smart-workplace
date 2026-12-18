// genia-works 의 Codex 구동기(gw-codex-loop)·키 보호 hook 이 쓰는 순수 함수(WP-1295) — node --test 로 따로 검증한다.
// Codex 에는 genia 같은 세션 안 확장 API 가 없어, 바깥 구동기가 `codex exec`(처음)·`codex exec resume <대화>`(그 뒤)로 work-loop 를 한 번씩 부른다.
// 11-03 시험: resume 하면 맥락이 이어지고(캐시도 쓰인다), -o 로 마지막 답을, --json 의 thread.started 로 대화 id 를 받는다. 한 번에 하나만
// 부르는 것은 구동기가 차례로 부르므로 저절로 지켜진다 — 대화 화면 + `codex queue` 는 공유 데몬·끝남 알림(hook)이 더 필요해 고르지 않았다.
import { TOKEN_ENV, safePreview, tenantHeader, toolBlockReason } from '../genia/loop.js'

// MCP 토큰 변수(loop.js 한 곳에서 정한다) — codex 프로세스에만 넣고, 셸 도구에는 물려주지 않는다(shell_environment_policy.exclude).
export { TOKEN_ENV }
const SERVER = 'genia-works'

/** TOML 기본 문자열(큰따옴표) — -c 값으로 넘긴다. */
export function tomlString(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

/**
 * codex exec 인자 — 대화 id 가 있으면 resume. MCP(이 칸 신원의 키는 환경 변수로)·키 보호 hook·무승인 실행을 -c 로 넘겨 사용자 설정 파일을 고치지 않는다.
 * 워크스페이스는 숫자일 때만 헤더로 붙인다. 11-03 실측: 셸 도구에는 토큰 변수가 보이지 않고(exclude), MCP 요청엔 Bearer·워크스페이스가 실린다.
 */
export function codexArgs({ thread, outFile, mcpUrl, tenant, guardCommand, prompt, version }) {
  const c = (kv) => ['-c', kv]
  // User-Agent 를 codex 로 — 서버 작업 기록의 도구 이름이 codex-mcp-client 대신 codex 로 남는다(11-03 실측: http_headers 가 덮어쓴다).
  const pairs = [`"User-Agent" = ${tomlString('codex/genia-works-' + (version || '0'))}`]
  // 워크스페이스 헤더는 genia 와 같은 규칙(숫자일 때만) — User-Agent 뒤에 붙인다.
  for (const [k, v] of Object.entries(tenantHeader(tenant))) pairs.push(`${tomlString(k)} = ${tomlString(v)}`)
  const headers = `{ ${pairs.join(', ')} }`
  const args = [
    'exec',
    ...(thread ? ['resume'] : []),
    '--json',
    '-o',
    outFile,
    '--skip-git-repo-check',
    '--dangerously-bypass-approvals-and-sandbox',
    // -c 로 건 hook 은 신뢰 표시가 없어 이 플래그가 있어야 돈다(11-03 실측).
    '--dangerously-bypass-hook-trust',
    ...c(`mcp_servers.${SERVER}.url=${tomlString(mcpUrl)}`),
    ...c(`mcp_servers.${SERVER}.bearer_token_env_var=${tomlString(TOKEN_ENV)}`),
    ...c(`mcp_servers.${SERVER}.http_headers=${headers}`),
    ...c(`shell_environment_policy.exclude=[${tomlString(TOKEN_ENV)}, "GENIA_WORKS_TOKEN"]`),
    ...c(`hooks.PreToolUse=[{ matcher = "*", hooks = [{ type = "command", command = ${tomlString(guardCommand)} }] }]`),
  ]
  if (thread) args.push(thread)
  args.push(prompt)
  return args
}

/**
 * --json 한 줄을 한 번만 해석한다 — 구동기는 줄마다 이것을 부르고 결과를 아래 「…Of(event)」 함수에 넘긴다(줄마다 여러 번 JSON.parse 하지 않게).
 * JSON 이 아닌 줄(경고 등)이면 undefined. 줄 글을 받는 「…From(line)」 함수는 테스트·단독 사용을 위해 둔다.
 */
export function parseEvent(line) {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** 이벤트 하나에서 대화 id(thread.started 의 thread_id). 없으면 undefined. */
export function threadIdOf(event) {
  return event?.type === 'thread.started' && typeof event.thread_id === 'string' ? event.thread_id : undefined
}

/** codex exec --json 출력(여러 줄)에서 대화 id. 없으면 undefined. */
export function threadIdFrom(jsonl) {
  for (const line of String(jsonl).split('\n')) {
    const id = threadIdOf(parseEvent(line))
    if (id) return id
  }
  return undefined
}

/** Codex JSONL 한 줄에서 허용된 진행 필드만 요약한다 — 원시 이벤트·도구 출력·MCP 인자와 결과는 읽지 않는다. */
export function progressSummaryFrom(line) {
  return progressSummaryOf(parseEvent(line))
}

/** progressSummaryFrom 의 본체 — 이미 읽은 이벤트 객체를 받는다. */
export function progressSummaryOf(event) {
  const item = event?.item
  if (!item || typeof item !== 'object') return undefined
  const hasText = (value) => typeof value === 'string' && value.trim().length > 0
  if (event.type === 'item.started' && item.type === 'command_execution' && hasText(item.command)) {
    return '명령 실행: ' + safePreview(item.command)
  }
  if (event.type === 'item.started' && item.type === 'mcp_tool_call' && hasText(item.server) && hasText(item.tool)) {
    return 'MCP 호출: ' + safePreview(item.server) + '/' + safePreview(item.tool)
  }
  if (event.type === 'item.completed' && item.type === 'agent_message' && hasText(item.text)) {
    return '답변: ' + safePreview(item.text)
  }
  if ((event.type === 'item.updated' || event.type === 'item.completed') && item.type === 'todo_list') {
    if (!Array.isArray(item.items) || !item.items.every((todo) => typeof todo?.text === 'string' && typeof todo.completed === 'boolean')) return undefined
    const completed = item.items.filter((todo) => todo.completed).length
    return `할 일: ${completed}/${item.items.length} 완료`
  }
  return undefined
}

/**
 * Codex JSONL 한 줄에서 회차 감독(TurnWatch)에 알릴 도구 호출 이벤트(WP-3005). 한 호출을 한 번만 세려고 항목마다 한 이벤트만 본다:
 *   - command_execution(명령이 있을 때)은 끝난 항목(item.completed)만 → { kind: 'command', text: 명령 원문, output: aggregated_output }
 *     (출력이 문자열이 아니면 TurnWatch 가 '' 로 본다).
 *     출력이 끝나야 나오므로 시작(item.started)이 아니라 끝에서 센다 — TurnWatch 가 명령과 출력 해시가 모두 같을 때만 반복으로 세
 *     출력이 바뀌는 폴링은 끊지 않는다. 명령·출력은 메모리에서 비교만 하고 어디에도 남기지 않는다.
 *   - mcp_tool_call 은 시작한 항목(item.started)만 → { kind: 'tool' }.
 * 그 밖이거나 깨진 줄이면 undefined.
 */
export function turnEventFrom(line) {
  return turnEventOf(parseEvent(line))
}

/** turnEventFrom 의 본체 — 이미 읽은 이벤트 객체를 받는다. */
export function turnEventOf(event) {
  const item = event?.item
  if (!item || typeof item !== 'object') return undefined
  if (event?.type === 'item.completed' && item.type === 'command_execution' && typeof item.command === 'string' && item.command.trim()) {
    return { kind: 'command', text: item.command, output: item.aggregated_output }
  }
  if (event?.type === 'item.started' && item.type === 'mcp_tool_call') return { kind: 'tool' }
  return undefined
}

/**
 * 키 보호 hook 판정 — Codex PreToolUse 입력({ tool_name, tool_input })을 받아 막을 이유 또는 undefined.
 * 판정 규칙은 genia 확장과 같다(키 저장소 경로·헤더 스크립트 실행). Codex 의 셸 도구 이름은 Bash 다(11-03 실측).
 */
export function guardDecision(hookInput) {
  const name = String(hookInput?.tool_name ?? '').toLowerCase()
  // Codex 에는 genia 명령(/gw-as)이 없어 실행기에 맞는 문구로 막는다(WP-1410).
  return toolBlockReason(name, hookInput?.tool_input, { cli: 'codex' })
}
