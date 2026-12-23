// CI 의 test:packages 검사(WP-3274) — 게이트 밖의 vitest 스위트가 main 에서 깨진 채 남지 않게,
// 목록(루트 package.json)과 실제 워크스페이스·ci.yml 을 대조한다. pnpm 은 없는 --filter 이름을 조용히 건너뛴다.
// main 커밋별 결과는 package-tests.yml 이 남기고 ci.yml 은 PR 에서만 돈다(WP-3333).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { parse } from 'yaml'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const script = JSON.parse(read('package.json')).scripts['test:packages'] ?? ''

// apps/·packages/ 아래 워크스페이스의 package.json 을 모두 읽는다.
const workspaces = () =>
  ['apps', 'packages'].flatMap((root) =>
    readdirSync(new URL('../' + root, import.meta.url))
      .map((name) => `${root}/${name}/package.json`)
      .filter((path) => existsSync(new URL('../' + path, import.meta.url)))
      .map((path) => JSON.parse(read(path))),
  )

// test:packages 에 넣지 않은 앱과 까닭 — 새 앱·패키지는 목록이나 여기 중 한 곳에 적어야 한다.
const EXEMPT = {
  '@smart-workplace/workplace-web': 'ci.yml 의 web vitest 단계와 풀테스트가 돈다',
  '@smart-workplace/workplace-api': '풀테스트의 api gradle 단계가 돈다(Testcontainers)',
  '@smart-workplace/workplace-worker': 'Python(uv) — CI 에 도구가 없다',
  '@smart-workplace/workplace-converter': 'Python(uv) — CI 에 도구가 없다',
  '@smart-workplace/workplace-stt': 'Python(uv) — CI 에 도구가 없다',
  '@smart-workplace/workplace-agent-antigravity': 'AI Pod 이미지 스크립트 — 실행 환경을 탄다',
  '@smart-workplace/workplace-agent-claude-code': 'AI Pod 이미지 스크립트 — 실행 환경을 탄다',
  '@smart-workplace/workplace-agent-codex': 'AI Pod 이미지 스크립트 — 실행 환경을 탄다',
  '@smart-workplace/workplace-agent-genia-code': 'AI Pod 이미지 스크립트 — 실행 환경을 탄다',
  '@smart-workplace/workplace-agent-opencode': 'AI Pod 이미지 스크립트 — 실행 환경을 탄다',
}

test('test 스크립트가 있는 앱·패키지는 test:packages 나 예외 목록에 있다', () => {
  const testable = workspaces().filter((pkg) => pkg.scripts?.test).map((pkg) => pkg.name).sort()
  const listed = [...script.matchAll(/--filter (\S+)/g)].map((m) => m[1])
  assert.notEqual(listed.length, 0)
  // 양쪽이 같아야 한다 — 빠진 앱, 오타 난 이름, 지워진 앱의 낡은 예외, 겹쳐 적은 이름을 모두 잡는다.
  assert.deepEqual([...listed, ...Object.keys(EXEMPT)].sort(), testable)
})

test('한 스위트가 실패해도 나머지를 차례로 돈다', () => {
  assert.ok(script.includes('--no-bail'))
  assert.ok(script.includes('--workspace-concurrency=1'))
  assert.ok(script.endsWith(' test'))
})

test('CI verify 는 PR 에서만 타입 검사 뒤에 test:packages 를 돈다', () => {
  const { steps } = parse(read('.github/workflows/ci.yml')).jobs.verify
  const index = steps.findIndex((s) => s.run === 'pnpm test:packages')
  assert.notEqual(index, -1)
  // main push 는 package-tests.yml 이 돈다 — 두 번 돌지 않는다(WP-3333).
  assert.equal(steps[index].if, "github.event_name == 'pull_request'")
  // mcp-tools-shared 의 dist 는 typecheck 가 빌드한다.
  const typecheck = steps.findIndex((s) => s.run === 'pnpm typecheck')
  assert.notEqual(typecheck, -1)
  assert.ok(index > typecheck)
})

const packageTests = () => parse(read('.github/workflows/package-tests.yml'))

test('package-tests 는 main 의 모든 push 와 자신을 고친 PR 에서 돈다', () => {
  const { on } = packageTests()
  assert.deepEqual(on.push.branches, ['main'])
  // 경로로 거르면 결과가 없는 커밋이 생긴다.
  assert.equal(on.push.paths, undefined)
  assert.equal(on.push['paths-ignore'], undefined)
  assert.deepEqual(on.pull_request.paths, ['.github/workflows/package-tests.yml'])
})

test('package-tests 에는 concurrency 묶음이 없다 — 다음 push 에 밀려 취소되지 않는다', () => {
  const workflow = packageTests()
  assert.equal(workflow.concurrency, undefined)
  for (const [name, job] of Object.entries(workflow.jobs)) assert.equal(job.concurrency, undefined, name)
})

test('package-tests 는 설치·공유 패키지 빌드 뒤에 test:packages 를 조건 없이 돈다', () => {
  const jobs = Object.values(packageTests().jobs)
  assert.equal(jobs.length, 1)
  const [job] = jobs
  const runs = [
    'pnpm install --frozen-lockfile',
    'pnpm --filter @smart-workplace/mcp-tools-shared build',
    'pnpm test:packages',
  ]
  const found = job.steps.filter((s) => runs.includes(s.run))
  assert.deepEqual(found.map((s) => s.run), runs)
  // 실패가 결과에 그대로 남아야 한다 — 건너뛰거나 삼키는 설정을 두지 않는다.
  for (const step of [job, ...found]) {
    assert.equal(step.if, undefined)
    assert.equal(step['continue-on-error'], undefined)
  }
})
