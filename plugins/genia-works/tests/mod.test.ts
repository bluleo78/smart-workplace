// genia-works mod 테스트 — claude plugin test 로 돈다. process.run·command.run(mcp)·ui 를 가로채 동작만 본다.
import { expect, mock, test } from 'claude-code/testing'

// 플러그인 명령 이름 — 판정 8 A안(명령 파일 commands/*.md, 플러그인 접두사 포함·슬래시 없음)
const AS_COMMAND = 'genia-works:as'
const LOGOUT_COMMAND = 'genia-works:logout'

// 스크립트 호출 기록과 가짜 응답
function stubScripts(on: any, answers: Record<string, { exitCode: number; stdout?: string; stderr?: string }>) {
  const calls: string[][] = []
  on('process.run', (_$: any, e: any) => {
    const argv: string[] = e.argv
    calls.push(argv)
    const key = argv.slice(0, 2).map((a, i) => (i === 0 ? a.split('/').pop() : a)).join(' ')
    const a = answers[key] ?? { exitCode: 0, stdout: '' }
    return { value: { exitCode: a.exitCode, stdout: a.stdout ?? '', stderr: a.stderr ?? '' } }
  })
  return calls
}

test('as <이름>: 선택 저장 후 다시 연결을 요청하고 결과를 알린다', async ($, on) => {
  const calls = stubScripts(on, { 'gw-session select': { exitCode: 0 }, 'gw-session show': { exitCode: 0, stdout: 'ai-dev\n' } })
  const clock = mock.clock(on)
  const reconnects: string[] = []
  on('command.run', { command: 'mcp' }, (_$: any, e: any) => { reconnects.push(e.args); return {} })
  const r = await $.command.run({ command: AS_COMMAND, args: 'ai-dev' })
  expect(r.text).toContain('ai-dev')
  expect(calls.some((c) => c[1] === 'select' && c[2] === 'ai-dev')).toBe(true)
  await clock.advance(400)
  expect(reconnects).toEqual(['reconnect plugin:genia-works:genia-works'])
})

test('as <키 없는 이름>: 저장하지 않고 다시 연결하지 않는다', async ($, on) => {
  stubScripts(on, { 'gw-session select': { exitCode: 4, stderr: 'nobody 키가 없습니다' } })
  const clock = mock.clock(on)
  const reconnects: string[] = []
  on('command.run', { command: 'mcp' }, (_$: any, e: any) => { reconnects.push(e.args); return {} })
  const r = await $.command.run({ command: AS_COMMAND, args: 'nobody' })
  expect(r.text).toContain('키가 없습니다')
  await clock.advance(400)
  expect(reconnects).toEqual([])
})

test('logout: 내 토큰(select me)으로 돌리고 다시 연결 — clear 는 쓰지 않는다', async ($, on) => {
  const calls = stubScripts(on, { 'gw-session select': { exitCode: 0 } })
  on('command.run', { command: 'mcp' }, () => ({}))
  const r = await $.command.run({ command: LOGOUT_COMMAND, args: '' })
  expect(r.text).toContain('내 토큰')
  expect(calls.some((c) => c[1] === 'select' && c[2] === 'me')).toBe(true)
  expect(calls.some((c) => c[1] === 'clear')).toBe(false)
})

test('session.end: 종료면 선택을 지우고 /clear 면 두지 않는다', async ($, on) => {
  const calls = stubScripts(on, {})
  on('session.end', (_$: any, e: any) => ({ sessionId: e.sessionId }))
  await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } })
  expect(calls.filter((c) => c[1] === 'clear').length).toBe(0)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's', resume: { id: 's' } })
  expect(calls.filter((c) => c[1] === 'clear').length).toBe(1)
})

test('키 저장소를 읽는 도구 호출은 거부', async ($, on) => {
  on('tool.call', () => ({ result: 'ran' }))
  const denied = await $.tool.call({ tool: 'Bash', command: 'cat ~/.genia-works/keys/ai-dev' })
  expect(denied.deny).toBeTruthy()
  const ok = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(ok.result).toBe('ran')
})

// WP-1398 — 아래 판정이 엔진 자리에 선다: 위험한 명령은 셸 안전 확인 ask(reason 만), git push 는 사용자 ask 규칙(rule),
// 보호 경로 Write 는 Write 도구의 ask, 나머지는 allow.
const RISKY = `w(){ printf '%s\\n' "$1" "\${3:-{\\}}"; }; rm -f "$(cat utok)x"`
const SAFETY_REASON = 'This command could not be checked for dangerous rm operations'
const UNATTENDED_ENV = { GENIA_WORKS_AS: 'ai-dev', GENIA_WORKS_UNATTENDED: '1' }
function stubPermission(on: any) {
  on('tool.check', (_$: any, e: any) => {
    if (e.input?.command === RISKY) return { decision: 'ask', reason: SAFETY_REASON }
    if (e.input?.command === 'git push') return { decision: 'ask', reason: 'needs approval', rule: 'Bash(git push:*)' }
    if (e.tool === 'Write') return { decision: 'ask', reason: 'protected path' }
    return { decision: 'allow' }
  })
  on('tool.call', () => ({ result: 'ran' }))
}

test('WP-1398: 무인 AI 세션의 셸 안전 확인은 창 대신 「나누거나 스크립트로」 사유로 거절된다(하위 에이전트 포함)', async ($, on) => {
  mock.env(on, UNATTENDED_ENV)
  stubPermission(on)
  for (const agentId of [undefined, 'a1']) {
    const r: any = await $.tool.call({ tool: 'Bash', command: RISKY, ...(agentId ? { agentId } : {}) } as any)
    expect(r.result).not.toBe('ran') // 명령은 돌지 않았다 — 모델은 거절 사유를 받는다
    expect(JSON.stringify(r)).toContain('셸 안전 확인을 거절')
    expect(JSON.stringify(r)).toContain('스크립트 파일')
  }
  // 평범한 명령은 그대로 돈다
  expect(((await $.tool.call({ tool: 'Bash', command: 'ls' })) as any).result).toBe('ran')
})

test('WP-1398: 무인 AI 세션의 그 밖의 ask(사용자 규칙·Bash 가 아닌 도구)는 「사람 확인 필요 — 보고」 사유로 거절된다', async ($, on) => {
  mock.env(on, UNATTENDED_ENV)
  stubPermission(on)
  for (const call of [{ tool: 'Bash', command: 'git push' }, { tool: 'Write', file_path: '/repo/.git/config', content: 'x' }]) {
    const r: any = await $.tool.call(call as any)
    expect(r.result).not.toBe('ran')
    expect(JSON.stringify(r)).toContain('사람의 확인이 필요해')
    expect(JSON.stringify(r)).not.toContain('스크립트 파일')
  }
})

test('WP-1398: 사람 세션(GENIA_WORKS_AS 없음)은 판정하지 않는다 — ask 가 그대로 남는다', async ($, on) => {
  mock.env(on, { GENIA_WORKS_UNATTENDED: '1' })
  stubPermission(on)
  const r: any = await $.tool.call({ tool: 'Bash', command: RISKY } as any)
  expect(JSON.stringify(r)).not.toContain('WP-1398')
})

test('WP-1398: 무인 표시 없이 띄운 AI 세션은 판정하지 않는다 — 전처럼 창이 뜬다', async ($, on) => {
  mock.env(on, { GENIA_WORKS_AS: 'ai-dev' })
  stubPermission(on)
  const r: any = await $.tool.call({ tool: 'Bash', command: RISKY } as any)
  expect(JSON.stringify(r)).not.toContain('WP-1398')
})

test('세션 시작: 고른 이름의 키가 없으면 상태 줄이 직접 알린다', async ($, on) => {
  stubScripts(on, { 'gw-session show': { exitCode: 0, stdout: 'ghost\n' }, 'gw-keys has': { exitCode: 1 } })
  const clock = mock.clock(on)
  mock.env(on, {})
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  const statuses: string[] = []
  on('ui.status', (_$: any, e: any) => { statuses.push(JSON.stringify(e)); return { value: undefined } })
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
  await clock.advance(10) // 상태 줄 갱신은 시작을 막지 않게 타이머로 미뤄진다
  expect(statuses.join('|')).toContain('ghost 키가 없습니다 — /genia-works:login')
})

test('키 저장소 가드: Read·Grep·Bash 경로 변형은 거부', async ($, on) => {
  on('tool.call', () => ({ result: 'ran' }))
  expect((await $.tool.call({ tool: 'Read', file_path: '/Users/x/.genia-works/keys/a' } as any)).deny).toBeTruthy()
  expect((await $.tool.call({ tool: 'Grep', path: '~/.genia-works', pattern: 'ak_' } as any)).deny).toBeTruthy()
  expect((await $.tool.call({ tool: 'Bash', command: 'cat $HOME/.genia-works/keys/a' } as any)).deny).toBeTruthy()
})

test('키 저장소 가드: 내용에 경로가 언급된 Edit 은 허용', async ($, on) => {
  on('tool.call', () => ({ result: 'ran' }))
  const r = await $.tool.call({ tool: 'Edit', file_path: '/repo/README.md', old_string: 'a', new_string: '~/.genia-works/keys 는 보호' } as any)
  expect(r.result).toBe('ran')
})

