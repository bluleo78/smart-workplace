// 연락처 목록 행 재렌더 방지(WP-1948) — 300행에서 상호작용 한 번이 모든 행을 다시 그리던 비용을 막는다(테스트는 30행으로 같은 성질을 본다).
// 행 하나가 그려질 때 useToggleFavorite 가 한 번 불리므로, 그 호출 횟수를 행 렌더 횟수로 쓴다(제품 코드에 테스트용 코드 없음).
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test, vi } from 'vitest'

// SSE 배처·인증 토큰은 AppLayout 의 통합 스트림 구독이 필요하므로 이 파일은 App 전체를 띄운다.
import { contactKeys } from '@/hooks/queries/contactKeys'
import { getContactFavoriteOriginId } from '@/lib/contactFavoriteEvents'
import { chatEvents } from '@/test/kits/chat/testkit-b5'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { member, memberDetail, page } from '../../../e2e/factories/contacts.factory'

// 행 렌더 카운터 — 원래 훅 동작은 그대로 두고 호출 횟수만 센다.
const renders = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/hooks/queries/useFavoriteMutations', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/hooks/queries/useFavoriteMutations')>()
  return {
    ...orig,
    useToggleFavorite: () => {
      renders.count += 1
      return orig.useToggleFavorite()
    },
  }
})

// 페이지 렌더 카운터 — useContacts 는 ContactsPage 본문에서만 불리는(메모 안 된) 훅이라 호출 횟수 = 페이지 렌더 횟수다.
// 행이 memo 여서 행 카운터만으로는 draft 가 페이지로 되돌아가도 잡히지 않으므로 페이지 렌더를 따로 센다.
const pageRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/hooks/queries/useContacts', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/hooks/queries/useContacts')>()
  return {
    ...orig,
    useContacts: (...args: Parameters<typeof orig.useContacts>) => {
      pageRenders.count += 1
      return orig.useContacts(...args)
    },
  }
})

const ROWS = 30
const rows = (favoriteId?: number) =>
  Array.from({ length: ROWS }, (_, i) => member({ id: i + 1, name: `사람${i + 1}`, email: `p${i + 1}@example.com`, isFavorite: i + 1 === favoriteId }))

const baseHandlers = [http.get('/api/v1/contacts/members/:id', () => HttpResponse.json({}, { status: 404 }))]

function listHandlers(favoriteId?: number) {
  return [http.get('/api/v1/contacts', () => HttpResponse.json(page(rows(favoriteId)))), ...baseHandlers]
}

beforeEach(() => {
  renders.count = 0
  pageRenders.count = 0
})

test('행을 하나 선택해도 다른 행은 다시 그리지 않는다', async () => {
  const { user, location } = renderPage('/contacts', { handlers: listHandlers() })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  renders.count = 0
  const btn = screen.getByTestId('contact-row-MEMBER-3').querySelector('button') as HTMLButtonElement
  await user.click(btn)
  await waitFor(() => expect(decodeURIComponent(location())).toContain('contact=member:3'))
  // 새로 active 가 된 행 1개 + 상세 패널(같은 훅을 부른다)의 몇 번 렌더만 허용 — 30행 전부(>=30)가 아님을 본다.
  expect(renders.count).toBeLessThanOrEqual(5)
})

test('다른 행을 연달아 누르면 상세가 마지막 행으로 바뀐다', async () => {
  const { user, location } = renderPage('/contacts', { handlers: listHandlers() })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  await user.click(screen.getByTestId('contact-row-MEMBER-2').querySelector('button') as HTMLButtonElement)
  await user.click(screen.getByTestId('contact-row-MEMBER-5').querySelector('button') as HTMLButtonElement)
  await waitFor(() => expect(decodeURIComponent(location())).toContain('contact=member:5'))
})

