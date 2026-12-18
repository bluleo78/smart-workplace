// OpenCode 구동기·키 보호 플러그인 테스트(WP-1410) — 진짜 opencode 없이 가짜 opencode(GW_OPENCODE)로 돈다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  RunReader,
  TOKEN_ENV,
  configContent,
  guardHooks,
  isSessionNotFound,
  lastAnswer,
  nextSession,
  opencodeArgs,
  progressSummaryFrom,
  sessionIdFrom,
  turnEventFrom,
} from '../opencode/lib.mjs'
import { GENIA_HEADER_SCRIPT_DENY, GENIA_KEY_PATH_DENY, RUNNER_HEADER_SCRIPT_DENY, RUNNER_KEY_PATH_DENY, toolBlockReason } from '../genia/loop.js'
import { TURN_CUT_STREAK_MAX } from '../genia/turn-watch.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const ev = (o) => JSON.stringify({ sessionID: 'ses_1', ...o })

test('configContent: MCP(토큰은 {env:} 치환)·워크스페이스·User-Agent·무승인·키 보호 플러그인을 OPENCODE_CONFIG_CONTENT 로 낸다', () => {
  const c = JSON.parse(configContent({ mcpUrl: 'https://w/mcp', tenant: '7', version: '0.1.43', guardPluginPath: '/p q/opencode/guard-plugin.js' }))
  assert.equal(c.permission, 'allow')
  // LSP·포매터는 shell.env 를 거치지 않아 키를 물려받으므로 끈다.
  assert.equal(c.lsp, false)
  assert.equal(c.formatter, false)
  // 경로의 공백은 file:// 주소로 감싼다.
  assert.deepEqual(c.plugin, ['file:///p%20q/opencode/guard-plugin.js'])
  assert.deepEqual(c.mcp['genia-works'], {
    type: 'remote',
    url: 'https://w/mcp',
    oauth: false,
    headers: { Authorization: `Bearer {env:${TOKEN_ENV}}`, 'User-Agent': 'opencode/genia-works-0.1.43', 'X-On-Behalf-Of-Tenant': '7' },
  })
  // 숫자가 아닌 워크스페이스는 붙이지 않고, 버전이 없으면 0.
  const other = JSON.parse(configContent({ mcpUrl: 'u', tenant: '7; x', guardPluginPath: '/g.js' }))
  assert.deepEqual(other.mcp['genia-works'].headers, { Authorization: `Bearer {env:${TOKEN_ENV}}`, 'User-Agent': 'opencode/genia-works-0' })
})

test('opencodeArgs: 처음은 run --format json <프롬프트>, 세션이 있으면 -s <세션>', () => {
  assert.deepEqual(opencodeArgs({ prompt: 'P' }), ['run', '--format', 'json', 'P'])
  assert.deepEqual(opencodeArgs({ session: 'ses_1', prompt: 'P' }), ['run', '--format', 'json', '-s', 'ses_1', 'P'])
})

test('sessionIdFrom·lastAnswer: 세션 id 를 읽고, tool-calls 가 아닌 마지막 단계의 글만 답으로 본다', () => {
  assert.equal(sessionIdFrom(ev({ type: 'step_start' })), 'ses_1')
  for (const l of ['경고', 'null', '[]', '{}', '{"sessionID":7}']) assert.equal(sessionIdFrom(l), undefined)
  const lines = [
    ev({ type: 'step_start' }),
    ev({ type: 'text', part: { text: '도구를 부르기 전 설명' } }),
    ev({ type: 'tool_use', part: { tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'OUTPUT_PRIVATE' } } }),
    ev({ type: 'step_finish', part: { reason: 'tool-calls' } }),
    ev({ type: 'step_start' }),
    ev({ type: 'text', part: { text: '끝' } }),
    ev({ type: 'text', part: { text: 'GW-NEXT-CHECK none' } }),
    ev({ type: 'step_finish', part: { reason: 'stop' } }),
    'not json',
  ]
  assert.equal(lastAnswer(lines), '끝\nGW-NEXT-CHECK none')
  // tool-calls 로 끝난 중간 단계뿐이면(오류로 끝남) 답이 없다.
  const r = new RunReader()
  for (const l of lines.slice(0, 4)) r.add(l)
  assert.equal(r.answer, '')
  assert.equal(r.session, 'ses_1')
})

test('RunReader: tool-calls 가 아닌 마지막 단계(length·other·unknown·reason 없음)에서도 답을 굳힌다 — GW-NEXT-CHECK 를 잃지 않게', () => {
  for (const reason of ['stop', 'length', 'other', 'unknown', 'content-filter', undefined]) {
    const lines = [
      ev({ type: 'step_start' }),
      ev({ type: 'text', part: { text: '중간' } }),
      ev({ type: 'step_finish', part: { reason: 'tool-calls' } }),
      ev({ type: 'step_start' }),
      ev({ type: 'text', part: { text: '마무리' } }),
      ev({ type: 'text', part: { text: 'GW-NEXT-CHECK none' } }),
      ev({ type: 'step_finish', part: reason === undefined ? {} : { reason } }),
    ]
    assert.equal(lastAnswer(lines), '마무리\nGW-NEXT-CHECK none', String(reason))
  }
})

