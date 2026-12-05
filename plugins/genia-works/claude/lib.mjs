// genia-works 의 Claude 구동기가 쓰는 순수 함수(WP-2416) — node --test 로 따로 검증한다.
// Codex 구동기의 progressSummaryFrom 과 같은 규칙, claude -p --output-format stream-json 형식(한 줄에 JSON 하나)을 읽는다.
// 원시 출력·도구 결과·도구 입력(명령 외)은 읽지 않고, 요약은 safePreview 로 비밀값을 가리고 길이를 줄인다.
import { safePreview } from '../genia/loop.js'

/** claude -p 인자 — 무승인(bypassPermissions)·stream-json(--verbose 필요). 프롬프트는 맨 끝. */
export function claudeArgs({ prompt }) {
  return ['-p', '--permission-mode', 'bypassPermissions', '--output-format', 'stream-json', '--verbose', prompt]
}

/** work-loop 를 부르는 프롬프트 — 인자 앞뒤 공백은 뗀다. */
export function claudePrompt(loopArgs) {
  return '/genia-works:work-loop ' + String(loopArgs).trim()
}

const hasText = (value) => typeof value === 'string' && value.trim().length > 0

/** assistant 이벤트의 content 배열(아니면 undefined). */
function contentOf(event) {
  if (event?.type !== 'assistant') return undefined
  const content = event.message?.content
  return Array.isArray(content) ? content : undefined
}

/** content 항목 하나의 요약(없으면 undefined). */
function summaryOfItem(item) {
  if (!item || typeof item !== 'object') return undefined
  if (item.type === 'text' && hasText(item.text)) return '답변: ' + safePreview(item.text)
  if (item.type !== 'tool_use' || !hasText(item.name)) return undefined
  const name = item.name
  const input = item.input
  if (name === 'Bash') return hasText(input?.command) ? '명령 실행: ' + safePreview(input.command) : undefined
  if (name.startsWith('mcp__')) {
    // mcp__<서버>__<도구> — 서버 이름에도 밑줄이 있어 마지막 '__' 로 나눈다.
    const rest = name.slice('mcp__'.length)
    const cut = rest.lastIndexOf('__')
    if (cut > 0 && cut < rest.length - 2) return 'MCP 호출: ' + safePreview(rest.slice(0, cut)) + '/' + safePreview(rest.slice(cut + 2))
  }
  if (name === 'TodoWrite' && Array.isArray(input?.todos) && input.todos.every((t) => typeof t?.status === 'string')) {
    const done = input.todos.filter((t) => t.status === 'completed').length
    return `할 일: ${done}/${input.todos.length} 완료`
  }
  // 그 밖의 도구는 이름만 — 입력은 싣지 않는다.
  return '도구: ' + safePreview(name)
}

/** 줄 하나를 JSON 으로 읽는다 — 깨진 줄이면 undefined. */
function parseLine(line) {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** 읽은 이벤트 하나의 진행 요약(assistant content 의 첫 요약 항목). 없으면 undefined. */
function summaryFromEvent(event) {
  for (const item of contentOf(event) ?? []) {
    const s = summaryOfItem(item)
    if (s) return s
  }
  return undefined
}

/** stream-json 한 줄에서 진행 요약. 없으면 undefined. */
export function progressSummaryFrom(line) {
  return summaryFromEvent(parseLine(line))
}

/** stream-json 을 줄 단위로 받아 진행 요약을 돌려주고, 마지막 답(result, 없으면 마지막 assistant text)을 모은다. */
export class ClaudeStreamReader {
  #result
  #lastText = ''

  /** 한 줄을 읽는다 — 진행 요약 또는 undefined. */
  add(line) {
    // 한 번만 읽어 마지막 답 모으기와 진행 요약에 함께 쓴다 — 긴 회차의 큰 줄을 두 번 파싱하지 않게.
    const event = parseLine(line)
    if (event?.type === 'result' && typeof event.result === 'string') this.#result = event.result
    for (const item of contentOf(event) ?? []) {
      if (item?.type === 'text' && hasText(item.text)) this.#lastText = item.text
    }
    return summaryFromEvent(event)
  }

  /** 마지막 답 — result 가 있으면 그것, 아니면 마지막 assistant text, 없으면 ''. */
  get answer() {
    return this.#result ?? this.#lastText
  }
}