test('as 인자 없음: 현재 신원과 등록된 이름을 알린다', async ($, on) => {
  stubScripts(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\nai-rev\t10-12\n' }, 'gw-session show': { exitCode: 0, stdout: 'ai-dev\n' } })
  mock.env(on, {})
  const r = await $.command.run({ command: AS_COMMAND, args: '' })
  expect(r.text).toContain('현재: ai-dev')
  expect(r.text).toContain('ai-dev, ai-rev')
})

test('as 인자 없음: 선택이 없으면 GENIA_WORKS_AS 를, me 면 내 토큰 문구를 보인다(상태 줄과 같은 규칙)', async ($, on) => {
  stubScripts(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  mock.env(on, { GENIA_WORKS_AS: 'ai-dev' })
  expect((await $.command.run({ command: AS_COMMAND, args: '' })).text).toContain('현재: ai-dev')
})

test('as 인자 없음: me 선택은 날 것 me 가 아니라 내 토큰 문구, 토큰이 없으면 설정 안내', async ($, on) => {
  stubScripts(on, { 'gw-keys list': { exitCode: 0, stdout: '' }, 'gw-session show': { exitCode: 0, stdout: 'me\n' } })
  mock.env(on, { GENIA_WORKS_AS: 'ai-dev' })
  const r = await $.command.run({ command: AS_COMMAND, args: '' })
  expect(r.text).toContain('현재: 내 토큰 없음 — /plugin configure genia-works@genia-works')
  expect(r.text).not.toContain('현재: me')
})

test('as me: 내 토큰으로 전환', async ($, on) => {
  const calls = stubScripts(on, {})
  const clock = mock.clock(on)
  on('command.run', { command: 'mcp' }, () => ({}))
  const r = await $.command.run({ command: AS_COMMAND, args: 'me' })
  expect(r.text).toContain('내 토큰')
  expect(calls.some((c) => c[1] === 'select' && c[2] === 'me')).toBe(true)
  await clock.advance(400)
})

test('logout: 시간이 지나면 다시 연결하고 상태 줄을 지운다', async ($, on) => {
  stubScripts(on, { 'gw-session show': { exitCode: 0, stdout: '' } })
  mock.env(on, {})
  const clock = mock.clock(on)
  const reconnects: string[] = []
  const statuses: (string | undefined)[] = []
  on('command.run', { command: 'mcp' }, (_$: any, e: any) => { reconnects.push(e.args); return {} })
  on('ui.status', (_$: any, e: any) => { statuses.push(e.text); return { value: undefined } })
  await $.command.run({ command: LOGOUT_COMMAND, args: '' })
  expect(reconnects).toEqual([])
  await clock.advance(400)
  expect(reconnects).toEqual(['reconnect plugin:genia-works:genia-works'])
  // 내 토큰으로 돌아오면 상태 줄을 지운다(WP-403) — 마지막 갱신이 빈 값이다
  expect(statuses.length).toBeGreaterThan(0)
  expect(statuses.at(-1)).toBeUndefined()
})

test('session.end: logout 사유도 선택을 지운다', async ($, on) => {
  const calls = stubScripts(on, {})
  on('session.end', (_$: any, e: any) => ({ sessionId: e.sessionId }))
  await $.session.end({ reason: 'logout', sessionId: 's', resume: { id: 's' } })
  expect(calls.filter((c) => c[1] === 'clear').length).toBe(1)
})

// ---- 로그인 패널 ----
const LOGIN_COMMAND = 'genia-works:login'
const PANE_ID = 'genia-works-login'
const SERVER_URL = 'http://127.0.0.1:1/mcp'
const FAKE_KEY = 'ak_FAKE_ABC'
const PANE_PROPS = { title: 'genia-works 로그인', isFocused: true, bodyColumns: 80, placement: 'inline', scroll: { offset: 0, bodyRows: 10 }, view: {} } as const

// 패널 테스트용 가짜 세계 — 스크립트(stdin 기록)·http.fetch·ui 바닥 이벤트. 서버는 절대 부르지 않는다.
function loginWorld(on: any, answers: Record<string, { exitCode: number; stdout?: string; stderr?: string }>, fetchStatus: number | 'error' | 'hang' | 'slow' = 200, env: Record<string, string> = {}) {
  const runs: { argv: string[]; stdin?: string }[] = []
  const fetches: { url: string; init: any }[] = []
  const shown: string[] = [] // 화면 밖으로 나간 문구(로그·토스트·상태 줄)
  on('process.run', (_$: any, e: any) => {
    const argv: string[] = e.argv
    runs.push({ argv, stdin: e.init?.stdin })
    const key = argv.slice(0, 2).map((a, i) => (i === 0 ? a.split('/').pop() : a)).join(' ')
    const a = answers[key] ?? { exitCode: 0, stdout: '' }
    return { value: { exitCode: a.exitCode, stdout: a.stdout ?? '', stderr: a.stderr ?? '' } }
  })
  on('http.fetch', (_$: any, e: any) => {
    fetches.push({ url: e.url, init: e.init })
    if (fetchStatus === 'slow') return new Promise((res) => setTimeout(() => res({ value: { status: 200, ok: true, headers: {}, text: '' } }), 30)) // 곧 성공하지만 늦게 도착
    if (fetchStatus === 'hang') return new Promise(() => {}) // 끝내 응답하지 않음
    if (fetchStatus === 'error') throw new Error('connect ECONNREFUSED')
    return { value: { status: fetchStatus, ok: (fetchStatus as number) >= 200 && (fetchStatus as number) < 300, headers: {}, text: '' } }
  })
  const opens: unknown[] = [] // 패널 열기 요청(ui.open) 기록
  on('ui.open', (_$: any, e: any) => { opens.push(e); return { value: undefined } })
  on('ui.close', () => ({ value: undefined }))
  on('ui.log', (_$: any, e: any) => { shown.push(JSON.stringify(e)); return { value: undefined } })
  on('ui.toast', (_$: any, e: any) => { shown.push(JSON.stringify(e)); return { value: undefined } })
  on('ui.status', (_$: any, e: any) => { shown.push(JSON.stringify(e)); return { value: undefined } })
  mock.env(on, env)
  const clock = mock.clock(on)
  return { clock, runs, fetches, shown, opens, scripts: () => runs.map((r) => r.argv.slice(1).join(' ')) }
}

const mountPane = ($: any) => $.ui.mount({ plugin: 'genia-works', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: PANE_PROPS })

// 추가 화면 입력칸의 지금 key — 제출·열기마다 세대 번호가 붙어(gw-key-<n>·gw-name-<n>) 바뀌므로 그때그때 찾는다.
const FIELD_RE = { key: /^gw-key-\d+$/, name: /^gw-name-\d+$/ }
const fieldKey = async (ui: any, kind: 'key' | 'name') =>
  ((await ui.findAll({})).map((el: any) => el.key).find((k: unknown) => typeof k === 'string' && FIELD_RE[kind].test(k)) as string | undefined) ?? `gw-${kind}-(없음)`
const field = async (ui: any, kind: 'key' | 'name') => ui.find({ key: await fieldKey(ui, kind) })
const typeIn = async (ui: any, kind: 'key' | 'name', text: string, mode: 'change' | 'submit') => ui.input({ key: await fieldKey(ui, kind), text, kind: mode })

test('login: 등록된 AI 가 없으면 새 AI 추가 화면을 연다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: '' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  expect(await field(ui, 'key')).toBeTruthy()
  expect(await field(ui, 'name')).toBeTruthy()
  await ui.unmount()
})

test('login: 새 AI 를 가림 입력·키 확인 후 저장하고 키가 어디에도 새지 않는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: '' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await typeIn(ui, 'key', FAKE_KEY, 'change')
  expect((await field(ui, 'key'))?.text).toBe('●'.repeat(FAKE_KEY.length))
  await typeIn(ui, 'name', 'ai-dev', 'change')
  await typeIn(ui, 'name', 'ai-dev', 'submit')
  // 키 확인: opts.server_url 로 POST, Bearer 키
  expect(w.fetches.length).toBe(1)
  expect(w.fetches[0].url).toBe(SERVER_URL)
  expect(w.fetches[0].init.method).toBe('POST')
  expect(w.fetches[0].init.headers.Authorization).toBe('Bearer ' + FAKE_KEY)
  // 저장: gw-keys add ai-dev 가 stdin 으로만 키를 받는다
  const add = w.runs.find((r) => r.argv[0].endsWith('/gw-keys') && r.argv[1] === 'add')
  expect(add?.argv.slice(1)).toEqual(['add', 'ai-dev'])
  expect(add?.stdin).toBe(FAKE_KEY + '\n')
  expect(await ui.find({ key: 'gw-switch-now' })).toBeTruthy()
  // 키는 stdin 외 어디에도 없다 — argv·로그·토스트·상태 줄·화면 텍스트
  expect(w.runs.filter((r) => r !== add).map((r) => JSON.stringify(r)).join('|')).not.toContain(FAKE_KEY)
  expect(JSON.stringify(add?.argv)).not.toContain(FAKE_KEY)
  expect(w.shown.join('|')).not.toContain(FAKE_KEY)
  expect(JSON.stringify(await ui.findAll({}))).not.toContain(FAKE_KEY)
  await ui.unmount()
  // 다시 열면 키 입력칸이 비어 있다(keyBuf 비움)
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const again = await mountPane($)
  expect((await field(again, 'key'))?.text ?? '').toBe('')
  await again.unmount()
})

test('login: 키 확인이 401 이면 저장하지 않고 안내한다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: '' }, 'gw-session show': { exitCode: 0, stdout: '' } }, 401)
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await fill(ui, FAKE_KEY, 'ai-dev')
  await typeIn(ui, 'name', 'ai-dev', 'submit')
  expect(w.runs.some((r) => r.argv[1] === 'add')).toBe(false)
  expect(JSON.stringify(await ui.findAll({}))).toContain('키가 맞지 않습니다')
  await ui.unmount()
})

test('login: 등록된 AI 를 고르면 세션 선택을 저장한다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  on('command.run', { command: 'mcp' }, () => ({}))
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  expect(await ui.find({ key: 'gw-pick-ai-dev' })).toBeTruthy()
  await ui.press({ key: 'gw-pick-ai-dev' })
  expect(w.runs.some((r) => r.argv[1] === 'select' && r.argv[2] === 'ai-dev')).toBe(true)
  await ui.unmount()
})

test('login: 관리 › 삭제 — 지금 쓰는 이름이면 세션 선택을 먼저 지우고 키를 지운다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: 'ai-dev\n' } })
  on('command.run', { command: 'mcp' }, () => ({}))
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-manage' })
  await ui.press({ key: 'gw-remove-ai-dev' })
  expect(await ui.find({ key: 'gw-remove-confirm-ai-dev' })).toBeTruthy()
  await ui.press({ key: 'gw-remove-confirm-ai-dev' })
  const order = w.runs.map((r) => r.argv[1]).filter((a) => a === 'select' || a === 'remove')
  expect(order).toEqual(['select', 'remove'])
  expect(w.runs.find((r) => r.argv[1] === 'select')?.argv[2]).toBe('me')
  expect(w.runs.find((r) => r.argv[1] === 'remove')?.argv[2]).toBe('ai-dev')
  await ui.unmount()
})

// 키·이름 칸 채우기(바꿈 입력) — 제출은 하지 않는다.
async function fill(ui: any, key: string, name: string) {
  await typeIn(ui, 'key', key, 'change')
  await typeIn(ui, 'name', name, 'change')
}

// 키 입력 후 저장까지 한 번에 — 반환은 패널
async function fillAndSave($: any, key: string, name: string) {
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await fill(ui, key, name)
  await typeIn(ui, 'name', name, 'submit')
  return ui
}
const EMPTY = { 'gw-keys list': { exitCode: 0, stdout: '' }, 'gw-session show': { exitCode: 0, stdout: '' } }

test('login: 닫으면 입력해 둔 키를 비운다(다시 열 때 명령 없이도 빈 칸)', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, EMPTY)
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await typeIn(ui, 'key', FAKE_KEY, 'change')
  expect((await field(ui, 'key'))?.text).toBe('●'.repeat(FAKE_KEY.length))
  await ui.press({ key: 'gw-cancel' }) // 패널 닫기 — keyBuf 를 비운다(사람이 Esc 로 닫는 경로는 엔진이 처리기를 불러 테스트로 못 낸다)
  await ui.unmount()
  const again = await mountPane($)
  expect((await field(again, 'key'))?.text ?? '').toBe('')
  await again.unmount()
})

test('login: 네트워크 오류는 저장하지 않고 고정 문구로 알리며 키를 비운다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, EMPTY, 'error')
  const ui = await fillAndSave($, FAKE_KEY, 'ai-dev')
  expect(w.runs.some((r) => r.argv[1] === 'add')).toBe(false)
  const all = JSON.stringify(await ui.findAll({}))
  expect(all).toContain('서버에 접속하지 못했습니다')
  expect(all).not.toContain('ECONNREFUSED')
  expect((await field(ui, 'key'))?.text ?? '').toBe('')
  await ui.unmount()
})

test('login: 401 이 아닌 HTTP 오류도 저장하지 않고 키를 비운다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, EMPTY, 500)
  const ui = await fillAndSave($, FAKE_KEY, 'ai-dev')
  expect(w.runs.some((r) => r.argv[1] === 'add')).toBe(false)
  expect(JSON.stringify(await ui.findAll({}))).toContain('HTTP 500')
  expect((await field(ui, 'key'))?.text ?? '').toBe('')
  await ui.unmount()
})

test('login: swp_ 키는 설정 안내만 하고 서버를 부르지 않는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, EMPTY)
  const ui = await fillAndSave($, 'swp_FAKE_X', 'ai-dev')
  expect(w.fetches.length).toBe(0)
  expect(JSON.stringify(await ui.findAll({}))).toContain('swp_')
  await ui.unmount()
})

test('login: 형식이 틀린 키는 서버를 부르지 않는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, EMPTY)
  const ui = await fillAndSave($, 'ak_bad key"', 'ai-dev')
  expect(w.fetches.length).toBe(0)
  expect(w.runs.some((r) => r.argv[1] === 'add')).toBe(false)
  await ui.unmount()
})

test('login: 이미 있는 이름은 한 번 더 눌러야 덮어쓴다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-add' })
  await fill(ui, FAKE_KEY, 'ai-dev')
  await typeIn(ui, 'name', 'ai-dev', 'submit')
  expect(w.fetches.length).toBe(0)
  expect(JSON.stringify(await ui.findAll({}))).toContain('바꿀까요')
  await typeIn(ui, 'name', 'ai-dev', 'submit')
  expect(w.fetches.length).toBe(1)
  expect(w.runs.find((r) => r.argv[1] === 'add')?.stdin).toBe(FAKE_KEY + '\n')
  await ui.unmount()
})

test('login: 저장 뒤 바꾸기는 그 이름으로 세션을 고른다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, EMPTY)
  on('command.run', { command: 'mcp' }, () => ({}))
  const ui = await fillAndSave($, FAKE_KEY, 'ai-dev')
  await ui.press({ key: 'gw-switch-now' })
  expect(w.runs.some((r) => r.argv[1] === 'select' && r.argv[2] === 'ai-dev')).toBe(true)
  await ui.unmount()
})

test('login: 현재 쓰지 않는 이름을 지울 때는 세션 선택을 지우지 않는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\nai-rev\t10-12\n' }, 'gw-session show': { exitCode: 0, stdout: 'ai-dev\n' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-manage' })
  await ui.press({ key: 'gw-remove-ai-rev' })
  await ui.press({ key: 'gw-remove-confirm-ai-rev' })
  expect(w.runs.some((r) => r.argv[1] === 'clear')).toBe(false)
  expect(w.runs.find((r) => r.argv[1] === 'remove')?.argv[2]).toBe('ai-rev')
  await ui.unmount()
})

test('login: 지우기 스크립트가 실패하면 실패를 알린다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-rev\t10-12\n' }, 'gw-session show': { exitCode: 0, stdout: '' }, 'gw-keys remove': { exitCode: 1, stderr: 'boom' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-manage' })
  await ui.press({ key: 'gw-remove-ai-rev' })
  await ui.press({ key: 'gw-remove-confirm-ai-rev' })
  expect(JSON.stringify(await ui.findAll({}))).toContain('지우지 못했습니다')
  await ui.unmount()
})

test('login: 서버가 응답하지 않으면 10초 뒤 안내하고 저장하지 않는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, EMPTY, 'hang')
  const clock = w.clock
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await fill(ui, FAKE_KEY, 'ai-dev')
  const sent = typeIn(ui, 'name', 'ai-dev', 'submit')
  await clock.advance(10_500)
  await sent
  expect(JSON.stringify(await ui.findAll({}))).toContain('서버 응답이 없습니다')
  expect(w.runs.some((r) => r.argv[1] === 'add')).toBe(false)
  await ui.unmount()
})

