import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { server } from '../../test/msw/server'
import type { NotificationResponse } from '../../types/notification'
import {
  flattenNotificationPages,
  PAGE_SIZE,
  useArchivedNotifications,
  useNotifications,
} from './useNotifications'

/** 테스트용 알림 한 건 — id 만 달라지고 나머지 필수 필드는 고정값. */
function notification(id: number): NotificationResponse {
  return {
    id,
    type: 'CALENDAR_RSVP_CHANGED',
    actorId: 1,
    actorName: '홍길동',
    actorKind: 'HUMAN',
    issueId: 0,
    projectKey: '',
    issueNumber: 0,
    issueTitle: '',
    commentId: null,
    eventId: 10,
    eventTitle: '주간 회의',
    eventStartsAt: '2026-12-05T01:00:00Z',
    read: false,
    createdAt: '2026-12-04T00:00:00Z',
  }
}

describe('flattenNotificationPages', () => {
  it('쪽 사이에 겹친 같은 id 를 한 번만 남기고 순서를 유지한다', () => {
    // offset 페이지네이션 중 새 알림이 끼어들면 앞 쪽의 마지막 행이 다음 쪽 첫 행으로 다시 온다.
    const a1 = notification(1)
    const a2 = notification(2)
    const a3 = notification(3)

    const result = flattenNotificationPages([[a1, a2], [a2, a3]])

    expect(result.map((n) => n.id)).toEqual([1, 2, 3])
  })

  it('undefined 면 빈 배열을 돌려준다', () => {
    expect(flattenNotificationPages(undefined)).toEqual([])
  })
})

// ---- 커서 페이지네이션(WP-2373) ----


/**
 * 훅을 QueryClientProvider(재시도 끔)로 감싸는 wrapper 와 그 클라이언트를 테스트마다 한 번 만든다.
 * 클라이언트를 wrapper 렌더 본문에서 만들면 리렌더마다 새 캐시가 생겨 쪽이 사라지므로 바깥에서 만들어 닫아 둔다.
 */
function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return { client, wrapper }
}

/**
 * 시간 문자열은 서버가 준 그대로 돌려보내야 하므로(Date 를 거치면 마이크로초가 잘린다) 일부러 마이크로초까지 달리는 값을 쓴다.
 * id 가 클수록 최근 — 정렬은 (시각 내림, id 내림)이다.
 */
const at = (id: number) => `2026-12-04T10:00:${String(id).padStart(2, '0')}.123456Z`

/** id 1..count 의 알림 — 보관 시각은 생성 시각과 다르게 둔다(보관함이 archivedAt 을 쓰는지 가려내려고). */
function rows(count: number, withArchivedAt = true): NotificationResponse[] {
  return Array.from({ length: count }, (_, i) => {
    const id = count - i
    return {
      ...notification(id),
      createdAt: at(id),
      archivedAt: withArchivedAt ? `2026-12-05T09:00:${String(id).padStart(2, '0')}.654321Z` : undefined,
    }
  })
}

/** 서버가 받은 목록 요청의 쿼리 문자열(객체) — 요청마다 쌓는다. */
type Seen = Record<string, string>[]

/**
 * 커서를 지키는 가짜 서버 — 커서가 있으면 정렬 시각이 커서보다 뒤인 행만(같은 시각이면 id 가 더 작은 행) 주고,
 * 없으면 offset 으로 자른다. 실제 서버(WP-2373)와 같은 규칙이고, 행 배열은 테스트가 중간에 바꿀 수 있다.
 * 주의: 실제 서버는 커서가 오면 offset 을 무시한다(웹이 둘을 함께 보내므로) — 그 계약은 API 통합 테스트
 * NotificationKeysetPagingTest 가 고정하고, 이 가짜 서버도 커서 분기에서 offset 을 읽지 않는다.
 */
function fakeServer(
  path: string,
  sortKey: 'createdAt' | 'archivedAt',
  data: { rows: NotificationResponse[]; afterServe?: (q: URLSearchParams) => void },
  seen: Seen,
) {
  server.use(
    http.get(`*/api/v1/${path}`, ({ request }) => {
      const q = new URL(request.url).searchParams
      seen.push(Object.fromEntries(q.entries()))
      const limit = Number(q.get('limit'))
      const cursorAt = q.get('cursorAt')
      const cursorId = q.get('cursorId')
      let list = data.rows
      // 응답을 정한 뒤에 목록을 바꾸는 훅 — 「쪽을 받는 사이에 행이 빠지는」 경주를 흉내 낸다.
      let body: NotificationResponse[]
      if (cursorAt !== null && cursorId !== null) {
        list = list.filter((n) => {
          const s = n[sortKey] as string
          return s < cursorAt || (s === cursorAt && n.id < Number(cursorId))
        })
        body = list.slice(0, limit)
      } else {
        const offset = Number(q.get('offset') ?? 0)
        body = list.slice(offset, offset + limit)
      }
      data.afterServe?.(q)
      return HttpResponse.json(body)
    }),
  )
}