test('별 토글 성공과 자기 SSE 반향을 합쳐 목록을 한 번만 다시 조회한다', async () => {
  const events = chatEvents()
  let listRequests = 0
  let favoriteRequests = 0
  let favoriteId: number | undefined
  const handlers = [
    events.handler,
    http.get('/api/v1/contacts', () => {
      listRequests += 1
      return HttpResponse.json(page(rows(favoriteId)))
    }),
    http.post('/api/v1/contacts/favorites', () => {
      favoriteRequests += 1
      favoriteId = 4
      return new HttpResponse(null, { status: 204 })
    }),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(listRequests).toBe(1)
  renders.count = 0
  await user.click(screen.getByTestId('contact-fav-MEMBER-4'))

  // HTTP 성공으로 작성 탭의 조회가 끝난 뒤 자기 SSE 반향은 추가 조회를 만들지 않아야 한다.
  await waitFor(() => {
    expect(favoriteRequests).toBe(1)
    expect(queryClient.isMutating()).toBe(0)
    expect(queryClient.isFetching({ queryKey: contactKeys.all })).toBe(0)
  })
  expect(listRequests).toBe(2)
  await act(async () => {
    await events.push('resource.changed', { resource: 'contact', op: 'updated', scopeType: 'USER', scopeId: 1, ids: [4], favorite: true, favoriteTargetType: 'MEMBER', favoriteTargetId: 4, favoriteOriginId: getContactFavoriteOriginId(), actorId: 1 })
    await new Promise((resolve) => setTimeout(resolve, 150))
  })
  expect(listRequests).toBe(2)
  await waitFor(() => expect(screen.getByTestId('contact-fav-MEMBER-4')).toHaveAttribute('aria-pressed', 'true'))
  expect(renders.count).toBeLessThan(5)
})

test('별 토글은 재조회가 끝나기 전에 다시 누를 수 있다', async () => {
  let listRequests = 0
  let signalRefetch!: () => void
  let releaseRefetch!: () => void
  const refetchStarted = new Promise<void>((resolve) => { signalRefetch = resolve })
  const refetchResponse = new Promise<void>((resolve) => { releaseRefetch = resolve })
  const handlers = [
    http.get('/api/v1/contacts', async () => {
      listRequests += 1
      if (listRequests > 1) {
        signalRefetch()
        await refetchResponse
      }
      return HttpResponse.json(page(rows(listRequests > 1 ? 4 : undefined)))
    }),
    http.post('/api/v1/contacts/favorites', () => new HttpResponse(null, { status: 204 })),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  const favorite = screen.getByTestId('contact-fav-MEMBER-4')
  await user.click(favorite)
  await refetchStarted
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  expect(favorite).toHaveAttribute('aria-disabled', 'false')
  releaseRefetch()
})

test('자기 SSE가 늦게 도착해도 성공 후 조회를 중복하지 않는다', async () => {
  const events = chatEvents()
  let listRequests = 0
  let favoriteId: number | undefined
  let signalFavorite!: () => void
  let releaseFavorite!: () => void
  const favoriteStarted = new Promise<void>((resolve) => { signalFavorite = resolve })
  const favoriteResponse = new Promise<void>((resolve) => { releaseFavorite = resolve })
  const handlers = [
    events.handler,
    http.get('/api/v1/contacts', () => {
      listRequests += 1
      return HttpResponse.json(page(rows(favoriteId)))
    }),
    http.post('/api/v1/contacts/favorites', async () => {
      favoriteId = 4
      signalFavorite()
      await favoriteResponse
      return new HttpResponse(null, { status: 204 })
    }),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  await user.click(screen.getByTestId('contact-fav-MEMBER-4'))
  await favoriteStarted
  releaseFavorite()
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  expect(listRequests).toBe(2)
  await events.push('resource.changed', { resource: 'contact', op: 'updated', scopeType: 'USER', scopeId: 1, ids: [4], favorite: true, favoriteTargetType: 'MEMBER', favoriteTargetId: 4, favoriteOriginId: getContactFavoriteOriginId(), actorId: 1 })
  await new Promise((resolve) => setTimeout(resolve, 150))
  expect(listRequests).toBe(2)
})

test('다른 탭의 즐겨찾기 SSE는 현재 탭 목록을 갱신한다', async () => {
  const events = chatEvents()
  let listRequests = 0
  const handlers = [
    events.handler,
    http.get('/api/v1/contacts', () => {
      listRequests += 1
      return HttpResponse.json(page(rows(4)))
    }),
    ...baseHandlers,
  ]
  renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  await events.push('resource.changed', {
    resource: 'contact',
    op: 'updated',
    scopeType: 'USER',
    scopeId: 1,
    ids: [4],
    favorite: true,
    favoriteTargetType: 'MEMBER',
    favoriteTargetId: 4,
    favoriteOriginId: 'another-tab',
    actorId: 1,
  })
  await waitFor(() => expect(listRequests).toBe(2))
})

test('SSE 첫 연결 전 별을 토글해도 성공한 상태를 바로 보여 준다', async () => {
  let listRequests = 0
  let favoriteRequests = 0
  let serverFavorite = false
  const handlers = [
    http.get('/api/v1/events', () => HttpResponse.error()),
    http.get('/api/v1/contacts', () => {
      listRequests += 1
      return HttpResponse.json(page(rows(serverFavorite ? 4 : undefined)))
    }),
    http.post('/api/v1/contacts/favorites', () => {
      favoriteRequests += 1
      serverFavorite = true
      return new HttpResponse(null, { status: 204 })
    }),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  await user.click(screen.getByTestId('contact-fav-MEMBER-4'))

  await waitFor(() => {
    expect(favoriteRequests).toBe(1)
    expect(queryClient.isMutating()).toBe(0)
  })
  await waitFor(() => expect(screen.getByTestId('contact-fav-MEMBER-4')).toHaveAttribute('aria-pressed', 'true'))
  await waitFor(() => expect(listRequests).toBe(2))
})

test('SSE 미연결 fallback 뒤 다른 연락처의 첫 상세 조회도 완료된다', async () => {
  let releaseDetail!: () => void
  let signalDetail!: () => void
  let detailRequested = false
  let detailRequests = 0
  const detailStarted = new Promise<void>((resolve) => { signalDetail = resolve })
  const detailResponse = new Promise<void>((resolve) => { releaseDetail = resolve })
  const handlers = [
    http.get('/api/v1/events', () => HttpResponse.error()),
    http.get('/api/v1/contacts', () => HttpResponse.json(page(rows()))),
    http.get('/api/v1/contacts/members/5', async () => {
      detailRequests += 1
      detailRequested = true
      signalDetail()
      await detailResponse
      return HttpResponse.json(memberDetail({ id: 5 }))
    }),
    http.post('/api/v1/contacts/favorites', () => new HttpResponse(null, { status: 204 })),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  await user.click(screen.getByTestId('contact-row-MEMBER-5').querySelector('button') as HTMLButtonElement)
  await waitFor(() => expect(detailRequested).toBe(true))
  await detailStarted
  await user.click(screen.getByTestId('contact-fav-MEMBER-4'))
  releaseDetail()
  await waitFor(() => expect(queryClient.getQueryData(contactKeys.member(5))).toBeTruthy())
  expect(detailRequests).toBe(1)
})

test('즐겨찾기 성공은 진행 중 상세 조회를 취소하지 않고 목록을 갱신한다', async () => {
  let releaseDetail!: () => void
  let signalDetail!: () => void
  let detailRequests = 0
  let listRequests = 0
  let serverFavorite = false
  const events = chatEvents()
  const detailStarted = new Promise<void>((resolve) => { signalDetail = resolve })
  const detailResponse = new Promise<void>((resolve) => { releaseDetail = resolve })
  const handlers = [
    events.handler,
    http.get('/api/v1/contacts', () => {
      listRequests += 1
      return HttpResponse.json(page(rows(serverFavorite ? 4 : undefined)))
    }),
    http.get('/api/v1/contacts/members/4', async () => {
      detailRequests += 1
      if (detailRequests === 1) {
        signalDetail()
        await detailResponse
        return HttpResponse.json(memberDetail({ id: 4, isFavorite: false }))
      }
      return HttpResponse.json(memberDetail({ id: 4, isFavorite: serverFavorite }))
    }),
    http.post('/api/v1/contacts/favorites', () => {
      serverFavorite = true
      return new HttpResponse(null, { status: 204 })
    }),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  await user.click(screen.getByTestId('contact-row-MEMBER-4').querySelector('button') as HTMLButtonElement)
  await detailStarted
  await user.click(screen.getByTestId('contact-fav-MEMBER-4'))
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  await events.push('resource.changed', { resource: 'contact', op: 'updated', scopeType: 'USER', scopeId: 1, ids: [4], favorite: true, favoriteTargetType: 'MEMBER', favoriteTargetId: 4, favoriteOriginId: getContactFavoriteOriginId(), actorId: 1 })
  releaseDetail()
  await waitFor(() => expect(queryClient.getQueryData(contactKeys.member(4))).toBeTruthy())
  expect(detailRequests).toBe(1)
  await waitFor(() => expect(listRequests).toBe(2))
  expect(screen.getByTestId('contact-fav-MEMBER-4')).toHaveAttribute('aria-pressed', 'true')
})

test('즐겨찾기 실패는 진행 중인 첫 상세 조회를 취소하지 않는다', async () => {
  let releaseDetail!: () => void
  let signalDetail!: () => void
  let detailRequests = 0
  const detailStarted = new Promise<void>((resolve) => { signalDetail = resolve })
  const detailResponse = new Promise<void>((resolve) => { releaseDetail = resolve })
  const handlers = [
    http.get('/api/v1/events', () => HttpResponse.error()),
    http.get('/api/v1/contacts', () => HttpResponse.json(page(rows()))),
    http.get('/api/v1/contacts/members/5', async () => {
      detailRequests += 1
      signalDetail()
      await detailResponse
      return HttpResponse.json(memberDetail({ id: 5 }))
    }),
    http.post('/api/v1/contacts/favorites', () => HttpResponse.json({ message: 'failed' }, { status: 500 })),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  await user.click(screen.getByTestId('contact-row-MEMBER-5').querySelector('button') as HTMLButtonElement)
  await detailStarted
  await user.click(screen.getByTestId('contact-fav-MEMBER-4'))
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  releaseDetail()
  await waitFor(() => expect(queryClient.getQueryData(contactKeys.member(5))).toBeTruthy())
  expect(detailRequests).toBe(1)
})

test('별 토글 중 진행한 다음 페이지 응답이 새 별 상태를 덮지 않는다', async () => {
  let favoriteRequests = 0
  let favoriteId: number | undefined
  let cursorRequests = 0
  let signalCursorStarted!: () => void
  let releaseCursor!: () => void
  const cursorStarted = new Promise<void>((resolve) => { signalCursorStarted = resolve })
  const cursorResponse = new Promise<void>((resolve) => { releaseCursor = resolve })
  const handlers = [
    http.get('/api/v1/events', () => HttpResponse.error()),
    http.get('/api/v1/contacts', async ({ request }) => {
      const url = new URL(request.url)
      if (url.searchParams.has('cursor')) {
        cursorRequests += 1
        signalCursorStarted()
        await cursorResponse
        return HttpResponse.json(page(rows(favoriteId)))
      }
      return HttpResponse.json({ ...page(rows(favoriteId)), nextCursor: 'cursor-2', hasMore: true })
    }),
    http.post('/api/v1/contacts/favorites', () => {
      favoriteRequests += 1
      favoriteId = 4
      return new HttpResponse(null, { status: 204 })
    }),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  const query = queryClient
    .getQueryCache()
    .getAll()
    .find((entry) => entry.queryKey[0] === 'contacts' && entry.queryKey[1] === 'list' && entry.observers.length > 0)
  const fetchNextPage = (query?.observers[0] as unknown as { fetchNextPage: () => Promise<unknown> } | undefined)?.fetchNextPage
  expect(fetchNextPage).toBeTruthy()
  let nextPageRequest: Promise<unknown> | undefined
  act(() => { nextPageRequest = fetchNextPage!() })
  await cursorStarted

  await user.click(screen.getByTestId('contact-fav-MEMBER-4'))
  await waitFor(() => {
    expect(favoriteRequests).toBe(1)
    expect(screen.getByTestId('contact-fav-MEMBER-4')).toHaveAttribute('aria-pressed', 'true')
  })
  releaseCursor()
  await nextPageRequest?.catch(() => {})
  await waitFor(() => {
    expect(queryClient.isMutating()).toBe(0)
    expect(queryClient.isFetching({ queryKey: contactKeys.all })).toBe(0)
  })

  expect(cursorRequests).toBeGreaterThanOrEqual(1)
  expect(screen.getByTestId('contact-fav-MEMBER-4')).toHaveAttribute('aria-pressed', 'true')
  const data = query?.state.data as { pages: Array<{ items: Array<{ id: number; isFavorite: boolean }> }> }
  expect(data.pages[0].items.find((item) => item.id === 4)?.isFavorite).toBe(true)
})

test('요청 중인 별 버튼은 초점을 유지하고 추가 쓰기를 무시한다', async () => {
  let favoriteId: number | undefined
  let favoriteRequests = 0
  let signalFirstAdd!: () => void
  let releaseFirstAdd!: () => void
  const firstAddStarted = new Promise<void>((resolve) => { signalFirstAdd = resolve })
  const firstAddResponse = new Promise<void>((resolve) => { releaseFirstAdd = resolve })
  const handlers = [
    http.get('/api/v1/events', () => HttpResponse.error()),
    http.get('/api/v1/contacts', () => HttpResponse.json(page(rows(favoriteId)))),
    http.post('/api/v1/contacts/favorites', async () => {
      favoriteRequests += 1
      favoriteId = 4
      signalFirstAdd()
      await firstAddResponse
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete('/api/v1/contacts/favorites', () => {
      favoriteRequests += 1
      favoriteId = undefined
      return new HttpResponse(null, { status: 204 })
    }),
    ...baseHandlers,
  ]
  const { user, queryClient } = renderPage('/contacts', { handlers })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  const favorite = screen.getByTestId('contact-fav-MEMBER-4')
  await user.click(favorite)
  await firstAddStarted
  await waitFor(() => {
    expect(favorite).toHaveAttribute('aria-disabled', 'true')
    expect(favoriteRequests).toBe(1)
  })
  await user.click(favorite)
  expect(favoriteRequests).toBe(1)
  releaseFirstAdd()
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  expect(favoriteRequests).toBe(1)
  await waitFor(() => expect(favorite).toHaveAttribute('aria-pressed', 'true'))
})

test('행에 content-visibility 가 걸린다', async () => {
  renderPage('/contacts', { handlers: listHandlers() })
  const row = await screen.findByTestId('contact-row-MEMBER-1', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(row.className).toContain('[content-visibility:auto]')
})

test('검색 키 입력은 목록 행을 다시 그리지 않는다', async () => {
  renderPage('/contacts', { handlers: listHandlers() })
  await screen.findByTestId(`contact-row-MEMBER-${ROWS}`, {}, { timeout: PAGE_LOAD_TIMEOUT })
  renders.count = 0
  pageRenders.count = 0
  const input = screen.getByTestId('contact-search') as HTMLInputElement
  // debounce(300ms) 전에 확인한다 — draft 상태가 입력칸 안에만 있어 페이지·행이 다시 그려지지 않아야 한다.
  fireEvent.change(input, { target: { value: '사' } })
  expect(input.value).toBe('사')
  // draft 가 페이지 상태로 돌아오면 키 입력마다 페이지가 다시 그려져 이 값이 1 이상이 된다.
  expect(pageRenders.count).toBe(0)
  expect(renders.count).toBe(0)
})

test('빈 상태의 검색어 지우기가 입력칸을 바로 비운다', async () => {
  const handlers = [http.get('/api/v1/contacts', () => HttpResponse.json(page([]))), ...baseHandlers]
  const { user, location } = renderPage('/contacts?q=없음', { handlers })
  const clear = await screen.findByTestId('contact-empty-clear-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect((screen.getByTestId('contact-search') as HTMLInputElement).value).toBe('없음')
  await user.click(clear)
  await waitFor(() => expect((screen.getByTestId('contact-search') as HTMLInputElement).value).toBe(''))
  expect(location()).not.toContain('q=')
})
