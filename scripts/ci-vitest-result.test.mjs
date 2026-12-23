// ci-vitest-result.sh 의 CI 결과 판정·기다림(WP-2003·WP-2418·WP-3268) — 가짜 gh 로 실제 스크립트를 돈다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { alive, HANGING_GH, hasTimeout, tempDir, writeExe } from './ci-vitest-test-utils.mjs'

const script = fileURLToPath(new URL('./husky/ci-vitest-result.sh', import.meta.url))
const runsScript = fileURLToPath(new URL('./husky/ci-vitest-runs.sh', import.meta.url))

// 호출될 때마다 시퀀스 파일의 첫 줄을 내고 지우는 가짜 gh — 비면 마지막 줄을 계속 낸다. 호출 횟수도 센다.
// 단계 조회(gh run view)는 FAKE_STEP 을 내고 받은 실행 번호를 .views 에 남긴다(WP-3274).
// 나눈 실행 조회(web-vitest-shards.yml)는 main CI 와 다른 시퀀스·횟수 파일(.shard)을 쓴다(WP-3268).
const FAKE_GH = `#!/bin/sh
if [ "$1 $2" = 'run view' ]; then
  echo "$3" >> "$FAKE_GH_SEQ.views"
  [ "$FAKE_STEP" != FAIL ] || exit 1
  echo "$FAKE_STEP"
  exit 0
fi
for a in "$@"; do
  if [ "$a" = web-vitest-shards.yml ]; then FAKE_GH_SEQ="$FAKE_GH_SEQ.shard"; fi
done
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

// 실제로 쉬지 않고 받은 인자를 기록하며 가짜 시계만 그만큼 돌리는 가짜 sleep — 테스트를 빠르게 하고 poll 값을 관찰한다.
const FAKE_SLEEP = `#!/bin/sh
echo "$1" >> "$FAKE_GH_SEQ.sleeps"
echo $(($(cat "$FAKE_GH_SEQ.clock") + $1)) > "$FAKE_GH_SEQ.clock"
`

// 부를 때마다 FAKE_CLOCK_STEP 초(기본 0)씩 가는 가짜 시계 — 느린 gh 조회를 기다리지 않고 흉내 낸다.
const FAKE_DATE = `#!/bin/sh
now=$(cat "$FAKE_GH_SEQ.clock" 2>/dev/null || echo 1000)
echo "$now"
echo $((now + \${FAKE_CLOCK_STEP:-0})) > "$FAKE_GH_SEQ.clock"
`

// 횟수·쉼 기록 파일의 줄들 — 없으면 빈 배열.
function lines(path) {
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []
}

// main CI 시퀀스(seq)와 나눈 실행 시퀀스(shardSeq)로 스크립트를 돌려 { status, stdout, calls, shardCalls, sleeps } 를 돌려준다.
// calls 는 main CI 조회만, shardCalls 는 나눈 실행 조회만 센다. shardSeq 기본값은 「실행 없음」이라 main CI 판정만 본다.
function run(seq, env = {}, args = ['abc123'], shardSeq = ['null null'], spawn = { script }) {
  const dir = tempDir()
  writeExe(dir, 'sleep', FAKE_SLEEP)
  writeExe(dir, 'gh', FAKE_GH)
  writeExe(dir, 'date', FAKE_DATE)
  const seqFile = join(dir, 'seq')
  writeFileSync(seqFile, seq.join('\n') + '\n')
  writeFileSync(seqFile + '.shard', shardSeq.join('\n') + '\n')
  // 개발자 셸에 내보낸 기다림 값이 기본값 테스트를 흔들지 않게 물려받은 환경에서 뺀다.
  const base = { ...process.env }
  delete base.CI_VITEST_WAIT_SECONDS
  delete base.CI_VITEST_POLL_SECONDS
  const r = spawnSync('sh', [spawn.script, ...args], {
    cwd: spawn.cwd,
    encoding: 'utf8',
    timeout: 10000,
    env: { ...base, PATH: dir + ':' + process.env.PATH, FAKE_GH_SEQ: seqFile, ...env },
  })
  return {
    status: r.status,
    stdout: r.stdout,
    calls: lines(seqFile + '.count').length,
    shardCalls: lines(seqFile + '.shard.count').length,
    sleeps: lines(seqFile + '.sleeps'),
    views: lines(seqFile + '.views'),
  }
}

test('CI 통과면 0', () => {
  const r = run(['completed success'])
  assert.equal(r.status, 0)
  assert.match(r.stdout, /main CI 의 web vitest 통과/)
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

// --- main CI 가 실패해도 web vitest 단계가 통과했으면 통과다 — 뒤의 패키지 테스트만 깨졌을 수 있다(WP-3274) ---

test('main CI 가 실패·취소여도 web vitest 단계가 통과했으면 0', () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const r = run([`completed ${conclusion}|77`], { FAKE_STEP: 'success' })
    assert.equal(r.status, 0, conclusion)
    assert.deepEqual(r.views, ['77'], conclusion)
  }
})

test('web vitest 단계가 실패했으면 2 이고 단계 결론을 적는다', () => {
  const r = run(['completed failure|77'], { FAKE_STEP: 'failure' })
  assert.equal(r.status, 2)
  assert.match(r.stdout, /main CI 실패\(completed failure · web vitest failure\)/)
})

test('단계를 못 읽거나 단계가 없으면 실행 결론대로 2', () => {
  for (const step of ['FAIL', '']) {
    const r = run(['completed failure|77'], { FAKE_STEP: step })
    assert.equal(r.status, 2)
    assert.match(r.stdout, /main CI 실패\(completed failure\)/)
  }
})

test('통과·진행 중·실행 없음은 단계를 따로 보지 않는다', () => {
  assert.equal(run(['completed success|77']).status, 0)
  for (const state of ['completed success|77', 'in_progress |77', 'null null|null']) {
    assert.deepEqual(run([state], { FAKE_STEP: 'success' }).views, [], state)
  }
  assert.match(run(['null null|null']).stdout, /실행이 없다/)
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

// --- 나눈 실행(web-vitest-shards.yml)을 main CI 보다 먼저 본다(WP-3268) ---

// 나눈 실행 시퀀스를 주고 도는 단축 함수.
function runShard(shardSeq, mainSeq, env = {}) {
  return run(mainSeq, env, ['abc123'], shardSeq)
}

// 1초 간격으로 최대 10초 기다리는 설정.
const WAIT10 = { CI_VITEST_WAIT_SECONDS: '10', CI_VITEST_POLL_SECONDS: '1' }

test('나눈 실행 통과면 0', () => {
  const r = runShard(['completed success'], ['in_progress '])
  assert.equal(r.status, 0)
  assert.equal(r.calls, 0)
  assert.match(r.stdout, /나눈 실행 통과/)
})

test('나눈 실행 실패면 main CI 를 보지 않고 2', () => {
  const r = runShard(['completed failure'], ['completed success'])
  assert.equal(r.status, 2)
  assert.equal(r.calls, 0)
})

test('나눈 실행 진행 중 + main CI 통과면 0', () => {
  const r = runShard(['in_progress '], ['completed success'])
  assert.equal(r.status, 0)
})

test('나눈 실행 진행 중이면 main CI 실패여도 나눈 실행을 기다린다', () => {
  const r = runShard(['in_progress ', 'completed success'], ['completed failure'], WAIT10)
  assert.equal(r.status, 0)
  assert.equal(r.shardCalls, 2)
})

test('나눈 실행 진행 중이면 main CI 실행이 없어도 기다린다', () => {
  const r = runShard(['queued ', 'completed success'], ['null null'], WAIT10)
  assert.equal(r.status, 0)
  assert.equal(r.shardCalls, 2)
})

test('나눈 실행 진행 중이면 main CI 조회 실패여도 기다린다', () => {
  const r = runShard(['in_progress ', 'completed success'], ['FAIL'], WAIT10)
  assert.equal(r.status, 0)
  assert.equal(r.shardCalls, 2)
})

test('나눈 실행이 끝까지 진행 중이면 2', () => {
  const r = runShard(['in_progress '], ['null null'], { CI_VITEST_WAIT_SECONDS: '2', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.match(r.stdout, /2초 기다려도/)
})

test('나눈 실행 취소·시간 초과는 main CI 판정으로', () => {
  for (const state of ['completed cancelled', 'completed timed_out']) {
    const r = runShard([state], ['completed success'])
    assert.equal(r.status, 0, state)
    assert.equal(r.calls, 1, state)
  }
})

test('기다리는 중 나눈 실행이 취소되고 main CI 도 실패면 바로 2', () => {
  const r = runShard(['in_progress ', 'completed cancelled'], ['completed failure'], WAIT10)
  assert.equal(r.status, 2)
  assert.equal(r.shardCalls, 2)
})

test('나눈 실행 조회 실패는 main CI 판정으로', () => {
  const r = runShard(['FAIL'], ['completed success'])
  assert.equal(r.status, 0)
})

test('스크립트가 있는 폴더에서 이름만으로 불러도 조회 함수를 읽는다', () => {
  // sha 를 줘야 사용법 검사를 지나 source 줄까지 간다.
  const r = run(['null null'], {}, ['abc123'], ['completed success'], { script: 'ci-vitest-result.sh', cwd: dirname(script) })
  assert.equal(r.status, 0)
  assert.match(r.stdout, /나눈 실행 통과/)
})

test('진행 중을 본 뒤의 나눈 실행 조회 실패는 진행 중으로 보고 다시 본다', () => {
  const r = runShard(['in_progress ', 'FAIL', 'completed success'], ['completed failure'], WAIT10)
  assert.equal(r.status, 0)
  assert.equal(r.shardCalls, 3)
})

test('진행 중을 본 뒤 조회 실패가 이어져도 기다림 시간 안에서 2', () => {
  const r = runShard(['in_progress ', 'FAIL'], ['completed failure'], { CI_VITEST_WAIT_SECONDS: '2', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.match(r.stdout, /2초 기다려도/)
  assert.equal(r.shardCalls, 3)
  assert.deepEqual(r.sleeps, ['1', '1'])
})

const hasJq = spawnSync('jq', ['--version']).status === 0

// 받은 --jq 식을 고정 JSON(<하위 명령>.json — list·view)에 그대로 돌리는 가짜 gh. 인자는 <하위 명령>.args 에 남긴다.
const JQ_GH = `#!/bin/sh
json="$FAKE_DIR/$2.json"
echo "$*" > "$FAKE_DIR/$2.args"
while [ $# -gt 0 ]; do
  if [ "$1" = --jq ]; then exec jq -r "$2" "$json"; fi
  shift
done
exit 1
`

// 조회 함수 하나를 가짜 gh 로 불러 stdout 을 돌려준다.
const callRunsFn = (dir, fn, sha) =>
  spawnSync('sh', ['-c', `. "$0"; ${fn} "$1"`, runsScript, sha], {
    encoding: 'utf8',
    env: { ...process.env, PATH: dir + ':' + process.env.PATH, FAKE_DIR: dir },
  }).stdout.trim()

test('main_ci_state 는 실제 응답 모양에서 web vitest 단계만 고른다', { skip: !hasJq && 'jq 없음' }, () => {
  const dir = tempDir()
  writeExe(dir, 'gh', JQ_GH)
  writeFileSync(join(dir, 'list.json'), JSON.stringify([{ databaseId: 77, status: 'completed', conclusion: 'failure' }]))
  const state = (steps) => {
    writeFileSync(join(dir, 'view.json'), JSON.stringify({ jobs: [{ name: 'verify', steps }] }))
    return callRunsFn(dir, 'main_ci_state', 'abc123')
  }
  const passed = [
    { name: 'typecheck', conclusion: 'success' },
    { name: 'web vitest', conclusion: 'success' },
    { name: 'package tests', conclusion: 'failure' },
  ]
  assert.equal(state(passed), 'completed success')
  assert.equal(state([{ name: 'web vitest', conclusion: 'skipped' }]), 'completed failure · web vitest skipped')
  // 취소된 실행은 단계 목록이 비기도 한다.
  assert.equal(state([]), 'completed failure')
})

test('shard_state 는 이 sha 의 가장 최근 실행을 고른다', { skip: !hasJq && 'jq 없음' }, () => {
  const dir = tempDir()
  writeExe(dir, 'gh', JQ_GH)
  // gh run list 는 최근 것부터 낸다.
  writeFileSync(
    join(dir, 'list.json'),
    JSON.stringify([
      { status: 'completed', conclusion: 'success', displayTitle: 'web vitest other' },
      { status: 'completed', conclusion: 'failure', displayTitle: 'web vitest abc123' },
      { status: 'completed', conclusion: 'success', displayTitle: 'web vitest abc123' },
    ]),
  )
  const pick = (sha) => callRunsFn(dir, 'shard_state', sha)
  assert.equal(pick('abc123'), 'completed failure')
  // main 에서 띄운 실행만 센다 — 워크플로우를 고친 브랜치의 수동 실행은 통과로 보지 않는다.
  assert.match(readFileSync(join(dir, 'list.args'), 'utf8'), / --branch main /)
  assert.equal(pick('def456'), 'null null')
  // 앞부분만 같은 sha 는 다른 커밋이다.
  assert.equal(pick('abc'), 'null null')
})

test('조회에 든 시간도 기다린 시간에 넣는다', () => {
  // 한 번 볼 때마다 조회에 30초가 든다 — 쉰 시간만 세면 10번 넘게 보지만, 100초 한도면 세 번째에 끝나야 한다.
  const r = runShard(['in_progress '], ['null null'], { CI_VITEST_WAIT_SECONDS: '100', CI_VITEST_POLL_SECONDS: '10', FAKE_CLOCK_STEP: '30' })
  assert.equal(r.status, 2)
  assert.equal(r.shardCalls, 3)
  assert.match(r.stdout, /100초 기다려도/)
})

test('나눈 실행 첫 조회가 한 번 실패하면 바로 다시 본다', () => {
  const r = runShard(['FAIL', 'completed success'], ['completed cancelled'])
  assert.equal(r.status, 0)
  assert.equal(r.shardCalls, 2)
})

test('나눈 실행만 기다리다 취소되고 main CI 조회가 실패하면 더 기다리지 않는다', () => {
  const r = runShard(['in_progress ', 'completed cancelled'], ['null null', 'FAIL'], { CI_VITEST_WAIT_SECONDS: '10', CI_VITEST_POLL_SECONDS: '1' })
  assert.equal(r.status, 2)
  assert.equal(r.shardCalls, 2)
})

test('gh 가 응답하지 않으면 제한 시간 뒤 2 (남는 프로세스 없음)', { skip: !hasTimeout && 'timeout 없음' }, () => {
  const dir = tempDir()
  const pidFile = join(dir, 'pids')
  writeExe(dir, 'gh', HANGING_GH)
  const started = Date.now()
  const r = spawnSync('sh', [script, 'abc123'], {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, PATH: dir + ':' + process.env.PATH, FAKE_PIDS: pidFile, CI_VITEST_GH_TIMEOUT_SECONDS: '1' },
  })
  assert.equal(r.status, 2)
  assert.ok(Date.now() - started < 8000, '제한 시간이 걸리지 않았다')
  assert.match(r.stdout, /조회 실패/)
  const pids = lines(pidFile).map(Number)
  // 나눈 실행 조회 두 번(첫 실패는 바로 다시 본다)과 main CI 조회.
  assert.equal(pids.length, 3)
  assert.deepEqual(pids.filter(alive), [])
})
