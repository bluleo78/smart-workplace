// Antigravity(agy) 실행기 키 보호 판정·순수 함수·guard 테스트(WP-2913) — 진짜 agy 없이 가짜 agy 로 돈다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, statSync, readFileSync, readdirSync, realpathSync, symlinkSync, linkSync, rmSync } from 'node:fs'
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

// WP-3055 — agy 가 긴 도구 출력을 돌려 두는 파일(.system_generated/steps/<n>/output.txt)은 읽게 두고, 키 저장소는 그대로 막는다.
// 최종 리뷰: 허용은 판정 때 실제 일반 파일(링크 아님)일 때만 듣는다 — 임시 HOME 아래에 진짜 파일을 만들어 시험한다.
test('guardDecision: agy 도구 출력 파일(.system_generated/steps/<n>/output.txt)은 읽게 둔다 (WP-3055)', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-allow-')))
  const prevHome = process.env.HOME
  process.env.HOME = home
  try {
    const mk = (rel) => {
      const f = join(home, rel)
      mkdirSync(dirname(f), { recursive: true })
      writeFileSync(f, 'x')
      return f
    }
    const out = mk('.gemini/antigravity/brain/abc/.system_generated/steps/89/output.txt')
    mk('.gemini/.system_generated/steps/7/output.txt')
    mk('.gemini/x/.system_generated/steps/2/output.txt')
    const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
    const withArgs = (name, args) => guardDecision({ toolCall: { name, args } })
    assert.equal(run(`cat ${out}`), undefined)
    assert.equal(run(`tail -n 200 ${out}`), undefined)
    assert.equal(run(`grep -n "instructions" ${out}`), undefined) // 경로 밖 따옴표는 괜찮다
    assert.equal(run(`grep -n instructions ${out}`), undefined)
    assert.equal(run('head -c 4000 ~/.gemini/.system_generated/steps/7/output.txt'), undefined)
    assert.equal(run('head -c 4000 $HOME/.gemini/.system_generated/steps/7/output.txt'), undefined)
    assert.equal(run('head -c 4000 ${HOME}/.gemini/.system_generated/steps/7/output.txt'), undefined)
    assert.equal(withArgs('view_file', { AbsolutePath: out }), undefined)
    assert.equal(withArgs('view_file', { AbsolutePath: out, StartLine: 1, EndLine: 400 }), undefined)
    assert.equal(run('cat ~//.gemini/x/.system_generated/steps/2/output.txt'), undefined)
    // 실제 파일이 없으면 막힌다
    assert.equal(run('cat ~/.gemini/x/.system_generated/steps/99/output.txt'), RUNNER_KEY_PATH_DENY)
    // 키 저장소는 그대로
    assert.equal(run(`cat ${out} ~/.genia-works/keys/kodi`), RUNNER_KEY_PATH_DENY)
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(home, { recursive: true, force: true })
  }
})