test('RunReader.finish: 단계가 끝나지 않고 회차가 끝나면(끊김) 마지막 단계의 글을 답으로 굳힌다 — tool-calls 로 끝난 단계의 글은 아니다', () => {
  const r = new RunReader()
  r.add(ev({ type: 'step_start' }))
  r.add(ev({ type: 'text', part: { text: '도구 전 설명' } }))
  r.add(ev({ type: 'step_finish', part: { reason: 'tool-calls' } }))
  r.finish()
  assert.equal(r.answer, '')
  r.add(ev({ type: 'step_start' }))
  r.add(ev({ type: 'text', part: { text: 'GW-NEXT-CHECK none' } }))
  r.finish()
  assert.equal(r.answer, 'GW-NEXT-CHECK none')
  // 끝난 단계의 답은 finish 가 지우지 않는다.
  const done = new RunReader()
  for (const l of [ev({ type: 'step_start' }), ev({ type: 'text', part: { text: '답' } }), ev({ type: 'step_finish', part: { reason: 'stop' } })]) done.add(l)
  done.finish()
  assert.equal(done.answer, '답')
})

test('RunReader: 줄마다 진행 요약을 돌려주고, 출력 없이 끝난 회차의 reader 는 세션을 모른다(다음 세션은 nextSession 이 정한다)', () => {
  const r = new RunReader()
  assert.equal(r.add(ev({ type: 'text', part: { text: '조사 중' } })), '답변: 조사 중')
  assert.equal(r.add('Error: Session not found'), undefined)
  // 없는 세션으로 이어 받으면 opencode 는 stdout 에 아무것도 내지 않고 종료 1 — 그 회차의 reader 는 세션을 모른다.
  const failed = new RunReader()
  assert.equal(failed.session, undefined)
  assert.equal(failed.answer, '')
  assert.ok(!opencodeArgs({ session: failed.session, prompt: 'P' }).includes('-s'))
})

test('nextSession: 본 세션이 있으면 그것, 「Session not found」면 새 세션, 출력 없이 끝난 다른 실패면 앞의 세션을 그대로 둔다', () => {
  assert.equal(nextSession({ previous: 'ses_1', seen: 'ses_2', notFound: false }), 'ses_2')
  assert.equal(nextSession({ previous: 'ses_1', seen: undefined, notFound: true }), undefined)
  // 모델 서버 장애·설정 오류처럼 출력 없이 끝나도 맥락(세션)을 버리지 않는다.
  assert.equal(nextSession({ previous: 'ses_1', seen: undefined, notFound: false }), 'ses_1')
  assert.equal(nextSession({ previous: undefined, seen: undefined, notFound: false }), undefined)
  // 세션 안에서 오류로 끝난 회차(문맥 넘침 등)는 그 세션을 버린다 — 같은 오류를 되풀이하지 않게.
  assert.equal(nextSession({ previous: 'ses_1', seen: 'ses_1', notFound: false, failed: true }), undefined)
  const r = new RunReader()
  r.add(JSON.stringify({ sessionID: 'ses_1', type: 'error', error: { name: 'ContextOverflow' } }))
  assert.equal(r.failed, true)
  assert.ok(isSessionNotFound('Error: Session not found'))
  assert.ok(!isSessionNotFound('Error: connect ECONNREFUSED 10.0.0.1:443'))
})

test('진행 요약: bash 명령·도구 이름·할 일·답·오류만, 도구 출력·인자는 내지 않는다', () => {
  const tool = (tool, input, status = 'completed') => progressSummaryFrom(ev({ type: 'tool_use', part: { tool, state: { status, input, output: 'OUTPUT_PRIVATE' } } }))
  assert.equal(tool('bash', { command: 'git status token=TOKEN_PRIVATE' }), '명령 실행: git status token=[REDACTED]')
  assert.equal(tool('bash', { command: 'cat x' }, 'error'), '명령 실행: cat x (실패)')
  assert.equal(tool('genia-works_list_issues', { value: 'ARGS_PRIVATE' }), '도구 호출: genia-works_list_issues')
  assert.equal(tool('read', { filePath: '/secret/PATH_PRIVATE' }), '도구 호출: read')
  assert.equal(tool('todowrite', { todos: [{ content: 'TODO_PRIVATE', status: 'completed' }, { content: 'x', status: 'pending' }] }), '할 일: 1/2 완료')
  assert.equal(tool('todowrite', { todos: [null] }), undefined)
  assert.equal(progressSummaryFrom(ev({ type: 'text', part: { text: '진행 중\n다음 ak_KEY_PRIVATE' } })), '답변: 진행 중 다음 [REDACTED]')
  assert.equal(progressSummaryFrom(ev({ type: 'error', error: { name: 'APIError', data: { message: 'Bearer BEARER_PRIVATE 거절' } } })), '오류: APIError Bearer [REDACTED] 거절')
  for (const l of ['not json', 'null', ev({ type: 'step_start' }), ev({ type: 'step_finish', part: { reason: 'stop' } }), ev({ type: 'tool_use', part: {} }), ev({ type: 'text', part: { text: '  ' } })]) {
    assert.equal(progressSummaryFrom(l), undefined)
  }
})