test('login: 서버 확인 중에 취소하면 늦게 와도 저장하지 않는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, EMPTY, 'slow')
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await fill(ui, FAKE_KEY, 'ai-dev')
  const sent = typeIn(ui, 'name', 'ai-dev', 'submit')
  for (let i = 0; i < 50 && w.fetches.length === 0; i++) await new Promise((r) => setTimeout(r, 2)) // 확인 요청이 나간 뒤에 취소
  expect(w.fetches.length).toBe(1)
  await ui.press({ key: 'gw-cancel' })
  await sent
  await new Promise((r) => setTimeout(r, 60))
  expect(w.runs.some((r) => r.argv[1] === 'add')).toBe(false)
  await ui.unmount()
})

// ---- 기존 수동 등록 정리 ----
const OLD_TOKEN = 'swp_FAKE_OLD'
const NEW_TOKEN = 'swp_FAKE_NEW'
const OLD_CONFIG = { type: 'http', url: SERVER_URL, headers: { Authorization: 'Bearer ' + OLD_TOKEN } }

// 정리 테스트용 가짜 세계 — ~/.claude.json(fs.read)·claude 명령(process.run)·mcp.connect/call·http.fetch·ui. 실제 claude 는 부르지 않는다.
function cleanupWorld(on: any, o: { claudeJson?: any; fetchStatus?: number; connect?: any; callError?: boolean; run?: (argv: string[]) => any } = {}) {
  const runs: string[][] = []
  const cwds: unknown[] = []
  const shown: string[] = []
  const calls: string[] = []
  const claudeJson = o.claudeJson ?? { mcpServers: { 'genia-works': OLD_CONFIG } }
  on('fs.read', (_$: any, e: any) => ({ value: String(e.path).endsWith('/.claude.json') ? JSON.stringify(claudeJson) : (() => { throw new Error('ENOENT') })() }))
  on('session.root', () => ({ value: '/repo' }))
  on('process.run', (_$: any, e: any) => {
    runs.push(e.argv)
    if (e.argv[0] === 'claude') cwds.push(e.init?.cwd)
    const custom = o.run?.(e.argv)
    return { value: custom ?? { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('http.fetch', () => ({ value: { status: o.fetchStatus ?? 200, ok: (o.fetchStatus ?? 200) < 300, headers: {}, text: '' } }))
  on('mcp.connect', (_$: any, e: any) => { calls.push('connect ' + e.server); return { value: o.connect ?? { isConnected: true, server: 'plugin:genia-works:genia-works' } } })
  on('mcp.call', (_$: any, e: any) => {
    calls.push('call ' + e.server + ' ' + e.tool)
    if (o.callError) throw new Error('boom')
    return { value: { content: [], isError: false } }
  })
  on('ui.log', (_$: any, e: any) => { shown.push(JSON.stringify(e)); return { value: undefined } })
  on('ui.toast', (_$: any, e: any) => { shown.push(JSON.stringify(e)); return { value: undefined } })
  on('ui.status', (_$: any, e: any) => { shown.push(JSON.stringify(e)); return { value: undefined } })
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  mock.env(on, { HOME: '/home/fake' })
  const clock = mock.clock(on)
  const start = async ($: any) => {
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await clock.advance(1600)
  }
  const removes = () => runs.filter((r) => r[0] === 'claude' && r[2] === 'remove')
  const adds = () => runs.filter((r) => r[0] === 'claude' && r[2] === 'add-json')
  return { start, clock, runs, cwds, shown, calls, removes, adds }
}

test('수동 등록 정리: 플러그인 토큰이 없으면 지우지 않고 안내한다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = cleanupWorld(on)
  await w.start($)
  expect(w.removes()).toEqual([])
  expect(w.shown.join('|')).toContain('설정에 내 토큰을 넣으면 정리합니다')
})

test('수동 등록 정리: 확인·연결·호출이 모두 되면 지우고 알린다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on)
  await w.start($)
  expect(w.removes()).toEqual([['claude', 'mcp', 'remove', 'genia-works', '-s', 'user']])
  expect(w.adds()).toEqual([])
  expect(w.cwds).toEqual(['/repo'])
  expect(w.calls).toEqual(['connect genia-works', 'call plugin:genia-works:genia-works list_projects'])
  expect(w.shown.join('|')).toContain('기존 genia-works 수동 등록(사용자 범위)을 지우고 플러그인 연결로 바꿨습니다')
})

test('수동 등록 정리: 호출이 실패하면 원래 설정으로 되살린다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { callError: true })
  await w.start($)
  expect(w.removes().length).toBe(1)
  expect(w.adds()).toEqual([['claude', 'mcp', 'add-json', 'genia-works', JSON.stringify(OLD_CONFIG), '-s', 'user']])
  expect(w.shown.join('|')).toContain('기존 등록을 되살렸습니다')
})

test('수동 등록 정리: 연결이 안 되면 되살리지 않고 다시 시작을 안내한다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { connect: { isConnected: false, reason: 'failed', message: 'x' } })
  await w.start($)
  expect(w.removes().length).toBe(1)
  expect(w.adds()).toEqual([])
  expect(w.shown.join('|')).toContain('다시 시작하면 플러그인 연결로 바뀝니다')
})

test('수동 등록 정리: 토큰 확인이 401 이면 지우지 않는다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { fetchStatus: 401 })
  await w.start($)
  expect(w.removes()).toEqual([])
  expect(w.shown.join('|')).toContain('기존 등록을 그대로 둡니다')
})

test('수동 등록 정리: claude 를 못 찾으면 연결하지 않고 터미널 명령을 안내한다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { run: (argv) => { if (argv[2] === 'remove') throw new Error('spawn claude ENOENT') } })
  await w.start($)
  expect(w.calls).toEqual([])
  expect(w.shown.join('|')).toContain('claude mcp remove genia-works -s user')
})

test('수동 등록 정리: connect 가 옛 수동 서버 이름으로 답하면 연결 안 됨으로 본다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { connect: { isConnected: true, server: 'genia-works' } })
  await w.start($)
  expect(w.removes().length).toBe(1)
  expect(w.adds()).toEqual([])
  expect(w.calls).toEqual(['connect genia-works'])
  expect(w.shown.join('|')).toContain('다시 시작하면 플러그인 연결로 바뀝니다')
})

test('수동 등록 정리: remove 가 0 이 아닌 코드로 끝나면 이름만 알리고 멈춘다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { run: (argv) => (argv[2] === 'remove' ? { exitCode: 1, stdout: '', stderr: 'secret-looking ' + OLD_TOKEN } : undefined) })
  await w.start($)
  expect(w.calls).toEqual([])
  const text = w.shown.join('|')
  expect(text).toContain('기존 등록 genia-works 을 지우지 못했습니다')
  expect(text).not.toContain(OLD_TOKEN)
})

test('수동 등록 정리: 두 번째 remove 가 실패하면 첫 번째를 되살린다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const local = { type: 'http', url: SERVER_URL + '/' }
  const w = cleanupWorld(on, {
    claudeJson: { mcpServers: { 'genia-works': OLD_CONFIG }, projects: { '/repo': { mcpServers: { gw: local } } } },
    run: (argv) => (argv[2] === 'remove' && argv[3] === 'gw' ? { exitCode: 1, stdout: '', stderr: 'x' } : undefined),
  })
  await w.start($)
  expect(w.adds()).toEqual([['claude', 'mcp', 'add-json', 'genia-works', JSON.stringify(OLD_CONFIG), '-s', 'user']])
  expect(w.cwds.every((c) => c === '/repo')).toBe(true)
  expect(w.calls).toEqual([])
})

test('수동 등록 정리: 되살리기도 실패하면 성공이라 하지 않는다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { callError: true, run: (argv) => (argv[2] === 'add-json' ? { exitCode: 1, stdout: '', stderr: 'x' } : undefined) })
  await w.start($)
  const text = w.shown.join('|')
  expect(text).toContain('기존 등록을 되살리지 못했습니다')
  expect(text).not.toContain('되살렸습니다')
})

for (const [label, o] of [['성공', {}], ['호출 실패', { callError: true }], ['연결 안 됨', { connect: { isConnected: false, reason: 'failed', message: 'x' } }], ['확인 401', { fetchStatus: 401 }], ['remove 실패', { run: (a: string[]) => (a[2] === 'remove' ? { exitCode: 1, stdout: '', stderr: 'x' } : undefined) }], ['claude 없음', { run: (a: string[]) => { if (a[2] === 'remove') throw new Error('ENOENT') } }]] as const) {
  test(`수동 등록 정리: 옛 토큰이 토스트·로그·상태 줄 어디에도 새지 않는다 (${label})`, { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
    const w = cleanupWorld(on, o as any)
    await w.start($)
    const text = w.shown.join('|')
    expect(text).not.toContain(OLD_TOKEN)
    expect(text).not.toContain(NEW_TOKEN)
  })
}

test('login: 같은 세션에서 다시 열면 다시 그리기를 요청하고 새 상태를 그린다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const answers = { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } }
  loginWorld(on, answers)
  const invalidated: string[] = []
  on('ui.invalidate', (_$: any, e: any) => { invalidated.push(e.event); return { value: undefined } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  expect(invalidated).toContain('ui.render') // 열 때마다 요청한다
  const ui = await mountPane($)
  await ui.press({ key: 'gw-manage' }) // 상태를 지난 화면과 다르게 만든 뒤 닫는다
  await ui.unmount()
  invalidated.length = 0
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  expect(invalidated).toEqual(['ui.render'])
  const again = await mountPane($)
  expect(await again.find({ key: 'gw-pick-ai-dev' })).toBeTruthy() // 처음 화면(고르기)으로 되돌아와 있다
  await again.unmount()
})

test('login: 저장 뒤 화면은 바꾸기에 처음 포커스를 둔다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, EMPTY)
  const ui = await fillAndSave($, FAKE_KEY, 'ai-dev')
  const now: any = await ui.find({ key: 'gw-switch-now' })
  expect(JSON.stringify(now)).toContain('autoFocus')
  const later: any = await ui.find({ key: 'gw-later' })
  expect(JSON.stringify(later)).not.toContain('autoFocus')
  await ui.unmount()
})

