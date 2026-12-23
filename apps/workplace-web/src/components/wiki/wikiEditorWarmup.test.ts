// @vitest-environment jsdom
// 노트 에디터 덥히기(WP-2790) — 한 번만 만들고, 문서에 흔적(host)을 남기지 않고, 실패를 삼킨다.
import { beforeEach, expect, test, vi } from 'vitest'

// 매 테스트가 모듈을 비우고 에디터 전체를 다시 불러와, 기계가 바쁘면 첫 테스트가 기본 5초를 넘긴다(WP-3234).
vi.setConfig({ testTimeout: 30_000 })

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

// 첫 테스트가 에디터 모듈을 처음 불러오는 시간이 기본 제한 5초의 경계에 있어 늘린다(WP-3106).
test('두 번 불러도 에디터는 한 번만 만들고 body 에 요소가 남지 않는다', async () => {
  const { warmWikiEditor } = await import('./wikiEditorWarmup')
  warmWikiEditor()
  warmWikiEditor()
  expect(created.count).toBe(1)
  expect(document.body.children).toHaveLength(0)
}, 20_000)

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

test('이미 데워졌으면(실제 에디터가 먼저 떴으면) 에디터를 만들지 않는다', async () => {
  const { markEditorWarm } = await import('./wikiEditorWarmState')
  markEditorWarm()
  const { warmWikiEditor } = await import('./wikiEditorWarmup')
  warmWikiEditor()
  expect(created.count).toBe(0)
})

test('덥힌 뒤 document.head 와 document 리스너에 흔적이 남지 않는다', async () => {
  const headBefore = document.head.innerHTML
  const added: string[] = []
  const removed: string[] = []
  const add = vi.spyOn(document, 'addEventListener').mockImplementation((type: string) => void added.push(type))
  const remove = vi.spyOn(document, 'removeEventListener').mockImplementation((type: string) => void removed.push(type))
  // head 를 실물로 받으면서 기록한다 — 덥히기 내용(페이지 스타일)이 WikiHtmlScope 의 범위 <style> 주입 경로를 실제로 탔는지 봐야
  // 「흔적 없음」 단언이 의미가 있다(주입 경로를 안 탄 채로 통과하던 빈 단언을 막는다, WP-2790 리뷰).
  const observer = new MutationObserver(() => {})
  observer.observe(document.head, { childList: true })
  const { warmWikiEditor } = await import('./wikiEditorWarmup')
  warmWikiEditor()
  const headRecords = observer.takeRecords()
  observer.disconnect()
  add.mockRestore()
  remove.mockRestore()
  // 범위 <style> 이 head 에 한 번은 들어갔다 — 안 들어갔다면 덥히기 내용이 경로를 못 탄 것이니 실패로 안다.
  const styleAppended = headRecords.some((r) => [...r.addedNodes].some((n) => n instanceof HTMLStyleElement && n.hasAttribute('data-wiki-html-scope-style')))
  expect(styleAppended).toBe(true)
  // 넣었어도 에디터를 버릴 때 치운다(head 가 처음과 끝에 같다).
  expect(document.head.innerHTML).toBe(headBefore)
  // 리스너는 거둔 것과 남긴 것이 같다(종류별 개수가 같다).
  for (const type of new Set(added)) expect(removed.filter((t) => t === type).length).toBe(added.filter((t) => t === type).length)
})