/** 첫 쪽을 받고 다음 쪽까지 받아 오는 공통 흐름 — 클라이언트도 함께 돌려줘 무효화 테스트가 쓴다. */
async function loadTwoPages(hook: () => ReturnType<typeof useNotifications>) {
  const { client, wrapper } = makeWrapper()
  const view = renderHook(hook, { wrapper })
  await waitFor(() => expect(view.result.current.data?.pages).toHaveLength(1))
  await act(async () => {
    await view.result.current.fetchNextPage()
  })
  await waitFor(() => expect(view.result.current.data?.pages).toHaveLength(2))
  return Object.assign(view, { client })
}

describe('useNotifications — 커서로 다음 쪽 받기', () => {
  it('다음 쪽 요청에 마지막 행의 커서와 offset 이 함께 실린다', async () => {
    const seen: Seen = []
    const data = { rows: rows(25) }
    fakeServer('notifications', 'createdAt', data, seen)

    await loadTwoPages(() => useNotifications(true))

    // 첫 쪽은 커서 없이 offset 0.
    expect(seen[0]).toEqual({ limit: String(PAGE_SIZE), offset: '0' })
    // 둘째 쪽 — 첫 쪽 마지막 행(id 6)의 createdAt 을 문자열 그대로, id, 받은 건수(20).
    expect(seen[1]).toEqual({ limit: String(PAGE_SIZE), offset: '20', cursorAt: at(6), cursorId: '6' })
  })

  it('앞 행이 서버에서 빠진 뒤에도 다음 쪽이 경계 행을 건너뛰지 않는다', async () => {
    const seen: Seen = []
    const data = { rows: rows(25) }
    fakeServer('notifications', 'createdAt', data, seen)

    const { wrapper } = makeWrapper()
    const view = renderHook(() => useNotifications(true), { wrapper })
    await waitFor(() => expect(view.result.current.data?.pages).toHaveLength(1))
    // 첫 쪽을 받은 사이 앞쪽(최근) 행 하나가 보관·삭제돼 목록에서 빠졌다 — offset 이면 id 5 를 건너뛴다.
    data.rows = data.rows.slice(1)
    await act(async () => {
      await view.result.current.fetchNextPage()
    })
    await waitFor(() => expect(view.result.current.data?.pages).toHaveLength(2))

    const ids = flattenNotificationPages(view.result.current.data?.pages).map((n) => n.id)
    expect(ids).toEqual([25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
  })

  it('다시 받는 도중(쪽과 쪽 사이)에 앞 행이 빠져도 건너뜀·중복이 없다', async () => {
    const data: { rows: NotificationResponse[]; afterServe?: (q: URLSearchParams) => void } = { rows: rows(25) }
    const seen: Seen = []
    fakeServer('notifications', 'createdAt', data, seen)

    const view = await loadTwoPages(() => useNotifications(true))
    const before = seen.length
    // 무효화로 두 쪽을 처음부터 다시 받는데, 첫 쪽([25..6])을 준 직후 서버 목록의 맨 앞 행 id 25 가 빠진다.
    // 둘째 쪽은 첫 쪽 마지막 행(id 6)의 커서로 받아 [5..1] — offset 20 이었다면 [4..1] 이라 id 5 를 건너뛴다.
    data.afterServe = (q) => {
      if (q.get('offset') === '0') data.rows = data.rows.slice(1)
    }
    await act(async () => {
      await view.client.invalidateQueries()
    })

    // 다시 받기가 끝나야 한다 — 끝나기 전의 캐시도 옛 25행이라 바로 단언하면 아무것도 가려내지 못한다.
    await waitFor(() => expect(seen.length).toBe(before + 2))
    await waitFor(() => expect(view.result.current.isFetching).toBe(false))
    const ids = flattenNotificationPages(view.result.current.data?.pages).map((n) => n.id)
    expect(ids).toEqual(Array.from({ length: 25 }, (_, i) => 25 - i))
    expect(view.result.current.data?.pages).toHaveLength(2)
  })

  it('마지막 쪽이 쪽 크기 미만이면 더 받을 쪽이 없다', async () => {
    const data = { rows: rows(25) }
    fakeServer('notifications', 'createdAt', data, [])

    const view = await loadTwoPages(() => useNotifications(true))

    expect(view.result.current.data?.pages[1]).toHaveLength(5)
    expect(view.result.current.hasNextPage).toBe(false)
  })
})

describe('useArchivedNotifications — 보관 시각 커서', () => {
  it('보관함은 archivedAt 을 커서 시각으로 쓴다', async () => {
    const seen: Seen = []
    const data = { rows: rows(25) }
    fakeServer('notifications/archived', 'archivedAt', data, seen)

    await loadTwoPages(() => useArchivedNotifications(true))

    // createdAt(at(6)) 이 아니라 마지막 행의 archivedAt 이어야 한다.
    expect(seen[1]).toEqual({
      limit: String(PAGE_SIZE),
      offset: '20',
      cursorAt: '2026-12-05T09:00:06.654321Z',
      cursorId: '6',
    })
  })

  it('archivedAt 이 없는 보관함 행이면 커서 없이 offset 만 보낸다', async () => {
    const seen: Seen = []
    // 구 서버(롤링 배포 중)는 archivedAt 을 안 준다 — 서버는 커서를 무시하고 offset 으로 자른다.
    const data = { rows: rows(25, false) }
    fakeServer('notifications/archived', 'archivedAt', data, seen)

    await loadTwoPages(() => useArchivedNotifications(true))

    expect(seen[1]).toEqual({ limit: String(PAGE_SIZE), offset: '20' })
  })
})