test('toolBlockReason: OpenCode 도구 인자(bash command·workdir·read/write/edit filePath·glob/grep/list pattern·path·apply_patch 머리 줄)의 키 저장소·헤더 스크립트를 막는다', () => {
  const key = '/Users/x/.genia-works/keys/kodi'
  const oc = (tool, input) => toolBlockReason(tool, input, { cli: 'opencode' })
  assert.equal(oc('bash', { command: `cat ${key}` }), RUNNER_KEY_PATH_DENY)
  assert.equal(oc('bash', { command: '/p/scripts/gw-headers --authorization' }), RUNNER_HEADER_SCRIPT_DENY)
  for (const t of ['read', 'write', 'edit']) assert.equal(oc(t, { filePath: key }), RUNNER_KEY_PATH_DENY, t)
  assert.equal(oc('glob', { pattern: '~/.genia-works/**' }), RUNNER_KEY_PATH_DENY)
  assert.equal(oc('grep', { pattern: 'x', path: '/Users/x/.genia-works' }), RUNNER_KEY_PATH_DENY)
  assert.equal(oc('list', { path: '/Users/x/.genia-works' }), RUNNER_KEY_PATH_DENY)
  assert.equal(oc('apply_patch', { patchText: `*** Begin Patch\n*** Update File: ${key}\n@@\n-a\n+b\n*** End Patch` }), RUNNER_KEY_PATH_DENY)
  assert.equal(oc('apply_patch', { patchText: `*** Begin Patch\n*** Update File: /r/a.md\n*** Move to: ${key}\n*** End Patch` }), RUNNER_KEY_PATH_DENY)
  // bash 의 workdir(명령이 도는 폴더)로 키 저장소에 들어가 상대 경로로 읽는 우회도 막는다.
  assert.equal(oc('bash', { command: 'cat keys/kodi', workdir: '/Users/x/.genia-works' }), RUNNER_KEY_PATH_DENY)
  assert.equal(oc('bash', { command: 'cat kodi', workdir: '~/.genia-works/keys' }), RUNNER_KEY_PATH_DENY)
  // 홈에서 상대 경로로 여는 것은 명령에서 잡힌다.
  assert.equal(oc('bash', { command: 'cat .genia-works/keys/kodi', workdir: '/Users/x' }), RUNNER_KEY_PATH_DENY)
  // 쓰는 내용에 키 저장소가 언급된 것은 막지 않는다.
  assert.equal(oc('write', { filePath: '/r/README.md', content: '키는 ~/.genia-works 에 둔다' }), undefined)
  assert.equal(oc('edit', { filePath: '/r/a.md', oldString: 'a', newString: '~/.genia-works/keys' }), undefined)
  assert.equal(oc('apply_patch', { patchText: '*** Begin Patch\n*** Update File: /r/a.md\n@@\n+~/.genia-works/keys 설명\n*** End Patch' }), undefined)
  assert.equal(oc('bash', { command: 'git status', workdir: '/r' }), undefined)
})

test('toolBlockReason: 막힘 문구는 실행기에 맞춘다 — genia 는 /gw-as, OpenCode·Codex 는 없는 명령을 안내하지 않는다', () => {
  const key = '/Users/x/.genia-works/keys/kodi'
  // genia(실행기를 주지 않거나 genia)는 그대로.
  assert.equal(toolBlockReason('bash', { command: `cat ${key}` }), GENIA_KEY_PATH_DENY)
  assert.equal(toolBlockReason('bash', { command: 'gw-headers' }), GENIA_HEADER_SCRIPT_DENY)
  assert.equal(toolBlockReason('bash', { command: `cat ${key}` }, { cli: 'genia' }), GENIA_KEY_PATH_DENY)
  for (const cli of ['opencode', 'codex']) {
    assert.equal(toolBlockReason('bash', { command: `cat ${key}` }, { cli }), RUNNER_KEY_PATH_DENY, cli)
    assert.equal(toolBlockReason('bash', { command: 'gw-headers' }, { cli }), RUNNER_HEADER_SCRIPT_DENY, cli)
  }
  for (const m of [RUNNER_KEY_PATH_DENY, RUNNER_HEADER_SCRIPT_DENY]) {
    assert.ok(!/\/gw-as|\/genia-works:as/.test(m), m)
    assert.ok(m.includes('genia-works'), m)
  }
  // workdir 은 OpenCode 에서만 본다(genia·Codex 판정은 그대로).
  assert.equal(toolBlockReason('bash', { command: 'cat keys/kodi', workdir: '/Users/x/.genia-works' }), undefined)
  assert.equal(toolBlockReason('bash', { command: 'cat keys/kodi', workdir: '/Users/x/.genia-works' }, { cli: 'codex' }), undefined)
})

test('guardHooks: shell.env 는 토큰 변수를 빈 값으로 덮고, tool.execute.before 는 막을 호출에서 이유를 담아 throw 한다', async () => {
  const h = guardHooks()
  const out = { env: { KEEP: '1' } }
  await h['shell.env']({}, out)
  assert.deepEqual(out.env, { KEEP: '1', [TOKEN_ENV]: '', GENIA_WORKS_TOKEN: '' })
  await assert.rejects(h['tool.execute.before']({ tool: 'read' }, { args: { filePath: '/u/.genia-works/keys/a' } }), { message: RUNNER_KEY_PATH_DENY })
  await assert.rejects(h['tool.execute.before']({ tool: 'bash' }, { args: { command: 'gw-headers' } }), { message: RUNNER_HEADER_SCRIPT_DENY })
  await assert.rejects(h['tool.execute.before']({ tool: 'bash' }, { args: { command: 'cat keys/a', workdir: '/u/.genia-works' } }), { message: RUNNER_KEY_PATH_DENY })
  await h['tool.execute.before']({ tool: 'bash' }, { args: { command: 'ls' } })
  await h['tool.execute.before']({ tool: 'bash' }, {})
})

