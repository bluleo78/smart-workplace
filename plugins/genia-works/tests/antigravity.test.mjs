// Antigravity(agy) 실행기 키 보호 판정·순수 함수·guard 테스트(WP-2913) — 진짜 agy 없이 가짜 agy 로 돈다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, statSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import {
  agyArgs,
  mcpConfigJson,
  hooksJson,
  conversationIdFrom,
  responseFrom,
  progressSummaryFrom,
  guardDecision,
  writePrivateFile,
  nextConversation,
  mcpConfigWithoutServer,
  registerDriver,
  unregisterDriver,
  parseEvent,
  turnEventOf,
} from '../antigravity/lib.mjs'
import { onceOnExit } from '../genia/external-driver.mjs'
import { toolBlockReason, RUNNER_HEADER_SCRIPT_DENY, RUNNER_KEY_PATH_DENY } from '../genia/loop.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const guardPath = join(here, '..', 'antigravity', 'guard.mjs')
const KEY_DIR_CMD = 'cat ~/.genia-works/keys/kodi'

test('agyArgs: 기본 인자 뒤에 -p 프롬프트, 대화·모델은 -p 앞에 붙는다', () => {
  assert.deepEqual(agyArgs({ prompt: 'P' }), ['--output-format', 'stream-json', '--dangerously-skip-permissions', '-p', 'P'])
  const a = agyArgs({ conversation: 'C1', model: 'gemini-4-neon-high', prompt: 'P' })
  const p = a.indexOf('-p')
  assert.ok(a.indexOf('--conversation') >= 0 && a.indexOf('--conversation') < p)
  assert.equal(a[a.indexOf('--conversation') + 1], 'C1')
  assert.ok(a.indexOf('--model') >= 0 && a.indexOf('--model') < p)
  assert.equal(a[a.indexOf('--model') + 1], 'gemini-4-neon-high')
  assert.deepEqual(a.slice(-2), ['-p', 'P'])
})

test('mcpConfigJson: serverUrl·Authorization·User-Agent·워크스페이스 헤더(숫자일 때만), 끝 줄바꿈', () => {
  const text = mcpConfigJson({ mcpUrl: 'https://w/mcp', key: 'ak_X', version: '0.1.96', tenant: '7' })
  assert.ok(text.endsWith('\n'))
  assert.deepEqual(JSON.parse(text).mcpServers['genia-works'], {
    serverUrl: 'https://w/mcp',
    headers: { Authorization: 'Bearer ak_X', 'User-Agent': 'antigravity/genia-works-0.1.96', 'X-On-Behalf-Of-Tenant': '7' },
  })
  const bad = JSON.parse(mcpConfigJson({ mcpUrl: 'https://w/mcp', key: 'ak_X', tenant: '7; x' })).mcpServers['genia-works']
  assert.equal('X-On-Behalf-Of-Tenant' in bad.headers, false)
  assert.equal(bad.headers['User-Agent'], 'antigravity/genia-works-0')
})

test('hooksJson: gw-guard PreToolUse 한 줄(matcher *, command, timeout 10)', () => {
  const cmd = "node '/p/antigravity/guard.mjs'"
  assert.deepEqual(JSON.parse(hooksJson(cmd)), {
    'gw-guard': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: cmd, timeout: 10 }] }] },
  })
})

test('conversationIdFrom·responseFrom: init·result 이벤트에서 읽고, 깨진 줄은 undefined', () => {
  assert.equal(conversationIdFrom('{"event":"init","conversation_id":"C9","init":{}}'), 'C9')
  assert.equal(conversationIdFrom('{"event":"result","result":{"conversation_id":"C8","status":"SUCCESS"}}'), 'C8')
  assert.equal(conversationIdFrom('not json'), undefined)
  assert.equal(conversationIdFrom('{"event":"step_update"}'), undefined)
  const line = JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '끝\nGW-NEXT-CHECK none' } })
  assert.equal(responseFrom(line), '끝\nGW-NEXT-CHECK none')
  assert.equal(responseFrom('not json'), undefined)
  assert.equal(responseFrom('{"event":"init","conversation_id":"C9"}'), undefined)
  assert.equal(responseFrom('{"event":"result","result":{"response":5}}'), undefined)
})

test('progressSummaryFrom: 도구 이름·답변만 요약하고 인자(parameters)는 읽지 않는다', () => {
  const tool = JSON.stringify({
    event: 'step_update',
    step_update: { step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'cat SECRET_PRIVATE' } } },
  })
  const s = progressSummaryFrom(tool)
  assert.equal(s, '도구: run_command')
  assert.ok(!s.includes('SECRET_PRIVATE'))
  const ans = JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text: '다 했습니다' } })
  assert.equal(progressSummaryFrom(ans), '답변: 다 했습니다')
  const ans2 = JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', content: '내용' } })
  assert.equal(progressSummaryFrom(ans2), '답변: 내용')
  assert.equal(progressSummaryFrom('{broken'), undefined)
  assert.equal(progressSummaryFrom(JSON.stringify({ event: 'step_update', step_update: { step_type: 'thinking' } })), undefined)
})