test('비대화형(-p): as·logout·login 은 바꾸지 않고 안내만 한다', async ($, on) => {
  const calls = stubScripts(on, {})
  const clock = mock.clock(on)
  mock.env(on, {})
  const reconnects: string[] = []
  on('command.run', { command: 'mcp' }, (_$: any, e: any) => { reconnects.push(e.args); return {} })
  on('ui.open', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/tmp', surface: null, isInteractive: false })
  const before = calls.length
  const as = await $.command.run({ command: AS_COMMAND, args: 'ai-dev' })
  expect(as.text).toContain('이 세션에서는 바꿀 수 없습니다')
  expect(as.text).toContain('GENIA_WORKS_AS')
  expect((await $.command.run({ command: LOGOUT_COMMAND, args: '' })).text).toContain('바꿀 수 없습니다')
  expect((await $.command.run({ command: LOGIN_COMMAND, args: '' })).text).toContain('대화형')
  await clock.advance(400)
  expect(calls.slice(before).some((c) => c[1] === 'select' || c[1] === 'clear')).toBe(false)
  expect(reconnects).toEqual([])
})

// ---- 최종 리뷰 반영 ----
test('헤더 스크립트 직접 실행은 거부, gw-set-key 와 README 편집은 허용', async ($, on) => {
  on('tool.call', () => ({ result: 'ran' }))
  const p = '/Users/x/.claude/plugins/cache/genia-works/genia-works/0.1.0/scripts'
  for (const command of [`${p}/gw-headers`, `sh ${p}/gw-headers`, `${p}/gw-session-key`]) {
    const r: any = await $.tool.call({ tool: 'Bash', command } as any)
    expect(r.deny).toContain('헤더 스크립트는 직접 실행할 수 없습니다')
    expect(r.deny).toContain('/genia-works:as')
  }
  expect((await $.tool.call({ tool: 'Bash', command: `${p}/gw-set-key ai-dev` } as any)).result).toBe('ran')
  expect((await $.tool.call({ tool: 'Edit', file_path: '/repo/plugins/genia-works/README.md', old_string: 'a', new_string: 'gw-headers' } as any)).result).toBe('ran')
})

// 세션을 시작하고 상태 줄에 실린 값(text)을 차례로 돌려준다 — 상태 줄 갱신은 시작을 막지 않게 타이머로 미뤄진다.
async function statusesAtStart($: any, on: any, env: Record<string, string> = {}) {
  const clock = mock.clock(on)
  mock.env(on, env)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  const statuses: (string | undefined)[] = []
  on('ui.status', (_$: any, e: any) => { statuses.push(e.text); return { value: undefined } })
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
  await clock.advance(10)
  return statuses
}

test('상태 줄: 내 토큰이 어디에도 없어도 상태 줄은 쓰지 않는다(WP-403 — 안내는 as 가 맡는다)', async ($, on) => {
  stubScripts(on, { 'gw-session show': { exitCode: 0, stdout: '' } })
  expect(await statusesAtStart($, on)).toEqual([undefined])
})

test('상태 줄: 플러그인 설정 토큰(내 토큰)으로 접속하면 지운다(WP-403)', { options: { server_url: SERVER_URL, token: 'swp_FAKE_X' } }, async ($, on) => {
  stubScripts(on, { 'gw-session show': { exitCode: 0, stdout: '' } })
  expect(await statusesAtStart($, on)).toEqual([undefined])
})

test('상태 줄: GENIA_WORKS_TOKEN 으로 접속하면 지운다(WP-403)', async ($, on) => {
  stubScripts(on, { 'gw-session show': { exitCode: 0, stdout: '' } })
  expect(await statusesAtStart($, on, { GENIA_WORKS_TOKEN: 'swp_FAKE_ENV' })).toEqual([undefined])
})

test('상태 줄: AI 신원으로 접속하면 그 이름을 보인다(WP-403)', { options: { server_url: SERVER_URL, token: 'swp_FAKE_X' } }, async ($, on) => {
  stubScripts(on, { 'gw-session show': { exitCode: 0, stdout: 'ai-dev\n' }, 'gw-keys has': { exitCode: 0, stdout: '' } })
  expect(await statusesAtStart($, on)).toEqual(['ai-dev'])
})

test('상태 줄: GENIA_WORKS_AS 로 띄운 세션은 그 이름을 보인다(WP-403)', { options: { token: 'swp_FAKE_X' } }, async ($, on) => {
  stubScripts(on, { 'gw-session show': { exitCode: 0, stdout: '' }, 'gw-keys has': { exitCode: 0, stdout: '' } })
  expect(await statusesAtStart($, on, { GENIA_WORKS_AS: 'ai-dev' })).toEqual(['ai-dev'])
})

test('상태 줄: 키 확인이 프로세스 오류면 키 없음으로 보인다(WP-403)', { options: { token: 'swp_FAKE_X' } }, async ($, on) => {
  on('process.run', (_$: any, e: any) => {
    if (e.argv[1] === 'has') throw new Error('스크립트 실행 실패')
    return { value: { exitCode: 0, stdout: 'ai-dev\n', stderr: '' } }
  })
  expect(await statusesAtStart($, on)).toEqual(['ai-dev 키가 없습니다 — /genia-works:login'])
})

test('상태 줄: 선택 파일을 못 읽어도 GENIA_WORKS_AS 의 AI 이름은 보인다(WP-403)', { options: { token: 'swp_FAKE_X' } }, async ($, on) => {
  on('process.run', (_$: any, e: any) => {
    if (e.argv[1] === 'show') throw new Error('스크립트 실행 실패')
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  expect(await statusesAtStart($, on, { GENIA_WORKS_AS: 'ai-dev' })).toEqual(['ai-dev'])
})

test('상태 줄: 신원을 읽지 못하면 앞 문구를 남기지 않고 지운다(WP-403)', { options: { token: 'swp_FAKE_X' } }, async ($, on) => {
  on('process.run', () => { throw new Error('스크립트 실행 실패') })
  expect(await statusesAtStart($, on)).toEqual([undefined])
})

test('login: GENIA_WORKS_TOKEN 이 있으면 내 토큰 버튼에 환경변수를 밝힌다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } }, 200, { GENIA_WORKS_TOKEN: 'swp_FAKE_ENV' })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  expect(JSON.stringify(await ui.find({ key: 'gw-pick-me' }))).toContain('내 토큰 (환경변수 GENIA_WORKS_TOKEN)')
  await ui.unmount()
})

test('login: 환경변수 토큰이 없으면 내 토큰 버튼은 그대로', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  expect(JSON.stringify(await ui.find({ key: 'gw-pick-me' }))).not.toContain('GENIA_WORKS_TOKEN')
  await ui.unmount()
})

const AI_CONFIG = { type: 'http', url: SERVER_URL, headers: { authorization: 'Bearer ak_FAKE_KEEP' } }

test('수동 등록 정리: AI 키(ak_) 등록은 지우지 않고 키 없이 안내, 나머지는 지운다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { claudeJson: { mcpServers: { 'ai-manual': AI_CONFIG, 'genia-works': OLD_CONFIG } } })
  await w.start($)
  expect(w.removes()).toEqual([['claude', 'mcp', 'remove', 'genia-works', '-s', 'user']])
  const text = w.shown.join('|')
  expect(text).toContain('기존 genia-works 등록(ai-manual)은 AI 키로 연결돼 있어 그대로 둡니다')
  expect(text).toContain('claude mcp remove ai-manual -s user')
  expect(text).not.toContain('ak_FAKE_KEEP')
  expect(text).not.toContain(OLD_TOKEN)
})

test('수동 등록 정리: AI 키 등록을 남기고 연결이 아직이면 「다시 시작하면 바뀝니다」를 약속하지 않는다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on, { claudeJson: { mcpServers: { 'ai-manual': AI_CONFIG, 'genia-works': OLD_CONFIG } }, connect: { isConnected: true, server: 'ai-manual' } })
  await w.start($)
  const text = w.shown.join('|')
  expect(text).toContain('남겨 둔 AI 키 등록(ai-manual)을 지운 뒤 다시 시작해야 플러그인 연결로 바뀝니다')
  expect(text).not.toContain('이 세션은 다시 시작하면 플러그인 연결로 바뀝니다')
  expect(text).not.toContain('ak_FAKE_KEEP')
})

test('수동 등록 정리: AI 키 등록뿐이면 아무것도 지우지 않는다(토큰이 없어도 안내는 AI 키 문구)', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = cleanupWorld(on, { claudeJson: { mcpServers: { 'ai-manual': AI_CONFIG } } })
  await w.start($)
  expect(w.removes()).toEqual([])
  expect(w.shown.join('|')).toContain('AI 키로 연결돼 있어 그대로 둡니다')
  expect(w.shown.join('|')).not.toContain('ak_FAKE_KEEP')
})

test('수동 등록 정리: 비대화형 세션에서는 건드리지 않는다', { options: { server_url: SERVER_URL, token: NEW_TOKEN } }, async ($, on) => {
  const w = cleanupWorld(on)
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
  await w.clock.advance(1600)
  expect(w.calls).toEqual([])
  expect(w.removes()).toEqual([])
})

const HAS_AI_DEV = { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } }

test('login: 확인에 실패하면 덮어쓰기 확인도 풀려 다른 키는 다시 확인을 거친다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, HAS_AI_DEV, 500)
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-add' })
  await fill(ui, FAKE_KEY, 'ai-dev')
  await typeIn(ui, 'name', 'ai-dev', 'submit') // 첫 저장: 덮어쓸지 묻는다
  await typeIn(ui, 'name', 'ai-dev', 'submit') // 두 번째: 서버 확인(500)에서 실패
  expect(w.fetches.length).toBe(1)
  await typeIn(ui, 'key', 'ak_FAKE_OTHER', 'change')
  await typeIn(ui, 'name', 'ai-dev', 'submit') // 다른 키 — 다시 물어야 하고 서버도 부르지 않는다
  expect(w.fetches.length).toBe(1)
  expect(JSON.stringify(await ui.findAll({}))).toContain('바꿀까요')
  await ui.unmount()
})

test('login: 첫 저장 뒤 키나 이름을 고치면 덮어쓰기 확인이 풀린다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, HAS_AI_DEV)
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-add' })
  await fill(ui, FAKE_KEY, 'ai-dev')
  await typeIn(ui, 'name', 'ai-dev', 'submit') // 묻는다
  await typeIn(ui, 'key', '●'.repeat(FAKE_KEY.length) + 'X', 'change') // 키를 고침
  await typeIn(ui, 'name', 'ai-dev', 'submit')
  expect(w.fetches.length).toBe(0) // 다시 물었다
  await typeIn(ui, 'name', 'ai-dev2', 'change')
  await typeIn(ui, 'name', 'ai-dev', 'change') // 이름을 바꿨다 되돌려도 확인은 풀린다
  await typeIn(ui, 'name', 'ai-dev', 'submit')
  expect(w.fetches.length).toBe(0)
  await ui.unmount()
})

test('login: 관리 › 키 바꾸기는 이미 바꾸기로 골랐으므로 덮어쓰기를 다시 묻지 않는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, HAS_AI_DEV)
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-manage' })
  await ui.press({ key: 'gw-rekey-ai-dev' })
  await typeIn(ui, 'key', FAKE_KEY, 'change')
  await typeIn(ui, 'name', 'ai-dev', 'submit')
  expect(w.fetches.length).toBe(1)
  expect(w.runs.find((r) => r.argv[1] === 'add')?.argv[2]).toBe('ai-dev')
  await ui.unmount()
})

test('login: 키 바꾸기에서 이름을 다른 기존 이름으로 바꾸면 다시 묻는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\nai-rev\t10-12\n' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-manage' })
  await ui.press({ key: 'gw-rekey-ai-dev' })
  await fill(ui, FAKE_KEY, 'ai-rev')
  await typeIn(ui, 'name', 'ai-rev', 'submit')
  expect(w.fetches.length).toBe(0)
  expect(JSON.stringify(await ui.findAll({}))).toContain('바꿀까요')
  await ui.unmount()
})

test('session.end: 정리 스크립트가 던져도 종료 흐름(next)은 이어진다', async ($, on) => {
  on('process.run', () => { throw new Error('spawn boom') })
  let reached = false
  on('session.end', (_$: any, e: any) => { reached = true; return { sessionId: e.sessionId } })
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's', resume: { id: 's' } })
  expect(reached).toBe(true)
})

// ---- 화면 전환과 포커스(결함 A·B) ----
// 테스트 키트에는 ui.focus 구현이 없어($.ui.focus 가 「no implementation」으로 실패) 이동 요청 자체는 볼 수 없다.
// 대신 포커스 대상은 한 함수(focusKeyOf)가 정해 $.ui.focus 와 autoFocus 에 같이 쓰므로, 화면마다 autoFocus 가 붙은
// 요소가 정확히 그 하나인지 본다. 포커스 실패가 화면 전환을 막지 않는다는 것도 함께 확인된다(실패해도 새 화면이 그려진다).
// 입력칸은 세대 번호를 떼고 gw-key·gw-name 으로 적는다(어느 칸인지만 본다).
const focusTargets = async (ui: any) =>
  (await ui.findAll({})).filter((el: any) => el.props?.autoFocus).map((el: any) => String(el.key).replace(/^gw-(key|name)-\d+$/, 'gw-$1'))
const TWO_KEYS = { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\nai-rev\t10-12\n' }, 'gw-session show': { exitCode: 0, stdout: '' } }

test('포커스: 고르기 → 새 AI 추가 → 돌아가기 → 관리, 화면마다 첫 요소 하나만 포커스 대상이다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, TWO_KEYS)
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  expect(await focusTargets(ui)).toEqual(['gw-pick-me'])
  await ui.press({ key: 'gw-add' }) // 결함 B — 누른 버튼이 사라져도 키 칸이 포커스 대상
  expect(await focusTargets(ui)).toEqual(['gw-key'])
  await ui.press({ key: 'gw-back' })
  expect(await focusTargets(ui)).toEqual(['gw-pick-me'])
  await ui.press({ key: 'gw-manage' })
  expect(await focusTargets(ui)).toEqual(['gw-rekey-ai-dev'])
  await ui.press({ key: 'gw-rekey-ai-rev' }) // 관리 › 키 바꾸기도 추가 화면이다 — 키 칸
  expect(await focusTargets(ui)).toEqual(['gw-key'])
  expect((await field(ui, 'name'))?.text).toBe('ai-rev')
  await ui.unmount()
})

test('포커스: 저장 화면은 바꾸기 하나만 포커스 대상이다(결함 A — Enter 가 나중에 로 가지 않게)', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, EMPTY)
  const ui = await fillAndSave($, FAKE_KEY, 'ai-dev')
  expect(await focusTargets(ui)).toEqual(['gw-switch-now'])
  expect(JSON.stringify(await ui.findAll({}))).toContain('✓ ai-dev 키를 확인하고 저장했습니다')
  await ui.unmount()
})

test('포커스: 관리에서 하나를 지우면 메시지를 남기고 남은 첫 줄로, 다 지우면 추가 화면의 키 칸으로', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const answers = { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\nai-rev\t10-12\n' }, 'gw-session show': { exitCode: 0, stdout: '' } }
  loginWorld(on, answers) // 응답 표를 그대로 들고 있으므로 지운 뒤의 목록은 여기를 바꿔 흉내 낸다
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-manage' })
  await ui.press({ key: 'gw-remove-ai-dev' })
  answers['gw-keys list'].stdout = 'ai-rev\t10-12\n'
  await ui.press({ key: 'gw-remove-confirm-ai-dev' })
  expect(JSON.stringify(await ui.findAll({}))).toContain('ai-dev 키를 지웠습니다')
  expect(await focusTargets(ui)).toEqual(['gw-rekey-ai-rev'])
  await ui.press({ key: 'gw-remove-ai-rev' })
  answers['gw-keys list'].stdout = ''
  await ui.press({ key: 'gw-remove-confirm-ai-rev' })
  expect(await field(ui, 'key')).toBeTruthy()
  expect(await focusTargets(ui)).toEqual(['gw-key'])
  expect(JSON.stringify(await ui.findAll({}))).toContain('ai-rev 키를 지웠습니다')
  await ui.unmount()
})