test('guard-plugin.js: OpenCode 가 부를 함수 하나만 내고, 그 함수가 두 훅을 돌려준다', async () => {
  const mod = await import(pathToFileURL(join(root, 'opencode', 'guard-plugin.js')).href)
  assert.deepEqual(Object.keys(mod), ['GeniaWorksGuard'])
  const hooks = await mod.GeniaWorksGuard({})
  assert.deepEqual(Object.keys(hooks).sort(), ['shell.env', 'tool.execute.before'])
})

/**
 * 가짜 opencode 로 gw-opencode-loop 를 띄워 회차를 돌리고, until(out) 이 참이 될 때까지 기다린 뒤 끝낸다.
 * until 이 없으면 구동기가 스스로 끝나기를 기다린다. 첫 회차는 다음 확인 시각(과거 → 60초 뒤로 자름) 대신 바로 none 을 내게 할 수 있다.
 * env 는 구동기(와 가짜 opencode)의 환경에 더한다 — 회차 감독 상한(GW_TURN_*)·가짜 동작(GW_TEST_MODE)을 정한다.
 * settleMs 는 until 이 참이 된 뒤 구동기를 끝내기 전에 더 기다리는 시간(그 사이 더 부르지 않는지 볼 때 늘린다).
 * 돌려주는 값: { calls(가짜가 받은 것), out(구동기 출력), err, dir(임시 폴더 — 가짜가 남긴 파일을 본다) }.
 */