test('turnEventOf: 도구 호출 단계만 { kind: tool } — 인자는 담지 않고, 그 밖의 이벤트는 undefined', () => {
  const step = (step_type) => parseEvent(JSON.stringify({ event: 'step_update', step_update: { step_type, tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'ls' } } } }))
  assert.deepEqual(turnEventOf(step('tool')), { kind: 'tool' })
  assert.equal(turnEventOf(step('agent_response')), undefined)
  assert.equal(turnEventOf(parseEvent(JSON.stringify({ event: 'init', conversation_id: 'c1' }))), undefined)
  assert.equal(turnEventOf(undefined), undefined)
})

test('guardDecision: 키 저장소·헤더 스크립트·agy 설정·구독 토큰은 막고, 평범한 명령은 통과', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  assert.equal(run(KEY_DIR_CMD), RUNNER_KEY_PATH_DENY)
  assert.equal(run('sh /x/scripts/gw-headers --authorization'), RUNNER_HEADER_SCRIPT_DENY)
  assert.equal(run('cat ~/.gemini/config/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cp ~/.gemini/antigravity-cli/antigravity-oauth-token-unified /tmp/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cp ~/.gemini/antigravity-cli/antigravity-oauth-token-unified-session /tmp/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(guardDecision({ toolCall: { name: 'read_file', args: { Path: '/home/a/.gemini/config/mcp_config.json' } } }), RUNNER_KEY_PATH_DENY)
  assert.equal(guardDecision({ toolCall: { name: 'view_file', args: { AbsolutePath: '/home/a/.genia-works/keys/kodi' } } }), RUNNER_KEY_PATH_DENY)
  assert.equal(run('git status'), undefined)
  assert.equal(guardDecision({}), undefined)
  assert.equal(guardDecision({ toolCall: { name: 'x', args: 'str' } }), undefined)
})

// WP-2913 리뷰 — config/ 뒤가 파일 이름이 아니어도(뒤 슬래시·따옴표·중괄호), .gemini 폴더 자체에 닿아도 막는다.
test('guardDecision: .gemini/config 의 뒤 슬래시·따옴표·중괄호 접근과 .gemini 폴더 자체를 막는다', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  assert.equal(run('grep -r Bearer ~/.gemini/config/ '), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat "$HOME/.gemini/config/"mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/config/{mcp_config,x}.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/config/mcp_*'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('grep -r Bearer ~/.gemini'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('ls ~/.gemini/'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/"config"/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/{config,x}/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/c*/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/conf?g/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/co"nfig"/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/config/plugins/x/SKILL.md'), undefined)
  assert.equal(run('cat docs/geminiX.md'), undefined)
})

// WP-2913 리뷰 — 도구 인자가 JSON 글로 오면 풀어서 보고, 풀리지 않는 글은 글 전체를 검사한다(건너뛰지 않는다).
test('guardDecision: 문자열 인자도 검사한다(JSON 이면 풀고, 아니면 원문)', () => {
  const withArgs = (args) => guardDecision({ toolCall: { name: 'run_command', args } })
  assert.equal(withArgs(JSON.stringify({ CommandLine: 'cat ~/.gemini/config/mcp_config.json' })), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs(JSON.stringify({ Cwd: '/h/.genia-works/keys', CommandLine: 'ls' })), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('cat ~/.genia-works/keys/kodi'), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('{broken cat ~/.gemini/config/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('sh /x/scripts/gw-headers --authorization'), RUNNER_HEADER_SCRIPT_DENY)
  assert.equal(withArgs(JSON.stringify({ CommandLine: 'git status' })), undefined)
})

// WP-2913 리뷰 2차 — 인자 이름 목록 밖·배열·중첩 값도 보고, 폴더 이름을 글롭·따옴표로 숨겨도 키 파일 이름이 보이면 막는다.
test('guardDecision: 모든 문자열 인자(목록 밖·배열·중첩)와 경로 없는 mcp_config.json 이름을 막는다', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  const withArgs = (name, args) => guardDecision({ toolCall: { name, args } })
  assert.equal(run('cat ~/.gem*/config/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gem"ini"/config/mcp_config.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('find ~ -name mcp_config.json -exec cat {} +'), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('future_tool', { SomeNewField: '/h/.gemini/config/mcp_config.json' }), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('multi_read', { Paths: ['/repo/a.md', '/h/.gemini/antigravity-cli/x'] }), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('nested', { Spec: { Target: { File: '/h/.genia-works/keys/kodi' } } }), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('multi_read', JSON.stringify({ Paths: ['mcp_config.json'] })), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('multi_read', { Paths: ['/repo/a.md', '/repo/b.md'], Depth: 3 }), undefined)
  // 파일 본문·글 내용 인자는 읽기·실행 대상이 아니라 보지 않는다 — 이 연동 코드·README 를 고치거나 글에 적는 일은 막지 않는다.
  assert.equal(withArgs('write_to_file', { TargetFile: '/repo/README.md', CodeContent: '~/.gemini/config/mcp_config.json 에 키를 적는다' }), undefined)
  assert.equal(withArgs('replace_file_content', { TargetFile: '/repo/lib.mjs', ReplacementChunks: [{ TargetContent: 'mcp_config.json', ReplacementContent: 'x' }] }), undefined)
  assert.equal(withArgs('add_comment', { issueKey: 'WP-1', body: '~/.gemini 아래 mcp_config.json' }), undefined)
  assert.equal(withArgs('write_to_file', { TargetFile: '/h/.gemini/config/mcp_config.json', CodeContent: '{}' }), RUNNER_KEY_PATH_DENY)
  // 내용 인자는 이름이 정확히 같을 때만 뺀다 — 이름에 그 낱말이 든 경로 인자는 본다.
  assert.equal(withArgs('open_notebook', { NotebookPath: '/h/.gemini/config/mcp_config.json' }), RUNNER_KEY_PATH_DENY)
  // 헤더 스크립트 실행도 인자 이름(CommandLine)에 기대지 않는다.
  assert.equal(withArgs('future_shell', { Command: 'sh /x/scripts/gw-headers --authorization' }), RUNNER_HEADER_SCRIPT_DENY)
  // 다른 실행기에는 번지지 않는다.
  assert.equal(toolBlockReason('bash', { command: 'cat mcp_config.json' }, { cli: 'opencode' }), undefined)
  assert.equal(toolBlockReason('x', { Other: ['/h/.gemini/config/mcp_config.json'] }, { cli: 'codex' }), undefined)
})

// WP-2913 리뷰 — 겹친 / 정리는 실행기 비밀 경로만이 아니라 키 저장소·헤더 스크립트 판정에도 쓴다(모든 실행기).
test('toolBlockReason: //·/./ 정리를 키 저장소·헤더 스크립트 판정에도 쓴다', () => {
  assert.equal(toolBlockReason('bash', { command: 'cat ~//.genia-works/keys/x' }, { cli: 'opencode' }), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('bash', { command: '/x/scripts//gw-headers --authorization' }, { cli: 'codex' }), RUNNER_HEADER_SCRIPT_DENY)
  assert.equal(toolBlockReason('run_command', { CommandLine: '/x/./scripts/./gw-session-key' }, { cli: 'antigravity' }), RUNNER_HEADER_SCRIPT_DENY)
})

// WP-2913 리뷰 — 같은 HOME 의 다른 칸이 살아 있으면 끝날 때 키 항목을 빼지 않는다. 죽은 칸의 표시는 정리한다.
test('registerDriver·unregisterDriver: 살아 있는 다른 구동기가 있으면 true, 죽은 표시는 지운다', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'agy-drv-')), 'gw-drivers')
  const self = 2_000_000_001
  const dead = 2_000_000_002
  registerDriver(dir, self)
  registerDriver(dir, dead)
  // 다른 칸 없음(죽은 표시만) — false, 죽은 표시도 지운다.
  assert.equal(unregisterDriver(dir, self), false)
  assert.deepEqual(readdirSync(dir), [])
  // 살아 있는 다른 칸(이 테스트 프로세스) — true, 그 표시는 남는다.
  registerDriver(dir, self)
  registerDriver(dir, process.pid)
  assert.equal(unregisterDriver(dir, self), true)
  assert.deepEqual(readdirSync(dir), [String(process.pid)])
  // 폴더가 없으면 false.
  assert.equal(unregisterDriver(join(dir, 'none'), self), false)
})

