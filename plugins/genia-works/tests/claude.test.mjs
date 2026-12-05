// Claude 구동기의 stream-json 읽기 테스트(WP-2416) — 진짜 claude 없이 순수 함수(인자·프롬프트·요약·스트림 읽기)와, 가짜 claude 로 띄운 구동기 스크립트(gw-claude-loop)의 동작을 검증한다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeArgs, claudePrompt, progressSummaryFrom, ClaudeStreamReader } from '../claude/lib.mjs'

const asst = (...content) => JSON.stringify({ type: 'assistant', message: { content } })
const tool = (name, input) => ({ type: 'tool_use', name, input })

test('claudeArgs·claudePrompt: 무승인 stream-json 인자와 work-loop 프롬프트', () => {
  assert.deepEqual(claudeArgs({ prompt: 'P' }), ['-p', '--permission-mode', 'bypassPermissions', '--output-format', 'stream-json', '--verbose', 'P'])
  assert.equal(claudePrompt(' WP --queue "AI 개발팀" '), '/genia-works:work-loop WP --queue "AI 개발팀"')
})

test('progressSummaryFrom: 도구·할 일·답변을 요약하고 비밀값은 가린다', () => {
  assert.equal(progressSummaryFrom(asst(tool('Bash', { command: 'git status' }))), '명령 실행: git status')
  assert.equal(
    progressSummaryFrom(asst(tool('mcp__plugin_genia-works_genia-works__get_member', { username: 'me' }))),
    'MCP 호출: plugin_genia-works_genia-works/get_member',
  )
  assert.equal(progressSummaryFrom(asst(tool('Read', { file_path: '/x' }))), '도구: Read')
  assert.equal(progressSummaryFrom(asst(tool('TodoWrite', { todos: [{ status: 'completed' }, { status: 'pending' }] }))), '할 일: 1/2 완료')
  assert.equal(progressSummaryFrom(asst({ type: 'text', text: '진행 중\n다음' })), '답변: 진행 중 다음')
  const cmd = progressSummaryFrom(asst(tool('Bash', { command: 'echo token=TOKEN_PRIVATE' })))
  assert.ok(!cmd.includes('TOKEN_PRIVATE') && cmd.includes('[REDACTED]'))
  const txt = progressSummaryFrom(asst({ type: 'text', text: 'token=TOKEN_PRIVATE' }))
  assert.ok(!txt.includes('TOKEN_PRIVATE') && txt.includes('[REDACTED]'))
})

test('progressSummaryFrom: 요약할 것이 없는 줄은 무시한다', () => {
  for (const line of [
    'not json',
    '{}',
    '{"type":"system","subtype":"init"}',
    '{"type":"user"}',
    JSON.stringify({ type: 'assistant', message: { content: 'x' } }),
    asst(tool(5, {})),
    asst(tool('Bash', { command: '' })),
  ]) assert.equal(progressSummaryFrom(line), undefined, line)
})

test('ClaudeStreamReader: 진행 요약을 돌려주고 result 를 최종 답으로 쓴다', () => {
  const r = new ClaudeStreamReader()
  assert.equal(r.answer, '')
  assert.equal(r.add(asst({ type: 'text', text: '중간' })), '답변: 중간')
  assert.equal(r.answer, '중간')
  assert.equal(r.add(JSON.stringify({ type: 'result', subtype: 'success', result: 7 })), undefined)
  assert.equal(r.answer, '중간')
  const final = '끝\nGW-NEXT-CHECK 2026-12-05T10:00:00Z'
  r.add(JSON.stringify({ type: 'result', subtype: 'success', result: final }))
  assert.equal(r.answer, final)
})

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

test('gw-claude-loop: 인자가 없으면 종료 2 와 사용법을 낸다', () => {
  const r = spawnSync(join(root, 'scripts', 'gw-claude-loop'), [], { env: { PATH: process.env.PATH }, encoding: 'utf8' })
  assert.equal(r.status, 2)
  assert.ok(r.stderr.includes('사용: gw-claude-loop'), r.stderr)
})

/**
 * 가짜 claude(GW_CLAUDE)로 gw-claude-loop 를 띄워 assistant·result 줄을 내게 하고, 출력에 다음 확인 로그가 보이면 SIGTERM 으로 끈다.
 * 돌려주는 값: { calls(가짜 claude 가 받은 것), out(구동기 출력) }.
 */
async function runClaudeLoop(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gw-claude-test-'))
  // 임시 폴더(가짜 HOME 의 키 파일 포함)는 테스트가 끝나면 지운다.
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  mkdirSync(home)
  const env = { PATH: process.env.PATH, HOME: home }
  assert.equal(spawnSync(join(root, 'scripts', 'gw-keys'), ['add', 'kodi'], { input: 'ak_FAKE_CLAUDE_1\n', env }).status, 0)
  const fake = join(dir, 'claude')
  const record = join(dir, 'record.json')
  const next = new Date(Date.now() + 90_000).toISOString()
  writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('node:fs')
// stdin 이 닫혀 있으면 곧바로 끝난다 — 열려 있으면 여기서 멈춰 테스트가 실패한다.
process.stdin.resume()
process.stdin.on('end', () => {
  const argv = process.argv.slice(2)
  const env = process.env
  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify([{ argv, mode: env.GENIA_WORKS_WAKE_MODE, unattended: env.GENIA_WORKS_UNATTENDED, mine: env.GENIA_WORKS_TOKEN ?? null, stdinClosed: true, leaked: JSON.stringify(env).includes('ak_FAKE_CLAUDE_1') }]))
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }))
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: '끝\\nGW-NEXT-CHECK ${next}\\n' }))
})
`,
  )
  chmodSync(fake, 0o755)
  const p = spawn(join(root, 'scripts', 'gw-claude-loop'), ['WP', '--queue', '"AI 개발팀"'], {
    env: { ...env, GENIA_WORKS_AS: 'kodi', GW_CLAUDE: fake, GENIA_WORKS_TOKEN: 'swp_MINE', GENIA_WORKS_API_URL: 'http://127.0.0.1:9/api/v1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  p.stdout.on('data', (d) => (out += d))
  const closed = new Promise((r) => p.on('close', r))
  for (let i = 0; i < 150 && !out.includes('다음 확인'); i++) await new Promise((r) => setTimeout(r, 100))
  await new Promise((r) => setTimeout(r, 300))
  p.kill('SIGTERM')
  await closed
  assert.ok(existsSync(record), out)
  return { calls: JSON.parse(readFileSync(record, 'utf8')), out }
}

test('gw-claude-loop: 새 대화로 work-loop 를 부르고, 내 토큰·AI 키는 넘기지 않으며, 진행 요약과 다음 확인을 로그한다', { timeout: 30_000 }, async (t) => {
  const { calls, out } = await runClaudeLoop(t)
  const [c] = calls
  assert.equal(c.argv.at(-1), '/genia-works:work-loop WP --queue "AI 개발팀"')
  assert.ok(c.argv.includes('-p'))
  assert.ok(c.argv.includes('stream-json'))
  assert.equal(c.mode, 'runner')
  assert.equal(c.unattended, '1')
  assert.equal(c.mine, null)
  assert.equal(c.leaked, false)
  assert.ok(out.includes('명령 실행: ls'), out)
  assert.ok(out.includes('다음 확인'), out)
  assert.ok(!out.includes('ak_FAKE_CLAUDE_1'))
})
