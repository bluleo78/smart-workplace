// 알림 창 행 다시 그리기 억제(WP-2886) — 다음 페이지가 붙거나 보기를 바꿔 돌아와도 이미 그린 행을 다시 그리지 않는다.
// 행마다 formatRelativeTime 을 한 번 부르므로 그 호출 수(인자 = createdAt)로 행 렌더 횟수를 센다.
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { controlIntersection } from '@/test/kits/layout'
import { InboxHarness, inboxSupportHandlers, notif } from '@/test/kits/notifications/inboxTestKit'
import { renderScreen } from '@/test/renderScreen'

vi.mock('@/lib/formatters', async (orig) => {
  const actual = await orig<typeof import('@/lib/formatters')>()
  return { ...actual, formatRelativeTime: vi.fn(actual.formatRelativeTime) }
})
import { formatRelativeTime } from '@/lib/formatters'

const spy = vi.mocked(formatRelativeTime)

/** id 로 구분되는 createdAt(행마다 유일) — spy 인자로 어느 행이 그려졌는지 가린다. */
function createdAtOf(id: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, 0) - id * 60_000).toISOString()
}

/** 1..count 알림을 offset·limit 으로 자르는 알림 GET 핸들러(보관함은 빈 목록). */
function handlers(count: number, onRead?: (id: number) => void) {
  const all = Array.from({ length: count }, (_, i) => notif({ id: i + 1, read: false, createdAt: createdAtOf(i + 1) }))
  return [
    http.get('/api/v1/notifications', ({ request }) => {
      const url = new URL(request.url)
      const offset = Number(url.searchParams.get('offset') ?? 0)
      const limit = Number(url.searchParams.get('limit') ?? 20)
      return HttpResponse.json(all.slice(offset, offset + limit))
    }),
    http.get('/api/v1/notifications/archived', () => HttpResponse.json([notif({ id: 9001, read: true })])),
    http.post('/api/v1/notifications/:id/read', ({ params }) => {
      onRead?.(Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
    ...inboxSupportHandlers(),
  ]
}

describe('알림 창 행 다시 그리기(WP-2886)', () => {
  test('다음 페이지가 붙어도 이미 그린 행은 다시 그리지 않는다', async () => {
    const io = controlIntersection()
    renderScreen(<InboxHarness />, { path: '/', handlers: handlers(40) })
    expect(await screen.findAllByTestId('inbox-item')).toHaveLength(20)
    spy.mockClear()
    io.set(() => true) // 푸터가 보인다 → 다음 페이지 요청
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(40))
    const firstPage = new Set(Array.from({ length: 20 }, (_, i) => createdAtOf(i + 1)))
    const args = spy.mock.calls.map((c) => c[0] as string)
    expect(args.filter((a) => firstPage.has(a))).toHaveLength(0)
    expect(args.filter((a) => !firstPage.has(a))).toHaveLength(20)
  })

  test('보관함에서 알림으로 돌아오면 모든 행을 그리되 앞 30행을 두 번 그리지 않는다', async () => {
    const io = controlIntersection()
    const { user } = renderScreen(<InboxHarness />, { path: '/', handlers: handlers(60) })
    await screen.findAllByTestId('inbox-item')
    // 푸터가 보인다는 알림을 쪽마다 다시 보낸다 → 3쪽까지 불러온다
    await waitFor(() => {
      io.set(() => true)
      expect(screen.getAllByTestId('inbox-item')).toHaveLength(60)
    })
    io.set(() => false)
    await user.click(screen.getByTestId('inbox-tab-archive'))
    await screen.findByTestId('inbox-unarchive')
    spy.mockClear()
    await user.click(screen.getByTestId('inbox-tab-inbox'))
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(60))
    expect(spy).toHaveBeenCalledTimes(60)
  })

  test('30행 이하 목록은 전환 렌더 없이 그대로 보인다', async () => {
    const { user } = renderScreen(<InboxHarness />, { path: '/', handlers: handlers(20) })
    expect(await screen.findAllByTestId('inbox-item')).toHaveLength(20)
    await user.click(screen.getByTestId('inbox-tab-archive'))
    await screen.findByTestId('inbox-unarchive')
    await user.click(screen.getByTestId('inbox-tab-inbox'))
    expect(await screen.findAllByTestId('inbox-item')).toHaveLength(20)
  })

  test('행 클릭은 최신 보기를 따른다 — 알림에서는 읽음 요청이 가고 보관함에서는 가지 않는다', async () => {
    const read: number[] = []
    const { user } = renderScreen(<InboxHarness />, { path: '/', handlers: handlers(3, (id) => read.push(id)) })
    await screen.findAllByTestId('inbox-item')
    await user.click(screen.getByTestId('inbox-tab-archive'))
    await screen.findByTestId('inbox-unarchive')
    await user.click(screen.getByTestId('inbox-item'))
    expect(read).toEqual([])
    await user.click(screen.getByTestId('inbox-tab-inbox'))
    const items = await screen.findAllByTestId('inbox-item')
    await user.click(items[0])
    await waitFor(() => expect(read).toEqual([1]))
  })

  test('창을 열어 둔 채 시간이 흐르면 상대 시각이 따라간다(행은 memo 라도)', async () => {
    // setInterval·Date 만 가짜로 — MSW·RTL 의 setTimeout 은 그대로 둔다.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true })
    try {
      const created = new Date(Date.now() - 2 * 60_000).toISOString()
      renderScreen(<InboxHarness />, {
        path: '/',
        handlers: [
          http.get('/api/v1/notifications', () => HttpResponse.json([notif({ id: 1, read: false, createdAt: created })])),
          ...inboxSupportHandlers(),
        ],
      })
      const row = await screen.findByTestId('inbox-item')
      const before = row.textContent
      await act(async () => {
        vi.advanceTimersByTime(10 * 60_000)
      })
      await waitFor(() => expect(screen.getByTestId('inbox-item').textContent).not.toBe(before))
      expect(screen.getByTestId('inbox-item').textContent).toContain('12분 전')
    } finally {
      vi.useRealTimers()
    }
  })

  test('보기 전환 직후 앞 행만 그린 동안은 푸터가 다음 페이지를 부르지 않는다(리뷰 후속)', async () => {
    const io = controlIntersection()
    // 푸터 sentinel 을 지켜보기 시작한 순간의 행 수를 적는다 — 짧은 목록일 때 지켜보면 깊은 스크롤 위치에서 곧바로 다음 페이지를 부른다.
    const observedAt: number[] = []
    // controlIntersection 이 테스트마다 새 가짜 클래스를 깔고 끝나면 되돌리므로 그 프로토타입만 고쳐도 다른 테스트로 새지 않는다.
    const Fake = globalThis.IntersectionObserver
    const observe = Fake.prototype.observe
    Fake.prototype.observe = function (this: IntersectionObserver, el: Element) {
      if (el.getAttribute('data-testid') === 'inbox-next-page') observedAt.push(screen.queryAllByTestId('inbox-item').length)
      return observe.call(this, el)
    }
    const { user } = renderScreen(<InboxHarness />, { path: '/', handlers: handlers(80) })
    await screen.findAllByTestId('inbox-item')
    // 3쪽(60행)까지만 불러온다 — 4쪽이 남아 돌아왔을 때도 푸터가 그려진다.
    await waitFor(() => {
      if (screen.getAllByTestId('inbox-item').length < 60) io.set(() => true)
      expect(screen.getAllByTestId('inbox-item')).toHaveLength(60)
    })
    await user.click(screen.getByTestId('inbox-tab-archive'))
    await screen.findByTestId('inbox-unarchive')
    observedAt.length = 0
    await user.click(screen.getByTestId('inbox-tab-inbox'))
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(60))
    await waitFor(() => expect(observedAt.length).toBeGreaterThan(0))
    expect(observedAt.every((n) => n === 60)).toBe(true)
  })
})