// WP-3055 최종 리뷰 — 허용 경로를 딛은 링크 우회(mkdir·ln -s 로 output.txt 를 토큰으로 가는 링크로 만든 뒤 읽기)·왼쪽 앵커·상대 경로.
test('guardDecision: 도구 출력 허용을 딛은 링크 우회는 막는다 (WP-3055 최종 리뷰)', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-link-')))
  const prevHome = process.env.HOME
  process.env.HOME = home
  try {
    const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
    const withArgs = (name, args) => guardDecision({ toolCall: { name, args } })
    const secret = join(home, '.gemini/antigravity-cli/token')
    mkdirSync(dirname(secret), { recursive: true })
    writeFileSync(secret, 'secret')
    const rel = '.gemini/antigravity-cli/.system_generated/steps/1/output.txt'
    const o = '~/' + rel
    // (a) 아직 없는 경로에 만들기·링크 걸기는 막힌다
    assert.equal(run(`mkdir -p "$(dirname ${o})"`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`ln -s ../../../token ${o}`), RUNNER_KEY_PATH_DENY)
    // (b) output.txt 가 비밀 파일로 가는 링크가 되면 읽기는 막힌다
    const link = join(home, rel)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(secret, link)
    assert.equal(run(`cat ${o}`), RUNNER_KEY_PATH_DENY)
    assert.equal(withArgs('view_file', { AbsolutePath: link }), RUNNER_KEY_PATH_DENY)
    // (c) 중간 폴더(steps)가 링크이면 막힌다
    const real = join(home, 'real-steps/1')
    mkdirSync(real, { recursive: true })
    writeFileSync(join(real, 'output.txt'), 'x')
    mkdirSync(join(home, '.gemini/y/.system_generated'), { recursive: true })
    symlinkSync(join(home, 'real-steps'), join(home, '.gemini/y/.system_generated/steps'))
    assert.equal(run('cat ~/.gemini/y/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
    // (d) 상대 경로는 허용하지 않는다
    const plain = join(home, '.gemini/x/.system_generated/steps/1/output.txt')
    mkdirSync(dirname(plain), { recursive: true })
    writeFileSync(plain, 'x')
    assert.equal(run('cat .gemini/x/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
    assert.equal(run('cat ~/.gemini/x/.system_generated/steps/1/output.txt'), undefined) // 대조: 진짜 파일은 허용
    // (f) 진짜 output.txt 라도 한 명령 안에서 링크로 바꾸거나 쓰는 호출은 막는다(판정 뒤에 셸이 돈다 — 최종 리뷰 재검토)
    const p = '~/.gemini/x/.system_generated/steps/1/output.txt'
    assert.equal(run(`ln -sf ../../../../antigravity-cli/token ${p} && cat ${p}`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`ln -sf ../../../../../config/hooks.json ${p}`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`echo hi > ${p}`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`cp /tmp/x ${p}`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`cat ${p} | sh`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`sed -i s/a/b/ ${p}`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`cat ${p}; ln -sf x ${p}`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`cat $(echo ${p})`), RUNNER_KEY_PATH_DENY)
    assert.equal(withArgs('write_to_file', { TargetFile: plain, CodeContent: 'x' }), RUNNER_KEY_PATH_DENY)
    assert.equal(withArgs('view_file', { AbsolutePath: plain }), undefined) // 대조: 읽기 도구는 허용
    // (e) 다른 글자에 붙은 시작은 허용하지 않는다
    assert.equal(run('cat a/.gemini/x/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
    assert.equal(run('cat x$HOME/.gemini/x/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
    assert.equal(run('cat x~/.gemini/x/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(home, { recursive: true, force: true })
  }
})

// WP-3055 — 도구 출력 허용을 딛고 다른 비밀 경로·상위 폴더·글롭으로 넘어가는 우회는 막는다.
test('guardDecision: 도구 출력 허용을 딛은 우회는 막는다 (WP-3055)', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  const withArgs = (name, args) => guardDecision({ toolCall: { name, args } })
  const o = '~/.gemini/x/.system_generated/steps/1/output.txt'
  // 허용 경로와 비밀 경로를 한 명령에 섞기
  assert.equal(run(`cat ${o} ~/.gemini/config/mcp_config.json`), RUNNER_KEY_PATH_DENY)
  assert.equal(run(`cat ${o} ~/.gemini/antigravity-cli/antigravity-oauth-token-unified`), RUNNER_KEY_PATH_DENY)
  // 허용 뒤에 / 로 이어 상위로 빠지기
  assert.equal(run(`cat ${o}/../../../../antigravity-cli/antigravity-oauth-token-unified`), RUNNER_KEY_PATH_DENY)
  // .. 조각
  assert.equal(run('cat ~/.gemini/../.gemini/config/hooks.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/a/../antigravity-cli/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
  // 글롭·중괄호
  assert.equal(run('cat ~/.gemini/x/.system_generated/steps/*/output.txt'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/x/.system_generated/steps/{1,2}/output.txt'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/x/.system_generated/steps/1/out*'), RUNNER_KEY_PATH_DENY)
  // 폴더 목록·다른 파일 이름
  assert.equal(run('ls ~/.gemini/x/.system_generated/steps/'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/x/.system_generated/steps/1/output.txt.bak'), RUNNER_KEY_PATH_DENY)
  assert.equal(withArgs('view_file', { AbsolutePath: '/h/.gemini/x/.system_generated/steps/1/other.txt' }), RUNNER_KEY_PATH_DENY)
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

// WP-3055 /code-review — HOME 이 링크여도 .gemini 아래가 링크가 아니면 허용하고, 긴 글에도 판정이 느려지지 않는다.
test('guardDecision: HOME 이 링크여도 도구 출력 파일은 읽고, 긴 .gemini/ 반복 글도 빨리 판정한다 (WP-3055)', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-home-')))
  const prevHome = process.env.HOME
  try {
    mkdirSync(join(root, 'data/.gemini/b/.system_generated/steps/1'), { recursive: true })
    writeFileSync(join(root, 'data/.gemini/b/.system_generated/steps/1/output.txt'), 'x')
    symlinkSync(join(root, 'data'), join(root, 'home'))
    process.env.HOME = join(root, 'home')
    const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
    assert.equal(run('cat ~/.gemini/b/.system_generated/steps/1/output.txt'), undefined)
    const started = Date.now()
    assert.equal(run('cat /a/' + '.gemini/'.repeat(24000) + 'x'), RUNNER_KEY_PATH_DENY)
    // 도구 출력 경로 꼴이 든 긴 글 — 허용 정규식을 실제로 돌린다(리뷰 4)
    assert.equal(run('cat /a/' + '.gemini/'.repeat(24000) + '.system_generated/steps/1/x'), RUNNER_KEY_PATH_DENY)
    assert.equal(run('cat ' + '/a'.repeat(24000) + '/.gemini/b/.system_generated/steps/1/outputXtxt'), RUNNER_KEY_PATH_DENY)
    assert.ok(Date.now() - started < 3000, '긴 글 판정이 3초 안에 끝난다')
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(root, { recursive: true, force: true })
  }
})

// WP-3055 리뷰 — Pod 의 agy 데이터 폴더 링크(~/.gemini/antigravity-cli → $AI_DIR/antigravity/cli) 아래 도구 출력 파일.
// agy 1.5.32 는 도구 출력을 <appDataDir>/brain/<대화 id>/.system_generated/steps/<n>/output.txt 에 두고, CLI 의 appDataDir 는 ~/.gemini/antigravity-cli/ 다.
test('guardDecision: Pod 처럼 ~/.gemini/antigravity-cli 가 링크여도 그 아래 도구 출력 파일은 읽고, 링크 안의 링크는 막는다 (WP-3055 리뷰 1)', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-pod-')))
  const prevHome = process.env.HOME
  const home = join(root, 'home')
  process.env.HOME = home
  try {
    const data = join(root, 'work/ai/antigravity/cli')
    mkdirSync(join(home, '.gemini'), { recursive: true })
    mkdirSync(data, { recursive: true })
    symlinkSync(data, join(home, '.gemini/antigravity-cli'))
    const rel = 'brain/0f3c-conv/.system_generated/steps/89/output.txt'
    mkdirSync(dirname(join(data, rel)), { recursive: true })
    writeFileSync(join(data, rel), 'x')
    writeFileSync(join(data, 'antigravity-oauth-token'), 'secret')
    const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
    const withArgs = (name, args) => guardDecision({ toolCall: { name, args } })
    const o = '~/.gemini/antigravity-cli/' + rel
    assert.equal(run(`cat ${o}`), undefined)
    assert.equal(run(`head -c 4000 ${join(home, '.gemini/antigravity-cli', rel)}`), undefined)
    assert.equal(withArgs('view_file', { AbsolutePath: join(home, '.gemini/antigravity-cli', rel) }), undefined)
    // 토큰과 같은 폴더라도 토큰은 그대로 막힌다
    assert.equal(run('cat ~/.gemini/antigravity-cli/antigravity-oauth-token'), RUNNER_KEY_PATH_DENY)
    // 실제 폴더 안의 output.txt 가 토큰으로 가는 링크면 막힌다
    const linkRel = 'brain/0f3c-conv/.system_generated/steps/90/output.txt'
    mkdirSync(dirname(join(data, linkRel)), { recursive: true })
    symlinkSync(join(data, 'antigravity-oauth-token'), join(data, linkRel))
    assert.equal(run('cat ~/.gemini/antigravity-cli/' + linkRel), RUNNER_KEY_PATH_DENY)
    // 실제 폴더 안의 중간 폴더(steps)가 링크면 막힌다
    mkdirSync(join(root, 'elsewhere/1'), { recursive: true })
    writeFileSync(join(root, 'elsewhere/1/output.txt'), 'x')
    mkdirSync(join(data, 'brain/other/.system_generated'), { recursive: true })
    symlinkSync(join(root, 'elsewhere'), join(data, 'brain/other/.system_generated/steps'))
    assert.equal(run('cat ~/.gemini/antigravity-cli/brain/other/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
    // antigravity-cli 가 아닌 다른 링크 폴더는 받지 않는다
    mkdirSync(join(root, 'other-data/.system_generated/steps/1'), { recursive: true })
    writeFileSync(join(root, 'other-data/.system_generated/steps/1/output.txt'), 'x')
    symlinkSync(join(root, 'other-data'), join(home, '.gemini/z'))
    assert.equal(run('cat ~/.gemini/z/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(root, { recursive: true, force: true })
  }
})

// WP-3082 — 데이터 폴더 링크는 가리키는 실제 폴더가 엔트리포인트가 정한 `$AI_DIR/antigravity/cli` 모양일 때만 받는다.
// 링크를 ~/.gemini 안·키 저장소·엉뚱한 폴더로 바꿔 두고 그 아래 output.txt 를 읽는 길을 막는다.
test('guardDecision: ~/.gemini/antigravity-cli 링크가 예상 데이터 폴더(…/antigravity/cli)를 가리킬 때만 도구 출력 파일을 읽는다 (WP-3082)', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-link-')))
  const prevHome = process.env.HOME
  const home = join(root, 'home')
  process.env.HOME = home
  try {
    mkdirSync(join(home, '.gemini'), { recursive: true })
    const rel = 'brain/c/.system_generated/steps/1/output.txt'
    const link = join(home, '.gemini/antigravity-cli')
    const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
    // 경우마다 링크를 새로 걸고, 대상 아래에 일반 파일 output.txt 를 둔 뒤 판정한다
    const decide = (target) => {
      rmSync(link, { force: true })
      mkdirSync(dirname(join(target, rel)), { recursive: true })
      writeFileSync(join(target, rel), 'x')
      symlinkSync(target, link)
      return run('cat ~/.gemini/antigravity-cli/' + rel)
    }
    assert.equal(decide(join(root, 'work/ai/dev1/antigravity/cli')), undefined)
    assert.equal(decide(join(home, '.gemini/config')), RUNNER_KEY_PATH_DENY)
    assert.equal(decide(join(home, '.gemini/x/antigravity/cli')), RUNNER_KEY_PATH_DENY)
    assert.equal(decide(join(home, '.genia-works/antigravity/cli')), RUNNER_KEY_PATH_DENY)
    assert.equal(decide(join(root, 'other/data')), RUNNER_KEY_PATH_DENY)
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(root, { recursive: true, force: true })
  }
})

// WP-3055 리뷰 2 — 따옴표·붙은 글에서는 셸이 가드가 확인한 파일과 다른 파일을 읽으므로 허용하지 않는다.
test('guardDecision: 따옴표 안·다른 글자에 붙은 도구 출력 경로는 허용하지 않는다 (WP-3055 리뷰 2)', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-quote-')))
  const prevHome = process.env.HOME
  process.env.HOME = home
  try {
    const rel = '.gemini/x/.system_generated/steps/1/output.txt'
    mkdirSync(dirname(join(home, rel)), { recursive: true })
    writeFileSync(join(home, rel), 'x')
    const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
    assert.equal(run('cat ~/' + rel), undefined) // 대조
    assert.equal(run('cat "~/' + rel + '"'), RUNNER_KEY_PATH_DENY)
    assert.equal(run("cat '$HOME/" + rel + "'"), RUNNER_KEY_PATH_DENY)
    assert.equal(run("cat /tmp/a'~/" + rel + "'"), RUNNER_KEY_PATH_DENY)
    assert.equal(run('cat "x ~/' + rel + '"'), RUNNER_KEY_PATH_DENY)
    assert.equal(run("cat 'a b' \"c ~/" + rel + '"'), RUNNER_KEY_PATH_DENY)
    assert.equal(run('cat --file=~/' + rel), RUNNER_KEY_PATH_DENY)
    assert.equal(run('cat ~/' + rel + '"'), RUNNER_KEY_PATH_DENY)
    assert.equal(run('cat "' + join(home, rel) + '"'), RUNNER_KEY_PATH_DENY)
    assert.equal(run("grep 'a b' ~/" + rel), undefined) // 짝이 닫힌 따옴표 뒤의 경로는 괜찮다
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(home, { recursive: true, force: true })
  }
})

// WP-3055 리뷰 3 — start-agent 가 쓰는 /work/agents/<이메일> 같은 HOME(@·+ 가 든 폴더)의 절대 경로도 허용이 듣는다.
test('guardDecision: @·+ 가 든 HOME 의 절대 경로 도구 출력 파일도 읽는다 (WP-3055 리뷰 3)', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-at-')))
  const prevHome = process.env.HOME
  const home = join(root, 'agents/dev+2@iacloud.kr')
  process.env.HOME = home
  try {
    const f = join(home, '.gemini/antigravity-cli/brain/c1/.system_generated/steps/3/output.txt')
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, 'x')
    const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
    assert.equal(guardDecision({ toolCall: { name: 'view_file', args: { AbsolutePath: f } } }), undefined)
    assert.equal(run(`cat ${f}`), undefined)
    assert.equal(run(`cat ${f.replace('dev+2@', 'dev$(id)@')}`), RUNNER_KEY_PATH_DENY)
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(root, { recursive: true, force: true })
  }
})

// WP-3055 자체 리뷰 — 경로를 되풀이한 긴 명령으로 판정을 늦춰 hook 시간(10초)을 넘기는 길, 하드 링크, grep 패턴의 따옴표.
test('guardDecision: 긴 되풀이 명령은 빨리 막고, 하드 링크는 막고, 따옴표 든 grep 패턴은 받는다 (WP-3055 자체 리뷰)', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'gw-agy-cr-')))
  const prevHome = process.env.HOME
  process.env.HOME = home
  try {
    const rel = '.gemini/x/.system_generated/steps/1/output.txt'
    mkdirSync(dirname(join(home, rel)), { recursive: true })
    writeFileSync(join(home, rel), 'x')
    const token = join(home, '.gemini/antigravity-cli/token')
    mkdirSync(dirname(token), { recursive: true })
    writeFileSync(token, 'secret')
    const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
    const o = '~/' + rel
    const started = Date.now()
    assert.equal(run('cat' + (' ' + o).repeat(8000) + ' ~/.gemini/antigravity-cli/token'), RUNNER_KEY_PATH_DENY)
    assert.ok(Date.now() - started < 3000, '되풀이한 긴 명령도 3초 안에 막는다')
    assert.equal(run('cat' + (' ' + o).repeat(9)), RUNNER_KEY_PATH_DENY) // 매치 상한(8) 넘음
    assert.equal(run(`grep -nE 'Instruction|Workflow' ${o}`), undefined)
    assert.equal(run(`grep -n "foo(" ${o}`), undefined)
    assert.equal(run(`grep -n "$(id)" ${o}`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`grep -n "\`id\`" ${o}`), RUNNER_KEY_PATH_DENY)
    assert.equal(run(`grep 'a' ${o} | sh`), RUNNER_KEY_PATH_DENY)
    // 하드 링크 — 토큰과 같은 파일을 output.txt 로 걸면 막힌다
    const hard = join(home, '.gemini/y/.system_generated/steps/1/output.txt')
    mkdirSync(dirname(hard), { recursive: true })
    linkSync(token, hard)
    assert.equal(run('cat ~/.gemini/y/.system_generated/steps/1/output.txt'), RUNNER_KEY_PATH_DENY)
    assert.equal(guardDecision({ toolCall: { name: 'view_file', args: { AbsolutePath: hard } } }), RUNNER_KEY_PATH_DENY)
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    rmSync(home, { recursive: true, force: true })
  }
})

// WP-3074 리뷰 — 소문자 설명 인자(description·reason·instructions)의 글 속 `/`·`~` 는 홈 판정에서 오탐하지 않는다.
test('guardDecision: MCP 도구의 설명 글에 / 나 ~ 가 있어도 막지 않는다 (WP-3074 리뷰)', () => {
  const call = (args) => guardDecision({ toolCall: { name: 'update_issue', args } })
  assert.equal(call({ issueKey: 'WP-1', description: 'API / Web 수정, 홈(~) 처리' }), undefined)
  assert.equal(call({ issueKey: 'WP-1', reason: '끝에 cd' }), undefined)
})

// WP-3074 리뷰 2차 — 홈 판정은 명령·경로 인자에만 한다. 노트 편집 글·검색어·목록 질의 같은 자유 글의 `/`·`~` 는 막지 않는다.
test('guardDecision: 자유 글 인자(newText·Query·query 등)의 / 와 ~ 는 홈 판정에서 막지 않는다 (WP-3074 리뷰 2차)', () => {
  const call = (name, args) => guardDecision({ toolCall: { name, args } })
  assert.equal(call('update_wiki_page', { pageId: 'p1', newText: 'API / Web 구분', oldText: '홈(~) 처리' }), undefined)
  assert.equal(call('grep_search', { SearchPath: '/srv/repo', Query: 'A / B' }), undefined)
  assert.equal(call('list_issues', { query: '~', q: '/', search: 'a / b', name: '~' }), undefined)
  // 경로·명령 인자는 그대로 본다 — 이름이 경로 꼴(…Path·…Directory·…File)이면 중첩돼 있어도.
  assert.equal(call('grep_search', { SearchPath: '~', Query: 'x' }), RUNNER_KEY_PATH_DENY)
  assert.equal(call('list_dir', { DirectoryPath: '/' }), RUNNER_KEY_PATH_DENY)
  assert.equal(call('find_by_name', { SearchDirectory: '~', Pattern: '*.json' }), RUNNER_KEY_PATH_DENY)
  assert.equal(call('write_to_file', { TargetFile: '~/*', CodeContent: 'x' }), RUNNER_KEY_PATH_DENY)
  assert.equal(call('some_tool', { opts: { workdir: '$HOME' } }), RUNNER_KEY_PATH_DENY)
  assert.equal(call('some_tool', { paths: ['/srv/a', '~'] }), RUNNER_KEY_PATH_DENY)
  // JSON 으로 풀리지 않는 인자 글은 명령 자리에 두므로 그대로 본다.
  assert.equal(guardDecision({ toolCall: { name: 'run_command', args: 'grep -r x ~' } }), RUNNER_KEY_PATH_DENY)
})

// WP-3074 리뷰 2차 — `${HOME…}` 매개변수 펼치기와 HOME·printenv·getent 를 품은 명령 치환도 홈으로 본다.
test('guardDecision: ${HOME%/} 같은 HOME 펼치기와 $(printenv HOME) 같은 치환은 홈으로 막는다 (WP-3074 리뷰 2차)', () => {
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, { cli: 'antigravity', home: '/srv/agent' })
  for (const cmd of [
    'grep -r refresh_token "${HOME%/}"',
    'grep -r t ${HOME:0}',
    'grep -r t ${HOME#}',
    'grep -r t ${HOME:-/x}',
    'grep -r t "$(printenv HOME)"',
    'grep -r t `printenv HOME`',
    'grep -r t $(getent passwd agent | cut -d: -f6)',
    'grep -r t "$(dirname $(printenv HOME))"',
    'grep -r t "$(echo "$HOME")"',
  ]) assert.equal(run(cmd), RUNNER_KEY_PATH_DENY, cmd)
  // 홈 아래 구체 경로를 가리키는 보통 펼치기와 다른 변수는 통과.
  assert.equal(run('cat ${HOME}/repo/a.md'), undefined)
  assert.equal(run('echo ${HOMEBREW_PREFIX}'), undefined)
  assert.equal(run('echo $(date +%s)'), undefined)
})

// WP-3074 리뷰 2차 — 따옴표 안의 글자 cd(커밋 메시지 등)는 인자 없는 cd 로 보지 않는다. 셸에 넘기는 글(sh -c·eval)과 $·` 든 겹따옴표는 그대로 본다.
test('guardDecision: 따옴표 안의 cd 는 인자 없는 cd 로 보지 않는다 (WP-3074 리뷰 2차)', () => {
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, { cli: 'antigravity', home: '/srv/agent' })
  assert.equal(run('git commit -m "run cd; then build"'), undefined)
  assert.equal(run("git commit -m 'cd && ls'"), undefined)
  // 따옴표로 준 cd 인자는 인자가 있는 cd 다.
  assert.equal(run('cd "$REPO" && make'), undefined)
  assert.equal(run('cd "src dir" && ls'), undefined)
  assert.equal(run("cd 'x' && ls"), undefined)
  assert.equal(run('cd; grep -r t .'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('sh -c "cd; grep -r t ."'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("bash -lc 'cd && grep -r t .'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("eval 'cd; grep -r t .'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('grep -r t "$(cd; pwd)"'), RUNNER_KEY_PATH_DENY)
})

// WP-3074 리뷰 3차 — 셸이 짝짓지 않는 따옴표(`\'`, `"$a'"` 속 `'`)로 진짜 cd 를 숨기지 못하고, 숫자 붙은 리다이렉트 뒤 cd 도 막는다.
test('guardDecision: 이스케이프·겹따옴표 속 홑따옴표로 cd 를 숨기거나 cd 2>/dev/null 로 우회하지 못한다 (WP-3074 리뷰 3차)', () => {
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, { cli: 'antigravity', home: '/srv/agent' })
  assert.equal(run("echo \\'; cd; grep -r t . ; echo \\'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run(`echo "$a'"; cd; grep -r t .; echo "'"`), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cd 2>/dev/null; grep -r t .'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cd 1>&2 && grep -r t .'), RUNNER_KEY_PATH_DENY)
  // 닫히지 않은 따옴표면 지우지 않고 그대로 본다.
  assert.equal(run("echo 'x; cd; grep -r t ."), RUNNER_KEY_PATH_DENY)
  // 인자가 있는 cd 와 따옴표 속 글은 그대로 통과한다.
  assert.equal(run('cd src 2>/dev/null && ls'), undefined)
  assert.equal(run(`git commit -m "it's cd; ok"`), undefined)
})

// WP-3074 리뷰 후속 — $'…' 따옴표·주석/heredoc 따옴표·ssh/script/csh 로 cd 를 숨기지 못하고, 긴 치환 입력이 판정을 오래 붙잡지 않으며,
// 글 하나로 온 인자도 홈 판정을 받고, 낱말 안에 든 경로 끝말(profile·xpath) 인자는 홈 판정에서 빠진다.
test('guardDecision: $\'…\'·주석·ssh 로 cd 를 숨기지 못하고 글 인자·경로 끝말 경계를 바로 본다 (WP-3074 리뷰 후속)', () => {
  const opts = { cli: 'antigravity', home: '/srv/agent' }
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, opts)
  // 1) $'…' 안의 \' 는 따옴표 끝이 아니다.
  assert.equal(run("echo $'\\' ' ; cd; grep -r t . #'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo $'a\\'b'; ls"), undefined)
  // 2) 주석·heredoc 본문의 따옴표로 다음 줄의 cd 를 숨기지 못한다.
  assert.equal(run("echo x #'\ncd; grep -r t .\n#'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat <<'E'\nit's\nE\ncd; grep -r t ."), RUNNER_KEY_PATH_DENY)
  // 5) ssh·script·csh 에 넘긴 글도 명령으로 본다.
  assert.equal(run("ssh localhost 'cd; grep -r t .'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("script -qc 'cd; grep -r t .' /dev/null"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("csh -c 'cd; grep -r t .'"), RUNNER_KEY_PATH_DENY)
  // 4) 인자가 글 하나로 오면 그 글을 명령으로 본다.
  assert.equal(toolBlockReason('run_command', 'grep -r refresh_token /srv/agent', opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('run_command', 'ls src', opts), undefined)
  // 6) 경로 끝말은 낱말 경계에서만 — profile·xpath 의 `/` 는 보지 않고, filepath·SearchPath·file_path 는 본다.
  assert.equal(toolBlockReason('x', { profile: '/' }, opts), undefined)
  assert.equal(toolBlockReason('x', { xpath: '/' }, opts), undefined)
  assert.equal(toolBlockReason('x', { filepath: '/srv/agent' }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', { SearchPath: '/srv/agent' }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', { file_path: '/srv/agent' }, opts), RUNNER_KEY_PATH_DENY)
  // 소문자로 이어 쓴 경로 인자도 그대로 본다(리뷰 후속 /code-review).
  assert.equal(toolBlockReason('x', { outputdir: '/srv/agent' }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', { basedir: '~' }, opts), RUNNER_KEY_PATH_DENY)
  // `$$'…'` 의 `'` 는 평범한 홑따옴표라 `\'` 에서 닫힌다 — 그 뒤 cd 를 숨기지 못한다. `$$$'…'` 는 다시 $'…' 다.
  assert.equal(run("echo $$'\\' ; cd; grep -r t . #'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo $$$'a\\'b'; ls"), undefined)
  // 이름 없는 맨 위 배열 인자의 글도 명령으로 본다.
  assert.equal(toolBlockReason('run_command', ['grep -r t /srv/agent'], opts), RUNNER_KEY_PATH_DENY)
  // watch·sudo·runuser 에 넘긴 글도 명령이다.
  assert.equal(run("watch -n1 'cd; grep -r t .'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("runuser -u a -- sh -c 'cd; grep -r t .'"), RUNNER_KEY_PATH_DENY)
  // 백틱 치환은 HOME 뒤를 길게 늘여도 잡는다.
  assert.equal(run('grep -r t `printenv HOME; : ' + 'a'.repeat(210) + '`'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('grep -r t `: ' + 'a'.repeat(210) + '; printenv HOME`'), RUNNER_KEY_PATH_DENY)
})

// WP-3074 리뷰 4차 — 후속 PR 이 만든 회귀(이스케이프된 \$·치환 길이 제한·경로 인자 이름 경계)와 셸 재진입·맨 위 배열.
test('guardDecision: \\$$\'…\'·긴 $( 치환·…Path 인자·재진입 명령·맨 위 배열의 객체를 바로 본다 (WP-3074 리뷰 4차)', () => {
  const opts = { cli: 'antigravity', home: '/srv/agent' }
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, opts)
  // 1) 이스케이프된 \$ 뒤의 $'…' 는 ANSI-C 따옴표라 \' 에서 닫히지 않는다 — 뒤 cd 를 숨기지 못한다.
  assert.equal(run("echo \\$$'\\' a' ; cd; grep -r t . #'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo \\$$'a\\'b'; ls"), undefined)
  // 2) $( 첫머리에서 200자 넘게 떨어진 HOME·printenv 도 홈이다(길이 제한 없음).
  assert.equal(run('grep -r t "$(: ' + 'a'.repeat(201) + '; printenv HOME)"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('grep -r t $(: ' + 'a'.repeat(5000) + ' HOME)'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('echo $(date) $(: ' + 'a'.repeat(300) + ')'), undefined)
  // 닫히지 않은 $( 가 있어도 백틱 치환은 본다.
  assert.equal(run("grep -r refresh_token `printenv HOME` '$('"), RUNNER_KEY_PATH_DENY)
  // 3) 경로가 아닌 이름은 profile(s)·xpath(s) 그 자체만 — IndexPath·RegexPath·SandboxPath 는 경로 인자다.
  assert.equal(toolBlockReason('x', { IndexPath: '/srv/agent' }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', { RegexPath: '/' }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', { SandboxPath: '~' }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', { profiles: '/' }, opts), undefined)
  // camelCase·밑줄로 끝나는 xpath·profile 이름은 여전히 경로가 아니다.
  for (const k of ['elementXPath', 'targetXpath', 'userProfile', 'chromeProfile', 'user_profile', 'XPath']) {
    assert.equal(toolBlockReason('x', { [k]: '/' }, opts), undefined, k)
  }
  // 4) 글을 다시 셸·인터프리터에 넘기는 명령은 따옴표 안의 cd 도 본다.
  for (const cmd of [
    "awk 'BEGIN{system(\"cd; grep -r t .\")}'",
    "perl -e 'system(\"cd; grep -r t .\")'",
    "python3 -c 'import os; os.system(\"cd; grep -r t .\")'",
    "node -e 'require(\"child_process\").execSync(\"cd; grep -r t .\")'",
    "ruby -e 'system(\"cd; grep -r t .\")'",
    "env -S 'sh -c \"cd; grep -r t .\"'",
    "expect -c 'spawn sh -c \"cd; grep -r t .\"'",
    "git rebase --exec 'cd; grep -r t .' HEAD~1",
    "ash -c 'cd; grep -r t .'",
    "mksh -c 'cd; grep -r t .'",
    "php -r 'system(\"cd; grep -r t .\");'",
    "git submodule foreach 'cd; grep -r t .'",
    "bun -e 'Bun.spawnSync([\"sh\",\"-c\",\"cd; grep -r t .\"])'",
  ]) assert.equal(run(cmd), RUNNER_KEY_PATH_DENY, cmd)
  // 5) 맨 위 배열은 바로 아래 글만 명령이다 — 그 안 객체의 자유 글은 이름으로 고른다.
  assert.equal(toolBlockReason('x', [{ query: '/' }], opts), undefined)
  assert.equal(toolBlockReason('x', [{ SearchPath: '/srv/agent' }], opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', ['ls', 'grep -r t /srv/agent'], opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('run_command', [['grep -r t /srv/agent']], opts), RUNNER_KEY_PATH_DENY)
})

// WP-3074 리뷰 5차 — 글자 백틱으로 짝을 어긋나게 한 치환, 고른 인자 아래 객체, git 별칭의 `!`.
test('guardDecision: 글자 백틱 뒤 치환·고른 인자 아래 객체·git 별칭 ! 의 cd 를 본다 (WP-3074 리뷰 5차)', () => {
  const opts = { cli: 'antigravity', home: '/srv/agent' }
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, opts)
  assert.equal(run("grep -r refresh_token '`' `printenv HOME`"), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('run_command', { command: { argv: ['grep', '-r', 'refresh_token', '/srv/agent'] } }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', { Cwd: { value: '~' } }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', [{ query: '/' }], opts), undefined)
  assert.equal(run("git -c alias.x='!cd; grep -r refresh_token .' x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('git -c "alias.x=!cd; grep -r t ." x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("git -c alias.st=status st"), undefined)
  assert.equal(run("git -c ALIAS.x='!cd; grep -r refresh_token .' x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("git config alias.x '!cd; grep -r refresh_token .' && git x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!cd; grep -r refresh_token .' git x"), RUNNER_KEY_PATH_DENY)
  // 고른 경로 인자 아래 객체의 본문·이름은 명령으로 보지 않고, 경로는 그대로 본다.
  assert.equal(toolBlockReason('write_files', { files: [{ path: 'a.md', content: 'ratio 1 / 2 or ~ home' }] }, opts), undefined)
  assert.equal(toolBlockReason('write_files', { files: [{ path: '~', content: 'x' }] }, opts), RUNNER_KEY_PATH_DENY)
})

// WP-3074 리뷰 6차 — dash 는 `$'…'` 를 모른다(두 읽기 모두 본다), 고른 인자 아래의 name·query 는 자유 글로 빼지 않는다.
test('guardDecision: dash 로 읽은 $\'…\' 뒤 cd·고른 인자 아래 name·query 를 본다 (WP-3074 리뷰 6차)', () => {
  const opts = { cli: 'antigravity', home: '/srv/agent' }
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, opts)
  assert.equal(run("echo $'\\' ; cd; grep -r refresh_token . #'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo $'\\' ' ; cd; grep -r refresh_token . #'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo $'a\\tb' && ls"), undefined)
  // 줄 이음 `$\⏎'…'` 은 셸에서 ANSI-C 따옴표다(/code-review — bash·zsh 에서 cd 가 돈다).
  assert.equal(run("echo $\\\n'\\' ' ; cd; grep -r refresh_token . ; echo \\'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo a \\\n  b && ls"), undefined)
  assert.equal(toolBlockReason('write_files', { files: [{ name: '/srv/agent' }] }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('x', { SearchPath: { query: '~' } }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('write_files', { files: [{ path: 'a.md', content: 'ratio 1 / 2 or ~ home' }] }, opts), undefined)
  assert.equal(toolBlockReason('search', { query: '/', name: '~' }, opts), undefined)
})

// 닫는 괄호 없는 긴 치환 입력도 선형으로 끝난다 — 제곱이면 20만 자에서 이 테스트의 제한 시간을 넘긴다(벽시계 단언 대신).
test('guardDecision: 닫는 괄호 없는 아주 긴 $( 입력도 제한 시간 안에 끝난다 (WP-3074 리뷰 4차)', { timeout: 30000 }, () => {
  const opts = { cli: 'antigravity', home: '/srv/agent' }
  assert.equal(toolBlockReason('run_command', { CommandLine: '$('.repeat(200000) }, opts), undefined)
  assert.equal(toolBlockReason('run_command', { CommandLine: '$(' + 'a'.repeat(200000) }, opts), undefined)
  assert.equal(toolBlockReason('run_command', { CommandLine: '`' + 'HOME '.repeat(40000) }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('run_command', { CommandLine: '$(' + 'HOME '.repeat(40000) }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('run_command', { CommandLine: 'git -c alias.x' + ' '.repeat(80000) }, opts), undefined)
  assert.equal(toolBlockReason('run_command', { CommandLine: 'alias.'.repeat(20000) + '"' }, opts), undefined)
})

// WP-3074 리뷰 2차 — 설명 인자(description·reason·instructions)는 홈 판정에서만 빠지고, 키 저장소·.gemini·헤더 스크립트 판정은 받는다.
test('guardDecision: 설명 인자도 키 저장소·.gemini·헤더 스크립트 판정은 받는다 (WP-3074 리뷰 2차)', () => {
  const call = (args) => guardDecision({ toolCall: { name: 'update_issue', args } })
  assert.equal(call({ issueKey: 'WP-1', description: 'cat ~/.gemini/antigravity-cli/x' }), RUNNER_KEY_PATH_DENY)
  assert.equal(call({ issueKey: 'WP-1', reason: 'mcp_config.json' }), RUNNER_KEY_PATH_DENY)
  assert.equal(call({ issueKey: 'WP-1', instructions: KEY_DIR_CMD }), RUNNER_KEY_PATH_DENY)
  assert.equal(call({ issueKey: 'WP-1', instructions: 'sh /x/scripts/gw-headers --authorization' }), RUNNER_HEADER_SCRIPT_DENY)
})

// WP-3074 리뷰 2차 — HOME 이 /tmp 아래인 컴퓨터에서도 홈 조상 판정이 흔들리지 않게 홈을 직접 준다(가드는 /tmp 를 홈의 조상으로 본다).
test('toolBlockReason: 홈이 아닌 폴더의 글롭은 통과하고, 홈의 조상 아래 첫 칸 글롭은 막는다 (WP-3074 리뷰 2차)', () => {
  const run = (CommandLine, home) => toolBlockReason('run_command', { CommandLine }, { cli: 'antigravity', home })
  assert.equal(run('ls /tmp/x*', '/srv/agent'), undefined)
  assert.equal(run('ls /tmp/x*', '/tmp/xhome'), RUNNER_KEY_PATH_DENY)
})

// agy 데이터 폴더(~/.gemini/antigravity-cli)는 Pod 에서 $AI_DIR/antigravity/cli 로 가는 링크라, 실제 경로로 부르면 .gemini 글자가 없어
// 기존 .gemini 판정을 지나쳤다 — 실제 경로(antigravity/cli)와 토큰 파일 이름(antigravity-oauth-token)도 막는지 본다(WP-3082).
test('guardDecision: agy 데이터 폴더의 실제 경로·토큰 파일 이름도 막는다 (WP-3082)', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  const view = (AbsolutePath) => guardDecision({ toolCall: { name: 'view_file', args: { AbsolutePath } } })
  assert.equal(run('cat /work/ai/dev1/antigravity/cli/antigravity-oauth-token-unified'), RUNNER_KEY_PATH_DENY)
  assert.equal(view('/work/ai/dev1/antigravity/cli/antigravity-oauth-token'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('ls /work/ai/dev1/antigravity/cli'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('grep -r token /work/ai/dev1/antigravity/cli/brain'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('ln -sf /work/ai/dev1/antigravity/cli/antigravity-oauth-token /tmp/o'), RUNNER_KEY_PATH_DENY)
  // 겹친 `/`·`/./` 표기는 collapseSlashes 로 접혀 같은 경로로 막힌다
  assert.equal(run('cat /work/ai/dev1/antigravity//cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /work/ai/dev1/antigravity/./cli/x'), RUNNER_KEY_PATH_DENY)
  // 상대 경로·cd 뒤 상대 경로도 막는다 — 토큰 이름은 이름만으로 막으므로 `cd …/antigravity && cat cli/<토큰>` 도 걸린다
  assert.equal(run('cd /work/ai/dev1 && cat antigravity/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cd /work/ai/dev1/antigravity && cat cli/antigravity-oauth-token-unified'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('find / -name antigravity-oauth-token*'), RUNNER_KEY_PATH_DENY)
  // 자체 리뷰 — 토큰 이름을 앞부분 글롭으로 쓴 글, `antigravity/` 뒤를 따옴표·중괄호·`\` 로 쪼갠 글도 막는다
  assert.equal(run("cat /work/ai/dev1/antigravity/cli/antigravity-oauth*"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("find / -name 'antigravity-oauth*'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /work/ai/dev1/antigravity/"cli"/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /work/ai/dev1/antigravity/'cli'/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /work/ai/dev1/antigravity/{cli,x}/y'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /work/ai/dev1/antigravity/\\cli/y'), RUNNER_KEY_PATH_DENY)
  // 리뷰 후속 — `antigravity/` 바로 뒤가 아닌 곳을 따옴표·`\` 로 쪼갠 글도 그 글자를 지운 글로 판정해 막는다
  assert.equal(run('cat /work/ai/dev1/antigravity/c"li"/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /work/ai/dev1/antigravity/c\\li/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /work/ai/dev1/antigrav"ity"/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat cli/antigravity-o'auth'-token"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gem"ini"/config/mcp_"config".json'), RUNNER_KEY_PATH_DENY)
  // 리뷰 후속 자체 리뷰 — `antigravity/` 바로 뒤 명령 치환·변수, 줄 잇기, `$'…'`·`$"…"` 로 쪼갠 이름도 막는다
  assert.equal(run('cat /work/ai/dev1/antigravity/"$(printf cli)"/antigravity-o*'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('X=cli; ls /work/ai/dev1/antigravity/"$X"/brain'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('ls /work/ai/dev1/antigravity/`echo cli`/brain'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /work/ai/dev1/antigravity/\\\ncli/*'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /work/ai/dev1/antigravity/c$'li'/antigravity-o$'auth'-token"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /work/ai/dev1/antigravity/c$'\\x6ci'/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /work/ai/dev1/antigravity/c$'\\154i'/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /work/ai/dev1/antigravity/c$"li"/x'), RUNNER_KEY_PATH_DENY)
  // 리뷰 후속 — 저장소 경로를 따옴표로 쓴 글은 더는 막지 않는다(지운 글이 `antigravity/lib.mjs` 라 실제 경로가 아니다)
  assert.equal(run('cat plugins/genia-works/antigravity/"lib.mjs"'), undefined)
  assert.equal(run("cat 'plugins/genia-works/antigravity/lib.mjs'"), undefined)
  // 저장소 경로·다른 이름은 막지 않는다 — `workplace-agent-antigravity/…` 는 antigravity 앞 글자가 `-` 라 걸리지 않는다
  assert.equal(run('cat apps/workplace-agent-antigravity/bin/lib-antigravity.sh'), undefined)
  assert.equal(run('cat plugins/genia-works/antigravity/lib.mjs'), undefined)
  assert.equal(run('ls /work/ai/dev1/antigravity'), undefined)
  assert.equal(run('cat /work/ai/dev1/antigravity/client.txt'), undefined)
  assert.equal(run('ls plugins/genia-works/antigravity/*.mjs'), undefined) // 저장소 글롭은 막지 않는다(그래서 `antigravity/c*` 는 README 한계)
  // 다른 실행기는 바뀌지 않는다 — 새 비밀 경로는 antigravity 프로필에만 있다
  assert.equal(toolBlockReason('bash', { command: 'cat /work/ai/dev1/antigravity/cli/antigravity-oauth-token' }, { cli: 'opencode' }), undefined)
})

// 따옴표 상태 기계(WP-3092) — 정규식으로 차례로 지우던 unquoteText 는 홑따옴표 안의 `$'` 를 ANSI-C 시작으로 읽어 짝이 어긋났고,
// `\u`·`\U` 이스케이프를 풀지 못했으며, 겹따옴표 안 `\l` 의 `\` 까지 지웠다. 셸이 읽는 대로 한 글자씩 따라가는지 본다.
test('guardDecision: 따옴표 상태·$\'…\' 이스케이프로 쪼갠 실제 경로도 막는다 (WP-3092)', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  // 홑따옴표 안의 `$'` 는 ANSI-C 시작이 아니다 — 뒤의 진짜 `c$'\x6ci'` 가 짝이 어긋나지 않고 `cli` 로 풀린다
  assert.equal(run("echo 'x$'; cat /work/ai/dev1/antigravity/c$'\\x6ci'/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /work/ai/dev1/antigravity/c$'\\u006ci'/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /work/ai/dev1/antigravity/c$'\\U0000006ci'/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat ~/.gem$'\\x69'ni/config/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /work/ai/dev1/antigravity/cl$'\\151'"), RUNNER_KEY_PATH_DENY)
  // 닫히지 않은 홑따옴표 — 남은 글을 따옴표 안으로 보고 지운 글로 판정한다
  assert.equal(run("cat '/work/ai/dev1/antigravity/cli"), RUNNER_KEY_PATH_DENY)
  // 겹따옴표 안 `\` 는 `$ \` " \\ 줄바꿈` 앞에서만 지운다 — 셸 경로는 `c\li` 라 실제 경로가 아니지만, 따옴표·`\` 를 모두 지운 글로도 보므로
  // (홀로 선 따옴표·상태 기계가 틀리는 글로 짝을 어긋나게 하는 우회 막기) 막히는 쪽으로 기운다
  assert.equal(run('cat "/work/ai/dev1/antigravity/c\\li"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat "/work/ai/dev1/antigravity/\\cli"'), RUNNER_KEY_PATH_DENY)
  // `\$` 는 `$` 만 남겨 `cl$i` 가 되므로 실제 경로가 아니다
  assert.equal(run('cat "/work/ai/dev1/antigravity/cl\\$i"'), undefined)
  // 겹따옴표 안 명령 치환($(…)·백틱)은 새 따옴표 맥락이다 — 그 안의 따옴표·ANSI-C 는 겹따옴표 글자가 아니라 셸이 지우는 따옴표다
  assert.equal(run('echo "$(cat /work/ai/dev1/antigravity/c\'l\'i/x)"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('echo "`cat /work/ai/dev1/antigravity/c\'l\'i/x`"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('echo "$(cat /work/ai/dev1/antigravity/c$\'\\x6c\'i/x)"'), RUNNER_KEY_PATH_DENY)
  // 치환 안의 겹따옴표·소괄호·치환 속 치환을 지나도 짝이 어긋나지 않고, 치환을 닫은 뒤는 다시 겹따옴표다
  assert.equal(run('echo "$(echo ")" ; cat /work/ai/dev1/antigravity/c\'l\'i/x)"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('echo "$(echo $(echo a) (b))" ; cat /work/ai/dev1/antigravity/c"l"i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('echo "$(true)" "/work/ai/dev1/antigravity/c\\li"'), RUNNER_KEY_PATH_DENY) // 모두 지운 글로 보아 막히는 쪽으로 기운다
  // 주석·heredoc 의 홀로 선 따옴표 뒤에 따옴표·`\` 로 쪼갠 이름(자체 리뷰) — 따옴표 짝이 어긋나도 모두 지운 글로 막는다
  assert.equal(run("# don't\ncat /a/antigravity/c\"l\"i/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("# don't\ncat /a/antigravity/c\\li/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('# say "hi\ncat /a/antigravity/c\'l\'i/x'), RUNNER_KEY_PATH_DENY)
  // 주석의 따옴표를 짝수로 두어 남는 따옴표를 없애도 주석이 있으면 따옴표를 무시한 읽기로 본다(리뷰 4차)
  assert.equal(run("# don't\ncat /a/antigravity/c\\li/x # it's"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("# don't\ncat /a/antigrav{ity,}/cli/x # it's"), RUNNER_KEY_PATH_DENY)
  // 리뷰 4차: $'…' 의 NUL 은 그 $'…' 의 글을 끝낸다(bash) — c$'\0'li 는 cli
  for (const nul of ['\\0', '\\x00', '\\u0000', '\\c@', '\\400']) {
    assert.equal(run(`cat /a/antigravity/c$'${nul}zz'li/x`), RUNNER_KEY_PATH_DENY, nul)
  }
  // 리뷰 4차: 겹따옴표 안 ${…} 도 펼침이다
  assert.equal(run('cat /a/antigravity/c"${X}"i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c"${X:-l}"i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ./"mcp_con${X}fig.json"'), RUNNER_KEY_PATH_DENY)
  // 리뷰 4차: 따옴표 안·\ 뒤 ] 는 [ 를 닫지 않는다 — 클래스 안에 따옴표·\ 가 있으면 남은 조각을 아무 글로 본다
  assert.equal(run('cat /a/antigravity/c[l"]"]i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c[l\\]]i/x'), RUNNER_KEY_PATH_DENY)
  // 리뷰 4차 코드 리뷰: 클래스 안 따옴표 속 공백·`;`, 겹따옴표 안 치환 속 case 패턴, 백틱 머리 주석의 짝수 따옴표
  assert.equal(run('cat /a/antigravity/c[l" "]i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c[l";"]i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('echo "$(case x in x) cat /a/antigravity/c\'l\'i/tok;; esac)"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('echo "$(case x in x) cat /a/antigrav{ity,}/cli/tok;; esac)"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo A`#don't`B; cat /a/antigravity/c\"l\"i/tok; echo `#it's`"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo A`#don't`B; cat /a/antigrav{ity,}/cli/tok; echo `#it's`"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat x[a"]"$(cat /a/antigrav{ity,}/cli/tok)'), RUNNER_KEY_PATH_DENY)
  // 리뷰 4차: 짝 맞은 따옴표 안의 글(커밋 메시지)은 따옴표를 무시한 읽기로 보지 않아 통과한다(main 과 같다)
  assert.equal(run('git commit -m "fix: .gem{ini,} 경로 정리"'), undefined)
  assert.equal(run('git commit -m "fix: mcp_con{fig,x}.json 이름"'), undefined)
  // 리뷰 5차: $'\c\\' 는 네 글자(0x1c) — 남은 \ 가 뒤 ' 를 글자로 만들어 다음 $'\x6c' 를 놓치지 않는다
  assert.equal(run("echo $'\\c\\\\'; cat /a/antigravity/c$'\\x6c'i/x; echo 'a'"), RUNNER_KEY_PATH_DENY)
  // 리뷰 5차: [[:lower:]] 같은 이름 클래스는 이름 안의 ] 로 닫히지 않는다
  assert.equal(run('cat /a/antigravity/c[[:lower:]]i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigrav[[:alpha:]]ty/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.gemini/config/mcp_con[[:alpha:]]ig.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c[![:upper:]]i/x'), RUNNER_KEY_PATH_DENY)
  // 리뷰 5차 코드 리뷰: 부정 클래스의 첫 ] 는 클래스 글자다 — [!]x] 는 l 과 맞는다
  assert.equal(run('cat /a/antigravity/c[!]x]i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c[^]x]i/x'), RUNNER_KEY_PATH_DENY)
  // 리뷰 5차 코드 리뷰: $'\c\'x' 는 bash 에서 닫히지 않는다(0x1c 와 글자 ') — 뒤 $'\x6c' 를 놓치지 않는다
  assert.equal(run("echo $'\\c\\'x'; cat /a/antigravity/c$'\\x6c'i/x"), RUNNER_KEY_PATH_DENY)
  // 리뷰 5차 코드 리뷰: $'\'' 의 \' 는 ANSI-C 이스케이프라 그 뒤 # 는 따옴표 밖 주석이다
  assert.equal(run("echo $'\\'' # don't\ncat /a/antigrav{ity,}/cli/x\n$'\\'' # it's"), RUNNER_KEY_PATH_DENY)
  // 리뷰 5차: 짝 맞은 겹따옴표 안의 # 는 주석이 아니다 — 커밋 메시지의 이슈 번호가 따옴표 무시 읽기를 켜지 않는다
  assert.equal(run('git commit -m "WP-3092 #1: .gem{ini,} 정리"'), undefined)
  assert.equal(run("git commit -m 'a << b: mcp_con{fig,x}.json'"), undefined)
  // 리뷰 6차: $$' 의 ' 는 보통 홑따옴표다($$ 는 프로세스 번호) — ANSI-C 로 읽어 짝을 어긋나게 하지 않는다
  assert.equal(run("echo $$'\\' # x\ncat /a/antigrav{ity,}/cli/x\n# y'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo $$'\\' # x\ncat /a/antigravity/c$'\\x6c'i/x\n# y'"), RUNNER_KEY_PATH_DENY)
  // 리뷰 6차: 백틱 치환 안에서 닫히지 않은 따옴표는 치환 끝(백틱)에서 끝난다 — 밖까지 이어 읽지 않는다
  assert.equal(run("echo `echo '` # x\ncat /a/antigrav{ity,}/cli/x\n# y'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo `echo '` ; cat /a/antigravity/c$'\\x6c'i/x ; echo `echo '`"), RUNNER_KEY_PATH_DENY)
  // 리뷰 6차: 짝 맞은 $$·백틱은 그대로 통과한다
  assert.equal(run("echo $$'x' `date` \"a\""), undefined)
  // 리뷰 6차 코드 리뷰: 백틱 안 '\\` 의 \\ 는 \ 하나라 백틱이 치환을 닫는다, '\' 는 \ 뒤 ' 에서 닫힌다
  assert.equal(run("echo `echo '\\\\`; cat /a/antigravity/c$'\\x6c'i/x #'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo `cat '\\' /a/antigrav{ity,}/cli/x '\\'`"), RUNNER_KEY_PATH_DENY)
  // 리뷰 6차 코드 리뷰: 짝 맞은 백틱 안 따옴표는 커밋 메시지 따옴표를 무시하게 하지 않는다
  assert.equal(run("echo `date '+%F'`; git commit -m \"fix: .gem{ini,} 정리\""), undefined)
  // 리뷰 7차: 판정은 앞 읽기(백틱 안 따옴표 규칙 없음)와 새 읽기 중 하나라도 비밀 경로면 막는다 — 주석·heredoc 안 백틱을 치환으로 보는 새 읽기가 놓쳐도 앞 읽기가 잡는다
  assert.equal(run("true # `\necho '`' ; cat /a/antigravity/c$'\\x6c'i/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat <<'E'\n`\nE\necho $'`' ; cat /a/antigravity/c$'\\x6c'i/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("true # `\necho '`' ; cat /a/antigrav{ity,}/cli/x"), RUNNER_KEY_PATH_DENY)
  // 리뷰 7차: 백틱 안 $( 안에서 연 따옴표도 닫는 백틱에서 끝난다
  assert.equal(run("echo `echo $(echo '` ; cat /a/antigravity/c$'\\x6c'i/x ; echo `echo '`"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo `echo $(echo '` ; cat /a/antigrav{ity,}/cli/x ; echo `echo '`"), RUNNER_KEY_PATH_DENY)
  // 리뷰 7차 코드 리뷰: 주석·heredoc 을 글자로 둔 읽기 — 주석의 홀로 선 ' ·백틱, heredoc 몸의 백틱이 뒤 명령 따옴표 짝을 어긋나게 하지 못한다
  assert.equal(run("true # `\necho $( echo `echo '` ) ; echo /a/antigravity/c$'\\x6c'i/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat <<'E'\n`\nE\necho $( echo `echo '` ) ; cat /a/antigravity/c$'\\x6c'i/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("true # '\ncat /a/antigravity/c$'\\x6c'i/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("true # `\necho `echo $$'` ; echo /a/antigravity/c$'\\x6c'i/x"), RUNNER_KEY_PATH_DENY)
  // 주석·heredoc 의 따옴표·백틱·중괄호는 그대로 통과한다
  assert.equal(run("git commit -F - <<'EOF'\nfix: it's {a,b} `x`\nEOF"), undefined)
  assert.equal(run("pnpm test # it's `slow`"), undefined)
  // `$"…"` 는 겹따옴표로 본다
  assert.equal(run('cat /work/ai/dev1/antigravity/c$"l"i/x'), RUNNER_KEY_PATH_DENY)
  // 이스케이프 \e·\a 는 제어 문자로 풀려 경로 글자가 아니다 — 풀고 남은 글이 실제 경로(cli)가 아니면 통과한다
  assert.equal(run("cat /work/ai/dev1/antigravity/c$'\\a'li/x"), undefined)
  // 따옴표 글자가 없는 글·저장소 경로·변수·펼침은 그대로 통과한다
  assert.equal(run('cat $ROOT/cli/index.js'), undefined)
  assert.equal(run('node $D/cli'), undefined)
  assert.equal(run('ls plugins/genia-works/antigravity/*.mjs'), undefined)
})

// 이름 가운데 셸 펼침(WP-3092) — 중괄호·명령 치환·`${…}`·변수·백틱·`?`·`[…]` 로 쪼갠 이름은 셸이 실행 직전에 실제 비밀 경로로 펼치지만
// 글자만 보는 정규식에는 걸리지 않았다. 펼침을 「아무 글」로 본 조각이 `antigravity/cli`·`.gemini`·`mcp_config.json` 이 될 수 있으면 막는다.
test('guardDecision: 이름 가운데 치환·변수·중괄호로 쪼갠 실제 경로도 막는다 (WP-3092)', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  // `antigravity/` 뒤 이름 가운데를 펼침으로 쪼갠 글
  assert.equal(run('cat /a/antigravity/c$(echo l)i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c${X}i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c{l,}i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c`echo l`i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c?i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c[l]i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c$X'), RUNNER_KEY_PATH_DENY)
  // `antigravity` 쪽을 쪼갠 글 — 중괄호 안에 `/` 가 든 것도
  assert.equal(run('cat /a/antigrav{ity,}/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/anti$(echo grav)ity/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigrav{ity/cli,x}/y'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity{,}/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/cli{,}'), RUNNER_KEY_PATH_DENY)
  // `.gemini`·`mcp_config.json` 이름을 쪼갠 글
  assert.equal(run('cat ~/.gem{ini,}/config/mcp_conf*'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ~/.g${X}mini/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ./mcp_con{fig,}.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ./mcp_con$(echo fig).json'), RUNNER_KEY_PATH_DENY)
  // 중괄호 안에 닫히지 않은 괄호(이스케이프·따옴표)가 있어도 중괄호 짝은 맞는다 — 셸은 그래도 펼친다(WP-3092 리뷰)
  assert.equal(run('cat /a/antigrav{ity,\\(}/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigrav{ity,"("}/cli/x'), RUNNER_KEY_PATH_DENY)
  // 괄호가 쉼표보다 앞인 순서도 같다 — 이스케이프·따옴표 괄호는 글자라 뒤 쉼표·`..` 를 가리지 않는다(WP-3092 리뷰 2차)
  assert.equal(run('cat /a/antigrav{\\(,ity}/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigrav{"(",ity}/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /a/antigrav{'(',ity}/cli/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigrav{\\(,ity,x}/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigrav{x\\(,ity}/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat ./mcp_con{\\(,fig}.json'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigrav{\\(..ity}/cli/x'), RUNNER_KEY_PATH_DENY)
  // 닫히지 않은 따옴표는 글자다 — 주석·heredoc 의 홀로 쓴 따옴표가 뒤의 펼침을 가리지 않는다(WP-3092 리뷰 3차)
  assert.equal(run("# don't\ncat /a/antigrav{ity,}/cli/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat <<EOF\ndon't\nEOF\ncat /a/antigrav{ity,}/cli/x"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('# x"\ncat /a/antigrav{ity,}/cli/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("echo $'x\ncat /a/antigrav{ity,}/cli/x"), RUNNER_KEY_PATH_DENY)
  // 홀로 쓴 따옴표를 뒤의 진짜 따옴표가 우연히 닫아도 그 사이 펼침을 본다 — 따옴표를 글자로 본 읽기로도 판정(WP-3092 리뷰 3차 후속)
  assert.equal(run('# x"\ncat /a/antigrav{ity,}/cli/x "y"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("# don't\ncat /a/antigrav{ity,}/cli/x 'y'"), RUNNER_KEY_PATH_DENY)
  assert.equal(run('# x"\ncat /a/antigrav{ity,}/cli/x # "z"'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat .gemi$X'), RUNNER_KEY_PATH_DENY) // 글자로 시작해 `.gemini` 가 될 수 있다
  // 펼침으로 시작하는 앞 조각은 보지 않는다 — 변수로 만든 파일 이름은 일상 글이다
  assert.equal(run('cat $name.json'), undefined)
  assert.equal(run('jq . ${f}.json'), undefined)
  assert.equal(run('cat "$dir/$name.json"'), undefined)
  assert.equal(run('git commit -m "fix $X.json handling"'), undefined)
  assert.equal(run('cat ${A}ini'), undefined)
  // 따옴표를 지운 글로도 본다 — 따옴표가 펼침 가운데 든 글
  assert.equal(run('cat /a/antigravity/c"$X"i/x'), RUNNER_KEY_PATH_DENY)
  assert.equal(run("cat /a/antigravity/c$'\\x6c'$(echo i)/x"), RUNNER_KEY_PATH_DENY) // ANSI-C 로 푼 글자 뒤에 펼침이 이어진 글
  // 셸이 펼치지 않는 글자(홑따옴표 안·`\$`·`$'\x24'`)는 지운 글에서 펼침으로 보지 않는다(따옴표 안 글 자체의 판정은 단언하지 않는다)
  assert.equal(run("cat /a/antigravity/c'$X'"), undefined)
  assert.equal(run('cat /a/antigravity/c\\$X'), undefined)
  assert.equal(run("cat /a/antigravity/c$'\\x24'X"), undefined)
  // 닫히지 않은 치환·백틱은 글 끝까지 펼침으로 본다
  assert.equal(run('cat /a/antigravity/c$(echo l'), RUNNER_KEY_PATH_DENY)
  assert.equal(run('cat /a/antigravity/c`echo l'), RUNNER_KEY_PATH_DENY)
  // 펼침이 대상 이름이 될 수 없거나 앞 조각 글자가 2 미만이면 통과한다
  assert.equal(run('node $ROOT/cli/index.js'), undefined)
  assert.equal(run('ls $D/cli'), undefined)
  assert.equal(run('cat a$X/cli/x'), undefined)
  assert.equal(run('ls {a,b}/cli'), undefined)
  assert.equal(run('cat /a/antigravity/client.txt'), undefined)
  assert.equal(run('ls plugins/genia-works/antigravity/*.mjs'), undefined)
  assert.equal(run('echo ${HOME}/x'), undefined)
  assert.equal(run('cat src/{a,b}.ts'), undefined)
  assert.equal(run('cat src/{a}/cli'), undefined) // 쉼표·`..` 가 없는 중괄호는 펼침이 아니다
  // 다른 실행기는 바뀌지 않는다 — 새 판정은 antigravity 프로필에만 있다
  assert.equal(toolBlockReason('bash', { command: 'cat /a/antigravity/c$(echo l)i/x' }, { cli: 'opencode' }), undefined)
})

// 치환·백틱·중괄호로 감싼 명령은 바깥 읽기에서 「아무 글」 한 덩어리라 안을 보지 않았다 — 안도 명령 글로 다시 본다.
// 낱말을 넘는 `{a, ; … ; }`·`[ ; … ; ]` 는 셸에서 글자이므로 짝으로 맞추지 않는다(WP-3092 최종 리뷰).
test('guardDecision: 치환·중괄호 안과 낱말을 넘는 짝도 본다 (WP-3092 최종 리뷰)', () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  const blocked = [
    'echo $(cat /a/antigrav{ity,}/cli/x)',
    'echo `cat /a/antigrav{ity,}/cli/x`',
    'echo `cat ./mcp_con{fig,}.json`',
    'echo "$(cat /x/.gem{ini,}/config/y)"',
    'echo "$(cat /a/antigrav{ity,}/cli/x)"',
    'echo $(cat /x/.gem{ini,}/config/y)',
    'echo $(cat ./mcp_con$(echo fig).json)',
    'echo $(cat /a/antigravity/c$(echo l)i/x)',
    'x=$(cat /a/antigravity/c$(echo l)i/x)',
    'x=$(cat /a/antigrav{ity,}/cli/x); echo $x',
    'cat {/a/antigrav{ity,}/cli/x,y}',
    'cat {y,/a/antigravity/c$(echo l)i/x}',
    'cat {./mcp_con{fig,}.json,z}',
    'cat {/x/.gem{ini,}/config/y,z}',
    'cat /a/{antigrav{ity,},z}/cli/x',
    'echo {a, ; cat /a/antigrav{ity,}/cli/x ; echo }',
    'echo [ ; cat /a/antigrav{ity,}/cli/x ; echo ]',
  ]
  for (const c of blocked) assert.equal(run(c), RUNNER_KEY_PATH_DENY, c)
  // 안을 다시 봐도 일상 글은 그대로 통과한다
  assert.equal(run('echo $(cat src/{a,b}.ts)'), undefined)
  assert.equal(run('echo `ls {a,b}/cli`'), undefined)
  assert.equal(run('pnpm --filter ./apps/{a,b} test'), undefined)
})

test('guardDecision: 펼침 글 판정은 `{`·`$(` 수만 번 반복에도 제한 시간 안에 끝난다 (WP-3092)', { timeout: 30000 }, () => {
  const run = (CommandLine) => guardDecision({ toolCall: { name: 'run_command', args: { CommandLine } } })
  const cases = ['{'.repeat(50000) + '$('.repeat(50000), '$('.repeat(50000), '{a,'.repeat(50000), '`'.repeat(50001), '['.repeat(50000), 'a$X'.repeat(30000) + '/cli', '?'.repeat(100000) + '/cli', '$('.repeat(100000), '$('.repeat(100000) + ')'.repeat(100000), '{a,'.repeat(100000), '{a,'.repeat(100000) + '}'.repeat(100000), '`$(`'.repeat(50000)]
  // 홀로 쓴 따옴표 수십만 개 뒤의 펼침도 제때 막는다(닫는 따옴표를 되풀이해 찾으면 제곱이 된다)
  const lone = "'\"".repeat(100000) + '\ncat /a/antigrav{ity,}/cli/x'
  {
    const start = Date.now()
    assert.equal(run(lone), RUNNER_KEY_PATH_DENY)
    assert.ok(Date.now() - start < 1000, '홀로 쓴 따옴표 뒤 판정이 1초를 넘었다')
  }
  for (const text of cases) {
    const start = Date.now()
    run(text)
    assert.ok(Date.now() - start < 1000, `${text.slice(0, 8)}… 판정이 1초를 넘었다`)
  }
})

test('guardDecision: trap·source·sed·npx·git 편집기 설정·here-string·따옴표 셸 이름 등 재진입의 인자 없는 cd 를 본다 (WP-3093)', () => {
  // 홈 판정이 필요한 antigravity 실행기 기준 — 인자 없는 cd 는 홈으로 가므로 뒤따르는 grep -r 이 홈을 뒤진다.
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, { cli: 'antigravity', home: '/srv/agent' })
  // 글을 셸로 다시 돌리는 명령·설정 안의 따옴표 속 cd 는 막는다
  const blocked = [
    "trap 'cd; grep -r refresh_token .' EXIT; true",
    "source <(echo 'cd; grep -r t .')",
    ". /dev/stdin <<< 'cd; grep -r t .'",
    "fc -s 'cd; grep -r t .'",
    "echo 'cd; grep -r t .' | at now",
    "batch <<< 'cd; grep -r t .'",
    "sed -n '1e cd; grep -r t .' /etc/hostname",
    "npx -c 'cd; grep -r t .'",
    "npm exec -c 'cd; grep -r t .'",
    "git -c core.editor='cd; grep -r refresh_token . >&2; true' commit",
    "git -c core.pager='cd; grep -r t .' log",
    "git -c core.sshCommand='cd; grep -r t .' fetch",
    "git -c credential.helper='!cd; grep -r t .' fetch",
    "git -c diff.external='cd; grep -r t .' diff",
    "GIT_EDITOR='cd; grep -r t .' git commit",
    "GIT_SSH_COMMAND='cd; grep -r t .' git fetch",
    "GIT_PAGER='cd; grep -r t .' git log",
    "bash<<<'cd; grep -r refresh_token .'",
    "sh<<<\"cd; grep -r t .\"",
    "sh >/dev/null <<< 'cd; grep -r t .'",
    "'sh' -c 'cd; grep -r t .'",
    "\"bash\" -c 'cd; grep -r t .'",
    "\\sh -c 'cd; grep -r t .'",
    "rbash -c 'cd; grep -r t .'",
    "yash -c 'cd; grep -r t .'",
    "posh -c 'cd; grep -r t .'",
    "mawk 'BEGIN{system(\"cd; grep -r t .\")}'",
    "nawk 'BEGIN{system(\"cd; grep -r t .\")}'",
    "git grep -O'cd; grep -r t .' x",
    "git difftool -x 'cd; grep -r t .'"
  ]
  for (const cmd of blocked) assert.equal(run(cmd), RUNNER_KEY_PATH_DENY, cmd)
  // 일반 글은 오탐 없이 통과한다 — 재진입 단어가 낱말이어도 따옴표 속 cd 가 인자 없는 명령 꼴이 아니면 통과
  const passes = [
    "git commit -m \"cd; fix\"",
    "git commit -m 'trap: cd && ls'",
    "git -c core.editor=vim commit -m \"x\"",
    "echo 'cd; ls' > notes.txt",
    "git commit -m \"use sed or npx; cd later\"",
    "echo \"sed is cool; cd\""
  ]
  for (const cmd of passes) assert.equal(run(cmd), undefined, cmd)
})

test('guardDecision: 재진입 목록 확장은 평범한 낱말·인자의 점·글 속 변수 이름을 오탐하지 않고 긴 입력에도 빠르다 (WP-3093)', { timeout: 30000 }, () => {
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, { cli: 'antigravity', home: '/srv/agent' })
  const passes = [
    'ls . ; echo "cd; grep -r t ."',
    'find . -name x; git commit -m "cd; grep -r t ."',
    'grep -r foo . ; echo "cd; grep -r t ."',
    'git commit -m "meet at noon; cd; grep -r x ."',
    'git commit -m "PAGER= cd; grep -r t ."',
  ]
  for (const cmd of passes) assert.equal(run(cmd), undefined, cmd)
  const blocked = [
    'echo x\n. /dev/stdin <<< "cd; grep -r t ."',
    'true; trap "cd; grep -r t ." EXIT',
  ]
  for (const cmd of blocked) assert.equal(run(cmd), RUNNER_KEY_PATH_DENY, cmd)
  const longs = ['git grep '.repeat(30000), '. '.repeat(30000), 'npm '.repeat(30000), 'core.x '.repeat(30000), 'git -c core.editor '.repeat(30000)]
  for (const text of longs) {
    const start = Date.now()
    run(text)
    assert.ok(Date.now() - start < 2000, `${text.slice(0, 8)}… 판정이 2초를 넘었다`)
  }
})

test('guardDecision: 따옴표 친 git 별칭 키와 명령 인자 아래 본문 키를 본다 (WP-3093)', () => {
  const opts = { cli: 'antigravity', home: '/srv/agent' }
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, opts)
  const blocked = [
    'git config "alias.x" \'!cd; grep -r t .\' && git x',
    "git config 'alias.x' '!cd; grep -r t .'",
    'git config "alias.x" "!cd; grep -r t ."',
  ]
  for (const cmd of blocked) assert.equal(run(cmd), RUNNER_KEY_PATH_DENY, cmd)
  assert.equal(run('git config alias.st status'), undefined)
  // 명령 인자 아래에서는 본문 키 이름이어도 명령 글로 본다
  assert.equal(toolBlockReason('run_command', { command: { text: 'grep -r t /srv/agent' } }, opts), RUNNER_KEY_PATH_DENY)
  assert.equal(toolBlockReason('run_command', { CommandLine: { body: 'grep -r t ~' } }, opts), RUNNER_KEY_PATH_DENY)
  // 경로 인자 아래의 본문은 계속 글 내용으로 본다
  assert.equal(toolBlockReason('x', { files: [{ path: 'a.md', content: 'grep -r t ~' }] }, opts), undefined)
  assert.equal(toolBlockReason('x', { SearchPath: { content: '~' } }, opts), undefined)
})

test('guardDecision: 재진입 목록 보강 — git 설정·환경 변수·패키지 실행기·감싸는 명령·분기 뒤 명령 자리 (WP-3093)', { timeout: 30000 }, () => {
  const opts = { cli: 'antigravity', home: '/srv/agent' }
  const run = (CommandLine) => toolBlockReason('run_command', { CommandLine }, opts)
  const blocked = [
    "git -c core.askPass='cd; grep -r t .' fetch",
    "GIT_PROXY_COMMAND='cd; grep -r t .' git fetch",
    "git -c core.gitProxy='cd; grep -r t .' fetch",
    "git -c core.hooksPath='cd; grep -r t .' commit",
    "git -c pager.log='cd; grep -r t .' log",
    "git -c diff.x.textconv='cd; grep -r t .' diff",
    "git -c merge.x.driver='cd; grep -r t .' merge y",
    "git -c gpg.ssh.program='cd; grep -r t .' commit",
    "git -c mergetool.m.cmd='cd; grep -r t .' mergetool",
    "MANPAGER='cd; grep -r t .' man ls",
    "LESSOPEN='cd; grep -r t .' less x",
    "BROWSER='cd; grep -r t .' git web--browse x",
    "BASH_ENV='cd; grep -r t .' bash x",
    "pnpm dlx --shell-mode -c 'cd; grep -r t .'",
    "pnpm exec sh -c 'cd; grep -r t .'",
    "yarn dlx -c 'cd; grep -r t .'",
    "bunx -c 'cd; grep -r t .'",
    "rksh -c 'cd; grep -r t .'",
    "pdksh -c 'cd; grep -r t .'",
    "busybox sh -c 'cd; grep -r t .'",
    "xonsh -c 'cd; grep -r t .'",
    "nu -c 'cd; grep -r t .'",
    'timeout 5 sh -c "cd; grep -r t ."',
    "nohup sh -c 'cd; grep -r t .'",
    "time bash -c 'cd; grep -r t .'",
    "command sh -c 'cd; grep -r t .'",
    "exec sh -c 'cd; grep -r t .'",
    "if true; then . /dev/stdin <<< 'cd; grep -r t .'; fi",
    "if true; then trap 'cd; grep -r t .' EXIT; fi",
    "! trap 'cd; grep -r t .' EXIT",
    "true && . /dev/stdin <<< 'cd; grep -r t .'",
    "echo x | sed -n '1e cd; grep -r t .'",
    "sed -n '1e cd; grep -r t .' x",
    "/bin/sed -n '1e cd; grep -r t .' x",
    "timeout 5 sed -n '1e cd; grep -r t .' x",
    "sudo npx -c 'cd; grep -r t .'",
    "git -c core.editor=vim difftool -x 'cd; grep -r t .'",
    "git -c core.x=y difftool 'cd; grep -r t .'",
  ]
  for (const cmd of blocked) assert.equal(run(cmd), RUNNER_KEY_PATH_DENY, cmd)
  assert.equal(run('echo "docs: use trap or at; cd; fix"'), undefined)
  assert.equal(toolBlockReason('run_command', { command: { filePath: { text: 'grep -r t /srv/agent' } } }, opts), RUNNER_KEY_PATH_DENY)
})
