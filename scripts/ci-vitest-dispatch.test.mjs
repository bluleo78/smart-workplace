// ci-vitest-dispatch.sh 의 나눈 vitest 실행 띄우기(WP-3268) — 가짜 gh 로 실제 스크립트를 돈다(GitHub 은 부르지 않는다).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { alive, HANGING_GH, hasTimeout, tempDir, writeExe } from './ci-vitest-test-utils.mjs'

const script = fileURLToPath(new URL('./husky/ci-vitest-dispatch.sh', import.meta.url))
const SHA = '0123456789abcdef0123456789abcdef01234567'

// 받은 인자를 파일에 남기는 가짜 gh — run list 는 워크플로우별 상태를 내고, workflow run 은 FAKE_RUN_FAIL 이면 실패한다.
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$FAKE_GH_LOG"
if [ "$1" = workflow ]; then
  if [ -n "$FAKE_RUN_FAIL" ]; then
    echo "$FAKE_RUN_FAIL" >&2
    exit 1
  fi
  exit 0
fi
state=$FAKE_MAIN
for a in "$@"; do
  if [ "$a" = web-vitest-shards.yml ]; then state=$FAKE_SHARD; fi
done
if [ "$state" = FAIL ]; then exit 1; fi
echo "$state"
`

// 스크립트를 돌려 { status, output, ghCalls, dispatches } 를 돌려준다. dispatches 는 workflow run 호출만.
function run({ shard = 'null null', main = 'null null', runFail = '', args = [SHA], noGh = false, noTimeout = false, gh = FAKE_GH, env = {} } = {}) {
  const dir = tempDir()
  let path = dir + ':' + process.env.PATH
  if (noGh || noTimeout) {
    // gh·timeout 이 확실히 없도록 스크립트가 쓰는 기본 도구만 담은 폴더를 PATH 로 쓴다.
    for (const tool of ['sh', 'dirname', 'tr']) {
      const found = spawnSync('sh', ['-c', 'command -v ' + tool], { encoding: 'utf8' }).stdout.trim()
      symlinkSync(found, join(dir, tool))
    }
    path = dir
  }
  if (!noGh) writeExe(dir, 'gh', gh)
  const log = join(dir, 'gh.log')
  const r = spawnSync('sh', [script, ...args], {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, PATH: path, FAKE_GH_LOG: log, FAKE_SHARD: shard, FAKE_MAIN: main, FAKE_RUN_FAIL: runFail, ...env },
  })
  const ghCalls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
  return {
    status: r.status,
    output: r.stdout + r.stderr,
    ghCalls,
    dispatches: ghCalls.filter((c) => c.startsWith('workflow ')),
  }
}

const DISPATCH = `workflow run web-vitest-shards.yml --ref main -f sha=${SHA}`

test('결과가 없으면 한 번 띄운다', () => {
  const r = run()
  assert.equal(r.status, 0)
  assert.deepEqual(r.dispatches, [DISPATCH])
})

test('통과했거나 돌고 있으면 띄우지 않는다', () => {
  for (const shard of ['completed success', 'in_progress ', 'queued ']) {
    const r = run({ shard })
    assert.equal(r.status, 0, shard)
    assert.deepEqual(r.dispatches, [], shard)
  }
})

test('main CI 가 통과했으면 띄우지 않는다', () => {
  const r = run({ main: 'completed success' })
  assert.equal(r.status, 0)
  assert.deepEqual(r.dispatches, [])
})

test('앞 실행이 실패·취소면 새로 띄운다', () => {
  for (const shard of ['completed failure', 'completed cancelled']) {
    const r = run({ shard })
    assert.equal(r.status, 0, shard)
    assert.deepEqual(r.dispatches, [DISPATCH], shard)
  }
})

test('나눈 실행이 실패면 main CI 가 통과여도 띄운다(결과 읽기는 main CI 를 보지 않는다)', () => {
  const r = run({ shard: 'completed failure', main: 'completed success' })
  assert.deepEqual(r.dispatches, [DISPATCH])
})

test('띄우기가 실패해도 0 이고 이유를 한 줄로 찍는다', () => {
  const r = run({ runFail: 'HTTP 404: workflow not found' })
  assert.equal(r.status, 0)
  assert.match(r.output, /띄우지 못했다.*HTTP 404/)
})

test('gh 가 없으면 0', () => {
  const r = run({ noGh: true })
  assert.equal(r.status, 0)
  assert.match(r.output, /gh 가 없어/)
})

test('조회가 모두 실패해도 띄우기를 한 번 해 본다', () => {
  const r = run({ shard: 'FAIL', main: 'FAIL' })
  assert.equal(r.status, 0)
  assert.deepEqual(r.dispatches, [DISPATCH])
})

test('40자 16진수가 아니면 gh 를 부르지 않는다', () => {
  for (const args of [[], [''], ['abc'], ['x; rm'], [SHA.slice(1) + 'g'], [SHA + '0']]) {
    const r = run({ args })
    assert.equal(r.status, 0, String(args))
    assert.deepEqual(r.ghCalls, [], String(args))
  }
})

test('gh 가 응답하지 않으면 제한 시간 뒤 이유를 남기고 0', { skip: !hasTimeout && 'timeout 없음' }, () => {
  const pidFile = join(tempDir(), 'pids')
  const started = Date.now()
  const r = run({ gh: HANGING_GH, env: { CI_VITEST_GH_TIMEOUT_SECONDS: '1', FAKE_PIDS: pidFile } })
  assert.equal(r.status, 0)
  assert.ok(Date.now() - started < 8000, '제한 시간이 걸리지 않았다')
  assert.match(r.output, /띄우지 못했다.*gh 가 1초 안에 응답하지 않았다/)
  const pids = readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number)
  assert.equal(pids.length, 3)
  assert.deepEqual(pids.filter(alive), [])
})

test('timeout 명령이 없어도(macOS 기본) 그대로 띄운다', () => {
  const r = run({ noTimeout: true })
  assert.equal(r.status, 0)
  assert.deepEqual(r.dispatches, [DISPATCH])
  assert.match(r.output, /4분할 실행을 띄웠다/)
})

test('gh 제한 시간은 기본 30초이고 잘못된 값은 30초로 되돌린다', () => {
  // 가짜 timeout 이 받은 초를 남기고 나머지를 그대로 실행한다.
  const dir = tempDir()
  writeExe(dir, 'timeout', '#!/bin/sh\necho "$1" >> "$FAKE_LIMITS"\nshift\nexec "$@"\n')
  // PATH 를 덮어쓰므로 가짜 gh 도 같은 폴더에 둔다.
  writeExe(dir, 'gh', FAKE_GH)
  const cases = [[undefined, '30'], ['', '30'], ['abc', '30'], ['-1', '30'], ['0', '30'], ['000', '30'], ['1.5', '30'], ['999999', '30'], ['5', '5'], ['08', '8']]
  for (const [value, expected] of cases) {
    const limits = join(dir, 'limits')
    rmSync(limits, { force: true })
    const env = { PATH: dir + ':' + process.env.PATH, FAKE_LIMITS: limits, CI_VITEST_GH_TIMEOUT_SECONDS: value }
    const r = run({ env })
    assert.equal(r.status, 0, String(value))
    assert.deepEqual(readFileSync(limits, 'utf8').split('\n').filter(Boolean), [expected, expected, expected], String(value))
  }
})