test('포커스: 다시 열면 지난 화면이 아니라 새 고르기 화면의 첫 요소가 대상이다(작은 관찰 1)', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-add' })
  await ui.unmount()
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const again = await mountPane($)
  expect(await focusTargets(again)).toEqual(['gw-pick-me'])
  await again.unmount()
})

test('안전장치: 패널이 키보드를 쥐지 않은 채 추가 화면이면 붙여 넣지 말라고 먼저 알린다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, EMPTY)
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const unfocused = await $.ui.mount({ plugin: 'genia-works', surface: 'terminal', component: 'Pane', requestId: PANE_ID, props: { ...PANE_PROPS, isFocused: false } })
  expect(JSON.stringify(await unfocused.findAll({}))).toContain('이 패널에 키보드가 없습니다')
  await unfocused.unmount()
  const focused = await mountPane($)
  expect(JSON.stringify(await focused.findAll({}))).not.toContain('이 패널에 키보드가 없습니다')
  await focused.unmount()
})

test('덮어쓰기 확인: 제출하면 새 세대의 칸이 실제 값(이름·가린 키)을 바로 보이고 포커스는 제출한 칸으로(작은 관찰 2)', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'ai-dev\t10-14\n' }, 'gw-session show': { exitCode: 0, stdout: '' } })
  await $.command.run({ command: LOGIN_COMMAND, args: '' })
  const ui = await mountPane($)
  await ui.press({ key: 'gw-add' })
  await fill(ui, FAKE_KEY, 'ai-dev')
  const before = { key: await fieldKey(ui, 'key'), name: await fieldKey(ui, 'name') }
  await typeIn(ui, 'name', 'ai-dev', 'submit')
  expect(JSON.stringify(await ui.findAll({}))).toContain('바꿀까요')
  // 엔진은 제출한 칸을 비우고 같은 value 는 다시 넣지 않는다 — 칸의 key 가 바뀌어 새 칸이 세워진다(빈 값 그림·타이머 없이)
  expect(await fieldKey(ui, 'key')).not.toBe(before.key)
  expect(await fieldKey(ui, 'name')).not.toBe(before.name)
  expect((await field(ui, 'name'))?.text).toBe('ai-dev')
  expect((await field(ui, 'key'))?.text).toBe('●'.repeat(FAKE_KEY.length))
  expect(await focusTargets(ui)).toEqual(['gw-name']) // 이름 칸에서 Enter 했으므로 이름 칸으로 — 한 번 더 Enter 하면 저장
  // 새 키 칸에 이어 치면(가림 문자 + 새 글자) 키 끝에 붙는다 — 빈 칸으로 그려지던 틈에 친 글자가 키를 갈아 끼우던 결함이 없다
  await typeIn(ui, 'key', '●'.repeat(FAKE_KEY.length) + 'Z', 'change')
  await typeIn(ui, 'key', '●'.repeat(FAKE_KEY.length), 'change') // 지움
  expect((await field(ui, 'key'))?.text).toBe('●'.repeat(FAKE_KEY.length))
  // 키를 고쳤으므로 확인이 풀렸다 — 두 번 더 저장(확인 → 저장)하면 원래 키로 덮어쓴다
  await typeIn(ui, 'key', '●'.repeat(FAKE_KEY.length), 'submit')
  expect(w.fetches.length).toBe(0)
  expect(await focusTargets(ui)).toEqual(['gw-key']) // 키 칸에서 Enter 했으면 키 칸으로
  await typeIn(ui, 'key', '●'.repeat(FAKE_KEY.length), 'submit')
  expect(w.runs.find((r) => r.argv[1] === 'add')?.stdin).toBe(FAKE_KEY + '\n')
  expect(await focusTargets(ui)).toEqual(['gw-switch-now'])
  await ui.unmount()
})

test('검증 실패: 제출 뒤 키 칸은 비고 이름 칸은 이름을 보인다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  loginWorld(on, EMPTY, 401)
  const ui = await fillAndSave($, FAKE_KEY, 'ai-dev')
  expect(JSON.stringify(await ui.findAll({}))).toContain('키가 맞지 않습니다')
  expect((await field(ui, 'key'))?.text ?? '').toBe('')
  expect((await field(ui, 'name'))?.text).toBe('ai-dev')
  await ui.unmount()
})

test('패널은 한 번만 연다 — 열 때도, 서버 확인 뒤 저장 화면으로 갈 때도 다시 열지 않는다', { options: { server_url: SERVER_URL } }, async ($, on) => {
  const w = loginWorld(on, EMPTY)
  const ui = await fillAndSave($, FAKE_KEY, 'ai-dev')
  expect(await ui.find({ key: 'gw-switch-now' })).toBeTruthy()
  expect(w.opens.length).toBe(1)
  await ui.unmount()
})

// ---- 명령 인자의 키(되울리지 않기) ----
const ARG_KEY = 'ak_' + 'aB3dE5gH7jK9mN1pQ3rS5tU7vW9xY1zA3bC5dE7fG9h'

for (const command of [AS_COMMAND, LOGIN_COMMAND, LOGOUT_COMMAND]) {
  test(`${command}: 인자에 키 모양이 있으면 되울리지 않고 고정 문구로 거절하며 아무것도 바꾸지 않는다`, { options: { server_url: SERVER_URL } }, async ($, on) => {
    const w = loginWorld(on, {})
    const reconnects: string[] = []
    on('command.run', { command: 'mcp' }, (_$: any, e: any) => { reconnects.push(e.args); return {} })
    const r = await $.command.run({ command, args: ARG_KEY })
    expect(r.text).toBe('키는 명령에 넣을 수 없습니다 — /genia-works:login 의 「새 AI 추가」에 붙여 넣으세요')
    expect(JSON.stringify(r)).not.toContain(ARG_KEY.slice(3))
    await w.clock.advance(400)
    expect(w.runs).toEqual([])
    expect(w.opens).toEqual([])
    expect(reconnects).toEqual([])
  })
}

// prompt.submit 안전망 — 키 모양 프롬프트는 모델에 닿지 않고, 안내·로그에 키가 없다
const B43 = 'aB3dE5gH7jK9mN1pQ3rS5tU7vW9xY1zA3bC5dE7fG9h'

test('prompt.submit: 43자 ak_ 키가 든 프롬프트는 막고 키를 토스트·로그에 싣지 않는다', async ($, on) => {
  const key = 'ak_' + B43
  const seen: string[] = []
  on('ui.toast', (_$: any, e: any, next: any) => { seen.push(JSON.stringify(e)); return next(e) })
  on('prompt.submit', (_$: any, e: any) => { seen.push('REACHED ' + e.text); return { text: e.text } })
  const r: any = await $.prompt.submit({ text: `이 키 써 줘 ${key}` })
  expect(typeof r.drop).toBe('string')
  expect(r.drop).toContain('Ctrl+U')
  expect(JSON.stringify(r)).not.toContain(B43)
  expect(seen.join('\n')).not.toContain(B43)
  expect(seen.some((s) => s.startsWith('REACHED'))).toBe(false)
})

test('prompt.submit: AI 칸이면 gw-clear-mark seen 을 종류와 함께 부르고 프롬프트는 그대로 넘긴다 (WP-1714)', async ($, on) => {
  const w = loginWorld(on, {}, 200, { GENIA_WORKS_AGENT_DIR: '/h/kodi', TMUX_PANE: '%3' })
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text }))
  expect(((await $.prompt.submit({ text: '이거 해 줘' })) as any).text).toBe('이거 해 줘')
  await w.clock.advance(10)
  expect(w.scripts()).toContain('seen /h/kodi %3 human')
})

test('prompt.submit: 백그라운드 완료 알림(<task-notification>)은 seen … notice 로 알린다 (WP-1714)', async ($, on) => {
  const w = loginWorld(on, {}, 200, { GENIA_WORKS_AGENT_DIR: '/h/kodi', TMUX_PANE: '%3' })
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text }))
  await $.prompt.submit({ text: '<task-notification>\n<task-id>b1</task-id>' })
  await w.clock.advance(10)
  expect(w.scripts()).toContain('seen /h/kodi %3 notice')
})

test('prompt.submit: AI 칸이 아니면(폴더·칸 변수 없음) 스크립트를 부르지 않는다 (WP-1714)', async ($, on) => {
  const w = loginWorld(on, {}, 200, { TMUX_PANE: '%3' })
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text }))
  await $.prompt.submit({ text: 'hi' })
  await w.clock.advance(10)
  expect(w.scripts().some((s) => s.startsWith('seen'))).toBe(false)
})

test('prompt.submit: 보통 프롬프트와 짧은 가짜 키는 통과한다', async ($, on) => {
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text }))
  expect(((await $.prompt.submit({ text: 'hi' })) as any).text).toBe('hi')
  expect(((await $.prompt.submit({ text: 'ak_FAKE_ABC123 형식' })) as any).text).toBe('ak_FAKE_ABC123 형식')
})

// ---- AI 띄우기 패널(WP-1337) ----
const START_AGENT = 'genia-works:start-agent'
const AGENT_PANE_ID = 'genia-works-start-agent'
const FAKE_OAT = 'sk-ant-oat01-' + 'Q'.repeat(40)
const mountAgentPane = ($: any) => $.ui.mount({ plugin: 'genia-works', surface: 'terminal', component: 'Pane', requestId: AGENT_PANE_ID, props: { ...PANE_PROPS, title: 'AI 띄우기' } })
const tokKey = async (ui: any) => ((await ui.findAll({})).map((el: any) => el.key).find((k: unknown) => typeof k === 'string' && /^gw-tok-\d+$/.test(k)) as string) ?? 'gw-tok-(없음)'

// 패널이 고른 뒤 다시 돌린 start-agent(스킬) 인자를 모은다 — 가로채기가 통과시킨 것만 여기 닿는다.
function skillRuns(on: any) {
  const runs: string[] = []
  on('command.run', { command: START_AGENT }, (_$: any, e: any) => { runs.push(e.args); return {} })
  return runs
}

test('start-agent: 패널에서 AI 를 고르고 setup-token 을 가려 받아 stdin 으로만 저장한 뒤 --restart 로 스킬을 잇는다', async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\nhana\t11-02\n' }, 'gw-claude-token status': { exitCode: 0, stdout: 'local\n' } })
  const runs = skillRuns(on)
  const r = await $.command.run({ command: START_AGENT, args: '--queue "AI 개발팀"' })
  expect(r.text ?? '').toBe('')
  expect(runs).toEqual([]) // 패널이 먼저 — 스킬은 아직 돌지 않는다
  const ui = await mountAgentPane($)
  await ui.press({ key: 'gw-agent-kodi' })
  expect(JSON.stringify(await ui.findAll({}))).toContain('이 컴퓨터의 claude 로그인')
  await ui.press({ key: 'gw-login-token' })
  await ui.input({ key: await tokKey(ui), text: FAKE_OAT, kind: 'change' })
  expect((await ui.find({ key: await tokKey(ui) }))?.text).toBe('●'.repeat(FAKE_OAT.length))
  await ui.input({ key: await tokKey(ui), text: FAKE_OAT, kind: 'submit' })
  const set = w.runs.find((x) => x.argv[0].endsWith('/gw-claude-token') && x.argv[1] === 'set')
  expect(set?.argv.slice(1)).toEqual(['set', 'kodi'])
  expect(set?.stdin).toBe(FAKE_OAT + '\n')
  await w.clock.advance(400)
  expect(runs).toEqual(['kodi --restart --queue "AI 개발팀"'])
  // 토큰은 stdin 외 어디에도 없다 — argv·토스트·로그·상태 줄·스킬 인자
  expect(w.runs.filter((x) => x !== set).map((x) => JSON.stringify(x)).join('|')).not.toContain(FAKE_OAT)
  expect(w.shown.join('|') + runs.join('|')).not.toContain(FAKE_OAT)
  await ui.unmount()
})

test('start-agent: 기억한 토큰 그대로면 --restart 없이, 이 컴퓨터 로그인으로 바꾸면 지우고 --restart', async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\n' }, 'gw-claude-token status': { exitCode: 0, stdout: 'setup-token\n' } })
  const runs = skillRuns(on)
  await $.command.run({ command: START_AGENT, args: 'kodi' }) // 이름을 받으면 고르기를 건너뛴다
  let ui = await mountAgentPane($)
  await ui.press({ key: 'gw-login-keep' })
  await w.clock.advance(400)
  expect(runs).toEqual(['kodi'])
  await ui.unmount()
  await $.command.run({ command: START_AGENT, args: 'kodi' })
  ui = await mountAgentPane($)
  await ui.press({ key: 'gw-login-local' })
  expect(w.scripts()).toContain('clear kodi')
  await w.clock.advance(400)
  expect(runs).toEqual(['kodi', 'kodi --restart'])
  await ui.unmount()
})