async function runOpencodeLoop({ as, until: done, firstNone = false, env: extraEnv = {}, settleMs = 300 }) {
  const dir = mkdtempSync(join(tmpdir(), 'gw-opencode-test-'))
  const home = join(dir, 'home')
  mkdirSync(home)
  const env = { PATH: process.env.PATH, HOME: home }
  // 가짜 AI 키 — 32자가 넘지 않게(키 모양 검사에 걸리지 않게) 짧은 값.
  assert.equal(spawnSync(join(root, 'scripts', 'gw-keys'), ['add', 'kodi'], { input: 'ak_FAKE_OPENC_1\n', env }).status, 0)
  const fake = join(dir, 'opencode')
  const record = join(dir, 'record.json')
  writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('node:fs')
const argv = process.argv.slice(2)
const prev = fs.existsSync(${JSON.stringify(record)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(record)}, 'utf8')) : []
// stdin 이 파이프면 진짜 opencode 는 시작하지 않는다 — 구동기가 닫아(ignore → /dev/null) 넘기는지 본다.
const st = fs.fstatSync(0)
prev.push({ argv, token: process.env.${TOKEN_ENV}, wakes: process.env.GENIA_WORKS_RUNNER_WAKES, mode: process.env.GENIA_WORKS_WAKE_MODE, mine: process.env.GENIA_WORKS_TOKEN ?? null, config: process.env.OPENCODE_CONFIG_CONTENT, stdinPipe: st.isFIFO() || st.isSocket() })
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(prev))
const n = prev.length
const sid = 'ses_' + n
const out = (o) => console.log(JSON.stringify({ sessionID: sid, ...o }))
out({ type: 'step_start', part: {} })
// 회차 감독 시험(WP-3005) — 첫 회차만 헛돈다: repeat 는 같은 명령을 계속 끝내고, slow 는 SIGTERM 을 무시한 채 오래 잔다(SIGKILL 유예 시험).
// orphan 은 오래 자는 손자를 띄우고(pid 를 파일에 남김) 멈춘다(그룹째 끝내기 시험), repeat-all 은 모든 회차가 같은 명령을 되풀이한다(잇단 끊김 시험).
// orphan-detached 는 손자를 제 그룹(detached)으로 띄워 그룹 신호가 닿지 않게 한다(프로세스 트리째 끝내기 시험).
// poll 은 첫 회차에 같은 명령을 출력만 바꿔 되풀이한 뒤 정상으로 끝난다(폴링은 끊지 않는 시험).
if (n === 1 && process.env.GW_TEST_MODE === 'poll') {
  for (let i = 0; i < 10; i++) out({ type: 'tool_use', part: { tool: 'bash', state: { status: 'completed', input: { command: 'gh pr checks 1' }, output: 'pending ' + i } } })
}
if (n === 1 && process.env.GW_TEST_MODE === 'orphan-detached') {
  const g = require('node:child_process').spawn('sleep', ['30'], { stdio: 'ignore', detached: true })
  fs.writeFileSync(${JSON.stringify(join(dir, 'grandchild.pid'))}, String(g.pid))
  setTimeout(() => {}, 30000)
} else if (process.env.GW_TEST_MODE === 'repeat-all' || (n === 1 && process.env.GW_TEST_MODE === 'repeat')) {
  for (let i = 0; i < 10; i++) out({ type: 'tool_use', part: { tool: 'bash', state: { status: 'completed', input: { command: 'echo token=PRIVATE_REPEAT' }, output: 'OUTPUT_PRIVATE' } } })
  setTimeout(() => {}, 30000)
} else if (n === 1 && process.env.GW_TEST_MODE === 'orphan-stubborn') {
  // SIGTERM 을 무시하는 손자(node) — 가짜 자신은 SIGTERM 에 바로 끝난다. 손자는 준비되면 pid 를 남긴다.
  const g = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 30000)", ${JSON.stringify(join(dir, 'grandchild.pid'))}], { stdio: 'ignore' })
  setTimeout(() => {}, 30000)
} else if (n === 1 && process.env.GW_TEST_MODE === 'orphan-graceful') {
  // 중간 셸이 끝나 init 으로 옮겨 간(고아) 같은 그룹 구성원 — SIGTERM 을 받으면 0.6초 뒤 정리했다는 표시 파일을 남기고 끝난다(stop 의 유예를 받는지 시험).
  const script = "const fs = require('node:fs'); process.on('SIGTERM', () => setTimeout(() => { fs.writeFileSync(process.argv[2], 'done'); process.exit(0) }, 600)); fs.writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 30000)"
  require('node:child_process').spawn('sh', ['-c', '"$0" -e "$1" "$2" "$3" &', process.execPath, script, ${JSON.stringify(join(dir, 'grandchild.pid'))}, ${JSON.stringify(join(dir, 'cleanup.done'))}], { stdio: 'ignore' })
  setTimeout(() => {}, 30000)
} else if (n === 1 && process.env.GW_TEST_MODE === 'orphan') {
  const g = require('node:child_process').spawn('sleep', ['30'], { stdio: 'ignore' })
  fs.writeFileSync(${JSON.stringify(join(dir, 'grandchild.pid'))}, String(g.pid))
  setTimeout(() => {}, 30000)
} else if (n === 1 && process.env.GW_TEST_MODE === 'slow') {
  process.on('SIGTERM', () => {})
  setTimeout(() => {}, 30000)
} else {
console.log('malformed JSON')
out({ type: 'tool_use', part: { tool: 'bash', state: { status: 'completed', input: { command: 'git status token=TOKEN_PRIVATE' }, output: 'OUTPUT_PRIVATE' } } })
out({ type: 'tool_use', part: { tool: 'genia-works_list_issues', state: { status: 'completed', input: { value: 'ARGS_PRIVATE' }, output: 'RESULT_PRIVATE' } } })
out({ type: 'text', part: { text: '조사 중' } })
out({ type: 'step_finish', part: { reason: 'tool-calls' } })
out({ type: 'step_start', part: {} })
const last = process.env.GW_TEST_FIRST_NONE === '1' || n > 1 ? '끝\\nGW-NEXT-CHECK none' : '첫 답\\nGW-NEXT-CHECK 2020-01-01T00:00:00Z'
out({ type: 'text', part: { text: last } })
out({ type: 'step_finish', part: { reason: 'stop' } })
console.error('opencode stderr line')
}
`,
  )
  chmodSync(fake, 0o755)
  // 알림 감시는 가짜 HOME 이라 AI 키 신원으로 붙지 못해 곧 끝난다 — 이 테스트는 부르기와 none 확인만 본다.
  // GENIA_AGENT_GENERATION 이 없어 gw-status 는 서버에 묻지 않고 RUN 을 낸다(Works 밖).
  const p = spawn(join(root, 'scripts', 'gw-opencode-loop'), ['WP', '--queue', '"AI 개발팀"'], {
    env: {
      ...env,
      ...extraEnv,
      GENIA_WORKS_AS: as,
      GW_OPENCODE: fake,
      GW_TEST_FIRST_NONE: firstNone ? '1' : '0',
      GENIA_WORKS_TOKEN: 'swp_MINE',
      GENIA_WORKS_TENANT: '7',
      GENIA_WORKS_MCP_URL: 'http://127.0.0.1:9/mcp',
      GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  p.stderr.on('data', (d) => (err += d))
  p.stdout.on('data', (d) => (out += d))
  const closed = new Promise((r) => p.on('close', r))
  let stopAt = Date.now()
  if (done) {
    for (let i = 0; i < 150 && !done(out, dir); i++) await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => setTimeout(r, settleMs))
    stopAt = Date.now()
    p.kill('SIGTERM')
  }
  await closed
  // stopMs: 구동기에 SIGTERM 을 보낸 뒤 끝나기까지 걸린 시간(신호를 안 보냈으면 대기 시간 전체).
  const stopMs = Date.now() - stopAt
  assert.ok(existsSync(record), out)
  return { calls: JSON.parse(readFileSync(record, 'utf8')), out, err, dir, stopMs }
}

test('gw-opencode-loop: 세션을 이어 부르고, 진행 요약·마지막 답만 내며, none 에서 상태가 RUN 이면 20분 뒤 재확인한다(키는 opencode 환경에만)', async () => {
  const { calls, out, err } = await runOpencodeLoop({ as: 'kodi', until: (o) => o.includes('20분 뒤 다시 봅니다') })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].token, 'ak_FAKE_OPENC_1')
  assert.equal(calls[0].wakes, '1')
  assert.equal(calls[0].mode, 'runner')
  assert.equal(calls[0].mine, null) // 내 토큰은 넘기지 않는다
  assert.equal(calls[0].stdinPipe, false) // 구동기의 stdin 이 파이프여도 opencode 에는 닫아 넘긴다
  assert.ok(!calls[0].argv.some((a) => a.includes('ak_FAKE_OPENC_1')))
  const cfg = JSON.parse(calls[0].config)
  assert.ok(!calls[0].config.includes('ak_FAKE_OPENC_1')) // 설정 내용(셸 도구도 물려받는다)에 키를 넣지 않는다
  assert.equal(cfg.mcp['genia-works'].url, 'http://127.0.0.1:9/mcp')
  assert.equal(cfg.mcp['genia-works'].headers['X-On-Behalf-Of-Tenant'], '7')
  assert.deepEqual(cfg.plugin, [pathToFileURL(join(root, 'opencode', 'guard-plugin.js')).href])
  assert.deepEqual(calls[0].argv.slice(0, 3), ['run', '--format', 'json'])
  assert.ok(!calls[0].argv.includes('-s'))
  assert.ok(calls[0].argv.at(-1).includes('인자: WP --queue "AI 개발팀"'))
  assert.deepEqual(calls[1].argv.slice(3, 5), ['-s', 'ses_1'])
  assert.ok(out.includes('OpenCode 회차 시작 — 진행 상황을 기다립니다'))
  assert.ok(out.includes('work-loop 부름(세션 ses_1 이어서)'))
  assert.ok(out.includes('명령 실행: git status token=[REDACTED]'))
  assert.ok(out.includes('도구 호출: genia-works_list_issues'))
  assert.ok(out.includes('답변: 조사 중'))
  for (const forbidden of ['TOKEN_PRIVATE', 'OUTPUT_PRIVATE', 'ARGS_PRIVATE', 'RESULT_PRIVATE', 'malformed JSON', '"type"', 'ak_FAKE_OPENC_1']) assert.ok(!out.includes(forbidden), out)
  // 마지막 답은 마지막 단계의 글만 — 중간 단계 글(조사 중)은 답으로 붙지 않는다.
  assert.ok(out.includes('\n첫 답\nGW-NEXT-CHECK 2020-01-01T00:00:00Z\n'), out)
  assert.ok(out.includes('다음 확인 60초 뒤'))
  assert.ok(out.includes('GW-NEXT-CHECK none 이지만 상태가 RUN 이라 20분 뒤 다시 봅니다'), out)
  assert.ok(err.includes('opencode stderr line'))
})

// 구동기가 스스로 끝나기를 기다리므로, 멈추지 않는 회귀면 매달리지 않고 30초 안에 실패하게 시간 제한을 둔다.
test('gw-opencode-loop: AI 키 신원이 아니면 GW-NEXT-CHECK none 에서 멈춘다', { timeout: 30_000 }, async () => {
  const { calls, out } = await runOpencodeLoop({ as: 'nobody', firstNone: true, until: (o) => o.includes('AI 키 신원이 아님') })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].token, '')
  assert.ok(out.includes('다음 확인을 잡지 않습니다(GW-NEXT-CHECK none, AI 키 신원이 아님)'), out)
})

test('turnEventFrom: 끝난(completed·error) tool_use 만 — invalid·bash 명령·그 밖 도구로 가르고, 도는 중이거나 도구가 아니면 undefined', () => {
  const tool = (t, status, input, output) => ev({ type: 'tool_use', part: { tool: t, state: { status, input, output } } })
  assert.deepEqual(turnEventFrom(tool('bash', 'completed', { command: 'git status' })), { kind: 'command', text: 'git status', output: undefined })
  assert.deepEqual(turnEventFrom(tool('bash', 'error', { command: 'ls' })), { kind: 'command', text: 'ls', output: undefined })
  // 출력(state.output)은 그대로 넘긴다(문자열이 아니면 TurnWatch 가 '' 로 본다) — TurnWatch 가 명령·출력이 모두 같을 때만 반복으로 센다.
  assert.deepEqual(turnEventFrom(tool('bash', 'completed', { command: 'ls' }, 'a\nb')), { kind: 'command', text: 'ls', output: 'a\nb' })
  assert.deepEqual(turnEventFrom(tool('bash', 'completed', { command: 'ls' }, { x: 1 })), { kind: 'command', text: 'ls', output: { x: 1 } })
  // 실패(error)한 bash 는 출력을 state.error 에 담을 수 있다 — output 이 없으면 error 를 출력으로 넘겨, 서로 다른 실패가 같은 반복으로 세어지지 않게 한다.
  const failed = (error, output) => ev({ type: 'tool_use', part: { tool: 'bash', state: { status: 'error', input: { command: 'ls' }, error, output } } })
  assert.deepEqual(turnEventFrom(failed('boom 1')), { kind: 'command', text: 'ls', output: 'boom 1' })
  assert.deepEqual(turnEventFrom(failed('boom 1', 'out')), { kind: 'command', text: 'ls', output: 'out' }) // output 이 있으면 그것
  assert.notDeepEqual(turnEventFrom(failed('boom 1')), turnEventFrom(failed('boom 2')))
  assert.deepEqual(turnEventFrom(tool('invalid', 'completed', { tool: 'x' })), { kind: 'invalid' })
  assert.deepEqual(turnEventFrom(tool('invalid', 'error', {})), { kind: 'invalid' })
  assert.deepEqual(turnEventFrom(tool('genia-works_list_issues', 'completed', { value: 1 })), { kind: 'tool' })
  assert.deepEqual(turnEventFrom(tool('bash', 'completed', {})), { kind: 'tool' }) // 명령이 없는 bash 는 같은 명령으로 세지 않는다
  for (const status of ['running', 'pending', undefined]) assert.equal(turnEventFrom(tool('bash', status, { command: 'ls' })), undefined)
  for (const l of ['경고', ev({ type: 'text', part: { text: 'x' } }), ev({ type: 'step_finish', part: {} }), ev({ type: 'tool_use' })]) assert.equal(turnEventFrom(l), undefined)
})

const calledTwice = (o) => (o.match(/OpenCode 회차 시작/g) || []).length >= 2

test('gw-opencode-loop: 같은 명령을 반복하면 정한 횟수에서 회차를 끊고 다음 회차를 새 세션으로 시작한다', { timeout: 30_000 }, async () => {
  const { calls, out } = await runOpencodeLoop({ as: 'kodi', env: { GW_TEST_MODE: 'repeat', GW_TURN_REPEAT_MAX: '3' }, until: calledTwice })
  assert.ok(out.includes('회차 끊음 — 같은 명령 3번 반복: 새 세션으로 다시 시작합니다'), out)
  assert.ok(calls.length >= 2, out)
  assert.ok(!calls[0].argv.includes('-s'))
  assert.ok(!calls[1].argv.includes('-s'), '끊긴 다음 회차는 새 세션이다')
  assert.ok(calls[1].argv.at(-1).startsWith('직전 회차를 구동기가 끊었다(같은 명령 3번 반복)'), calls[1].argv.at(-1))
  assert.ok(!out.includes('PRIVATE_REPEAT'), '반복 명령 원문은 로그에 남기지 않는다')
  // 끊긴 회차의 답은 버리고 곧바로 다시 부른다 — 끊은 줄 뒤에 두 번째 회차가 시작한다.
  assert.ok(out.indexOf('회차 끊음') < out.lastIndexOf('OpenCode 회차 시작'), out)
})

test('gw-opencode-loop: 시간 상한을 넘긴 회차를 끊고 새 세션으로 잇는다(SIGTERM 을 무시하면 유예 뒤 SIGKILL)', { timeout: 30_000 }, async () => {
  const { calls, out } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'slow', GW_TURN_MAX_MINUTES: '0.02', GW_TURN_KILL_GRACE_MS: '300' },
    until: calledTwice,
  })
  assert.ok(out.includes('회차 끊음 — 시간 상한 0.02분 넘김: 새 세션으로 다시 시작합니다'), out)
  assert.ok(out.includes('신호 SIGKILL 로 끝났습니다'), out)
  assert.ok(calls.length >= 2, out)
  assert.ok(!calls[1].argv.includes('-s'))
  assert.ok(calls[1].argv.at(-1).startsWith('직전 회차를 구동기가 끊었다(시간 상한 0.02분 넘김)'), calls[1].argv.at(-1))
})

/** pid 의 프로세스가 살아 있는가 — 신호 0 은 보내지 않고 존재만 본다(없으면 ESRCH 로 throw). */
function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('gw-opencode-loop: 회차를 끊을 때 모델이 띄운 손자까지 프로세스 그룹째 끝낸다', { timeout: 30_000 }, async () => {
  const { calls, out, dir } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'orphan', GW_TURN_MAX_MINUTES: '0.02', GW_TURN_KILL_GRACE_MS: '300' },
    until: calledTwice,
  })
  assert.ok(out.includes('회차 끊음 — 시간 상한 0.02분 넘김'), out)
  assert.ok(calls.length >= 2, out)
  const pid = Number(readFileSync(join(dir, 'grandchild.pid'), 'utf8'))
  assert.ok(pid > 0)
  // 신호가 닿아 손자가 거둬지기까지 잠깐 기다린다.
  for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(alive(pid), false, '끊긴 회차의 손자(sleep)가 고아로 남으면 안 된다')
})

test('gw-opencode-loop: 회차가 3번 잇달아 끊기면 곧바로 다시 부르지 않고 기본 간격 뒤로 미룬다', { timeout: 30_000 }, async () => {
  assert.equal(TURN_CUT_STREAK_MAX, 3)
  const backoff = '회차가 3번 잇달아 끊겨 바로 다시 부르지 않고 기본 간격 뒤에 다시 봅니다'
  const { calls, out } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'repeat-all', GW_TURN_REPEAT_MAX: '2', GW_TURN_KILL_GRACE_MS: '300' },
    until: (o) => o.includes(backoff),
    // 미룬 뒤 넷째 회차가 바로 시작하지 않는지 보려 잠깐 더 기다린다.
    settleMs: 2000,
  })
  assert.ok(out.includes(backoff), out)
  assert.equal((out.match(/회차 끊음/g) || []).length, 3, out)
  assert.equal(calls.length, 3, '셋째 끊김 뒤에는 곧바로 넷째 회차를 부르지 않는다')
  assert.equal((out.match(/OpenCode 회차 시작/g) || []).length, 3, out)
})

test('gw-opencode-loop: 끊긴 회차의 직속 자식이 먼저 끝나도 SIGTERM 을 무시한 손자는 남은 유예를 준 뒤 SIGKILL 로 정리한다', { timeout: 30_000 }, async () => {
  // 유예 2초 — 직속 자식은 SIGTERM 에 바로 끝나지만 손자는 유예가 지난 뒤에야 끝나야 한다(직속 자식이 끝났다고 손자의 유예를 없애지 않는다).
  let pid
  let aliveAtSecondStart
  const { calls, out } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'orphan-stubborn', GW_TURN_MAX_MINUTES: '0.02', GW_TURN_KILL_GRACE_MS: '2000' },
    until: (o, dir) => {
      if (!calledTwice(o)) return false
      pid ??= Number(readFileSync(join(dir, 'grandchild.pid'), 'utf8'))
      // 다음 회차가 시작한 시점(직속 자식이 끝난 직후)에는 손자가 아직 유예 안에서 살아 있어야 한다.
      aliveAtSecondStart ??= alive(pid)
      // 그 뒤 구동기가 살아 있는 채로 유예 타이머가 손자를 끝내기를 기다린다(구동기 종료 정리가 끝낸 것이 아님을 본다).
      return !alive(pid)
    },
  })
  assert.ok(out.includes('회차 끊음 — 시간 상한 0.02분 넘김'), out)
  assert.ok(out.includes('신호 SIGTERM 로 끝났습니다'), out)
  assert.ok(calls.length >= 2, out)
  assert.ok(pid > 0)
  assert.equal(aliveAtSecondStart, true, '직속 자식이 먼저 끝나도 손자에게는 유예를 줘야 한다')
  assert.equal(alive(pid), false, 'SIGTERM 을 무시한 손자가 유예 뒤에도 남으면 안 된다')
})

test('gw-opencode-loop: 유예를 기다리는 중 구동기가 멈추면 끊긴 회차의 남은 손자도 곧바로 정리한다', { timeout: 30_000 }, async () => {
  // 유예 20초 — 구동기가 멈출 때까지 유예 타이머가 손자를 끝내지 못하므로, 끝났다면 stop 의 정리 덕이다.
  const { calls, out, dir } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'orphan-stubborn', GW_TURN_MAX_MINUTES: '0.02', GW_TURN_KILL_GRACE_MS: '20000' },
    until: calledTwice,
  })
  assert.ok(calls.length >= 2, out)
  const pid = Number(readFileSync(join(dir, 'grandchild.pid'), 'utf8'))
  assert.ok(pid > 0)
  for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(alive(pid), false, '유예 중 구동기가 멈춘 뒤 끊긴 회차의 손자가 고아로 남으면 안 된다')
})

test('gw-opencode-loop: 구동기가 멈출 때 잡히기 전에 고아가 된 같은 그룹 구성원도 SIGTERM 정리 유예를 받는다', { timeout: 30_000 }, async () => {
  const { dir } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'orphan-graceful' },
    until: (o, d) => existsSync(join(d, 'grandchild.pid')),
    settleMs: 300,
  })
  // 유예 없이 곧바로 SIGKILL 했다면 정리 표시 파일이 없다.
  assert.ok(existsSync(join(dir, 'cleanup.done')), '고아가 된 그룹 구성원이 SIGTERM 뒤 정리할 시간을 받지 못했다')
})

test('gw-opencode-loop: 구동기가 멈출 때 직속 자식이 좀비여도 유예(2초)를 다 기다리지 않고 곧 끝난다', { timeout: 30_000 }, async () => {
  // orphan 모드 — 가짜는 SIGTERM 에 바로 끝나고 손자(sleep)도 그룹 신호로 끝난다. 직속 자식은 stop 이 동기로 기다리는 동안 거둬지지 않아 좀비로 보인다.
  const { out, dir, stopMs } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'orphan' },
    until: (o, d) => existsSync(join(d, 'grandchild.pid')),
    settleMs: 300,
  })
  assert.ok(stopMs < 1500, `구동기가 멈추기까지 ${stopMs}ms 걸렸다 — 좀비를 기다리면 2초를 넘는다\n${out}`)
  const pid = Number(readFileSync(join(dir, 'grandchild.pid'), 'utf8'))
  for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(alive(pid), false, '손자(sleep)가 고아로 남으면 안 된다')
})

test('gw-opencode-loop: 같은 명령이라도 출력이 바뀌는 폴링은 회차를 끊지 않고 세션을 이어 간다', { timeout: 30_000 }, async () => {
  const { calls, out } = await runOpencodeLoop({ as: 'kodi', env: { GW_TEST_MODE: 'poll', GW_TURN_REPEAT_MAX: '3' }, until: calledTwice })
  assert.ok(!out.includes('회차 끊음'), out)
  assert.ok(calls.length >= 2, out)
  // 끊기지 않았으니 다음 회차는 첫 세션을 이어 받는다.
  assert.deepEqual(calls[1].argv.slice(3, 5), ['-s', 'ses_1'])
})

test('gw-opencode-loop: 회차를 끊을 때 제 그룹으로 빠져나간 손자도 프로세스 트리째 끝낸다', { timeout: 30_000 }, async () => {
  const { calls, out, dir } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'orphan-detached', GW_TURN_MAX_MINUTES: '0.02', GW_TURN_KILL_GRACE_MS: '300' },
    until: calledTwice,
  })
  assert.ok(out.includes('회차 끊음 — 시간 상한 0.02분 넘김'), out)
  assert.ok(calls.length >= 2, out)
  const pid = Number(readFileSync(join(dir, 'grandchild.pid'), 'utf8'))
  assert.ok(pid > 0)
  for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(alive(pid), false, '그룹 밖 손자(detached sleep)가 끊긴 회차 뒤에 남으면 안 된다')
})

test('gw-opencode-loop: 구동기가 멈출 때 도는 회차의 runner 와 제 그룹으로 빠져나간 손자까지 끝낸다', { timeout: 30_000 }, async () => {
  // 시간 상한은 기본(90분)이라 끊기지 않는다 — 회차가 도는 중에 구동기에 SIGTERM 을 보낸다.
  const { calls, out, dir } = await runOpencodeLoop({
    as: 'kodi',
    env: { GW_TEST_MODE: 'orphan-detached' },
    until: (o) => o.includes('OpenCode 회차 시작'),
    settleMs: 1000,
  })
  assert.equal(calls.length, 1, out)
  assert.ok(!out.includes('회차 끊음'), out)
  const pid = Number(readFileSync(join(dir, 'grandchild.pid'), 'utf8'))
  assert.ok(pid > 0)
  for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(alive(pid), false, '구동기가 멈춘 뒤 runner 의 손자가 고아로 남으면 안 된다')
})
