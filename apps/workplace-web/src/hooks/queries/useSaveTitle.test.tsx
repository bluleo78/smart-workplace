// useSaveTitle — 내가 제목을 바꾸면 「최근」·「즐겨찾기」도 다시 받는다(WP-2687 리뷰). 같은 페이지의 제목은 차례로 저장한다(WP-3575).
// 내 캐시(상세·트리)는 이미 새 제목이라 SSE 메아리로는 제목 변경을 판정하지 못한다 — 상위 페이지 이름을 바꾸면 하위 행의 경로가 낡은 채 남았다.
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { wikiApi } from '../../api/wiki'
import { emitIdentityChange } from '../../lib/auth/identityChange'
import { hasUnsavedInput } from '../../lib/unsavedInput'
import { useSaveTitle } from './useWikiMutations'
import { wikiKeys } from './wikiKeys'

describe('useSaveTitle — 최근·즐겨찾기 갱신', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('제목 저장에 성공하면 최근·즐겨찾기 목록을 무효화한다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // 하위 페이지(5)의 상위 경로에 이 페이지(3)의 옛 제목이 실린 행 — 목록을 연 상태.
    const row = { pageId: 5, title: '자식', spaceId: 1, spaceName: 'S', ancestorTitles: ['옛 부모'], url: '/x' }
    client.setQueryData(wikiKeys.recent(), { pages: [{ items: [{ ...row, lastAction: 'VIEWED', lastAt: '2026-01-01T00:00:00Z' }], nextCursor: null }], pageParams: [undefined] })
    client.setQueryData(wikiKeys.starred(), { pages: [{ items: [{ ...row, starredAt: '2026-01-01T00:00:00Z' }], nextCursor: null }], pageParams: [undefined] })
    vi.spyOn(wikiApi, 'savePageTitle').mockResolvedValue({ data: { id: 3, title: '새 부모' } } as never)
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useSaveTitle(1, 3), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ title: '새 부모' })
    })
    expect(client.getQueryState(wikiKeys.recent())?.isInvalidated).toBe(true)
    expect(client.getQueryState(wikiKeys.starred())?.isInvalidated).toBe(true)
    client.clear()
  })
})

describe('useSaveTitle — 같은 페이지는 차례로 저장(WP-3575)', () => {
  /** 보낸 순서대로 쌓이는 저장 요청 — 응답은 테스트가 정한다. */
  type Sent = { pageId: number; title: string; succeed: () => void; fail: () => void }

  function setup() {
    const sent: Sent[] = []
    vi.spyOn(wikiApi, 'savePageTitle').mockImplementation(
      (pageId, title) =>
        new Promise((resolve, reject) => {
          sent.push({
            pageId,
            title,
            succeed: () => resolve({ data: { id: pageId, title } } as never),
            fail: () => reject(new Error('boom')),
          })
        }),
    )
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    /** 그 페이지를 연 화면 하나 — 실패는 화면이 다루므로 여기서는 삼킨다. */
    const openPage = (pageId: number) => {
      const hook = renderHook(() => useSaveTitle(1, pageId), { wrapper })
      const save = (title: string) =>
        act(async () => {
          hook.result.current.mutateAsync({ title }).catch(() => {})
        })
      return { save, leave: hook.unmount }
    }
    return { sent, openPage, titles: () => sent.map((s) => s.title) }
  }

  afterEach(() => {
    vi.restoreAllMocks()
    focusManager.setFocused(undefined)
  })

  test('앞 저장이 끝난 뒤에 가장 새 제목만 보낸다 — 앞 저장이 실패해도, 창이 가려져 있어도 보낸다', async () => {
    const { sent, openPage, titles } = setup()
    const page = openPage(3)
    await page.save('첫 제목')
    await page.save('둘째 제목')
    await page.save('셋째 제목')
    expect(titles()).toEqual(['첫 제목'])
    focusManager.setFocused(false)
    await act(async () => sent[0].fail())
    expect(titles()).toEqual(['첫 제목', '셋째 제목'])
    await act(async () => sent[1].succeed())
    expect(titles()).toHaveLength(2)
  })

  test('화면을 나갔다 돌아와 친 제목이 기다리던 옛 제목에 덮이지 않는다', async () => {
    const { sent, openPage, titles } = setup()
    const before = openPage(3)
    await before.save('첫 제목')
    await before.save('둘째 제목')
    before.leave()
    const after = openPage(3)
    await after.save('셋째 제목')
    await act(async () => sent[0].succeed())
    await act(async () => sent[1].succeed())
    expect(titles()).toEqual(['첫 제목', '셋째 제목'])
  })

  test('다른 페이지의 저장은 기다리지 않는다', async () => {
    const { sent, openPage } = setup()
    await openPage(3).save('첫 제목')
    await openPage(4).save('다른 페이지')
    expect(sent.map((s) => s.pageId)).toEqual([3, 4])
    await act(async () => sent.forEach((s) => s.succeed()))
  })

  test('아직 보내지 않은 제목이 있는 동안만 저장 안 한 입력으로 붙잡는다', async () => {
    const { sent, openPage } = setup()
    const page = openPage(3)
    await page.save('첫 제목')
    expect(hasUnsavedInput()).toBe(false)
    await page.save('둘째 제목')
    await page.save('셋째 제목')
    expect(hasUnsavedInput()).toBe(true)
    await act(async () => sent[0].succeed())
    expect(hasUnsavedInput()).toBe(false)
    await act(async () => sent[1].succeed())
  })

  test('로그인 신원이 바뀌면 기다리던 제목을 버리고, 다음 사용자의 저장은 앞 사용자의 요청을 기다리지 않는다', async () => {
    const { sent, openPage, titles } = setup()
    const page = openPage(3)
    await page.save('첫 제목')
    await page.save('둘째 제목')
    emitIdentityChange()
    expect(hasUnsavedInput()).toBe(false)
    await page.save('다음 사용자 제목')
    expect(titles()).toEqual(['첫 제목', '다음 사용자 제목'])

    // 앞 사용자의 요청이 끝나도 다음 사용자의 차례는 그대로다.
    await act(async () => sent[0].succeed())
    await page.save('더 새 제목')
    expect(titles()).toHaveLength(2)
    await act(async () => sent[1].succeed())
    expect(titles()).toEqual(['첫 제목', '다음 사용자 제목', '더 새 제목'])
    await act(async () => sent[2].succeed())
  })
})
