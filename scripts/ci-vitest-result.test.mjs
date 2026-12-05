// ci-vitest-result.sh 의 CI 결과 판정·기다림(WP-2003·WP-2418) — 가짜 gh 로 실제 스크립트를 돈다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./husky/ci-vitest-result.sh', import.meta.url))

// 호출될 때마다 시퀀스 파일의 첫 줄을 내고 지우는 가짜 gh — 비면 마지막 줄을 계속 낸다. 호출 횟수도 센다.
const FAKE_GH = `#!/bin/sh
echo x >> "$FAKE_GH_SEQ.count"
if [ -s "$FAKE_GH_SEQ" ]; then
  line=$(head -n 1 "$FAKE_GH_SEQ")
  tail -n +2 "$FAKE_GH_SEQ" > "$FAKE_GH_SEQ.rest"
  mv "$FAKE_GH_SEQ.rest" "$FAKE_GH_SEQ"
  printf '%s' "$line" > "$FAKE_GH_SEQ.last"
else
  line=$(cat "$FAKE_GH_SEQ.last")
fi
if [ "$line" = FAIL ]; then
  exit 1
fi
echo "$line"
`

// 실제로 쉬지 않고 받은 인자만 기록하는 가짜 sleep — 테스트를 빠르게 하고 poll 값을 관찰한다.
const FAKE_SLEEP = `#!/bin/sh
echo "$1" >> "$FAKE_GH_SEQ.sleeps"
`

// 만든 임시 폴더 — 테스트가 끝나면 지운다.
const dirs = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

// seq 줄들로 스크립트를 돌려 { status, stdout, calls, sleeps } 를 돌려준다.
function run(seq, env = {}, args = ['abc123']) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-vitest-'))
  dirs.push(dir)
  const gh = join(dir, 'gh')
  const sleep = join(dir, 'sleep')
  writeFileSync(sleep, FAKE_SLEEP)
  chmodSync(sleep, 0o755)
  writeFileSync(gh, FAKE_GH)
  chmodSync(gh, 0o755)
  const seqFile = join(dir, 'seq')
  writeFileSync(seqFile, seq.join('\n') + '\n')
  // 개발자 셸에 내보낸 기다림 값이 기본값 테스트를 흔들지 않게 물려받은 환경에서 뺀다.
  const base = { ...process.env }
  delete base.CI_VITEST_WAIT_SECONDS
  delete base.CI_VITEST_POLL_SECONDS
  const r = spawnSync('sh', [script, ...args], {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...base, PATH: dir + ':' + process.env.PATH, FAKE_GH_SEQ: seqFile, ...env },
  })
  const countFile = seqFile + '.count'
  const calls = existsSync(countFile) ? readFileSync(countFile, 'utf8').split('\n').filter(Boolean).length : 0
  const sleepFile = seqFile + '.sleeps'
  const sleeps = existsSync(sleepFile) ? readFileSync(sleepFile, 'utf8').split('\n').filter(Boolean) : []
  return { status: r.status, stdout: r.stdout, calls, sleeps }
}

test('CI 통과면 0', () => {
  const r = run(['completed success'])
  assert.equal(r.status, 0)
  assert.match(r.stdout, /main CI 통과/)
})

test('WAIT 0 이면 진행 중일 때 기다리지 않고 2', () => {
  const r = run(['in_progress '])
  assert.equal(r.status, 2)
  assert.equal(r.calls, 1)
})

