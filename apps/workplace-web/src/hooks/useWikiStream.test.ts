import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { wikiKeys } from './queries/wikiKeys'
import { handleWikiEvent, REVISIONS_REFETCH_INTERVAL_MS } from './useWikiStream'

/** 무효화된 쿼리 키 목록. */
function invalidatedKeys(eventName: string, data: unknown): unknown[] {
  const qc = new QueryClient()
  const spy = vi.spyOn(qc, 'invalidateQueries')
  handleWikiEvent(qc, eventName, data)
  return spy.mock.calls.map(([filters]) => filters?.queryKey)
}

// wiki.page.* SSE → 캐시 무효화(WP-287). 본문은 동기화 서버가 넣지만 본문 밖 필드(제목·AI 사용 이력)는 페이지 재조회로 맞춘다.
describe('handleWikiEvent', () => {
  it('수정 이벤트는 열린 페이지를 다시 불러온다 — 헤더 "AI 생성 포함" 배지(aiLastUsedAt)가 같은 세션에서 갱신되도록', () => {
    const keys = invalidatedKeys('wiki.page.updated', { spaceId: 1, pageId: 7, title: '회의록' })
    expect(keys).toContainEqual(wikiKeys.page(7))
    expect(keys).toContainEqual(wikiKeys.tree(1))
    expect(keys).toContainEqual(wikiKeys.backlinks(7))
    expect(keys).toContainEqual(wikiKeys.mentions(7))
  })

  // 열린 화면은 재조회(404)해도 에디터를 유지한다(WP-296) — 삭제됨 안내는 동기화 세션이 띄운다.
  it('삭제 이벤트도 열린 페이지를 다시 불러온다', () => {
    expect(invalidatedKeys('wiki.page.deleted', { spaceId: 1, pageId: 7 })).toContainEqual(wikiKeys.page(7))
  })

  // 지금 아무 화면도 보고 있지 않은 지운 노트의 캐시는 버린다 — 나중에 그 노트로 돌아왔을 때 낡은 캐시를 잠깐이라도 그리지 않게(WP-296).
  it('삭제 이벤트는 보는 화면이 없는 그 페이지 캐시를 지운다', () => {
    const qc = new QueryClient()
    qc.setQueryData(wikiKeys.page(7), { id: 7 })
    qc.setQueryData(wikiKeys.page(8), { id: 8 })
    handleWikiEvent(qc, 'wiki.page.deleted', { spaceId: 1, pageId: 7 })
    expect(qc.getQueryData(wikiKeys.page(7))).toBeUndefined()
    expect(qc.getQueryData(wikiKeys.page(8))).toEqual({ id: 8 })
  })

  // 다른 스페이스로 옮기면 하위의 spaceId 도 바뀐다(WP-988) — 하위를 열어 둔 다른 사람 화면이 옛 스페이스에 남지 않게 하위 상세도 다시 받는다.
  it('이동 이벤트는 캐시된 트리에서 찾은 하위 페이지 상세까지 낡음 처리한다', () => {
    const qc = new QueryClient()
    qc.setQueryData(wikiKeys.tree(1), [
      { id: 7, parentId: null },
      { id: 8, parentId: 7 },
      { id: 9, parentId: 8 },
      { id: 10, parentId: null },
    ])
    for (const id of [7, 8, 9, 10]) qc.setQueryData(wikiKeys.page(id), { id, spaceId: 1 })
    handleWikiEvent(qc, 'wiki.page.moved', { spaceId: 2, pageId: 7 })
    expect([7, 8, 9].map((id) => qc.getQueryState(wikiKeys.page(id))?.isInvalidated)).toEqual([true, true, true])
    expect(qc.getQueryState(wikiKeys.page(10))?.isInvalidated).toBe(false)
  })

  // 이동하면 「최근」·「즐겨찾기」 행의 상위 경로가 바뀐다(WP-2685) — 남이 옮겨도 열어 둔 목록이 옛 경로를 그대로 보이지 않게 두 목록을 다시 받는다.
  it('이동 이벤트는 최근·즐겨찾기 목록을 무효화하고, 수정 이벤트는 건드리지 않는다', () => {
    const moved = invalidatedKeys('wiki.page.moved', { spaceId: 1, pageId: 7 })
    expect(moved).toContainEqual(wikiKeys.recent())
    expect(moved).toContainEqual(wikiKeys.starred())
    const updated = invalidatedKeys('wiki.page.updated', { spaceId: 1, pageId: 7 })
    expect(updated).not.toContainEqual(wikiKeys.recent())
    expect(updated).not.toContainEqual(wikiKeys.starred())
  })

  // 「HTML 문서」 편집 잠금(WP-1308) — 다른 사람 화면의 띠·단추가 바로 바뀌게, 실려 온 잠금으로 그 페이지 잠금 캐시만 바꾼다(다시 받지 않는다).
  it('잠금 이벤트는 다시 받지 않고 실려 온 잠금을 그 페이지 잠금 캐시에 넣는다(본 적 없는 페이지는 건드리지 않는다)', () => {
    expect(invalidatedKeys('wiki.page.lock', { spaceId: 1, pageId: 7, locked: false })).toEqual([])
    const qc = new QueryClient()
    qc.setQueryData(wikiKeys.htmlLock(7), { locked: false })
    const payload = { spaceId: 1, pageId: 7, actorId: 2, locked: true, holderId: 2, holderName: '김민지', acquiredAt: 'a', expiresAt: 'e' }
    handleWikiEvent(qc, 'wiki.page.lock', payload)
    handleWikiEvent(qc, 'wiki.page.lock', { ...payload, pageId: 8 })
    // mine·canForceRelease 는 받는 사람마다 달라 화면(useWikiHtmlLock select)이 가린다.
    expect(qc.getQueryData(wikiKeys.htmlLock(7))).toEqual({
      locked: true, mine: false, holderId: 2, holderName: '김민지', acquiredAt: 'a', expiresAt: 'e', canForceRelease: false,
    })
    expect(qc.getQueryData(wikiKeys.htmlLock(8))).toBeUndefined()
    handleWikiEvent(qc, 'wiki.page.lock', { spaceId: 1, pageId: 7, locked: false, holderId: null })
    expect(qc.getQueryData(wikiKeys.htmlLock(7))).toMatchObject({ locked: false, holderId: null })
  })

  it('수정 이벤트는 페이지 캐시를 지우지 않는다', () => {
    const qc = new QueryClient()
    qc.setQueryData(wikiKeys.page(7), { id: 7 })
    handleWikiEvent(qc, 'wiki.page.updated', { spaceId: 1, pageId: 7 })
    expect(qc.getQueryData(wikiKeys.page(7))).toEqual({ id: 7 })
  })

  // 버전 기록 목록(WP-282) — 열린 목록만(refetchType active), 계속 타이핑해도 페이지당 간격에 한 번만 다시 받는다(첫 번은 바로, 간격 안 이벤트는 끝에 한 번).
  describe('버전 기록 목록 무효화', () => {
    afterEach(() => vi.useRealTimers())

    /** 그 페이지 버전 기록 목록 키로 부른 무효화 호출들. */
    function revisionCalls(spy: { mock: { calls: unknown[][] } }, pageId = 7) {
      const key = JSON.stringify(wikiKeys.revisions(pageId))
      return spy.mock.calls.filter(([f]) => JSON.stringify((f as { queryKey?: unknown } | undefined)?.queryKey) === key)
    }

    /** 버전 기록 목록이 캐시된(연 적 있는) QueryClient. */
    function qcWithRevisions(...pageIds: number[]) {
      const qc = new QueryClient()
      for (const id of pageIds) qc.setQueryData(wikiKeys.revisions(id), { current: null, items: [] })
      return qc
    }

    it('버전 기록 목록을 연 적 없는 페이지는 무효화하지 않는다', () => {
      const qc = new QueryClient()
      const spy = vi.spyOn(qc, 'invalidateQueries')
      handleWikiEvent(qc, 'wiki.page.updated', { spaceId: 1, pageId: 7 })
      expect(revisionCalls(spy)).toEqual([])
    })

    it('수정 이벤트는 버전 기록 목록을 보고 있을 때만 다시 받도록 무효화한다', () => {
      const qc = qcWithRevisions(7)
      const spy = vi.spyOn(qc, 'invalidateQueries')
      handleWikiEvent(qc, 'wiki.page.updated', { spaceId: 1, pageId: 7 })
      expect(revisionCalls(spy)).toEqual([[{ queryKey: wikiKeys.revisions(7), refetchType: 'active' }]])
    })

    it('간격 안에 연달아 오면 바로 한 번, 간격 끝에 한 번만 무효화한다', () => {
      vi.useFakeTimers()
      const qc = qcWithRevisions(7, 8)
      const spy = vi.spyOn(qc, 'invalidateQueries')
      handleWikiEvent(qc, 'wiki.page.updated', { spaceId: 1, pageId: 7 })
      vi.advanceTimersByTime(1000)
      handleWikiEvent(qc, 'wiki.page.updated', { spaceId: 1, pageId: 7 })
      vi.advanceTimersByTime(1000)
      handleWikiEvent(qc, 'wiki.page.updated', { spaceId: 1, pageId: 7 })
      expect(revisionCalls(spy)).toHaveLength(1)
      vi.advanceTimersByTime(REVISIONS_REFETCH_INTERVAL_MS)
      expect(revisionCalls(spy)).toHaveLength(2)
      // 다른 페이지는 따로 센다.
      handleWikiEvent(qc, 'wiki.page.updated', { spaceId: 1, pageId: 8 })
      expect(revisionCalls(spy, 8)).toHaveLength(1)
    })
  })

  it('wiki 이벤트가 아니면 아무것도 무효화하지 않는다', () => {
    expect(invalidatedKeys('wiki.ai.delta', { pageId: 7 })).toEqual([])
  })
})
