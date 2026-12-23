// CI 의 test:packages 검사(WP-3274) — 게이트 밖의 vitest 스위트가 main 에서 깨진 채 남지 않게,
// 목록(루트 package.json)과 실제 워크스페이스·ci.yml 을 대조한다. pnpm 은 없는 --filter 이름을 조용히 건너뛴다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { parse } from 'yaml'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
// 앞은 준비(mcp-tools-shared 빌드), 뒤가 테스트 실행이다.
const [prepare, script = ''] = (JSON.parse(read('package.json')).scripts['test:packages'] ?? '').split(' && ')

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

test('mcp·ai-agent 가 읽는 mcp-tools-shared 의 dist 를 먼저 빌드한다', () => {
  // 없으면 새 워크트리에서 실패하고, 낡은 dist 가 있으면 옛 도구 정의를 검사한다.
  assert.equal(prepare, 'pnpm --filter @smart-workplace/mcp-tools-shared build')
})

// 이벤트로 가르지 않고(PR·main push 모두) 앞 단계가 실패해도 돌되, 타입 검사가 깨졌으면 테스트 실패는 뜻이 없어 건너뛴다.
const AFTER_TYPECHECK = "${{ !cancelled() && steps.typecheck.outcome == 'success' }}"

test('CI verify 는 PR 과 main push 모두에서 타입 검사 뒤에 test:packages 를 돈다', () => {
  const { steps } = parse(read('.github/workflows/ci.yml')).jobs.verify
  const index = steps.findIndex((s) => s.run === 'pnpm test:packages')
  assert.notEqual(index, -1)
  assert.equal(steps[index].if, AFTER_TYPECHECK)
  const typecheck = steps.findIndex((s) => s.id === 'typecheck')
  assert.equal(steps[typecheck]?.run, 'pnpm typecheck')
  assert.ok(index > typecheck)
})

test('앞 단계가 실패하거나 웹 vitest 가 시간을 넘겨도 뒤 단계가 돈다', () => {
  const { steps, 'timeout-minutes': jobLimit } = parse(read('.github/workflows/ci.yml')).jobs.verify
  const web = steps.findIndex((s) => s.name === 'web vitest')
  assert.notEqual(web, -1)
  // 작업 제한에 걸리면 작업째 취소돼 뒤 단계가 돌지 않는다 — 앞뒤 단계 몫(약 7분)을 남기고 단계가 먼저 끊겨야 한다.
  assert.ok(steps[web]['timeout-minutes'] + 7 <= jobLimit)
  const after = steps.slice(web + 1)
  assert.deepEqual(after.map((s) => s.name), ['package tests', 'scripts test', 'image typecheck'])
  for (const step of after) assert.equal(step.if, AFTER_TYPECHECK, step.name)
})