test('진행 중이다가 기다리는 동안 통과하면 0', () => {
  const r = run(['in_progress ', 'in_progress ', 'completed success'], { CI_VITEST_WAIT_SECONDS: '3', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 0)
  assert.equal(r.calls, 3)
})

test('기다리는 동안 CI 실패면 바로 2', () => {
  const r = run(['in_progress ', 'completed failure'], { CI_VITEST_WAIT_SECONDS: '10', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.equal(r.calls, 2)
  assert.match(r.stdout, /main CI 실패/)
})

test('시간 초과면 2', () => {
  const r = run(['in_progress '], { CI_VITEST_WAIT_SECONDS: '2', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.match(r.stdout, /2초 기다려도/)
  assert.equal(r.calls, 3)
})

test('실행 없음은 기다리지 않고 2', () => {
  const r = run(['null null'], { CI_VITEST_WAIT_SECONDS: '10', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.equal(r.calls, 1)
})

test('조회 실패는 바로 2', () => {
  const r = run(['FAIL'], { CI_VITEST_WAIT_SECONDS: '10', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.match(r.stdout, /조회 실패/)
})

test('sha 없으면 2', () => {
  const r = run(['completed success'], {}, [])
  assert.equal(r.status, 2)
})

test('WAIT 가 숫자가 아니면 0 으로 보고 기다리지 않고 2', () => {
  const r = run(['in_progress '], { CI_VITEST_WAIT_SECONDS: 'abc', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.equal(r.calls, 1)
  assert.deepEqual(r.sleeps, [])
})

test('POLL 이 0·음수·숫자가 아니면 30 으로 되돌려 쉰다', () => {
  for (const poll of ['0', '-1', 'abc', '', '000']) {
    const r = run(['in_progress '], { CI_VITEST_WAIT_SECONDS: '60', CI_VITEST_POLL_SECONDS: poll })
    assert.equal(r.status, 2, 'poll=' + poll)
    assert.deepEqual(r.sleeps, ['30', '30'], 'poll=' + poll)
    assert.equal(r.calls, 3, 'poll=' + poll)
  }
})

test('마지막 쉼은 남은 시간만큼으로 줄여 WAIT 를 넘지 않는다', () => {
  const short = run(['in_progress '], { CI_VITEST_WAIT_SECONDS: '1', CI_VITEST_POLL_SECONDS: '30' })
  assert.equal(short.status, 2)
  assert.deepEqual(short.sleeps, ['1'])
  const uneven = run(['in_progress '], { CI_VITEST_WAIT_SECONDS: '70', CI_VITEST_POLL_SECONDS: '30' })
  assert.deepEqual(uneven.sleeps, ['30', '30', '10'])
  assert.equal(uneven.calls, 4)
})

test('앞자리 0 이 붙은 값(08·09)도 10진수로 읽어 오류 없이 돈다', () => {
  const r = run(['in_progress ', 'completed success'], { CI_VITEST_WAIT_SECONDS: '009', CI_VITEST_POLL_SECONDS: '08' })
  assert.equal(r.status, 0)
  assert.deepEqual(r.sleeps, ['8'])
  assert.equal(r.calls, 2)
  const t = run(['in_progress '], { CI_VITEST_WAIT_SECONDS: '09', CI_VITEST_POLL_SECONDS: '08' })
  assert.equal(t.status, 2)
  assert.match(t.stdout, /9초 기다려도/)
  assert.deepEqual(t.sleeps, ['8', '1'])
})

test('셸 산술을 넘는 큰 값은 기본값으로 되돌려 끝없이 돌지 않는다', () => {
  const r = run(['in_progress '], { CI_VITEST_WAIT_SECONDS: '99999999999999999999', CI_VITEST_POLL_SECONDS: '99999999999999999999' })
  assert.equal(r.status, 2)
  assert.equal(r.calls, 1)
  assert.deepEqual(r.sleeps, [])
})

test('기다리는 중 한 번의 조회 실패는 진행 중처럼 보고 다시 본다', () => {
  const r = run(['in_progress ', 'FAIL', 'completed success'], { CI_VITEST_WAIT_SECONDS: '10', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 0)
  assert.equal(r.calls, 3)
})

test('기다리는 중 조회 실패가 이어져도 시간이 다하면 2', () => {
  const r = run(['in_progress ', 'FAIL'], { CI_VITEST_WAIT_SECONDS: '2', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.match(r.stdout, /2초 기다려도/)
  assert.equal(r.calls, 3)
})