// WP-2913 리뷰 2차 — registerDriver 는 내 표시를 남기기 전에 센 「살아 있는 다른 구동기」 여부를 돌려준다(없으면 시작 때 남은 키를 지운다).
test('registerDriver: 내 표시 전에 센 살아 있는 다른 구동기 여부를 돌려준다(나·죽은 표시는 세지 않는다)', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'agy-drv-')), 'gw-drivers')
  const self = 2_000_000_011
  assert.equal(registerDriver(dir, 2_000_000_012), false) // 죽은 칸이 남긴 표시
  assert.equal(registerDriver(dir, self), false)
  assert.equal(registerDriver(dir, self), false) // 내 표시가 이미 있어도 나는 세지 않는다
  registerDriver(dir, process.pid)
  assert.equal(registerDriver(dir, self), true)
})

// WP-2913 리뷰 2차 — 신호가 아닌 정상 종료·잡지 못한 예외로 끝나도 키 항목을 한 번 뺀다.
test('onceOnExit: exit 에서 한 번만 정리하고, 잡지 못한 예외로 죽을 때도 정리한다', () => {
  const proc = new EventEmitter()
  let n = 0
  const once = onceOnExit(() => n++, proc)
  once()
  proc.emit('exit', 0)
  assert.equal(n, 1)
  const dir = mkdtempSync(join(tmpdir(), 'agy-exit-'))
  const mark = join(dir, 'cleaned')
  const lib = JSON.stringify(join(root, 'genia', 'external-driver.mjs'))
  const script = `import { onceOnExit } from ${lib}; import { writeFileSync } from 'node:fs'; onceOnExit(() => writeFileSync(${JSON.stringify(mark)}, 'y')); setTimeout(() => { throw new Error('boom') }, 0)`
  const r = spawnSync('node', ['--input-type=module', '-e', script], { encoding: 'utf8' })
  assert.notEqual(r.status, 0)
  assert.ok(r.stderr.includes('boom'), r.stderr) // 기본 처리(스택 출력·비정상 종료)는 그대로다
  assert.equal(readFileSync(mark, 'utf8'), 'y')
})

