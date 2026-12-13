// @vitest-environment jsdom
// 노트 에디터 덥히기(WP-2790) — 한 번만 만들고, 문서에 흔적(host)을 남기지 않고, 실패를 삼킨다.
import { beforeEach, expect, test, vi } from 'vitest'

const created = vi.hoisted(() => ({ count: 0, fail: false, names: [] as string[] }))

// 실제 Editor 를 감싸 생성 횟수를 센다 — fail 이면 생성에서 예외를 던져 삼키는지 본다.
vi.mock('@tiptap/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tiptap/core')>()
  class CountingEditor extends actual.Editor {
    constructor(...args: ConstructorParameters<typeof actual.Editor>) {
      created.count += 1
      created.names = (args[0]?.extensions ?? []).map((e) => e.name)
      if (created.fail) throw new Error('boom')
      super(...args)
    }
  }
  return { ...actual, Editor: CountingEditor }
})

beforeEach(() => {
  created.count = 0
  created.fail = false
  created.names = []
  vi.resetModules()
  document.body.innerHTML = ''
})

test('두 번 불러도 에디터는 한 번만 만들고 body 에 요소가 남지 않는다', async () => {
  const { warmWikiEditor } = await import('./wikiEditorWarmup')
  warmWikiEditor()
  warmWikiEditor()
  expect(created.count).toBe(1)
  expect(document.body.children).toHaveLength(0)
})

test('에디터 생성이 실패해도 예외를 던지지 않고 host 를 치운다', async () => {
  created.fail = true
  const { warmWikiEditor } = await import('./wikiEditorWarmup')
  expect(() => warmWikiEditor()).not.toThrow()
  expect(document.body.children).toHaveLength(0)
})

test('접속자 상태·문서 리스너·스크롤 고정처럼 전역 상태에 닿는 확장은 덥히기 에디터에서 뺀다', async () => {
  const { warmWikiEditor } = await import('./wikiEditorWarmup')
  warmWikiEditor()
  expect(created.names).toEqual(expect.arrayContaining(['collaboration', 'wikiBox']))
  for (const skipped of ['wikiPresenceCursors', 'wikiAiMarkers', 'wikiAppLinkChips', 'wikiRemoteScrollAnchor', 'wikiCatchUpHighlight', 'imeCommitFlush']) {
    expect(created.names).not.toContain(skipped)
  }
})
