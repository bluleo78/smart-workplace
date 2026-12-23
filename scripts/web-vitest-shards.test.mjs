// web-vitest-shards.yml 검사(WP-3268) — 풀테스트가 이 실행의 conclusion 을 「web vitest 통과」로 읽으므로,
// 커밋 지정(sha)과 파일 수 대조가 어긋나 거짓 통과가 나지 않게 본다. run 스크립트는 떼어 sh 로 실제로 돌린다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { tempDir, writeExe } from './ci-vitest-test-utils.mjs'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const workflow = parse(read('.github/workflows/web-vitest-shards.yml'))
const { shard, total } = workflow.jobs
const SHA = '${{ inputs.sha || github.sha }}'

// job 에서 그 id 의 단계를 고른다.
const step = (job, id) => job.steps.find((s) => s.id === id)
// run 스크립트를 러너처럼(-e) 돌리고 { status, output, githubOutput } 을 돌려준다.
function sh(script, env, dir = tempDir()) {
  const out = join(dir, 'github_output')
  writeFileSync(out, '')
  const r = spawnSync('sh', ['-e', '-c', script], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, RUNNER_TEMP: dir, GITHUB_OUTPUT: out, ...env },
  })
  return { status: r.status, output: r.stdout + r.stderr, githubOutput: readFileSync(out, 'utf8') }
}

test('실행 이름·입력·동시 실행 묶음·checkout 이 같은 sha 를 쓴다', () => {
  assert.equal(workflow['run-name'], 'web vitest ' + SHA)
  assert.equal(workflow.on.workflow_dispatch.inputs.sha.required, true)
  assert.equal(workflow.on.workflow_dispatch.inputs.sha.type, 'string')
  assert.equal(workflow.concurrency.group, 'web-vitest-' + SHA)
  assert.equal(workflow.concurrency['cancel-in-progress'], false)
  const checkout = shard.steps.find((s) => s.uses?.startsWith('actions/checkout@'))
  assert.equal(checkout.with.ref, SHA)
})

test('pull_request 는 이 워크플로우 파일이 바뀔 때만 돈다', () => {
  assert.deepEqual(workflow.on.pull_request, { branches: ['main'], paths: ['.github/workflows/web-vitest-shards.yml'] })
})

test('나눈 수와 --shard 분모·출력 이름이 같고 하나가 실패해도 나머지는 돈다', () => {
  assert.deepEqual(shard.strategy.matrix.shard, [1, 2, 3, 4])
  assert.equal(shard.strategy['fail-fast'], false)
  const denominator = step(shard, 'vitest').run.match(/--shard=\$\{\{ matrix\.shard \}\}\/(\d+)/)[1]
  assert.equal(Number(denominator), shard.strategy.matrix.shard.length)
  assert.deepEqual(shard.outputs, {
    ...Object.fromEntries(shard.strategy.matrix.shard.map((n) => [`files${n}`, `\${{ steps.count.outputs.files${n} }}`])),
    total: '${{ steps.list.outputs.total }}',
  })
})

test('나눈 실행은 package.json 의 test 스크립트와 같은 vitest 를 돈다', () => {
  const script = JSON.parse(read('apps/workplace-web/package.json')).scripts.test
  assert.ok(step(shard, 'vitest').run.startsWith(`pnpm exec ${script} `))
  assert.equal(step(shard, 'vitest')['working-directory'], 'apps/workplace-web')
})

test('나눈 실행의 돈 파일 수를 자기 번호의 출력으로 낸다', () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'shard.json'), JSON.stringify({ testResults: [{}, {}, {}] }))
  const r = sh(step(shard, 'count').run, { SHARD: '2' }, dir)
  assert.equal(r.status, 0, r.output)
  assert.equal(r.githubOutput, 'files2=3\n')
  // 결과 파일이 없으면 0 으로 넘어가지 않고 실패한다.
  assert.notEqual(sh(step(shard, 'count').run, { SHARD: '2' }).status, 0)
})

test('전체 파일 수는 vitest list 의 줄 수이고 목록 실패는 단계 실패다', () => {
  const dir = tempDir()
  writeExe(dir, 'pnpm', '#!/bin/sh\necho "[node] a.test.ts"\necho "[dom] b.test.tsx"\nexit "$FAKE_EXIT"\n')
  const env = { PATH: dir + ':' + process.env.PATH }
  const ok = sh(step(shard, 'list').run, { ...env, FAKE_EXIT: '0' }, dir)
  assert.equal(ok.status, 0, ok.output)
  assert.equal(ok.githubOutput, 'total=2\n')
  assert.notEqual(sh(step(shard, 'list').run, { ...env, FAKE_EXIT: '1' }, dir).status, 0)
  // 네 job 이 같은 출력 이름을 쓰므로 하나만 채워야 한다.
  assert.equal(step(shard, 'list').if, 'matrix.shard == 1')
})

test('total 은 shard 를 기다려 네 수와 전체를 env 로 받는다', () => {
  assert.deepEqual(total.needs, ['shard'])
  // if 를 걸면 앞 job 이 실패해도 돌거나 통과에서 건너뛸 수 있다.
  assert.equal(total.if, undefined)
  const [check] = total.steps
  assert.deepEqual(check.env, {
    FILES1: '${{ needs.shard.outputs.files1 }}',
    FILES2: '${{ needs.shard.outputs.files2 }}',
    FILES3: '${{ needs.shard.outputs.files3 }}',
    FILES4: '${{ needs.shard.outputs.files4 }}',
    TOTAL: '${{ needs.shard.outputs.total }}',
  })
  assert.ok(!check.run.includes('${{'))
})

test('나눠 돈 파일 수의 합이 전체와 같을 때만 통과한다', () => {
  const check = (...[a, b, c, d, all]) =>
    sh(total.steps[0].run, { FILES1: a, FILES2: b, FILES3: c, FILES4: d, TOTAL: all })
  const ok = check('404', '404', '404', '404', '1616')
  assert.equal(ok.status, 0, ok.output)
  assert.match(ok.output, /404 \+ 404 \+ 404 \+ 404 = 1616.*1616/)
  assert.equal(check('404', '404', '404', '403', '1616').status, 1)
  assert.equal(check('404', '404', '404', '405', '1616').status, 1)
  assert.equal(check('404', '', '404', '404', '1212').status, 1)
  assert.equal(check('404', '404', '404', '404', '').status, 1)
  assert.equal(check('0', '0', '0', '0', '0').status, 1)
  assert.equal(check('0', '404', '404', '404', '1212').status, 1)
  assert.equal(check('404', '404', '404', 'x', '1212').status, 1)
})