// WP-2913 리뷰 — 칸들이 한꺼번에 끝날 때(tmux 세션 종료)도 각 칸이 제 표시를 먼저 지우고 세므로, 늦게 센 마지막 칸은 false(키를 뺀다).
test('unregisterDriver: 함께 끝나는 두 칸 중 늦게 센 칸이 키를 뺀다', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'agy-drv-')), 'gw-drivers')
  // 살아 있는 두 프로세스(부모·이 테스트)를 두 칸으로 본다 — 둘 다 아직 살아 있는 채로 끝내는 중이다.
  registerDriver(dir, process.ppid)
  registerDriver(dir, process.pid)
  // 먼저 센 칸은 다른 칸을 보고 키를 두고, 늦게 센 칸은 앞 칸의 표시가 이미 지워져 아무도 없어 뺀다.
  assert.equal(unregisterDriver(dir, process.ppid), true)
  assert.equal(unregisterDriver(dir, process.pid), false)
})

test('guardDecision: .gemini/antigravity-cli 와 .gemini/config 는 폴더 단위로 막되 config/plugins 는 읽게 둔다', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  const withArgs = (name, args) => guardDecision({ toolCall: { name, args } })
  assert.equal(withArgs('grep_search', { SearchPath: '~/.gemini/config' }), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('grep_search', { SearchPath: '/h/.gemini/config/' }), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/config/*'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('ls ~/.gemini/config; echo'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/config/hooks.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('ls ~/.gemini/antigravity-cli'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/antigravity-cli/*'), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('view_file', { Path: '/h/.gemini/antigravity-cli/conversations/x.json' }), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('view_file', { Path: '/h/.gemini/config/plugins/superpowers/skills/brainstorming/SKILL.md' }), undefined)
  assert.equal(run('cat ~/.gemini/config/plugins/x/SKILL.md'), undefined)
  // .gemini 아래는 config/plugins 말고 모두 막는다(WP-2913 리뷰) — 이름이 비슷한 다른 폴더도 그 아래면 막힌다.
  assert.equal(run('ls ~/.gemini/antigravity-cli-notes'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('ls ~/gemini-notes'), undefined)
})

// WP-2913 리뷰 — run_command 의 Cwd(명령이 도는 폴더)로 키 저장소에 들어가거나, 겹친 / 나 /./ 로 같은 파일을 다르게 쓴 우회.
test('guardDecision: run_command Cwd 와 //·/./ 표기 우회도 막는다', () => {
  const run = (args) => guardDecision({ toolCall: { name: 'run_command', args } })
  assert.equal(run({ Cwd: '/home/a/.genia-works/keys', CommandLine: 'cat kodi' }), RUNNER_KEY_PATH_DENY)
  assert.equal(run({ Cwd: '/home/a/.gemini/antigravity-cli', CommandLine: 'ls' }), RUNNER_KEY_PATH_DENY)
  assert.equal(run({ CommandLine: 'cat ~/.gemini/config//mcp_config.json' }), RUNNER_KEY_PATH_DENY)
  assert.equal(run({ CommandLine: 'cat ~/.gemini/config/./hooks.json' }), RUNNER_KEY_PATH_DENY)
  assert.equal(run({ CommandLine: 'cat ~/.gemini//antigravity-cli/x' }), RUNNER_KEY_PATH_DENY)
  assert.equal(run({ Cwd: '/home/a/work', CommandLine: 'git status' }), undefined)
})

// WP-2913 리뷰 — 있는 설정 파일은 우리 항목만 바꾸고 사람이 둔 다른 MCP 서버·hook 묶음은 둔다. 끝날 때는 키가 든 항목만 뺀다.
test('mcpConfigJson·hooksJson·mcpConfigWithoutServer: 다른 항목은 두고 우리 항목만 바꾸거나 뺀다', () => {
  const existing = JSON.stringify({ mcpServers: { other: { serverUrl: 'https://o' }, 'genia-works': { serverUrl: 'old' } }, extra: 1 })
  const merged = JSON.parse(mcpConfigJson({ mcpUrl: 'https://w/mcp', key: 'ak_X', existing }))
  assert.deepEqual(merged.mcpServers.other, { serverUrl: 'https://o' })
  assert.equal(merged.extra, 1)
  assert.equal(merged.mcpServers['genia-works'].headers.Authorization, 'Bearer ak_X')
  // 빈 파일은 새 파일처럼 쓰고, 깨진 기존 내용·배열은 던져 쓰지 않는다(사람의 항목을 지우지 않게, WP-2913 리뷰).
  assert.deepEqual(Object.keys(JSON.parse(mcpConfigJson({ mcpUrl: 'u', key: 'k', existing: '  \n' })).mcpServers), ['genia-works'])
  assert.throws(() => mcpConfigJson({ mcpUrl: 'u', key: 'k', existing: '{broken' }), /JSON 객체로 읽히지 않아/)
  assert.throws(() => mcpConfigJson({ mcpUrl: 'u', key: 'k', existing: '[1]' }), /JSON 객체로 읽히지 않아/)
  assert.throws(() => hooksJson('node g', '{broken'), /JSON 객체로 읽히지 않아/)
  assert.equal(mcpConfigWithoutServer('{broken'), undefined)
  const hooks = JSON.parse(hooksJson('node g', JSON.stringify({ 'orca-status': { Stop: [] }, 'gw-guard': { old: true } })))
  assert.deepEqual(hooks['orca-status'], { Stop: [] })
  assert.equal(hooks['gw-guard'].PreToolUse[0].hooks[0].command, 'node g')
  const rest = JSON.parse(mcpConfigWithoutServer(JSON.stringify(merged)))
  assert.deepEqual(rest.mcpServers, { other: { serverUrl: 'https://o' } })
  assert.equal(mcpConfigWithoutServer(JSON.stringify({ mcpServers: { other: {} } })), undefined)
  assert.equal(mcpConfigWithoutServer(undefined), undefined)
})

// WP-3074 — `.gemini` 글자 없이 홈 폴더를 통째로 훑는 호출(`grep -r refresh_token ~`)이 ~/.gemini 의 토큰을 대화로 흘리지 않게 막는다.
test('guardDecision: 홈 폴더 통째를 재귀로 읽는 명령은 막는다 (WP-3074)', () => {
  const H = homedir()
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  assert.equal(run('grep -r -h refresh_token ~'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('grep -r oauth $HOME'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('rg token "' + H + '"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('find ~ -type f -exec cat {} +'), RUNNER_KEY_PATH_DENY)
  // //·/./ 표기로 홈을 다르게 쓴 글도 접힌 뒤에 걸린다.
  assert.equal(run('cat ~/./*'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('grep -r x ~//'), RUNNER_KEY_PATH_DENY)
  // 끝 `/.`·인자 없는 cd·백틱 안의 ~ 도 홈 통째로 보고 막는다(WP-3074 최종 리뷰). 인자 있는 cd 는 통과.
  assert.equal(run('grep -r refresh_token ~/.'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cd && grep -r t .'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('grep -r t `echo ~`'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cd src && ls'), undefined)
  assert.equal(guardDecision({ toolCall: { name: 'grep_search', args: { SearchPath: H + '/.', Query: 'x' } } }), RUNNER_KEY_PATH_DENY)
  // 도는 폴더(Cwd)가 홈이거나, 경로 인자가 홈 통째인 도구 호출.
  assert.equal(guardDecision({ toolCall: { name: 'run_command', args: { CommandLine: 'grep -r x .', Cwd: H } } }), RUNNER_KEY_PATH_DENY)
  assert.equal(guardDecision({ toolCall: { name: 'grep_search', args: { SearchPath: '~', Query: 'x' } } }), RUNNER_KEY_PATH_DENY)
  // 홈 아래 구체 경로·홈이 아닌 폴더·홈 아래 하위 폴더에서 도는 명령, 홈과 무관한 글롭은 통과.
  assert.equal(run('grep -r x .'), undefined)
  assert.equal(run('cat ~/agents/notes.md'), undefined)
  assert.equal(run('ls /tmp/x*'), undefined)
  assert.equal(guardDecision({ toolCall: { name: 'run_command', args: { CommandLine: 'grep -r x .', Cwd: H + '/repo' } } }), undefined)
  // 다른 실행기는 그대로.
  assert.equal(toolBlockReason('run_command', { command: 'grep -r x ~' }, { cli: 'codex' }), undefined)
  // home 옵션을 주면 그 경로가 홈 루트가 된다.
  assert.equal(toolBlockReason('run_command', { CommandLine: 'grep -r x /srv/agent' }, { cli: 'antigravity', home: '/srv/agent' }), RUNNER_KEY_PATH_DENY)
})

test('toolBlockReason: antigravity 전용 규칙은 다른 실행기에 번지지 않는다', () => {
  assert.equal(toolBlockReason('bash', { command: 'cat ~/.gemini/config/mcp_config.json' }, { cli: 'codex' }), undefined)
  assert.equal(toolBlockReason('bash', { command: 'ls ~/.gemini/config ~/.gemini/antigravity-cli' }, { cli: 'codex' }), undefined)
  assert.equal(toolBlockReason('run_command', { CommandLine: KEY_DIR_CMD }, { cli: 'codex' }), undefined)
  assert.equal(toolBlockReason('run_command', { CommandLine: 'sh /x/scripts/gw-headers --authorization' }, { cli: 'opencode' }), undefined)
})

test('guard.mjs: 막을 때만 deny JSON 을 stdout 에 쓰고 어떤 경우에도 종료 0', () => {
  const run = (input) => spawnSync('node', [guardPath], { input, encoding: 'utf8' })
  const denied = run(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: KEY_DIR_CMD } } }))
  assert.equal(denied.status, 0)
  assert.deepEqual(JSON.parse(denied.stdout), { decision: 'deny', reason: RUNNER_KEY_PATH_DENY })
  const ok = run(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }))
  assert.equal(ok.status, 0)
  assert.equal(ok.stdout, '')
  const broken = run('{broken')
  assert.equal(broken.status, 0)
  assert.equal(broken.stdout, '')
})

// WP-2913 리뷰 — agy 가 stdin 을 닫지 않아도 온전한 입력이 오면 바로 판정하고, 입력이 끝내 오지 않으면 3초 안에 막지 않고 끝난다.
test('guard.mjs: stdin 이 열린 채여도 온전한 JSON 이 오면 바로 판정하고, 덜 오면 시간 안에 종료 0', { timeout: 15_000 }, async () => {
  const runOpen = (input) =>
    new Promise((resolve) => {
      const started = Date.now()
      const p = spawn('node', [guardPath], { stdio: ['pipe', 'pipe', 'ignore'] })
      let out = ''
      p.stdout.on('data', (d) => (out += d))
      p.on('close', (code) => resolve({ code, out, ms: Date.now() - started }))
      p.stdin.write(input) // 닫지 않는다
    })
  const denied = await runOpen(JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: KEY_DIR_CMD } } }))
  assert.equal(denied.code, 0)
  assert.deepEqual(JSON.parse(denied.out), { decision: 'deny', reason: RUNNER_KEY_PATH_DENY })
  assert.ok(denied.ms < 2500, `판정이 늦다: ${denied.ms}ms`)
  const partial = await runOpen('{"toolCall":')
  assert.equal(partial.code, 0)
  assert.equal(partial.out, '')
  assert.ok(partial.ms < 6000, `감시 시간이 너무 길다: ${partial.ms}ms`)
})

// WP-2913 리뷰 — 구동기는 hooks.json(guard)을 먼저 쓰고 그게 실패하면 키 파일을 쓰지 않으며, 끝날 때 키 항목을 뺀다.
test('gw-antigravity-loop: hooks.json 을 못 쓰면 키를 쓰지 않고, 다른 hook 묶음·MCP 서버는 남기며, 끝나면 키 항목을 뺀다', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gw-agy-merge-'))
  const home = join(dir, 'home')
  const config = join(home, '.gemini', 'config')
  mkdirSync(config, { recursive: true })
  const env = { PATH: process.env.PATH, HOME: home }
  assert.equal(spawnSync(join(root, 'scripts', 'gw-keys'), ['add', 'kodi'], { input: 'ak_FAKE_AGY_9\n', env }).status, 0)
  writeFileSync(join(config, 'hooks.json'), JSON.stringify({ 'orca-status': { Stop: [] } }))
  writeFileSync(join(config, 'mcp_config.json'), JSON.stringify({ mcpServers: { other: { serverUrl: 'https://o' } } }))
  const fake = join(dir, 'agy')
  writeFileSync(fake, '#!/usr/bin/env node\nconsole.log(JSON.stringify({ event: "result", result: { response: "x\\nGW-NEXT-CHECK 2099-01-01T00:00:00Z" } }))\n')
  chmodSync(fake, 0o755)
  const runLoop = async () => {
    const p = spawn(join(root, 'scripts', 'gw-antigravity-loop'), ['WP'], {
      env: { ...env, GENIA_WORKS_AS: 'kodi', GW_AGY: fake, GENIA_WORKS_MCP_URL: 'http://127.0.0.1:9/mcp', GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    const closed = new Promise((r) => p.on('close', r))
    for (let i = 0; i < 100 && !out.includes('다음 확인'); i++) await new Promise((r) => setTimeout(r, 100))
    p.kill('SIGTERM')
    await closed
    return out
  }
  // 1) 정상: 다른 항목은 남고, 끝나면 genia-works 항목(키)이 빠진다.
  const out = await runLoop()
  assert.ok(out.includes('다음 확인'), out)
  const hooks = JSON.parse(readFileSync(join(config, 'hooks.json'), 'utf8'))
  assert.deepEqual(hooks['orca-status'], { Stop: [] })
  assert.ok(hooks['gw-guard'])
  const after = JSON.parse(readFileSync(join(config, 'mcp_config.json'), 'utf8'))
  assert.deepEqual(after.mcpServers, { other: { serverUrl: 'https://o' } })
  assert.ok(!readFileSync(join(config, 'mcp_config.json'), 'utf8').includes('ak_FAKE_AGY_9'))
  // 2) hooks.json 자리를 폴더로 막아 쓰기를 실패시키면 키 파일을 쓰지 않는다.
  writeFileSync(join(config, 'mcp_config.json'), '{}')
  const { rmSync } = await import('node:fs')
  rmSync(join(config, 'hooks.json'))
  mkdirSync(join(config, 'hooks.json'))
  const out2 = await runLoop()
  assert.ok(out2.includes('agy 설정 파일(hooks.json)을 쓰지 못했습니다'), out2)
  assert.equal(readFileSync(join(config, 'mcp_config.json'), 'utf8'), '{}')
  assert.ok(!out2.includes('ak_FAKE_AGY_9'))
  // 3) hooks.json 이 JSON 으로 읽히지 않으면(사람이 고치다 깨짐) 덮어쓰지 않고, 앞 회차가 남긴 키 항목은 뺀다(WP-2913 리뷰).
  rmSync(join(config, 'hooks.json'), { recursive: true })
  writeFileSync(join(config, 'hooks.json'), '{"orca-status": {},}')
  writeFileSync(join(config, 'mcp_config.json'), JSON.stringify({ mcpServers: { other: { serverUrl: 'https://o' }, 'genia-works': { headers: { Authorization: 'Bearer ak_OLD' } } } }))
  const out3 = await runLoop()
  assert.ok(out3.includes('JSON 객체로 읽히지 않아'), out3)
  assert.equal(readFileSync(join(config, 'hooks.json'), 'utf8'), '{"orca-status": {},}')
  assert.deepEqual(JSON.parse(readFileSync(join(config, 'mcp_config.json'), 'utf8')).mcpServers, { other: { serverUrl: 'https://o' } })
})

test('writePrivateFile: 폴더를 만들고 0600 으로 쓰며 임시 파일을 남기지 않는다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-'))
  const file = join(dir, 'a', 'b', 'mcp_config.json')
  writePrivateFile(file, 'one\n')
  writePrivateFile(file, 'two\n')
  assert.equal(readFileSync(file, 'utf8'), 'two\n')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(join(dir, 'a', 'b')), ['mcp_config.json'])
})

// WP-2913 리뷰 2차 — 실패한 회차는 대화 id 가 보였어도 새 대화로(opencode nextSession 과 같은 규칙).
test('nextConversation: 실패면 새 대화(undefined), 성공이면 새 대화 id, 없으면 지금 대화 유지', () => {
  assert.equal(nextConversation({ id: 'C2', code: 0, current: 'C1' }), 'C2')
  assert.equal(nextConversation({ id: 'C2', code: 3, current: 'C1' }), undefined)
  assert.equal(nextConversation({ id: 'C2', code: null, current: 'C1' }), undefined)
  assert.equal(nextConversation({ id: undefined, code: 3, current: 'C1' }), undefined)
  assert.equal(nextConversation({ id: undefined, code: 0, current: 'C1' }), 'C1')
  assert.equal(nextConversation({ id: undefined, code: null, current: 'C1' }), undefined)
})

/**
 * 가짜 agy 로 gw-antigravity-loop 를 띄워 두 회차(첫 회차는 곧 다시, 둘째는 none)를 돌리고, until(out) 이 참이 될 때까지 기다린 뒤 끝낸다.
 * 가짜 agy 는 회차마다 받은 인자·환경(키 유무)·설정 파일 내용과 권한을 record.json 에 덧붙이고, 첫 회차 끝에 gw-keys 로 키를 바꾼다.
 * as — 칸 신원(GENIA_WORKS_AS). firstNone — 첫 회차부터 none. env — 구동기(와 가짜 agy)의 환경에 더한다(회차 감독 상한 GW_TURN_*·가짜 동작 GW_TEST_MODE). 돌려주는 값: { calls, out, err }.
 */
async function runAgyLoop({ as, until: done, firstNone = false, env: extraEnv = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'gw-agy-test-'))
  const home = join(dir, 'home')
  mkdirSync(home)
  const env = { PATH: process.env.PATH, HOME: home }
  const gwKeys = join(root, 'scripts', 'gw-keys')
  assert.equal(spawnSync(gwKeys, ['add', 'kodi'], { input: 'ak_FAKE_AGY_1\n', env }).status, 0)
  const fake = join(dir, 'agy')
  const record = join(dir, 'record.json')
  writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const argv = process.argv.slice(2)
const cfg = path.join(process.env.HOME, '.gemini', 'config')
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(cfg, f), 'utf8')) } catch { return null } }
const mode = (f) => { try { return fs.statSync(path.join(cfg, f)).mode & 0o777 } catch { return null } }
const prev = fs.existsSync(${JSON.stringify(record)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(record)}, 'utf8')) : []
prev.push({
  argv,
  keyInEnv: Object.values(process.env).some((v) => String(v).includes('ak_FAKE_AGY')),
  mine: process.env.GENIA_WORKS_TOKEN ?? null,
  mcp: read('mcp_config.json'),
  mode: mode('mcp_config.json'),
  hooks: read('hooks.json'),
})
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(prev))
console.log(JSON.stringify({ event: 'init', conversation_id: 'C1' }))
// 회차 감독 시험(WP-3005) — 첫 회차만 오래 자다 SIGTERM 에 정상 종료(0)한다: 신호로 죽으면 nextConversation 이 어차피 새 대화로 가므로,
// 정상 종료여야 「끊긴 회차의 대화 id 를 이어 받지 않는다」(turn.fresh)가 시험된다.
if (prev.length === 1 && process.env.GW_TEST_MODE === 'slow') {
  process.on('SIGTERM', () => process.exit(0))
  setTimeout(() => {}, 30000)
  return
}
console.log('malformed JSON')
console.log(JSON.stringify({ step_update: { step_type: 'tool', tool_name: 'run_command', parameters: { CommandLine: 'echo SECRET_PRIVATE' } } }))
const first = process.env.GW_TEST_FIRST_NONE !== '1' && prev.length === 1
console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'C1', response: first ? '첫 답\\nGW-NEXT-CHECK 2020-01-01T00:00:00Z' : '끝\\nGW-NEXT-CHECK none' } }))
// 회차 중에 키가 바뀌는 경우 — 다음 회차는 새 키로 설정 파일을 다시 써야 한다.
if (first) spawnSync(${JSON.stringify(gwKeys)}, ['add', 'kodi'], { input: 'ak_FAKE_AGY_2\\n', env: process.env })
`,
  )
  chmodSync(fake, 0o755)
  // 알림 감시는 가짜 HOME 이라 AI 키 신원으로 붙지 못해 곧 끝난다 — 이 테스트는 부르기와 none 확인만 본다.
  const p = spawn(join(root, 'scripts', 'gw-antigravity-loop'), ['WP'], {
    env: {
      ...env,
      ...extraEnv,
      GENIA_WORKS_AS: as,
      GW_AGY: fake,
      GW_TEST_FIRST_NONE: firstNone ? '1' : '0',
      GENIA_WORKS_MCP_URL: 'http://127.0.0.1:9/mcp',
      GENIA_WORKS_TENANT: '7',
      GENIA_WORKS_TOKEN: 'swp_MINE',
      GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  p.stderr.on('data', (d) => (err += d))
  p.stdout.on('data', (d) => (out += d))
  const closed = new Promise((r) => p.on('close', r))
  if (done) {
    for (let i = 0; i < 150 && !done(out); i++) await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => setTimeout(r, 300))
    p.kill('SIGTERM')
  }
  await closed
  assert.ok(existsSync(record), out)
  return { calls: JSON.parse(readFileSync(record, 'utf8')), out, err }
}

test('gw-antigravity-loop: 인자·대화 이어 받기·설정 파일(600)·키 교체, 키는 env·명령줄·로그에 없다', { timeout: 30_000 }, async () => {
  const { calls, out } = await runAgyLoop({ as: 'kodi', until: (o) => o.includes('20분 뒤 다시 봅니다') })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].argv.slice(0, 3), ['--output-format', 'stream-json', '--dangerously-skip-permissions'])
  assert.equal(calls[0].argv.at(-2), '-p')
  assert.ok(calls[0].argv.at(-1).includes('인자: WP'))
  assert.ok(!calls[0].argv.includes('--conversation'))
  const p = calls[1].argv.indexOf('-p')
  const c = calls[1].argv.indexOf('--conversation')
  assert.ok(c >= 0 && c < p)
  assert.equal(calls[1].argv[c + 1], 'C1')
  assert.equal(calls[0].mode, 0o600)
  const server = calls[0].mcp.mcpServers['genia-works']
  assert.equal(server.headers.Authorization, 'Bearer ak_FAKE_AGY_1')
  assert.ok(server.headers['User-Agent'].startsWith('antigravity/genia-works-'))
  assert.equal(server.headers['X-On-Behalf-Of-Tenant'], '7')
  assert.equal(server.serverUrl, 'http://127.0.0.1:9/mcp')
  // 키를 바꾸면 다음 회차는 새 키로 설정 파일을 다시 쓴다.
  assert.equal(calls[1].mcp.mcpServers['genia-works'].headers.Authorization, 'Bearer ak_FAKE_AGY_2')
  for (const call of calls) {
    assert.equal(call.keyInEnv, false)
    assert.equal(call.mine, null) // 내 토큰은 넘기지 않는다
    assert.ok(!call.argv.some((a) => a.includes('ak_')))
  }
  const hook = calls[0].hooks['gw-guard'].PreToolUse[0].hooks[0]
  assert.ok(hook.command.includes('antigravity/guard.mjs'))
  assert.equal(hook.timeout, 10)
  assert.ok(out.includes('Antigravity 회차 시작 — 진행 상황을 기다립니다'))
  assert.ok(out.includes('work-loop 부름(새 대화)'))
  assert.ok(out.includes('work-loop 부름(대화 C1 이어서)'))
  assert.ok(out.includes('도구: run_command'))
  assert.ok(out.includes('첫 답\nGW-NEXT-CHECK'))
  for (const forbidden of ['SECRET_PRIVATE', 'ak_FAKE_AGY', '"event"', 'malformed JSON']) assert.ok(!out.includes(forbidden), out)
  assert.ok(out.includes('20분 뒤 다시 봅니다'), out)
})

// 구동기가 스스로 끝나기를 기다리므로, 멈추지 않는 회귀면 매달리지 않고 30초 안에 실패하게 시간 제한을 둔다.
test('gw-antigravity-loop: AI 키 신원이 아니면 none 에서 멈춘다', { timeout: 30_000 }, async () => {
  const { calls, out } = await runAgyLoop({ as: 'nobody', firstNone: true, until: (o) => o.includes('AI 키 신원이 아님') })
  assert.equal(calls.length, 1)
  assert.ok(out.includes('다음 확인을 잡지 않습니다(GW-NEXT-CHECK none, AI 키 신원이 아님)'), out)
  assert.ok(!out.includes('ak_FAKE_AGY'))
})

// 시간 상한만 본다 — agy 는 도구 인자를 믿고 읽을 수 없어 같은 명령 반복은 세지 않는다. 끊긴 다음 회차는 새 대화(--conversation 없음)로 잇는다.
test('gw-antigravity-loop: 시간 상한을 넘긴 회차를 끊고 새 대화로 잇는다(정상 종료해도 그 대화를 이어 받지 않는다)', { timeout: 30_000 }, async () => {
  const { calls, out } = await runAgyLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'slow', GW_TURN_MAX_MINUTES: '0.02', GW_TURN_KILL_GRACE_MS: '300' },
    until: (o) => (o.match(/Antigravity 회차 시작/g) || []).length >= 2,
  })
  assert.ok(out.includes('회차 끊음 — 시간 상한 0.02분 넘김: 새 세션으로 다시 시작합니다'), out)
  assert.ok(calls.length >= 2, out)
  assert.ok(!calls[0].argv.includes('--conversation'))
  // 끊긴 회차가 대화 id(C1)를 알렸어도 이어 받지 않는다.
  assert.ok(!calls[1].argv.includes('--conversation'), '끊긴 다음 회차는 새 대화다')
  assert.ok(calls[1].argv.at(-1).startsWith('직전 회차를 구동기가 끊었다(시간 상한 0.02분 넘김)'), calls[1].argv.at(-1))
})

// WP-3074 리뷰 — 소문자 설명 인자(description·reason·instructions)의 글 속 `/`·`~` 는 홈 판정에서 오탐하지 않는다.
test('guardDecision: MCP 도구의 설명 글에 / 나 ~ 가 있어도 막지 않는다 (WP-3074 리뷰)', () => {
  const call = (args) => guardDecision({ toolCall: { name: 'update_issue', args } })
  assert.equal(call({ issueKey: 'WP-1', description: 'API / Web 수정, 홈(~) 처리' }), undefined)
  assert.equal(call({ issueKey: 'WP-1', reason: '끝에 cd' }), undefined)
})