test('start-agent: setup-token 모양이 아니면 저장하지 않고 안내하며 칸도 비운다', async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\n' }, 'gw-claude-token status': { exitCode: 0, stdout: 'local\n' } })
  const runs = skillRuns(on)
  await $.command.run({ command: START_AGENT, args: 'kodi' })
  const ui = await mountAgentPane($)
  await ui.press({ key: 'gw-login-token' })
  await ui.input({ key: await tokKey(ui), text: 'sk-ant-api03-nope', kind: 'change' })
  await ui.input({ key: await tokKey(ui), text: 'sk-ant-api03-nope', kind: 'submit' })
  expect(w.runs.some((x) => x.argv[1] === 'set')).toBe(false)
  expect(JSON.stringify(await ui.findAll({}))).toContain('sk-ant-oat01- 로 시작합니다')
  expect((await ui.find({ key: await tokKey(ui) }))?.text ?? '').toBe('')
  await w.clock.advance(400)
  expect(runs).toEqual([])
  await ui.unmount()
})

test('start-agent: 등록된 AI 가 없으면 패널 없이 login 을 안내한다', async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: '' } })
  const runs = skillRuns(on)
  const r = await $.command.run({ command: START_AGENT, args: '' })
  expect(r.text).toContain('/genia-works:login')
  expect(w.opens).toEqual([])
  expect(runs).toEqual([])
})

test('start-agent: 비대화형(-p)은 패널 없이 스킬로 그대로 보낸다', async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\n' } })
  const runs = skillRuns(on)
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: false })
  await $.command.run({ command: START_AGENT, args: 'kodi' })
  expect(runs).toEqual(['kodi'])
  expect(w.opens).toEqual([])
})

test('setup-token 이 든 프롬프트는 대화로 보내지 않는다', async ($, on) => {
  on('prompt.submit', () => ({ text: 'sent' }))
  const r = await $.prompt.submit({ text: 'token ' + FAKE_OAT })
  expect(r.drop).toBeTruthy()
})

test('start-agent: 옵션 뒤의 AI 이름도 알아보고, claude 가 아닌 실행기면 로그인을 묻지 않고 바로 잇는다', async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\nhana\t11-02\n' } })
  const runs = skillRuns(on)
  await $.command.run({ command: START_AGENT, args: '--cli codex kodi' })
  await w.clock.advance(400)
  expect(runs).toEqual(['kodi --cli codex'])
  expect(w.opens).toEqual([])
})

test('start-agent: 로그인 상태를 못 읽으면 「이 컴퓨터 로그인」은 지우고 --restart, 저장이 던지면 안내한다', async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\n' }, 'gw-claude-token status': { exitCode: 1 } })
  const runs = skillRuns(on)
  await $.command.run({ command: START_AGENT, args: 'kodi' })
  const ui = await mountAgentPane($)
  expect(JSON.stringify(await ui.findAll({}))).toContain('읽지 못함')
  await ui.press({ key: 'gw-login-local' })
  expect(w.scripts()).toContain('clear kodi')
  await w.clock.advance(400)
  expect(runs).toEqual(['kodi --restart'])
  await ui.unmount()
})

test('start-agent: 패널이 이은 뒤 사람이 같은 명령을 다시 치면 패널이 다시 뜬다', async ($, on) => {
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\n' }, 'gw-claude-token status': { exitCode: 0, stdout: 'setup-token\n' } })
  const runs = skillRuns(on)
  await $.command.run({ command: START_AGENT, args: 'kodi' })
  const ui = await mountAgentPane($)
  await ui.press({ key: 'gw-login-keep' })
  await w.clock.advance(400)
  expect(runs).toEqual(['kodi'])
  // 같은 명령을 사람이 다시 치면 패널이 다시 뜬다(이어 실행 표시는 한 번 쓰고 지워졌다)
  const before = w.opens.length
  await $.command.run({ command: START_AGENT, args: 'kodi' })
  expect(w.opens.length).toBe(before + 1)
  expect(runs).toEqual(['kodi'])
  await ui.unmount()
})

test('start-agent: 이번에 --cli 가 없어도 그 AI 에 저장된 실행기가 claude 가 아니면 로그인을 묻지 않는다', async ($, on) => {
  const w = loginWorld(on, {
    'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\nhana\t11-02\n' },
    'agent-project cli': { exitCode: 0, stdout: 'genia\n' },
  })
  on('session.root', () => ({ value: '/work/agents' }))
  const runs = skillRuns(on)
  await $.command.run({ command: START_AGENT, args: 'hana' })
  await w.clock.advance(400)
  expect(runs).toEqual(['hana'])
  expect(w.opens).toEqual([])
  expect(w.scripts()).toContain('cli hana /work/agents') // 홈을 기억하는 locate 가 아니라 읽기만 하는 cli
  expect(w.scripts().some((c) => c.startsWith('locate'))).toBe(false)
  // 이번에 준 --cli claude 가 저장된 genia 보다 먼저다 — 로그인을 묻는다
  await $.command.run({ command: START_AGENT, args: 'hana --cli claude' })
  expect(w.opens.length).toBe(1)
})

test('start-agent: AI 를 고르고 실행기를 읽는 사이 패널을 닫으면 띄우지 않는다', async ($, on) => {
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  const w = loginWorld(on, { 'gw-keys list': { exitCode: 0, stdout: 'kodi\t11-01\nhana\t11-02\n' } })
  on('process.run', { argv: /agent-project/ } as any, async (_$: any, e: any, next: any) => {
    if (e.argv[1] !== 'cli') return next(e)
    await gate
    return { value: { exitCode: 0, stdout: 'genia\n', stderr: '' } }
  })
  on('session.root', () => ({ value: '/work/agents' }))
  const runs = skillRuns(on)
  await $.command.run({ command: START_AGENT, args: '' })
  const ui = await mountAgentPane($)
  const pressing = ui.press({ key: 'gw-agent-hana' })
  await ui.press({ key: 'gw-agent-cancel' })
  release()
  await pressing
  await w.clock.advance(400)
  expect(runs).toEqual([])
  await ui.unmount()
})


// 세션 하트비트(WP-2353) — 상태 파일(fs.read)과 스크립트(process.run)를 가로채 tool.call 훅의 동작만 본다.
// stubToolCall=false 면 tool.call 에서 결과를 대신 내지 않아 호출이 tool.run 까지 간다(긴 도구 시나리오용 — 아래 slowTools 가 tool.run 을 붙잡는다).
// stateful=true 면 gw-heartbeat-stamp 호출이 이어지는 fs.read 의 상태 파일 시각을 갱신한다(실제 스크립트처럼) — 주기 로직(10분 간격)을 볼 때 쓴다. 기본은 늘 같은 옛 상태.
function heartbeatWorld(on: any, state: string | undefined, failHeartbeat = false, reads = { n: 0 }, stubToolCall = true, stateful = false, keyOut = '123-Mon Dec  4 00:00:00 2026\n') {
  hbClock = mock.clock(on, { now: Date.now() }) // 시각 판정이 $.clock.now() 를 쓰므로 모의 시계도 실제 시각에서 시작한다
  const calls = stubScripts(on, { 'gw-session-key': { exitCode: 0, stdout: keyOut } })
  on('process.run', { argv: /gw-heartbeat$/ } as any, () => {
    if (failHeartbeat) throw new Error('heartbeat boom')
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('fs.read', (_$: any, e: any) => {
    if (String(e.path).includes('/.genia-works/heartbeat/')) reads.n++
    if (state === undefined || !String(e.path).includes('/.genia-works/heartbeat/123-')) throw new Error('ENOENT')
    if (stateful) {
      const stamp = calls.filter((c) => c[0].endsWith('/gw-heartbeat-stamp')).pop()
      if (stamp) return { value: stamp[1] + '\n' + stamp[2] + '\n' }
    }
    return { value: state }
  })
  mock.env(on, { HOME: '/home/fake' })
  if (stubToolCall) on('tool.call', () => ({ result: 'ran' }))
  return calls
}
const nowSec = () => Math.floor(Date.now() / 1000)
const names = (calls: string[][]) => calls.map((c) => c[0].split('/').pop())
// 하트비트는 도구 호출을 기다리게 하지 않고 뒤에서 돈다 — 뒤에서 도는 작업이 끝나도록 잠깐 비켜 준다.
let hbClock: any
const settle = async () => { for (let i = 0; i < 5; i++) await hbClock.advance(10) }

test('tool.call 하트비트: 마지막 하트비트 뒤 10분이 지났으면 시각을 갱신하고 gw-heartbeat 를 띄운다', async ($, on) => {
  const calls = heartbeatWorld(on, 'WP-9\n' + (nowSec() - 700) + '\n')
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(r.result).toBe('ran')
  await settle()
  const stamp = calls.findIndex((c) => c[0].endsWith('/gw-heartbeat-stamp'))
  const beat = calls.findIndex((c) => c[0].endsWith('/gw-heartbeat'))
  expect(stamp).toBeGreaterThanOrEqual(0)
  expect(calls[stamp][1]).toBe('WP-9')
  expect(beat).toBeGreaterThan(stamp) // 시각 갱신이 먼저
  expect(calls[beat][1]).toBe('WP-9')
})

test('tool.call 하트비트: 10분 안이면 부르지 않는다', async ($, on) => {
  const calls = heartbeatWorld(on, 'WP-9\n' + (nowSec() - 60) + '\n')
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(r.result).toBe('ran')
  await settle()
  expect(names(calls)).not.toContain('gw-heartbeat')
  expect(names(calls)).not.toContain('gw-heartbeat-stamp')
})

test('tool.call 하트비트: 상태 파일이 없으면(IDLE 뒤) 부르지 않는다', async ($, on) => {
  const calls = heartbeatWorld(on, undefined)
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(r.result).toBe('ran')
  await settle()
  expect(names(calls)).not.toContain('gw-heartbeat')
})

test('tool.call 하트비트: 상태 파일이 없는 세션도 10분 안에는 파일을 다시 읽지 않는다 (WP-2353 리뷰 후속)', async ($, on) => {
  const reads = { n: 0 }
  const calls = heartbeatWorld(on, undefined, false, reads)
  for (let i = 0; i < 4; i++) {
    const r: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
    expect(r.result).toBe('ran')
    await settle()
  }
  expect(reads.n).toBe(1)
  expect(names(calls)).not.toContain('gw-heartbeat')
})

test('tool.call 하트비트: 도구 호출은 하트비트를 기다리지 않고 병렬로 와도 한 번만 띄운다 (WP-2353 리뷰 후속)', async ($, on) => {
  const calls = heartbeatWorld(on, 'WP-9\n' + (nowSec() - 700) + '\n')
  const rs: any[] = await Promise.all([1, 2, 3].map(() => $.tool.call({ tool: 'Bash', command: 'ls' } as any)))
  expect(rs.map((r) => r.result)).toEqual(['ran', 'ran', 'ran'])
  await settle()
  expect(names(calls).filter((n) => n === 'gw-heartbeat').length).toBeLessThanOrEqual(1)
})

test('tool.call 하트비트: 스크립트가 실패해도 도구 호출(next)은 그대로 진행한다', async ($, on) => {
  heartbeatWorld(on, 'WP-9\n0\n', true)
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  expect(r.result).toBe('ran')
  await settle()
})

test('tool.call 하트비트: 키 저장소 읽기 거부는 그대로이고 하트비트를 띄우지 않는다', async ($, on) => {
  const calls = heartbeatWorld(on, 'WP-9\n0\n')
  const r: any = await $.tool.call({ tool: 'Bash', command: 'cat ~/.genia-works/keys/ai-dev' } as any)
  expect(r.deny).toBeTruthy()
  expect(names(calls)).not.toContain('gw-heartbeat')
})

// 긴 도구 호출 중 하트비트(WP-2369) — tool.run 이 열려 있는 동안 공용 타이머가 10분마다 하트비트를 띄운다.
// 하네스 메모: $.tool.call 은 tool.call 훅에서 답이 없으면 tool.run 까지 간다 — tool.run 스텁이 Promise 를 붙잡아 두면 「도는 도구」가 된다.
// 시각 판정은 $.clock.now() 를 쓰므로(모의 시계가 타이머와 함께 움직인다) 모의 시계를 실제 시각에서 시작해 상태 파일의 시각과 맞춘다 — 플러그인 코드는 테스트와 다른 영역에서 돌아 전역 Date 를 바꿔도 닿지 않는다.
// 처음 tool.call 의 판정은 아직 10분이 안 지나 안 보내므로, 하트비트를 띄운 쪽은 타이머 경로(tick)뿐이다.
type OpenTool = { done: () => void; fail: () => void }
function longWorld(on: any, ageSec: number | undefined, failHeartbeat = false, reads = { n: 0 }, stateful = false, keyOut?: string) {
  // 상태 파일의 마지막 하트비트 시각은 시작 시각 기준 ageSec 초 전(음수면 그만큼 뒤) — 모의 시계 시작과 같은 시각을 쓴다.
  const state = ageSec === undefined ? undefined : 'WP-9\n' + (nowSec() - ageSec) + '\n'
  const calls = heartbeatWorld(on, state, failHeartbeat, reads, false, stateful, keyOut)
  const open: OpenTool[] = []
  on('tool.run', () => new Promise((resolve, reject) => {
    open.push({ done: () => resolve({ result: 'done' }), fail: () => reject(new Error('tool boom')) })
  }))
  return { calls, open, reads }
}
// 도구를 하나 걸어 두고 tool.run 에 닿을 때까지 비켜 준다. 반환한 done 은 호출 Promise(오류는 삼켜 둔다) — Promise 를 바로 돌려주면 async 함수가 기다려 버려 객체로 싼다.
async function startTool($: any, toolUseId?: string) {
  const p = $.tool.call({ tool: 'Bash', command: 'sleep 999', ...(toolUseId === undefined ? {} : { tool_use_id: toolUseId }) } as any)
  p.catch(() => {})
  await settle()
  return { done: p }
}
async function startSession($: any, on: any) {
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined })) // session.start 가 상태 줄을 갱신한다
  await $.session.start({ cwd: '/tmp', surface: null, isInteractive: false })
}
const beatCount = (calls: string[][]) => names(calls).filter((n) => n === 'gw-heartbeat').length
const TICK_SEC = 600
// 모의 시계를 sec 초 앞으로 보내고 뒤따르는 비동기 작업이 끝나게 비켜 준다.
async function advanceSec(sec: number) {
  await hbClock.advance(sec * 1000)
  await settle()
}
async function tickOnce(n = 1) {
  for (let i = 0; i < n; i++) await advanceSec(TICK_SEC)
}
// 걸어 둔 i 번째 도구를 끝내고 그 호출이 마무리될 때까지 기다린다.
async function finishTool(w: { open: OpenTool[] }, i: number, done: Promise<unknown>) {
  w.open[i].done()
  await done
}

test('tool.run 하트비트: 도구가 도는 동안 10분이 지나면 gw-heartbeat 를 한 번 띄운다', async ($, on) => {
  const w = longWorld(on, 100)
  await startSession($, on)
  const { done } = await startTool($)
  expect(beatCount(w.calls)).toBe(0) // 시작 직후에는 아직 10분 전
  await tickOnce()
  const beats = w.calls.filter((c) => c[0].endsWith('/gw-heartbeat'))
  expect(beats.length).toBe(1)
  expect(beats[0][1]).toBe('WP-9')
  await finishTool(w, 0, done)
})

test('tool.run 하트비트: 도는 도구가 없으면 타이머가 울려도 파일·스크립트를 건드리지 않는다', async ($, on) => {
  const w = longWorld(on, 700)
  await startSession($, on)
  await tickOnce(2)
  expect(w.reads.n).toBe(0)
  expect(names(w.calls)).not.toContain('gw-heartbeat')
  expect(names(w.calls)).not.toContain('gw-session-key')
})

test('tool.run 하트비트: 도구가 끝난 뒤에는 타이머가 하트비트를 보내지 않는다', async ($, on) => {
  const w = longWorld(on, 100)
  await startSession($, on)
  const { done } = await startTool($)
  await tickOnce()
  expect(beatCount(w.calls)).toBe(1)
  await finishTool(w, 0, done)
  await tickOnce(2)
  expect(beatCount(w.calls)).toBe(1)
})

test('tool.run 하트비트: 병렬 도구 둘 중 하나만 끝나도 계속 보내고, 둘 다 끝나야 멈춘다', async ($, on) => {
  const w = longWorld(on, 100)
  await startSession($, on)
  const { done: p1 } = await startTool($)
  const { done: p2 } = await startTool($)
  expect(w.open.length).toBe(2)
  await tickOnce()
  expect(beatCount(w.calls)).toBe(1)
  await finishTool(w, 0, p1)
  await tickOnce()
  expect(beatCount(w.calls)).toBe(2) // 하나가 남아 있으니 계속
  await finishTool(w, 1, p2)
  await tickOnce()
  expect(beatCount(w.calls)).toBe(2) // 둘 다 끝났으니 멈춤
})

test('tool.run 하트비트: 3시간 넘게 도는 도구는 하트비트를 멈춘다 (새 도구 시작을 본 tick 기준, 10분 단위)', async ($, on) => {
  const w = longWorld(on, 100)
  await startSession($, on)
  const { done } = await startTool($)
  // 첫 tick(600초)이 새 도구의 시작을 보고 그 시각을 기준으로 센다 — tick 19(11400초)까지 3시간 안, tick 20(12000초)부터 멈춘다.
  await tickOnce(20)
  expect(beatCount(w.calls)).toBe(19)
  await finishTool(w, 0, done)
})

test('tool.run 하트비트: 도구가 오류로 끝나도(next 가 던짐) 카운터가 내려간다', async ($, on) => {
  const w = longWorld(on, 100)
  await startSession($, on)
  const { done } = await startTool($)
  await tickOnce()
  expect(beatCount(w.calls)).toBe(1)
  w.open[0].fail()
  await done.catch(() => {})
  await tickOnce(2)
  expect(beatCount(w.calls)).toBe(1)
})

test('tool.run 하트비트: 상태 파일이 없으면(IDLE) 도는 도구가 있어도 보내지 않는다', async ($, on) => {
  const w = longWorld(on, undefined)
  await startSession($, on)
  const { done } = await startTool($)
  await tickOnce()
  expect(names(w.calls)).not.toContain('gw-heartbeat')
  await finishTool(w, 0, done)
})

test('tool.run 하트비트: 스크립트가 실패해도 도구는 그대로 진행한다', async ($, on) => {
  const w = longWorld(on, 700, true)
  await startSession($, on)
  const { done } = await startTool($)
  await tickOnce()
  w.open[0].done()
  const r: any = await done
  expect(r.result).toBe('done')
})

test('tool.run 하트비트: session.start 를 두 번 불러도(재등록) 타이머는 하나다', async ($, on) => {
  const w = longWorld(on, 100)
  await startSession($, on)
  await $.session.start({ cwd: '/tmp', surface: null, isInteractive: false })
  const { done } = await startTool($)
  await tickOnce()
  expect(beatCount(w.calls)).toBe(1)
  await finishTool(w, 0, done)
})

test('tool.run 하트비트: 마지막 하트비트가 9분 20초 전이어도 보낸다 — 타이머가 조금 일찍 울려 한 주기를 건너뛰지 않게(여유 60초)', async ($, on) => {
  // 마지막 하트비트 = 시작 + 40초. 100초에 도구를 걸고 타이머(600초)가 울릴 때 560초 전이다.
  const w = longWorld(on, -40)
  await startSession($, on)
  await advanceSec(100)
  const { done } = await startTool($)
  expect(beatCount(w.calls)).toBe(0) // 도구를 건 때(100초)는 60초 전이라 아직
  await advanceSec(500)
  expect(beatCount(w.calls)).toBe(1)
  await finishTool(w, 0, done)
})

test('tool.run 하트비트: 마지막 하트비트가 8분 20초 전이면 타이머가 울려도 보내지 않는다', async ($, on) => {
  const w = longWorld(on, -100)
  await startSession($, on)
  await advanceSec(100)
  const { done } = await startTool($)
  await advanceSec(500)
  expect(beatCount(w.calls)).toBe(0) // 500초 < 600 - 60
  await finishTool(w, 0, done)
})

test('tool.run 하트비트: 겹친 도구 — A 시작, 2시간 뒤 B 시작, A 끝, B 계속이면 B 시작 기준 3시간 뒤에 멈춘다', async ($, on) => {
  const w = longWorld(on, 100, false, { n: 0 }, true)
  await startSession($, on)
  const { done: pa } = await startTool($)
  await tickOnce(12) // 2시간(7200초) 뒤
  const { done: pb } = await startTool($)
  w.open[0].done()
  await pa
  // tick 13(7800초)이 B 의 시작을 보고 기준을 옮긴다 — A 시작(600초) 기준이면 tick 19(11400초) 뒤 멈췄을 것.
  await tickOnce(18) // tick 30 까지
  const before = beatCount(w.calls)
  expect(before).toBe(30) // 매 tick 하나씩 이어졌다(A 시작 3시간이 지나도 멈추지 않음)
  await tickOnce(1) // tick 31(18600초) = 7800 + 10800 — 아직 3시간 안
  expect(beatCount(w.calls)).toBe(31)
  await tickOnce(2) // tick 32(19200초) 부터 멈춤
  expect(beatCount(w.calls)).toBe(31)
  w.open[1].done()
  await pb
})

// WP-2369 리뷰 후속 ① — 중단(Esc)으로 next(e) 가 끝나지 않고 버려진 도구가 도는 것으로 남지 않게 메인 턴 끝에서 센 수를 비운다.
test('tool.run 하트비트: 메인 턴이 끝나면(중단 포함) 버려진 도구가 남긴 도구 수를 비워 쉬는 세션에 하트비트를 보내지 않는다', async ($, on) => {
  const w = longWorld(on, 100)
  on('turn.complete', (_$: any, e: any) => ({ text: e.answer }))
  await startSession($, on)
  const { done } = await startTool($) // 끝내지 않는다 — 중단으로 버려진 도구
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't1', reason: 'aborted' } as any)
  await settle()
  await tickOnce(3)
  expect(beatCount(w.calls)).toBe(0)
  w.open[0].done()
  await done
})

// 리뷰 후속 — 턴 끝이 비운 뒤 늦게 끝난 옛 도구의 finally 가 그새 시작한 새 도구의 기록을 깎으면 새 도구 동안 하트비트가 멈춘다.
test('tool.run 하트비트: 비운 뒤 늦게 끝난 옛 도구가 새 도구의 기록을 지우지 않는다', async ($, on) => {
  const w = longWorld(on, 100)
  on('turn.complete', (_$: any, e: any) => ({ text: e.answer }))
  await startSession($, on)
  const { done: oldDone } = await startTool($) // 중단으로 버려진 도구
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't1', reason: 'aborted' } as any)
  await settle()
  const { done: newDone } = await startTool($) // 새 턴의 긴 도구
  w.open[0].done() // 옛 도구의 finally 가 뒤늦게 온다
  await oldDone
  await tickOnce(1)
  expect(beatCount(w.calls)).toBe(1) // 새 도구는 아직 도는 것으로 센다
  await finishTool(w, 1, newDone)
})

// WP-2369 리뷰 후속(수정 요청) — tool_use_id 가 없어 시작 순번으로 기록한 도구는 session.end·start 가 순번을 되돌리면 리셋 뒤 새 도구와 id 가 겹친다.
// 옛 도구(seq-1)의 finally 가 새 도구(같은 seq-1)의 기록을 지워 tick 이 하트비트를 보내지 않으면 1시간 뒤 반응 없음으로 멈춘다.
test('tool.run 하트비트: 세션 리셋 뒤 id 없는 새 도구가 옛 도구와 같은 기록 id 를 쓰지 않는다', async ($, on) => {
  const w = longWorld(on, 100)
  on('session.end', (_$: any, e: any) => ({ sessionId: e.sessionId }))
  await startSession($, on)
  const { done: oldDone } = await startTool($, '') // id 없는 옛 도구 — 대체 id 는 시작 순번(시험 도구는 id 를 붙여 주므로 빈 문자열로 지운다)
  await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } })
  await $.session.start({ cwd: '/tmp', surface: null, isInteractive: false }) // /clear 뒤 새 세션 — 기록·타이머를 다시 만든다(훅은 이미 등록돼 있다)
  const { done: newDone } = await startTool($, '') // 같은 순번이 다시 나오면 안 된다
  w.open[0].done() // 옛 도구의 finally 가 뒤늦게 온다
  await oldDone
  await tickOnce(1)
  expect(beatCount(w.calls)).toBe(1) // 새 도구는 아직 도는 것으로 센다
  await finishTool(w, 1, newDone)
})

// 리뷰 후속 — 백그라운드 하위 에이전트의 긴 도구는 메인 턴이 끝나도 도는 것으로 센다.
test('tool.run 하트비트: 메인 턴 끝은 하위 에이전트가 부른 도구의 기록을 남긴다', async ($, on) => {
  const w = longWorld(on, 100)
  on('turn.complete', (_$: any, e: any) => ({ text: e.answer }))
  await startSession($, on)
  const p = $.tool.call({ tool: 'Bash', command: 'sleep 999', agentId: 'sub-1' } as any)
  p.catch(() => {})
  await settle()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  await settle()
  await tickOnce(1)
  expect(beatCount(w.calls)).toBe(1)
  w.open[0].done()
  await p
})

test('tool.run 하트비트: 하위 에이전트의 턴 끝은 도는 도구 수를 건드리지 않는다', async ($, on) => {
  const w = longWorld(on, 100)
  on('turn.complete', (_$: any, e: any) => ({ text: e.answer }))
  await startSession($, on)
  const { done } = await startTool($)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', agentId: 'sub-1', reason: 'answer' } as any)
  await settle()
  await tickOnce(1)
  expect(beatCount(w.calls)).toBe(1) // 도구는 아직 돌고 있다
  await finishTool(w, 0, done)
})

// WP-2369 리뷰 후속 ② — session.end 가 공용 타이머를 거둔다(끝난 세션의 옛 $ 로 타이머가 남지 않게).
test('tool.run 하트비트: session.end 뒤에는 타이머가 울려도 하트비트를 보내지 않는다', async ($, on) => {
  const w = longWorld(on, 100)
  on('session.end', (_$: any, e: any) => ({ sessionId: e.sessionId }))
  await startSession($, on)
  const { done } = await startTool($)
  await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } })
  await settle()
  await tickOnce(3)
  expect(beatCount(w.calls)).toBe(0)
  w.open[0].done()
  await done
})

// WP-2369 리뷰 후속 ③ — 판정 창은 $.clock.now() 하나로 센다(예전엔 tool.call 이 Date.now 로 따로 세어 모의·실제 시계가 어긋났다).
test('tool.call 하트비트: 판정 창은 $.clock.now 로 센다 — 시계가 10분 넘게 가면 다시 판정하고 그 안이면 건너뛴다', async ($, on) => {
  const calls = heartbeatWorld(on, 'WP-9\n' + (nowSec() - 700) + '\n', false, { n: 0 }, true, true)
  await startSession($, on)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await settle()
  expect(beatCount(calls)).toBe(1)
  await advanceSec(300)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await settle()
  expect(beatCount(calls)).toBe(1) // 300초 뒤 — 창 안
  await advanceSec(400)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await settle()
  expect(beatCount(calls)).toBe(2) // 마지막 판정 700초 뒤
})

// WP-2369 리뷰 후속 ④ — 세션 키를 못 찾는 세션(SDK·IDE)에서 tool.call 경로와 타이머 경로가 10분에 두 번 ps 를 훑지 않는다.
test('tool.run 하트비트: 세션 키를 못 찾으면 tool.call 경로가 훑은 직후의 첫 tick 은 다시 훑지 않는다', async ($, on) => {
  const w = longWorld(on, 100, false, { n: 0 }, false, '')
  await startSession($, on)
  await advanceSec(100)
  const { done } = await startTool($) // tool.call 경로가 100초에 한 번 훑는다
  const scans = () => names(w.calls).filter((n) => n === 'gw-session-key').length
  expect(scans()).toBe(1)
  await tickOnce(1) // 600초 — 훑은 지 500초(< 540)라 건너뛴다
  expect(scans()).toBe(1)
  await finishTool(w, 0, done)
})

test('tool.run 하트비트: 도는 도구가 있을 때 tick 이 600초 간격으로 울리면 하트비트는 주기마다 정확히 한 번이다', async ($, on) => {
  const w = longWorld(on, 100, false, { n: 0 }, true)
  await startSession($, on)
  const { done } = await startTool($)
  expect(beatCount(w.calls)).toBe(0) // 시작 직후(마지막 하트비트 100초 뒤)는 아직
  await tickOnce(1)
  expect(beatCount(w.calls)).toBe(1)
  await tickOnce(1)
  expect(beatCount(w.calls)).toBe(2)
  await tickOnce(1)
  expect(beatCount(w.calls)).toBe(3)
  await finishTool(w, 0, done)
})

test('tool.run 하트비트: 방금 tool.call 이 보낸 직후의 첫 tick(540초 미만)은 건너뛰고 그다음 tick 이 보낸다', async ($, on) => {
  const w = longWorld(on, 700, false, { n: 0 }, true)
  await startSession($, on)
  await advanceSec(100)
  const { done } = await startTool($) // 100초에 도구를 걸면 tool.call 경로가 먼저 보낸다(마지막 하트비트 800초 전)
  expect(beatCount(w.calls)).toBe(1)
  await advanceSec(500) // tick 1(600초) — 방금 보낸 지 500초 < 540초
  expect(beatCount(w.calls)).toBe(1)
  await tickOnce(1) // tick 2(1200초) — 1100초 지남
  expect(beatCount(w.calls)).toBe(2)
  await finishTool(w, 0, done)
})

// 무거운 테스트 잠금 감싸기(WP-2415) — tool.call 이 AI 신원 세션의 Bash 무거운 테스트 명령을 scripts/gw-test-lock 으로 감싸 넘기는지 본다.
// 셸 확인(sh -c 'command -v bash')은 process.run 으로 가로챈다 — bash 가 있으면 bash, 없거나 실패하면 sh.
const AI_ENV = { GENIA_WORKS_AS: 'ai-dev' }
function lockWorld(on: any, env: Record<string, string> = AI_ENV, bash: 'yes' | 'no' | 'fail' = 'yes') {
  mock.env(on, env)
  const shellChecks: string[][] = []
  on('process.run', (_$: any, e: any) => {
    const argv: string[] = e.argv
    if (argv[0] === 'sh' && argv[1] === '-c') {
      shellChecks.push(argv)
      if (bash === 'fail') throw new Error('spawn boom')
      return { value: bash === 'yes' ? { exitCode: 0, stdout: '/bin/bash\n', stderr: '' } : { exitCode: 1, stdout: '', stderr: '' } }
    }
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  const seen: any[] = []
  on('tool.call', (_$: any, e: any) => { seen.push(e); return { result: 'ran' } })
  return { seen, shellChecks }
}
test('AI 세션의 무거운 테스트 Bash 명령은 gw-test-lock 으로 감싸고 앞쪽 cd 는 밖에 둔다', async ($, on) => {
  const { seen } = lockWorld(on)
  await $.tool.call({ tool: 'Bash', command: 'cd apps/workplace-web && pnpm test' } as any)
  expect(seen[0].command).toMatch(/^cd apps\/workplace-web && '[^']*\/scripts\/gw-test-lock' bash -c 'pnpm test'$/)
})
test('셸 확인은 세션에 한 번 — bash 가 없으면 sh 로 감싼다', async ($, on) => {
  const { seen, shellChecks } = lockWorld(on, AI_ENV, 'no')
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test:e2e' } as any)
  expect(seen[0].command).toMatch(/gw-test-lock' sh -c 'pnpm test'$/)
  expect(seen[1].command).toMatch(/gw-test-lock' sh -c 'pnpm test:e2e'$/)
  expect(shellChecks.length).toBe(1)
})
test('셸 확인 실행이 실패하면 sh 로 감싼다', async ($, on) => {
  const { seen } = lockWorld(on, AI_ENV, 'fail')
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' } as any)
  expect(seen[0].command).toMatch(/gw-test-lock' sh -c 'pnpm test'$/)
})
test('GENIA_WORKS_AGENT_DIR 만 있는 세션도 AI 세션으로 감싼다', async ($, on) => {
  const { seen } = lockWorld(on, { GENIA_WORKS_AGENT_DIR: '/agents/ai-dev' })
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' } as any)
  expect(seen[0].command).toMatch(/gw-test-lock' bash -c 'pnpm test'$/)
})
test('사람 세션(AI 환경 변수 없음)은 무거운 테스트도 감싸지 않는다', async ($, on) => {
  const { seen, shellChecks } = lockWorld(on, {})
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' } as any)
  expect(seen[0].command).toBe('pnpm test')
  expect(shellChecks.length).toBe(0)
})
test('Bash 가 아닌 도구는 건드리지 않는다', async ($, on) => {
  const { seen } = lockWorld(on)
  // command 칸에 무거운 테스트 글이 있어도 Bash 가 아니면 감싸지 않는다.
  await $.tool.call({ tool: 'PowerShell', command: 'pnpm test' } as any)
  expect(seen[0].tool).toBe('PowerShell')
  expect(seen[0].command).toBe('pnpm test')
})
test('키 경로 거절이 감싸기보다 먼저다 — 거절하고 감싼 명령은 넘기지 않는다', async ($, on) => {
  const { seen } = lockWorld(on)
  // 키 경로 글은 나눠 이어 쓴다(이 파일을 다루는 도구 호출이 같은 거절 훅에 막히지 않게).
  const r: any = await $.tool.call({ tool: 'Bash', command: 'cat $HOME/.genia' + '-works/keys/a && pnpm test' } as any)
  expect(r.deny).toBeTruthy()
  expect(seen.length).toBe(0)
})
test('무거운 테스트가 아닌 명령·이미 잠근 명령·백그라운드 테스트는 그대로 넘긴다', async ($, on) => {
  const { seen } = lockWorld(on)
  const cmds = ['git commit -m "pnpm test"', "scripts/husky/run-locked.sh sh -c 'pnpm test'", 'pnpm test > out.log &']
  for (const command of cmds) await $.tool.call({ tool: 'Bash', command } as any)
  expect(seen.map((e) => e.command)).toEqual(cmds)
})
// 저장소 패턴(.genia/test-lock.json 의 heavyTestPatterns)이 더해진 명령도 감싼다. 파일은 루트마다 한 번만 읽는다. 없거나 깨졌으면 조용히 무시한다.
test('저장소의 .genia/test-lock.json 패턴에 맞는 명령도 감싸고 파일은 한 번만 읽는다', async ($, on) => {
  const { seen } = lockWorld(on)
  let reads = 0
  on('session.root', () => ({ value: '/repo' }))
  on('fs.read', (_$: any, e: any) => {
    if (e.path !== '/repo/.genia/test-lock.json') throw new Error('ENOENT')
    reads++
    return { value: JSON.stringify({ heavyTestPatterns: ['^pnpm manual:check$'] }) }
  })
  await $.tool.call({ tool: 'Bash', command: 'pnpm manual:check' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm manual:check' } as any)
  expect(seen[0].command).toMatch(/\/scripts\/gw-test-lock' bash -c 'pnpm manual:check'$/)
  expect(seen[1].command).toBe(seen[0].command)
  expect(reads).toBe(1)
})
test('저장소 패턴 파일이 없으면 기본 판정만 한다', async ($, on) => {
  const { seen } = lockWorld(on)
  on('session.root', () => ({ value: '/repo' }))
  on('fs.read', () => { throw new Error('ENOENT') })
  await $.tool.call({ tool: 'Bash', command: 'pnpm manual:check' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' } as any)
  expect(seen[0].command).toBe('pnpm manual:check')
  expect(seen[1].command).toMatch(/gw-test-lock' bash -c 'pnpm test'$/)
})
test('저장소 패턴 파일이 깨진 JSON 이면 무시하고 기본 판정만 한다', async ($, on) => {
  const { seen } = lockWorld(on)
  on('session.root', () => ({ value: '/repo' }))
  on('fs.read', () => ({ value: '{"heavyTestPatterns": ["^pnpm manual:check$"' }))
  await $.tool.call({ tool: 'Bash', command: 'pnpm manual:check' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' } as any)
  expect(seen[0].command).toBe('pnpm manual:check')
  expect(seen[1].command).toMatch(/gw-test-lock' bash -c 'pnpm test'$/)
})
test('세션 루트를 못 얻어도 기본 무거운 명령은 감싼다', async ($, on) => {
  const { seen } = lockWorld(on)
  on('session.root', () => { throw new Error('no root') })
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' } as any)
  expect(seen[0].command).toMatch(/gw-test-lock' bash -c 'pnpm test'$/)
})
// 감싼 명령은 잠금 대기도 Bash 시간 제한에 들어가므로 제한을 최대(600000ms)로 올린다 — 더 큰 값은 두고, 백그라운드 실행·감싸지 않은 명령은 건드리지 않는다.
test('감싼 명령은 Bash 시간 제한을 600000 으로 올리고 백그라운드·감싸지 않은 명령은 그대로 둔다', async ($, on) => {
  const { seen } = lockWorld(on)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test', timeout: 120000 } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test', timeout: 700000 } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test', run_in_background: true } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm lint', timeout: 120000 } as any)
  expect(seen.map((e) => e.timeout)).toEqual([600000, 600000, 700000, undefined, 120000])
  expect(seen[3].command).toMatch(/gw-test-lock' bash -c 'pnpm test'$/)
})
// 테스트 아닌 조각이 섞이면 감싸지 않는다 — 감싸면 git push 가 따옴표 안에 숨어 deny 규칙(Bash(git push:*))에 안 걸린다(WP-2415 리뷰 후속).
test('테스트 아닌 조각이 섞인 명령은 그대로 넘기고 출력 필터만 이은 테스트는 감싼다', async ($, on) => {
  const { seen } = lockWorld(on)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test && git push' } as any)
  await $.tool.call({ tool: 'Bash', command: 'pnpm test 2>&1 | tail -20' } as any)
  expect(seen[0].command).toBe('pnpm test && git push')
  expect(seen[1].command).toMatch(/gw-test-lock' bash -c 'pnpm test 2>&1 \| tail -20'$/)
})
test('파이프·그룹째 백그라운드로 보낸 테스트와 heredoc 은 감싸지 않는다', async ($, on) => {
  const { seen } = lockWorld(on)
  const cmds = ['pnpm test | tee log &', '{ pnpm test; } &', 'cat > run.sh <<EOF\npnpm test\nEOF']
  for (const command of cmds) await $.tool.call({ tool: 'Bash', command } as any)
  expect(seen.map((e) => e.command)).toEqual(cmds)
})
