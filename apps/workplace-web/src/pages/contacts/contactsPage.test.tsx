// 연락처 화면(통합 목록·사이드바 필터·상세·외부 연락처 CRUD·즐겨찾기) — 화면 테스트(WP-971, WP-995, WP-966).
// 필터·검색 → 목록 쿼리, 선택 표시 클래스·aria, 빈 상태 문구, 404 안내, 별 토글 payload, 외부 연락처 생성·편집·삭제·중복 강행·
// 유효성 문구·저장 뒤 목록/상세 갱신은 브라우저 없이 판정되므로 e2e/pages/contacts/contacts.spec.ts·contacts-favorites.spec.ts·
// contacts-external-crud.spec.ts 에서 옮겼다. 라우트 → 목록 API → 상세 배선(@wiring), 한글 IME 연속 입력(@input),
// 좁은 폭에서 목록이 숨는 2단 배치(@layout)는 contacts.spec.ts 의 E2E 가 지킨다.
// App 전체 대신 모듈 레이아웃(사이드바) + ContactsPage 만 renderScreen 으로 띄운다(testkit-b8).
// 좁은 폭 상세 헤더 제목 숨김(WP-3070)은 같은 파일에서 폭만 바꿔 본다 — 아래 viewport 참고.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { ContactModuleLayout } from '@/components/contacts/ContactModuleLayout'
import { ContactsPage } from '@/pages/contacts/ContactsPage'
import { goBack } from '@/test/history'
import { emptyTree, record, type Recorded, renderContacts } from '@/test/kits/contacts/testkit-b8'
import { renderMobileModule } from '@/test/kits/mobile/mobileScreen'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { nextFrames } from '@/test/nextFrames'
import { mockResizableViewport } from '@/test/viewport'

import {
  external,
  externalDetail,
  member,
  memberDetail,
  page as makePage,
} from '../../../e2e/factories/contacts.factory'
import { sharedDetail, tree } from '../../../e2e/factories/userGroups.factory'
import { contactKeys } from '../../hooks/queries/contactKeys'
import type { ContactSummary } from '../../types/contact'

// 터치 기기 판정(WP-3567) — 아래 뷰포트 목은 포인터를 바꿀 수 없어 훅을 목으로 둔다. 기본 false 는 'fine' 뷰포트의 실제 값과 같다.
const touch = vi.hoisted(() => ({ coarse: false }))
vi.mock('@/hooks/useIsCoarsePointer', () => ({ useIsCoarsePointer: () => touch.coarse }))

// 좁은 폭 상세 헤더(WP-3070) — 이 파일의 나머지 테스트는 데스크톱 폭 판정이라 폭을 바꿀 수 있는 뷰포트를 쓴다
// (mailAccountsError 와 같은 방식). 파일 맨 위(첫 렌더 전)에서 한 번 — mediaQueryStore 가 이 스텁의 mql 을
// 캐시하므로 그 뒤로 폭 변경이 이 객체를 통해 흐른다.
const DESKTOP_WIDTH = 1280
const viewport = mockResizableViewport({ width: DESKTOP_WIDTH, height: 900, pointer: 'fine' })

afterEach(() => {
  touch.coarse = false
  // 스크롤 연동 테스트가 넣은 가짜 IntersectionObserver 가 다음 테스트에 새지 않게(setup 의 빈 구현으로 되돌림).
  vi.unstubAllGlobals()
  // 좁은 폭으로 끝난 테스트가 다음(데스크톱 판정) 테스트에 새지 않게 되돌린다 — 화면이 아직 떠 있어도 act 로 감싼다.
  if (viewport.width() !== DESKTOP_WIDTH) act(() => { viewport.setWidth(DESKTOP_WIDTH) })
})

/** 목록 요청 기록 + search·type·favorite·organization·title 로 거르는 목록 GET(E2E stubList 와 같은 규칙). 첫 멤버는 즐겨찾기. */
function listHandler(lists: Recorded[], base: () => ContactSummary[] = () => [member({ isFavorite: true }), external()]) {
  return http.get('/api/v1/contacts', async ({ request }) => {
    await record(lists, request)
    const u = new URL(request.url)
    const type = u.searchParams.get('type')
    const q = (u.searchParams.get('search') ?? '').toLowerCase()
    let items = base()
    if (type === 'MEMBER' || type === 'EXTERNAL') items = items.filter((c) => c.type === type)
    if (q) items = items.filter((c) => c.name.toLowerCase().includes(q) || (c.email ?? '').toLowerCase().includes(q))
    if (u.searchParams.get('favorite') === 'true') items = items.filter((c) => c.isFavorite)
    const org = u.searchParams.get('organization')
    const title = u.searchParams.get('title')
    if (org) items = items.filter((c) => c.organization === org)
    if (title) items = items.filter((c) => c.title === title)
    return HttpResponse.json(makePage(items))
  })
}

/** 마지막 목록 요청의 쿼리 하나. */
const lastParam = (lists: Recorded[], key: string) => lists.at(-1)?.url.searchParams.get(key) ?? null

/** 외부 탭이 부르는 소속·직책 후보. */
const facetsHandler = () =>
  http.get('/api/v1/contacts/facets', () => HttpResponse.json({ organizations: ['Corp'], titles: ['대표'], organizationCounts: [{ organization: 'Corp', count: 1 }] }))

const memberDetailHandler = () => http.get('/api/v1/contacts/members/1', () => HttpResponse.json(memberDetail()))

// ── 목록·필터·선택 ─────────────────────────────────────────────

// 타입 필터는 type 쿼리로, 검색은 300ms 디바운스 뒤 search 쿼리로 나가고 결과만 행으로 보인다(wiring E2E 에서 덜어 냄).
test('타입 필터·검색이 목록 쿼리(type·search)로 나가고 결과 행만 보인다', async () => {
  const lists: Recorded[] = []
  const { user, location } = renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler(lists)] })
  expect(await screen.findByTestId('contact-row-MEMBER-1')).toBeInTheDocument()
  expect(screen.getByTestId('contact-row-EXTERNAL-100')).toBeInTheDocument()

  await user.click(screen.getByTestId('contact-filter-EXTERNAL'))
  await waitFor(() => expect(lastParam(lists, 'type')).toBe('EXTERNAL'))
  expect(await screen.findByTestId('contact-row-EXTERNAL-100')).toBeInTheDocument()
  expect(screen.queryByTestId('contact-row-MEMBER-1')).not.toBeInTheDocument()
  expect(location()).toContain('type=EXTERNAL')

  await user.click(screen.getByTestId('contact-filter-ALL'))
  expect(await screen.findByTestId('contact-row-MEMBER-1')).toBeInTheDocument()
  // 값만 채우면 되므로 change 한 번 — 디바운스 뒤 search 가 실린다.
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '박외부' } })
  await waitFor(() => expect(lastParam(lists, 'search')).toBe('박외부'))
  expect(await screen.findByTestId('contact-row-EXTERNAL-100')).toBeInTheDocument()
  expect(screen.queryByTestId('contact-row-MEMBER-1')).not.toBeInTheDocument()
})

// WP-3240 — 알 수 없는 type(빈 값·foo)은 전체로 읽어 목록 요청에 type=ALL 이 나가고 「전체」가 선택된다.
test.each(['/contacts?type=', '/contacts?type=foo'])(
  '알 수 없는 type(%s)은 전체로 읽어 목록이 보이고 「전체」가 선택된다',
  async (path) => {
    const lists: Recorded[] = []
    renderContacts(path, { handlers: [emptyTree(), facetsHandler(), listHandler(lists)] })
    expect(await screen.findByTestId('contact-row-MEMBER-1', {}, { timeout: 45000 })).toBeInTheDocument()
    expect(screen.getByTestId('contact-row-EXTERNAL-100')).toBeInTheDocument()
    expect(lastParam(lists, 'type')).toBe('ALL')
    expect(screen.getByTestId('contact-filter-ALL')).toHaveAttribute('aria-current', 'page')
  },
  60000,
)

// WP-368 — 고른 연락처 행만 선택 표시(막대 + bg-selected)·aria-current, 사이드바 타입 필터도 활성 항목만 표시되고 바꾸면 옮겨 간다.
test('연락처 행·타입 필터 선택 표시 (WP-368)', async () => {
  const { user } = renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler([]), memberDetailHandler()] })
  const picked = await screen.findByTestId('contact-row-MEMBER-1')
  const other = screen.getByTestId('contact-row-EXTERNAL-100')
  expect(picked).not.toHaveClass('bg-selected')
  await user.click(within(picked).getAllByRole('button')[0])
  expect(await screen.findByTestId('contact-detail-member')).toBeInTheDocument()
  expect(picked).toHaveClass('bg-selected', 'selection-bar')
  expect(other).not.toHaveClass('bg-selected')
  expect(other).not.toHaveClass('selection-bar')
  // 보조기기용 선택 정보는 행 안의 고르기 버튼이 갖는다.
  expect(within(picked).getAllByRole('button')[0]).toHaveAttribute('aria-current', 'true')
  expect(within(other).getAllByRole('button')[0]).not.toHaveAttribute('aria-current')

  const all = screen.getByTestId('contact-filter-ALL')
  const ext = screen.getByTestId('contact-filter-EXTERNAL')
  expect(all).toHaveClass('bg-selected', 'selection-bar')
  expect(all).toHaveAttribute('aria-current', 'page')
  expect(ext).not.toHaveClass('bg-selected')
  await user.click(ext)
  await waitFor(() => expect(ext).toHaveClass('bg-selected', 'selection-bar'))
  expect(ext).toHaveAttribute('aria-current', 'page')
  expect(all).not.toHaveClass('bg-selected')
  expect(all).not.toHaveAttribute('aria-current')
})

// WP-1889 — 스크린리더 헤딩 탐색용 숨은 h2: 목록 칸·빈 상세에 하나씩 두고, 연락처를 고르면 상세 h2 는 이름 하나뿐이다.
test('목록 칸·빈 상세에 숨은 구역 헤딩, 연락처를 고르면 상세 h2 는 이름 하나(WP-1889)', async () => {
  const { user } = renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler([]), memberDetailHandler()] })
  const list = await screen.findByTestId('contact-list')
  expect(within(list).getByRole('heading', { level: 2, name: '연락처 목록' })).toHaveClass('sr-only')
  const detail = screen.getByTestId('contact-detail')
  expect(within(detail).getByRole('heading', { level: 2, name: '연락처 상세' })).toHaveClass('sr-only')
  const picked = await screen.findByTestId('contact-row-MEMBER-1')
  await user.click(within(picked).getByRole('button', { name: /^멤버 김멤버/ }))
  await screen.findByTestId('contact-detail-member')
  const h2s = within(detail).getAllByRole('heading', { level: 2 })
  expect(h2s).toHaveLength(1)
  expect(h2s[0]).not.toHaveTextContent('연락처 상세')
})

// WP-1889 — 상세를 불러오는 동안(응답 전)과 조회가 일반 오류(500)로 끝난 뒤 모두 상세 구역 헤딩이 있다.
test('연락처 상세 로딩·조회 실패 상태에도 숨은 구역 헤딩(h2)이 있다(WP-1889)', async () => {
  const { promise, release } = gate()
  renderContacts('/contacts?contact=member:1', {
    handlers: [
      emptyTree(),
      listHandler([]),
      http.get('/api/v1/contacts/members/1', async () => {
        await promise
        return HttpResponse.json({ message: 'boom' }, { status: 500 })
      }),
    ],
  })
  const detail = screen.getByTestId('contact-detail')
  try {
    expect(within(detail).getByText('불러오는 중…')).toBeInTheDocument()
    expect(within(detail).getByRole('heading', { level: 2, name: '연락처 상세' })).toHaveClass('sr-only')
  } finally {
    release()
  }
  // WP-1903 — 일반 오류는 「찾을 수 없음」이 아니라 불러오기 실패 안내(LoadErrorState)
  const err = await within(detail).findByTestId('contact-detail-load-error')
  expect(err).toHaveTextContent('연락처를 불러오지 못했습니다')
  expect(within(detail).queryByText('연락처를 찾을 수 없습니다')).not.toBeInTheDocument()
  expect(within(detail).getByRole('heading', { level: 2, name: '연락처 상세' })).toHaveClass('sr-only')
})

// WP-1903 + WP-881 — 다시 시도로 다시 부르는 동안(pending)에도 오류 안내·초점이 남고, 성공 뒤 초점이 body 로 사라지지 않는다.
test('WP-1903 상세 다시 시도 중에도 오류 안내·초점 유지, 성공 뒤 상세 표시', async () => {
  let calls = 0
  const { promise, release } = gate()
  const { user } = renderContacts('/contacts?contact=member:1', {
    handlers: [
      emptyTree(),
      listHandler([]),
      http.get('/api/v1/contacts/members/1', async () => {
        calls += 1
        if (calls === 1) return HttpResponse.json({ message: 'boom' }, { status: 500 })
        await promise
        return HttpResponse.json(memberDetail())
      }),
    ],
  })
  await clickRetryAndExpectErrorKept(user, 'contact-detail-load-error', () => calls)
  await act(async () => { release() })
  expect(await screen.findByTestId('contact-detail-member')).toBeInTheDocument()
  expect(screen.queryByTestId('contact-detail-load-error')).toBeNull()
  expect(calls).toBe(2)
  // 초점은 body 가 아니라 불러온 상세 안의 조작 요소로 옮겨진다(WP-881)
  await waitFor(() => expect(screen.getByTestId('contact-detail-member')).toContainElement(document.activeElement as HTMLElement))
})

// WP-1903 — 이미 불러온 연락처는 다시 불러오기가 5xx 로 실패해도 보던 내용을 오류 안내로 덮지 않는다.
test('WP-1903 불러온 상세는 재조회 실패에도 내용 유지', async () => {
  let calls = 0
  const { queryClient } = renderContacts('/contacts?contact=member:1', {
    handlers: [
      emptyTree(),
      listHandler([]),
      http.get('/api/v1/contacts/members/1', () => {
        calls += 1
        if (calls === 1) return HttpResponse.json(memberDetail())
        return HttpResponse.json({ message: 'boom' }, { status: 500 })
      }),
    ],
  })
  expect(await screen.findByTestId('contact-detail-member')).toBeInTheDocument()
  await act(async () => { await queryClient.refetchQueries({ queryKey: contactKeys.member(1) }) })
  expect(calls).toBe(2)
  expect(screen.getByTestId('contact-detail-member')).toBeInTheDocument()
  expect(screen.queryByTestId('contact-detail-load-error')).toBeNull()
})

// #113 그룹 뷰에서도 공통 헤더의 「새 외부 연락처」가 보이고, #98 사이드바는 레일과 같은 「연락처」 타이틀 헤더를 갖는다.
test('그룹 뷰에서도 헤더 새 외부 연락처 버튼과 사이드바 타이틀이 보인다', async () => {
  renderContacts('/contacts?group=1', {
    handlers: [
      emptyTree(),
      listHandler([]),
      http.get('/api/v1/user-groups/1', () =>
        HttpResponse.json({ id: 1, code: null, name: '그룹1', parentId: null, ownerId: 1, visibility: 'PERSONAL', sortOrder: 0, members: [] }),
      ),
    ],
  })
  expect(await screen.findByTestId('group-contact-view')).toBeInTheDocument()
  expect(screen.getByTestId('page-header')).toHaveTextContent('연락처')
  expect(screen.getByTestId('contact-create')).toHaveTextContent('새 외부 연락처')
  // 그룹 보기에서도 목록 칸의 숨은 구역 헤딩이 있다(WP-1889)
  expect(within(screen.getByTestId('contact-list')).getByRole('heading', { level: 2, name: '연락처 목록' })).toBeInTheDocument()
  expect(within(screen.getByTestId('contact-sidebar')).getByText('연락처', { exact: true })).toBeInTheDocument()
})

// #327/#94 즐겨찾기 필터 — favorite=true 로 조회해 즐겨찾기 항목만 보이고, 없으면 전용 빈 상태 문구.
test('즐겨찾기 필터 — favorite=true 로 조회해 즐겨찾기만 보이고, 없으면 전용 빈 상태', async () => {
  const lists: Recorded[] = []
  const { user } = renderContacts('/contacts', { handlers: [emptyTree(), listHandler(lists)] })
  expect(await screen.findByTestId('contact-row-EXTERNAL-100')).toBeInTheDocument()
  await user.click(screen.getByTestId('contact-filter-FAVORITE'))
  await waitFor(() => expect(lastParam(lists, 'favorite')).toBe('true'))
  expect(lastParam(lists, 'type')).toBeNull()
  expect(await screen.findByTestId('contact-row-MEMBER-1')).toBeInTheDocument()
  expect(screen.queryByTestId('contact-row-EXTERNAL-100')).not.toBeInTheDocument()
})

test('즐겨찾기 필터 — 즐겨찾기가 없으면 「즐겨찾기한 연락처가 없습니다」', async () => {
  const { user } = renderContacts('/contacts', {
    handlers: [emptyTree(), listHandler([], () => [member(), external()])],
  })
  await screen.findByTestId('contact-row-MEMBER-1')
  await user.click(screen.getByTestId('contact-filter-FAVORITE'))
  expect(await screen.findByTestId('contact-empty')).toHaveTextContent('즐겨찾기한 연락처가 없습니다')
})

// WP-3567: 「즐겨찾기」 목록에서 키보드로 별을 해제해 행이 사라져도 초점이 BODY 로 떨어지지 않는다.
/**
 * 즐겨찾기한 외부 연락처 ids 를 서버 상태로 든 화면. DELETE 가 그 상태를 바꾼다.
 * hold 를 주면 첫 해제 뒤의 즐겨찾기 목록 응답을 release 까지 붙잡는다. fail 이면 해제가 500 이다.
 */
async function renderFavorites(ids: number[], { hold = false, fail = false } = {}) {
  const off = new Set<number>()
  const held = gate()
  const counts = { deletes: 0, favoriteLists: 0 }
  const view = renderContacts('/contacts?type=FAVORITE', {
    handlers: [
      emptyTree(),
      http.get('/api/v1/contacts', async ({ request }) => {
        const favorite = new URL(request.url).searchParams.get('favorite') === 'true'
        if (favorite) counts.favoriteLists++
        if (favorite && hold && counts.deletes > 0) await held.promise
        const all = ids.map((id) => external({ id, name: `연락처${id}`, isFavorite: !off.has(id) }))
        return HttpResponse.json(makePage(favorite ? all.filter((c) => c.isFavorite) : all))
      }),
      http.delete('/api/v1/contacts/favorites', async ({ request }) => {
        const body = (await request.json()) as { targetId: number }
        counts.deletes++
        if (fail) return new HttpResponse(null, { status: 500 })
        off.add(body.targetId)
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  await screen.findByTestId(`contact-row-EXTERNAL-${ids[0]}`)
  return { ...view, off, counts, release: held.release }
}

const favStar = (id: number) => screen.getByTestId(`contact-fav-EXTERNAL-${id}`)
const rowName = (id: number) => within(screen.getByTestId(`contact-row-EXTERNAL-${id}`)).getAllByRole('button')[0]
const rowGone = (id: number) => waitFor(() => expect(screen.queryByTestId(`contact-row-EXTERNAL-${id}`)).not.toBeInTheDocument())

/** 별에 초점을 두고 Enter — 키보드로 낸 click(detail 0). */
async function unfavoriteByKeyboard(user: Awaited<ReturnType<typeof renderFavorites>>['user'], id: number) {
  act(() => favStar(id).focus())
  await user.keyboard('{Enter}')
}

test('키보드로 가운데 별을 해제하면 초점이 다음 행으로 간다(WP-3567)', async () => {
  const { user } = await renderFavorites([100, 101, 102])
  await unfavoriteByKeyboard(user, 101)
  await rowGone(101)
  await waitFor(() => expect(rowName(102)).toHaveFocus())
})

test('키보드로 끝 별을 해제하면 초점이 앞 행으로 간다(WP-3567)', async () => {
  const { user } = await renderFavorites([100, 101, 102])
  await unfavoriteByKeyboard(user, 102)
  await rowGone(102)
  await waitFor(() => expect(rowName(101)).toHaveFocus())
})

test('하나뿐인 별을 해제하면 빈 안내가 보이고 초점이 검색 칸으로 간다(WP-3567)', async () => {
  const { user } = await renderFavorites([100])
  await unfavoriteByKeyboard(user, 100)
  expect(await screen.findByTestId('contact-empty')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('contact-search')).toHaveFocus())
})

test('해제가 실패하면 행이 남고 초점은 그 별에 있다(WP-3567)', async () => {
  const { user, counts } = await renderFavorites([100, 101], { fail: true })
  await unfavoriteByKeyboard(user, 100)
  // 실패 뒤에도 목록을 다시 확인한다 — 그 응답까지 받고 본다.
  await waitFor(() => expect(counts.favoriteLists).toBe(2))
  await waitFor(() => expect(favStar(100)).toHaveAttribute('aria-disabled', 'false'))
  expect(screen.getByTestId('contact-row-EXTERNAL-100')).toBeInTheDocument()
  expect(favStar(100)).toHaveFocus()
})

test('목록을 기다리는 사이 검색 칸으로 옮겼으면 초점을 빼앗지 않는다(WP-3567)', async () => {
  const { user, counts, release } = await renderFavorites([100, 101, 102], { hold: true })
  await unfavoriteByKeyboard(user, 101)
  await waitFor(() => expect(counts.favoriteLists).toBe(2))
  act(() => screen.getByTestId('contact-search').focus())
  release()
  await rowGone(101)
  // 늦게 도는 초점 옮김이 있었다면 끝났을 만큼 기다린 뒤 본다.
  await nextFrames()
  expect(screen.getByTestId('contact-search')).toHaveFocus()
})

test('목록이 오기 전에 옆 별도 해제하면 바로 뒤의 남은 행으로 간다(WP-3567)', async () => {
  const { user, counts, release } = await renderFavorites([100, 101, 102, 103], { hold: true })
  await unfavoriteByKeyboard(user, 100)
  await waitFor(() => expect(counts.favoriteLists).toBe(2))
  await unfavoriteByKeyboard(user, 101)
  await waitFor(() => expect(counts.favoriteLists).toBe(3))
  release()
  await rowGone(101)
  await rowGone(100)
  await waitFor(() => expect(rowName(102)).toHaveFocus())
})

test('터치 기기에서 하나뿐인 별을 누르면 초점이 검색 칸이 아니라 빈 안내의 단추로 간다(WP-3567)', async () => {
  touch.coarse = true
  const { user } = await renderFavorites([100])
  await user.click(favStar(100))
  await waitFor(() => expect(screen.getByTestId('contact-empty-show-all')).toHaveFocus())
})

test('다른 탭에서 해제돼 초점 있던 행이 빠지면 다음 행으로 간다(WP-3567)', async () => {
  const { off, queryClient } = await renderFavorites([100, 101, 102])
  act(() => favStar(101).focus())
  // 별을 누르지 않는다 — 서버 상태만 바뀌고, 연락처 갱신 이벤트처럼 목록 조회를 무효화해 다시 받는다.
  off.add(101)
  await act(() => queryClient.invalidateQueries({ queryKey: contactKeys.all }))
  await rowGone(101)
  await waitFor(() => expect(rowName(102)).toHaveFocus())
})

test('빈 안내의 「전체 연락처 보기」를 누르면 초점이 검색 칸이 아니라 전체 목록의 첫 행으로 간다(WP-3567)', async () => {
  const { user } = renderContacts('/contacts?type=FAVORITE', { handlers: [emptyTree(), listHandler([], () => [external()])] })
  const showAll = await screen.findByTestId('contact-empty-show-all')
  act(() => showAll.focus())
  await user.keyboard('{Enter}')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await waitFor(() => expect(rowName(100)).toHaveFocus())
  expect(screen.getByTestId('contact-search')).not.toHaveFocus()
})

test('빈 결과의 「검색어 지우기」를 누르면 초점이 검색 칸으로 간다(WP-3567)', async () => {
  const { user } = renderContacts('/contacts?q=없는사람', { handlers: [emptyTree(), listHandler([], () => [external()])] })
  const clear = await screen.findByTestId('contact-empty-clear-search')
  act(() => clear.focus())
  await user.keyboard('{Enter}')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(screen.getByTestId('contact-search')).toHaveFocus()
  expect(screen.getByTestId('contact-search')).toHaveValue('')
})

test('터치 기기에서 「검색어 지우기」를 누르면 화면 키보드가 뜨는 검색 칸 대신 첫 행으로 간다(WP-3567)', async () => {
  touch.coarse = true
  const { user } = renderContacts('/contacts?q=없는사람', { handlers: [emptyTree(), listHandler([], () => [external()])] })
  await user.click(await screen.findByTestId('contact-empty-clear-search'))
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await waitFor(() => expect(rowName(100)).toHaveFocus())
  expect(screen.getByTestId('contact-search')).toHaveValue('')
})

test('터치 기기에서 「검색어 지우기」 뒤에도 소속 조건으로 0건이면 빈 안내의 「필터 지우기」로 간다(WP-3567)', async () => {
  touch.coarse = true
  const { user } = renderContacts('/contacts?type=EXTERNAL&organization=Gone&q=없는사람', {
    handlers: [emptyTree(), facetsHandler(), listHandler([], () => [external()])],
  })
  await user.click(await screen.findByTestId('contact-empty-clear-search'))
  await waitFor(() => expect(screen.getByTestId('contact-empty-reset-filters')).toHaveFocus())
})

test('터치 기기에서 소속을 모두 접어 둔 채 「검색어 지우기」를 누르면 첫 소속 제목으로 간다(WP-3567)', async () => {
  touch.coarse = true
  const { user } = renderContacts('/contacts?type=EXTERNAL', {
    handlers: [emptyTree(), facetsHandler(), listHandler([], () => [external({ organization: 'Corp' })])],
  })
  await user.click(await screen.findByRole('button', { name: '소속별' }))
  const heading = () => within(within(screen.getByTestId('contact-list')).getByRole('heading', { level: 3, name: /Corp/ })).getByRole('button')
  await screen.findByRole('list', { name: 'Corp' })
  await user.click(heading())
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '없는사람' } })
  await user.click(await screen.findByTestId('contact-empty-clear-search'))
  await waitFor(() => expect(heading()).toHaveFocus())
  expect(heading()).toHaveAttribute('aria-expanded', 'false')
})

test('이미 받아 둔 전체 목록이 0건이어도 「전체 연락처 보기」 뒤 빈 안내의 단추로 간다(WP-3567)', async () => {
  const { user } = renderContacts('/contacts', { handlers: [emptyTree(), listHandler([], () => [])] })
  await screen.findByTestId('contact-empty-create')
  await user.click(screen.getByTestId('contact-filter-FAVORITE'))
  const showAll = await screen.findByTestId('contact-empty-show-all')
  act(() => showAll.focus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('contact-empty-create')).toHaveFocus())
  expect(screen.getByTestId('contact-search')).not.toHaveFocus()
})

test('검색어를 친 직후 「전체 연락처 보기」를 누르면 남은 검색을 버리고 전체 목록의 첫 행으로 간다(WP-3567)', async () => {
  const lists: Recorded[] = []
  const { user, location } = renderContacts('/contacts?type=FAVORITE', { handlers: [emptyTree(), listHandler(lists, () => [external()])] })
  const showAll = await screen.findByTestId('contact-empty-show-all')
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '없는사람' } })
  act(() => showAll.focus())
  await user.keyboard('{Enter}')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await waitFor(() => expect(rowName(100)).toHaveFocus())
  // 검색 debounce(300ms)가 살아 있었다면 요청이 나갔을 만큼 기다린다.
  await act(() => delay(400))
  expect(location()).not.toContain('q=')
  expect(lists.some((l) => l.url.searchParams.get('search') === '없는사람')).toBe(false)
})

// ── 그룹 범위를 푸는 단추의 초점(WP-3669) ─────────────────────────

/** 그룹 보기(개발본부 10)가 부르는 트리·상세·하위 조직 검색(결과 0건) GET. */
const groupHandlers = () => [
  http.get('/api/v1/user-groups', () => HttpResponse.json(tree())),
  http.get('/api/v1/user-groups/:id', () => HttpResponse.json(sharedDetail())),
  http.get('/api/v1/user-groups/:id/members/search', () => HttpResponse.json([])),
]

/** 그룹 보기를 띄운다. 전체 목록에는 행을 둔다 — 0건이면 0건 복구가 초점을 옮겨 수정 없이도 통과할 수 있다. */
const renderGroup = (path: string, lists: Recorded[] = []) =>
  renderContacts(path, {
    handlers: [...groupHandlers(), listHandler(lists, () => [external({ name: '개발담당' })])],
  })

/** 단추에 초점을 두고 Enter. */
async function pressByKeyboard(user: ReturnType<typeof renderContacts>['user'], testId: string) {
  const button = await screen.findByTestId(testId)
  act(() => button.focus())
  await user.keyboard('{Enter}')
}

test('그룹 범위 칩을 키보드로 풀면 초점이 검색 칸으로 간다(WP-3669)', async () => {
  const { user, location } = renderGroup('/contacts?group=10')
  await screen.findByTestId('group-contact-view')
  await pressByKeyboard(user, 'contact-search-scope')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(screen.getByTestId('contact-search')).toHaveFocus()
  expect(location()).not.toContain('group=')
})

test('「전체에서 찾기」를 키보드로 누르면 초점이 검색 칸으로 가고 검색어가 남는다(WP-3669)', async () => {
  const { user, location } = renderGroup('/contacts?group=10&q=개발')
  await pressByKeyboard(user, 'group-search-all')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(screen.getByTestId('contact-search')).toHaveFocus()
  expect(screen.getByTestId('contact-search')).toHaveValue('개발')
  expect(location()).toContain('q=')
  expect(location()).not.toContain('group=')
})

test('터치 기기에서 범위를 풀면 검색 칸 대신 전체 목록 첫 행으로 간다(WP-3669)', async () => {
  touch.coarse = true
  const { user } = renderGroup('/contacts?group=10')
  await screen.findByTestId('group-contact-view')
  await pressByKeyboard(user, 'contact-search-scope')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await waitFor(() => expect(rowName(100)).toHaveFocus())
  expect(screen.getByTestId('contact-search')).not.toHaveFocus()
})

test('터치 기기에서 전체 결과도 0건이면 빈 안내의 단추로 간다(WP-3669)', async () => {
  touch.coarse = true
  const { user } = renderGroup('/contacts?group=10&q=없는사람')
  await screen.findByTestId('group-contact-view')
  await pressByKeyboard(user, 'contact-search-scope')
  await waitFor(() => expect(screen.getByTestId('contact-empty-clear-search')).toHaveFocus())
})

test('검색어를 친 직후(300ms 안) 범위 칩을 눌러도 입력한 검색어가 남는다(WP-3669)', async () => {
  const lists: Recorded[] = []
  const { user, location } = renderGroup('/contacts?group=10', lists)
  await screen.findByTestId('group-contact-view')
  lists.length = 0
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await pressByKeyboard(user, 'contact-search-scope')
  // 누른 직후 바로 본다 — 기다리면 debounce 가 뒤늦게 q 를 써도 통과한다.
  expect(new URLSearchParams(location().split('?')[1]).get('q')).toBe('개발')
  expect(location()).not.toContain('group=')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(lastParam(lists, 'search')).toBe('개발')
  // 검색어 없는 요청이 한 번도 나가지 않는다.
  expect(lists.map((r) => r.url.searchParams.get('search'))).not.toContain(null)
  expect(screen.getByTestId('contact-search')).toHaveValue('개발')
})

// 남은 debounce 가 목록이 온 뒤에 q 를 쓰면 목록이 한 번 더 바뀌어 첫 행 예약이 버려진다 — q 는 그룹을 풀 때 함께 쓴다.
test('터치 기기에서 검색어를 친 직후(300ms 안) 범위를 풀어도 첫 행에 초점이 남는다(WP-3669)', async () => {
  touch.coarse = true
  const { user, location } = renderGroup('/contacts?group=10')
  await screen.findByTestId('group-contact-view')
  fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '개발' } })
  await pressByKeyboard(user, 'contact-search-scope')
  // 주소에 검색어가 바로 실려야 한다 — debounce(300ms)를 기다리지 않는다.
  expect(location()).toContain('q=')
  await nextFrames()
  await waitFor(() => expect(rowName(100)).toHaveFocus())
})

/** 없는 그룹(404) 주소를 띄운다. */
const renderGoneGroup = () =>
  renderContacts('/contacts?group=77', {
    handlers: [
      http.get('/api/v1/user-groups', () => HttpResponse.json(tree())),
      http.get('/api/v1/user-groups/:id', () => HttpResponse.json({ status: 404, message: '그룹이 없습니다' }, { status: 404 })),
      listHandler([], () => [external({ name: '개발담당' })]),
    ],
  })

test('없는 그룹 안내의 「전체 연락처 보기」를 키보드로 누르면 초점이 검색 칸으로 간다(WP-3669)', async () => {
  const { user, location } = renderGoneGroup()
  await pressByKeyboard(user, 'group-not-found-leave')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(screen.getByTestId('contact-search')).toHaveFocus()
  expect(location()).not.toContain('group=')
})

test('터치 기기에서 없는 그룹 안내의 「전체 연락처 보기」는 전체 목록 첫 행으로 간다(WP-3669)', async () => {
  touch.coarse = true
  const { user } = renderGoneGroup()
  await pressByKeyboard(user, 'group-not-found-leave')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await waitFor(() => expect(rowName(100)).toHaveFocus())
})

/**
 * 즐겨찾기 0건 화면에서 「전체 연락처 보기」를 키보드로 누른다. 전체 목록 응답은 all 이 정한다(호출 번호는 1부터).
 */
async function pressShowAll(all: (call: number) => Response | Promise<Response>) {
  let calls = 0
  const view = renderContacts('/contacts?type=FAVORITE', {
    handlers: [
      emptyTree(),
      facetsHandler(),
      http.get('/api/v1/contacts', ({ request }) => {
        const params = new URL(request.url).searchParams
        if (params.get('favorite') === 'true' || params.get('type') !== 'ALL') return HttpResponse.json(makePage([]))
        return all(++calls)
      }),
    ],
  })
  const showAll = await screen.findByTestId('contact-empty-show-all')
  act(() => showAll.focus())
  await view.user.keyboard('{Enter}')
  await waitFor(() => expect(calls).toBe(1))
  return view
}

/** 전체 목록 응답을 release 까지 붙잡은 채 「전체 연락처 보기」를 누른다. */
async function pressShowAllHeld() {
  const held = gate()
  const view = await pressShowAll(async () => {
    await held.promise
    return HttpResponse.json(makePage([external()]))
  })
  return { ...view, release: held.release }
}

test('전체 목록을 기다리는 사이 검색 칸으로 옮겼으면 첫 행이 초점을 빼앗지 않는다(WP-3567)', async () => {
  const { release } = await pressShowAllHeld()
  act(() => screen.getByTestId('contact-search').focus())
  release()
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await nextFrames()
  expect(screen.getByTestId('contact-search')).toHaveFocus()
})

test('전체 목록이 실패했다 다시 시도로 오면 첫 행으로 간다(WP-3567)', async () => {
  const { user } = await pressShowAll((call) =>
    call === 1 ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(makePage([external()])),
  )
  const retry = within(await screen.findByTestId('contact-list-error')).getByRole('button', { name: /다시 시도/ })
  act(() => retry.focus())
  await user.keyboard('{Enter}')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await waitFor(() => expect(rowName(100)).toHaveFocus())
})

test('전체 연락처도 0건이면 빈 안내의 단추에 초점이 있다(WP-3567)', async () => {
  await pressShowAll(() => HttpResponse.json(makePage([])))
  await waitFor(() => expect(screen.getByTestId('contact-empty-create')).toHaveFocus())
})

test.each([
  ['다른 보기로 떠나면', 'contact-filter-EXTERNAL'],
  ['누른 보기로 되돌아가면', 'contact-filter-FAVORITE'],
])('전체 목록을 기다리는 사이 %s 예약을 버린다(WP-3567)', async (_, filter) => {
  const { user, release } = await pressShowAllHeld()
  await user.click(screen.getByTestId(filter))
  await user.click(screen.getByTestId('contact-filter-ALL'))
  // 사이드바에 초점이 남아 있으면 예약이 살아 있어도 옮기지 않는다 — 초점을 비워 예약이 버려졌는지만 본다.
  act(() => (document.activeElement as HTMLElement).blur())
  release()
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await nextFrames()
  expect(document.activeElement?.closest('[data-contact-row]') ?? null).toBeNull()
})

test('전체 목록이 실패했다 다시 시도로 0건이 오면 검색 칸이 아니라 빈 안내의 단추로 간다(WP-3567)', async () => {
  const { user } = await pressShowAll((call) =>
    call === 1 ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(makePage([])),
  )
  const retry = within(await screen.findByTestId('contact-list-error')).getByRole('button', { name: /다시 시도/ })
  act(() => retry.focus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('contact-empty-create')).toHaveFocus())
  expect(screen.getByTestId('contact-search')).not.toHaveFocus()
})

// 처음부터 실패한 목록 — 예약(「전체 연락처 보기」) 없이 「다시 시도」만 눌렀을 때 초점은 실패 안내(LoadErrorState)가 옮긴다.
test('목록이 실패했다 다시 시도로 0건이 오면 검색 칸이 아니라 빈 안내의 단추로 간다(WP-3567)', async () => {
  let calls = 0
  const { user } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      http.get('/api/v1/contacts', () =>
        ++calls === 1 ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(makePage([])),
      ),
    ],
  })
  const retry = within(await screen.findByTestId('contact-list-error')).getByRole('button', { name: /다시 시도/ })
  // 검색 칸을 거쳐 가도 끝자리는 같을 수 있다 — 한 번도 거치지 않는지 본다.
  const searchFocused = vi.fn()
  screen.getByTestId('contact-search').addEventListener('focus', searchFocused)
  act(() => retry.focus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('contact-empty-create')).toHaveFocus())
  expect(searchFocused).not.toHaveBeenCalled()
})

test.each([
  ['빈 안내', 'contact-empty-reset-filters', 'Gone'],
  ['필터 줄', 'contact-filter-clear', 'Corp'],
])('터치 기기에서 %s의 「필터 지우기」를 누르면 검색 칸 대신 첫 행으로 간다(WP-3567)', async (_, button, organization) => {
  touch.coarse = true
  const { user, location } = renderContacts(`/contacts?type=EXTERNAL&organization=${organization}`, {
    handlers: [emptyTree(), facetsHandler(), listHandler([], () => [external({ organization: 'Corp' })])],
  })
  await user.click(await screen.findByTestId(button))
  await waitFor(() => expect(location()).not.toContain('organization='))
  await waitFor(() => expect(rowName(100)).toHaveFocus())
})

test('터치 기기에서 단추를 눌러도 초점이 검색 칸에 남아 있으면 떼고 첫 행으로 간다(WP-3567)', async () => {
  touch.coarse = true
  renderContacts('/contacts?type=EXTERNAL&organization=Gone', {
    handlers: [emptyTree(), facetsHandler(), listHandler([], () => [external()])],
  })
  const clear = await screen.findByTestId('contact-empty-reset-filters')
  act(() => screen.getByTestId('contact-search').focus())
  // user.click 은 초점을 단추로 옮긴다 — 초점을 옮기지 않는 브라우저처럼 click 만 낸다.
  fireEvent.click(clear)
  await waitFor(() => expect(rowName(100)).toHaveFocus())
})

test('마우스를 쓰는 기기에서 「필터 지우기」를 누르면 초점이 검색 칸으로 간다(WP-3567)', async () => {
  const { user } = renderContacts('/contacts?type=EXTERNAL&organization=Gone', {
    handlers: [emptyTree(), facetsHandler(), listHandler([], () => [external()])],
  })
  await user.click(await screen.findByTestId('contact-empty-reset-filters'))
  await screen.findByTestId('contact-row-EXTERNAL-100')
  expect(screen.getByTestId('contact-search')).toHaveFocus()
})

test.each([
  ['보기', '/contacts?type=FAVORITE', (p: URLSearchParams) => p.get('favorite') === 'true'],
  ['검색어', '/contacts?q=a', (p: URLSearchParams) => p.get('search') === 'a'],
])('뒤로 가기로 %s만 달라진 아직 받지 않은 목록에 가면 같은 자리 사람에게 초점을 주지 않는다(WP-3567)', async (_, path, isFirst) => {
  // 뒤로 가면 조건 없는 「전체」 목록이 되게 앞 항목을 깔아 둔다 — renderScreen 은 지금 항목만 바꾼다.
  window.history.replaceState(null, '', '/contacts')
  window.history.pushState(null, '', path)
  // 두 목록에 겹치는 사람이 없어 행 요소가 이어지지 않는다.
  const people = (ids: number[]) => ids.map((id) => external({ id, name: `연락처${id}`, isFavorite: id < 200 }))
  renderContacts(path, {
    handlers: [
      emptyTree(),
      http.get('/api/v1/contacts', ({ request }) => {
        const first = isFirst(new URL(request.url).searchParams)
        return HttpResponse.json(makePage(people(first ? [100, 101, 102] : [200, 201, 202])))
      }),
    ],
  })
  await screen.findByTestId('contact-row-EXTERNAL-102')
  act(() => rowName(102).focus())
  await goBack()
  await screen.findByTestId('contact-row-EXTERNAL-202')
  // 늦게 도는 초점 옮김이 있었다면 끝났을 만큼 기다린 뒤 본다.
  await nextFrames()
  expect(document.activeElement?.closest('[data-contact-row]') ?? null).toBeNull()
})

// WP-555: 없거나 볼 수 없는 연락처(404)를 주소로 열면 「다시 시도」 대신 안내 + 목록으로만 보인다(데스크톱 2단). 모바일은 backContacts.test.tsx.
test('404 연락처 주소 — 찾을 수 없음 안내와 목록으로(데스크톱)', async () => {
  const { user, location } = renderContacts('/contacts?contact=external:999', {
    handlers: [
      emptyTree(),
      listHandler([]),
      http.get('/api/v1/contacts/external/999', () =>
        HttpResponse.json({ status: 404, message: '연락처를 찾을 수 없습니다' }, { status: 404 }),
      ),
    ],
  })
  const notFound = await screen.findByTestId('contact-detail-not-found')
  expect(notFound).toHaveTextContent('연락처를 찾을 수 없거나 볼 수 없습니다')
  expect(within(notFound).getByRole('heading', { level: 2, name: '연락처 상세' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
  await user.click(screen.getByTestId('contact-detail-back-to-list'))
  await waitFor(() => expect(location()).not.toContain('contact='))
  expect(screen.queryByTestId('contact-detail-not-found')).not.toBeInTheDocument()
  expect(screen.getByTestId('contact-detail-empty')).toBeInTheDocument()
})

// ── 즐겨찾기 토글 ─────────────────────────────────────────────

/** 즐겨찾기 POST 기록. */
const favoriteHandler = (posts: Recorded[]) =>
  http.post('/api/v1/contacts/favorites', async ({ request }) => {
    await record(posts, request)
    return new HttpResponse(null, { status: 204 })
  })

// WP-923: 행마다 반복되는 별 버튼은 이름에 연락처 이름이 들어가고, 누르면 그 연락처로 추가 요청이 나간다.
test('목록 행 별 토글 — 이름이 구분되고 추가 요청 payload 가 그 연락처다', async () => {
  const posts: Recorded[] = []
  const { user } = renderContacts('/contacts', {
    handlers: [emptyTree(), listHandler([], () => [member(), external()]), favoriteHandler(posts)],
  })
  const ext = await screen.findByTestId('contact-fav-EXTERNAL-100')
  expect(ext).toHaveAccessibleName('박외부 즐겨찾기')
  expect(screen.getByTestId('contact-fav-MEMBER-1')).toHaveAccessibleName('김멤버 즐겨찾기')
  await user.click(ext)
  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0].body).toMatchObject({ targetType: 'EXTERNAL', targetId: 100 })
})

// WP-3707: 이미 켜진 별도 이름은 꺼진 별과 같고 켜짐은 눌림으로만 알린다 — 목록과 상세(멤버·외부) 모두.
test.each([
  { kind: 'member', id: 1, url: '/api/v1/contacts/members/1', row: 'contact-fav-MEMBER-1', name: '김멤버', detail: () => memberDetail({ isFavorite: true }) },
  { kind: 'external', id: 100, url: '/api/v1/contacts/external/100', row: 'contact-fav-EXTERNAL-100', name: '박외부', detail: () => externalDetail({ isFavorite: true }) },
])('켜진 별의 이름은 고정이고 눌림만 true — $kind', async ({ kind, id, url, row, name, detail }) => {
  renderContacts(`/contacts?contact=${kind}:${id}`, {
    handlers: [
      emptyTree(),
      listHandler([], () => [member({ isFavorite: true }), external({ isFavorite: true })]),
      http.get(url, () => HttpResponse.json(detail())),
    ],
  })
  const listFav = await screen.findByTestId(row)
  expect(listFav).toHaveAccessibleName(`${name} 즐겨찾기`)
  expect(listFav).toHaveAttribute('aria-pressed', 'true')
  await screen.findByTestId(`contact-detail-${kind}`)
  const detailFav = screen.getByTestId('contact-detail-fav')
  expect(detailFav).toHaveAccessibleName('즐겨찾기')
  expect(detailFav).toHaveAttribute('aria-pressed', 'true')
})

test('상세 패널 별 토글 — 추가 요청', async () => {
  const posts: Recorded[] = []
  const { user } = renderContacts('/contacts?contact=external:100', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail({ isFavorite: false }))),
      favoriteHandler(posts),
    ],
  })
  await screen.findByTestId('contact-detail-external')
  await user.click(screen.getByTestId('contact-detail-fav'))
  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0].body).toMatchObject({ targetType: 'EXTERNAL', targetId: 100 })
})

// WP-2854: 목록·상세 별 단추가 같은 32×32 클래스(size-8)를 쓴다 — 두 크기(24·28)로 갈라지지 않게.
test('목록·상세 별 단추가 같은 32×32 단추 클래스를 쓴다', async () => {
  renderContacts('/contacts?contact=external:100', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail({ isFavorite: false }))),
    ],
  })
  const listFav = await screen.findByTestId('contact-fav-EXTERNAL-100')
  await screen.findByTestId('contact-detail-external')
  const detailFav = screen.getByTestId('contact-detail-fav')
  for (const el of [listFav, detailFav]) {
    expect(el).toHaveClass('size-8', 'inline-flex', 'items-center', 'justify-center', 'shrink-0')
    expect(el).not.toHaveClass('p-1')
  }
  expect(listFav).toHaveClass('opacity-0', 'group-hover:opacity-100', 'pointer-coarse:pointer-events-none')
  expect(detailFav).toHaveClass('hover:bg-accent')
})

// ── 외부 연락처 CRUD ─────────────────────────────────────────────

/** 「새 외부 연락처」 대화상자를 연다. */
async function openCreate(user: ReturnType<typeof renderContacts>['user']) {
  await user.click(await screen.findByTestId('contact-create'))
  return screen.findByTestId('external-contact-dialog')
}

/** 입력칸 값을 채운다(키 하나하나는 의미 없음). */
const fill = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } })

// 입력 → POST payload(기본 공개 범위 PERSONAL) → 대화상자 닫힘 → 목록 무효화로 새 행이 보인다.
test('외부 연락처 생성 — payload·닫힘·목록 갱신', async () => {
  const posts: Recorded[] = []
  const { user } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      listHandler([], () => (posts.length ? [external(), external({ id: 200, name: '신규연락처' })] : [external()])),
      http.post('/api/v1/contacts/external', async ({ request }) => {
        await record(posts, request)
        return HttpResponse.json(externalDetail({ id: 200, name: '신규연락처' }), { status: 201 })
      }),
    ],
  })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await openCreate(user)
  fill('c-name', '신규연락처')
  fill('c-email', 'new@corp.com')
  await user.click(screen.getByTestId('c-save'))
  await waitFor(() => expect(screen.queryByTestId('external-contact-dialog')).not.toBeInTheDocument())
  expect(posts[0].body).toMatchObject({ name: '신규연락처', email: 'new@corp.com', visibility: 'PERSONAL' })
  expect(await screen.findByTestId('contact-row-EXTERNAL-200')).toBeInTheDocument()
})

// WP-3328: 저장 중인 단추를 통째로 흐리면 초점 링까지 옅어진다 — 바탕 색만 옅게 한다.
test('외부 연락처 저장 중인 단추는 opacity 없이 바탕만 옅다', async () => {
  const held = gate()
  const { user } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.post('/api/v1/contacts/external', async () => {
        await held.promise
        return HttpResponse.json(externalDetail({ id: 200, name: '신규연락처' }), { status: 201 })
      }),
    ],
  })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await openCreate(user)
  fill('c-name', '신규연락처')
  const save = screen.getByTestId('c-save')
  await user.click(save)
  await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'))
  expect(save).toHaveClass('bg-primary/50')
  expect(save).not.toHaveClass('opacity-50')
  held.release()
  await waitFor(() => expect(screen.queryByTestId('external-contact-dialog')).not.toBeInTheDocument())
})

// WP-636: 전화 칸은 휴대폰 전화 키패드용 type=tel 이고, 입력한 번호가 그대로 payload 로 간다.
test('외부 연락처 생성 — 전화 칸은 type=tel 이고 번호를 그대로 저장한다', async () => {
  const posts: Recorded[] = []
  const { user } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.post('/api/v1/contacts/external', async ({ request }) => {
        await record(posts, request)
        return HttpResponse.json(externalDetail({ id: 201, name: '전화연락처' }), { status: 201 })
      }),
    ],
  })
  await openCreate(user)
  expect(screen.getByTestId('c-phone')).toHaveAttribute('type', 'tel')
  fill('c-name', '전화연락처')
  fill('c-phone', '010-1234-5678')
  await user.click(screen.getByTestId('c-save'))
  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0].body).toMatchObject({ name: '전화연락처', phone: '010-1234-5678' })
})

// WP-546: 메모 2000자 상한 — 메모 칸 아래 안내가 보이고 저장 요청은 나가지 않는다.
test('외부 연락처 생성 — 메모 2000자를 넘으면 안내가 보이고 저장하지 않는다', async () => {
  let posts = 0
  const { user } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.post('/api/v1/contacts/external', () => {
        posts++
        return HttpResponse.json(externalDetail(), { status: 201 })
      }),
    ],
  })
  await openCreate(user)
  fill('c-name', '남궁민수')
  fill('c-notes', '가'.repeat(2001))
  await user.click(screen.getByTestId('c-save'))
  expect(await screen.findByText('메모는 2000자 이하여야 합니다')).toBeInTheDocument()
  expect(screen.getByTestId('external-contact-dialog')).toBeInTheDocument()
  expect(posts).toBe(0)
})

// WP-546: 이미 저장된 아주 긴 메모는 상세에서 앞 2000자 + 말줄임만 보인다.
test('외부 연락처 상세 — 2000자를 넘는 기존 메모는 앞부분만 줄여 보인다', async () => {
  renderContacts('/contacts?contact=external:100', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.get('/api/v1/contacts/external/100', () =>
        HttpResponse.json(externalDetail({ notes: '가'.repeat(2000) + '나'.repeat(50_000) })),
      ),
    ],
  })
  await screen.findByTestId('contact-detail-external')
  expect(screen.getByText('가'.repeat(2000) + '…', { exact: true })).toBeInTheDocument()
  expect(screen.queryByText(/나나나나나/)).not.toBeInTheDocument()
})

// 편집 → PATCH 본문 → 상세 무효화로 수정된 이름이 보인다.
test('외부 연락처 편집 — PATCH 본문과 상세 갱신', async () => {
  const patches: Recorded[] = []
  const { user } = renderContacts('/contacts?contact=external:100', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.get('/api/v1/contacts/external/100', () =>
        HttpResponse.json(externalDetail(patches.length ? { name: '수정됨' } : {})),
      ),
      http.patch('/api/v1/contacts/external/100', async ({ request }) => {
        await record(patches, request)
        return HttpResponse.json(externalDetail({ name: '수정됨' }))
      }),
    ],
  })
  expect(await screen.findByTestId('contact-detail-external')).toHaveTextContent('박외부')
  await user.click(screen.getByTestId('contact-edit'))
  await screen.findByTestId('external-contact-dialog')
  await waitFor(() => expect(screen.getByTestId('c-name')).toHaveValue('박외부'))
  fill('c-name', '수정됨')
  await user.click(screen.getByTestId('c-save'))
  await waitFor(() => expect(patches).toHaveLength(1))
  expect(patches[0].body).toMatchObject({ name: '수정됨' })
  await waitFor(() => expect(screen.getByTestId('contact-detail-external')).toHaveTextContent('수정됨'))
})

// 삭제 확인 → DELETE → 선택 해제(빈 상세 안내) → 목록 무효화로 행이 사라진다.
test('외부 연락처 삭제 — 확인 뒤 DELETE, 빈 상세와 목록 갱신', async () => {
  let deletes = 0
  // WP-1867: 삭제(204) 뒤 지운 연락처 상세를 다시 부르면 404·콘솔 에러가 나므로 DELETE 이후 GET 수를 센다.
  let detailGetsAfterDelete = 0
  const { user, location, queryClient } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      listHandler([], () => (deletes ? [] : [external()])),
      http.get('/api/v1/contacts/external/100', () => {
        if (deletes) detailGetsAfterDelete++
        return HttpResponse.json(externalDetail())
      }),
      http.delete('/api/v1/contacts/external/100', () => {
        deletes++
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  const row = await screen.findByTestId('contact-row-EXTERNAL-100')
  await user.click(within(row).getAllByRole('button')[0])
  await user.click(await screen.findByTestId('contact-delete'))
  const confirm = await screen.findByRole('alertdialog')
  await user.click(within(confirm).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(deletes).toBe(1))
  const empty = await screen.findByTestId('contact-detail-empty')
  expect(empty).toHaveTextContent('연락처를 선택하세요')
  expect(location()).not.toContain('contact=')
  await waitFor(() => expect(screen.queryByTestId('contact-row-EXTERNAL-100')).not.toBeInTheDocument())
  expect(detailGetsAfterDelete).toBe(0)
  // 지운 상세는 신선한 캐시로 남지 않는다 — 앞으로 가기·옛 링크로 다시 열면 지운 연락처 대신 다시 조회해 404 안내를 보인다.
  expect(queryClient.getQueryState(contactKeys.external(100))?.isInvalidated).toBe(true)
})

// WP-2875: 삭제 확인 뒤 상세가 닫혀도 초점이 BODY 로 떨어지지 않고 인접 행 → 검색 칸으로 간다.
// 확인 창이 닫히는 순간엔 지운 단추(트리거)가 살아 있어 Radix 가 거기로 초점을 돌리고, 삭제 성공 뒤 상세와 함께 사라지며 초점을 잃는다.
async function deleteExternalAndConfirm(ids: number[], openId: number) {
  const deleted = new Set<number>()
  const view = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      listHandler([], () => ids.filter((i) => !deleted.has(i)).map((i) => external({ id: i, name: `연락처${i}` }))),
      http.get('/api/v1/contacts/external/:id', ({ params }) =>
        HttpResponse.json(externalDetail({ id: Number(params.id), name: `연락처${params.id}` })),
      ),
      http.delete('/api/v1/contacts/external/:id', ({ params }) => {
        deleted.add(Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  const row = await screen.findByTestId(`contact-row-EXTERNAL-${openId}`)
  await view.user.click(within(row).getAllByRole('button')[0])
  await view.user.click(await screen.findByTestId('contact-delete'))
  const confirm = await screen.findByRole('alertdialog')
  await view.user.click(within(confirm).getByRole('button', { name: '삭제' }))
  return view
}

test('연락처를 삭제하면 초점이 다음 행으로 간다(WP-2875)', async () => {
  await deleteExternalAndConfirm([100, 101], 100)
  await waitFor(() => expect(within(screen.getByTestId('contact-row-EXTERNAL-101')).getAllByRole('button')[0]).toHaveFocus())
  expect(document.activeElement).not.toBe(document.body)
})

test('마지막 행을 삭제하면 이전 행으로 간다(WP-2875)', async () => {
  await deleteExternalAndConfirm([100, 101], 101)
  await waitFor(() => expect(within(screen.getByTestId('contact-row-EXTERNAL-100')).getAllByRole('button')[0]).toHaveFocus())
})

test('하나뿐인 연락처를 삭제하면 검색 칸으로 간다(WP-2875)', async () => {
  await deleteExternalAndConfirm([100], 100)
  await waitFor(() => expect(screen.getByTestId('contact-search')).toHaveFocus())
})

// #790: 이름+이메일 중복은 409 소프트 경고 — 확인 창을 띄우고(생성 창 유지), 강행하면 force=true 로 다시 보내 저장한다.
test('외부 연락처 생성 — 중복 409 면 확인 창 뒤 force=true 로 강행 저장한다', async () => {
  const posts: Recorded[] = []
  const { user } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      listHandler([], () => (posts.length >= 2 ? [external(), external({ id: 201, name: '김민수' })] : [external()])),
      http.post('/api/v1/contacts/external', async ({ request }) => {
        await record(posts, request)
        if (new URL(request.url).searchParams.get('force') !== 'true') {
          return HttpResponse.json(
            { status: 409, error: 'Conflict', message: '이미 존재하는 연락처입니다: 김민수', errors: null, path: '/api/v1/contacts/external' },
            { status: 409 },
          )
        }
        return HttpResponse.json(externalDetail({ id: 201, name: '김민수' }), { status: 201 })
      }),
    ],
  })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  await openCreate(user)
  fill('c-name', '김민수')
  fill('c-email', 'kim@test.com')
  await user.click(screen.getByTestId('c-save'))
  expect(await screen.findByTestId('contact-duplicate-dialog')).toBeInTheDocument()
  expect(screen.getByTestId('external-contact-dialog')).toBeInTheDocument()

  await user.click(screen.getByTestId('contact-duplicate-confirm'))
  await waitFor(() => expect(posts).toHaveLength(2))
  expect(posts.map((p) => p.url.searchParams.get('force') === 'true')).toEqual([false, true])
  expect(posts[1].body).toMatchObject({ name: '김민수' })
  await waitFor(() => expect(screen.queryByTestId('external-contact-dialog')).not.toBeInTheDocument())
  expect(screen.queryByTestId('contact-duplicate-dialog')).not.toBeInTheDocument()
  expect(await screen.findByTestId('contact-row-EXTERNAL-201')).toBeInTheDocument()
})

// WP-1936: 편집에서 뜨는 중복 확인 창 본문이 단추(「그래도 수정」)와 같은 동작을 말해야 한다 — 생성 문구 고정 문자열이 편집까지 그대로 나와 모순됐었다.
test('외부 연락처 편집 — 중복 409 확인 창 본문이 「그래도 수정하시겠습니까?」 다', async () => {
  const patches: Recorded[] = []
  const { user } = renderContacts('/contacts?contact=external:100', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail())),
      // 편집 저장은 PATCH 다(기존 편집 테스트와 같은 규약) — force 없이 409 를 돌려 확인 창을 띄우고, 강행이면 force=true 로 다시 보낸다.
      http.patch('/api/v1/contacts/external/100', async ({ request }) => {
        await record(patches, request)
        if (new URL(request.url).searchParams.get('force') !== 'true') {
          return HttpResponse.json(
            { status: 409, error: 'Conflict', message: '이미 존재하는 연락처입니다', errors: null, path: '/api/v1/contacts/external/100' },
            { status: 409 },
          )
        }
        return HttpResponse.json(externalDetail({ name: '김민수' }), { status: 200 })
      }),
    ],
  })
  await screen.findByTestId('contact-detail-external')
  await user.click(screen.getByTestId('contact-edit'))
  await screen.findByTestId('external-contact-dialog')
  fill('c-name', '김민수')
  fill('c-email', 'kim@test.com')
  await user.click(screen.getByTestId('c-save'))

  const warning = await screen.findByTestId('contact-duplicate-dialog')
  expect(warning).toHaveTextContent('그래도 수정하시겠습니까?')
  expect(warning).not.toHaveTextContent('그래도 추가하시겠습니까?')
  // 단추는 원래부터 분기돼 있었다 — 본문과 같은 동작을 말하는지 함께 고정한다.
  expect(screen.getByTestId('contact-duplicate-confirm')).toHaveTextContent('그래도 수정')
  await waitFor(() => expect(patches).toHaveLength(1))

  // 강행을 누르면 force=true 로 다시 요청한다(생성 409 테스트와 같은 흐름).
  await user.click(screen.getByTestId('contact-duplicate-confirm'))
  await waitFor(() => expect(patches).toHaveLength(2))
  expect(patches.map((p) => p.url.searchParams.get('force') === 'true')).toEqual([false, true])
})

// 편집 권한이 없는(editable=false) 외부 연락처는 수정·삭제 버튼이 없다.
test('editable=false 면 수정/삭제 미노출', async () => {
  renderContacts('/contacts?contact=external:100', {
    handlers: [
      emptyTree(),
      listHandler([], () => [external()]),
      http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail({ editable: false }))),
    ],
  })
  expect(await screen.findByTestId('contact-detail-external')).toHaveTextContent('박외부')
  expect(screen.queryByTestId('contact-edit')).not.toBeInTheDocument()
  expect(screen.queryByTestId('contact-delete')).not.toBeInTheDocument()
})

test('사이드바와 필터 nav 에 이름이 있다 — 랜드마크 이름(WP-1774)', async () => {
  const lists: Recorded[] = []
  renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler(lists)] })
  const aside = await screen.findByRole('complementary', { name: '연락처 사이드바' })
  expect(within(aside).getByRole('navigation', { name: '연락처 필터' })).toBeInTheDocument()
})

// WP-1820: 첫 조회 실패 뒤 다시 시도하면 TanStack Query 가 status 를 pending 으로 되돌린다 — 그 동안에도 오류 안내·초점이 남아야 한다.
test('WP-1820 다시 시도 성공 — 응답 전에도 안내·초점 유지, 응답 뒤 목록', async () => {
  let calls = 0
  const { promise, release } = gate()
  const { user } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      http.get('/api/v1/contacts', async () => {
        calls += 1
        if (calls === 1) return HttpResponse.json({ message: 'x' }, { status: 500 })
        await promise
        return HttpResponse.json(makePage([external()]))
      }),
    ],
  })
  await clickRetryAndExpectErrorKept(user, 'contact-list-error', () => calls)
  await act(async () => { release() })
  expect(await screen.findByTestId('contact-row-EXTERNAL-100')).toBeInTheDocument()
  expect(screen.queryByTestId('contact-list-error')).toBeNull()
})

test('WP-1820 다시 시도도 실패 — 안내가 남고 단추가 다시 눌린다', async () => {
  let calls = 0
  const { promise, release } = gate()
  const { user } = renderContacts('/contacts', {
    handlers: [
      emptyTree(),
      http.get('/api/v1/contacts', async () => {
        calls += 1
        if (calls >= 2) await promise
        return HttpResponse.json({ message: 'x' }, { status: 500 })
      }),
    ],
  })
  const retry = await clickRetryAndExpectErrorKept(user, 'contact-list-error', () => calls)
  await act(async () => { release() })
  await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy', 'true'))
  expect(screen.getByTestId('contact-list-error')).toBeInTheDocument()
})

// ── 검색 결과 없음 빈 상태(WP-1869) ───────────────────────────────

describe('검색 결과 없음 빈 상태 (WP-1869)', () => {
  /** 0건 목록으로 화면을 띄운다. */
  const renderEmpty = (url: string, extra: ReturnType<typeof http.get>[] = []) =>
    renderContacts(url, { handlers: [emptyTree(), facetsHandler(), listHandler([], () => []), ...extra] })

  test('검색어로 0건이면 검색어를 언급하고 검색어 지우기로 q 와 입력칸을 비운다', async () => {
    const { user, location } = renderEmpty('/contacts?q=zzz')
    const empty = await screen.findByTestId('contact-empty')
    expect(within(empty).getByText('검색 결과가 없습니다')).toBeInTheDocument()
    const desc = within(empty).getByText('「zzz」에 맞는 연락처가 없습니다')
    // 줄바꿈 계약(리뷰 후속) — 어절 단위·넘칠 때만 끊기. wrap-anywhere 는 공용 빈 상태의 최소 폭을 0 으로 만들어
    // 다른 화면의 한국어를 글자 단위로 끊으므로 쓰지 않는다. 실제 넘침은 jsdom 이 못 재 라이브 검증으로 본다.
    expect(desc).toHaveClass('break-keep', 'break-words')
    expect(desc).not.toHaveClass('wrap-anywhere')
    expect(screen.queryByTestId('contact-empty-reset-filters')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('contact-empty-clear-search'))
    expect(screen.getByTestId('contact-search')).toHaveValue('')
    await waitFor(() => expect(location()).not.toContain('q='))
  })

  test('소속 필터로 0건이면 필터 지우기가 organization·title 을 지운다', async () => {
    const { user, location } = renderEmpty('/contacts?type=EXTERNAL&organization=Corp&title=대표')
    const empty = await screen.findByTestId('contact-empty')
    expect(within(empty).getByText('선택한 소속·직책 조건에 맞는 연락처가 없습니다')).toBeInTheDocument()
    expect(screen.queryByTestId('contact-empty-clear-search')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('contact-empty-reset-filters'))
    await waitFor(() => expect(location()).not.toContain('organization='))
    expect(location()).not.toContain('title=')
    expect(location()).toContain('type=EXTERNAL')
  })

  test('검색어와 필터가 함께면 버튼 둘과 검색어 문장을 보인다', async () => {
    renderEmpty('/contacts?type=EXTERNAL&q=zzz&organization=Corp')
    const empty = await screen.findByTestId('contact-empty')
    expect(screen.getByTestId('contact-empty-clear-search')).toBeInTheDocument()
    expect(screen.getByTestId('contact-empty-reset-filters')).toBeInTheDocument()
    expect(within(empty).getByText('「zzz」에 맞는 연락처가 없습니다')).toBeInTheDocument()
  })

  test('상세가 열린 채 복구하면 상세도 닫는다', async () => {
    const { user, location } = renderEmpty('/contacts?q=zzz&contact=external:100', [
      http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail())),
    ])
    await user.click(await screen.findByTestId('contact-empty-clear-search'))
    await waitFor(() => expect(location()).not.toContain('contact='))
  })

  // WP-2467 — 검색 조건 없는 0건도 DS 06 §B 4요소(아이콘·제목·설명·액션)를 갖춘다.
  test('검색 없이 0건이면 이유 설명과 「새 외부 연락처」 버튼을 보인다', async () => {
    const { user } = renderEmpty('/contacts')
    const empty = await screen.findByTestId('contact-empty')
    expect(within(empty).getByText('연락처가 없습니다')).toBeInTheDocument()
    expect(within(empty).getByText('구성원이 추가되면 여기에 표시됩니다')).toBeInTheDocument()
    expect(screen.queryByTestId('contact-empty-clear-search')).not.toBeInTheDocument()
    expect(screen.queryByTestId('contact-empty-reset-filters')).not.toBeInTheDocument()
    // 버튼은 머리글 「새 외부 연락처」와 같은 동작 — 생성 대화상자가 열린다.
    await user.click(within(empty).getByTestId('contact-empty-create'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  // 최종 리뷰 — 외부·멤버 보기의 비검색 0건 분기(외부는 만들기, 멤버는 전체 보기 버튼).
  test('외부 보기에서 0건이면 외부 연락처 설명과 「새 외부 연락처」 버튼을 보인다', async () => {
    renderEmpty('/contacts?type=EXTERNAL')
    const empty = await screen.findByTestId('contact-empty')
    expect(within(empty).getByText('외부 연락처를 추가하면 여기에 표시됩니다')).toBeInTheDocument()
    expect(within(empty).getByTestId('contact-empty-create')).toBeInTheDocument()
  })

  test('멤버 보기에서 0건이면 「전체 연락처 보기」 버튼을 보인다', async () => {
    const { user, location } = renderEmpty('/contacts?type=MEMBER')
    const empty = await screen.findByTestId('contact-empty')
    expect(within(empty).queryByTestId('contact-empty-create')).not.toBeInTheDocument()
    await user.click(within(empty).getByTestId('contact-empty-show-all'))
    await waitFor(() => expect(location()).not.toContain('type=MEMBER'))
  })

  test('즐겨찾기 보기에서 0건이면 채우는 법 설명과 「전체 연락처 보기」 버튼을 보인다', async () => {
    const { user, location } = renderEmpty('/contacts?type=FAVORITE')
    const empty = await screen.findByTestId('contact-empty')
    expect(within(empty).getByText('즐겨찾기한 연락처가 없습니다')).toBeInTheDocument()
    expect(within(empty).getByText('연락처의 별 아이콘을 누르면 즐겨찾기에 모아집니다')).toBeInTheDocument()
    await user.click(within(empty).getByTestId('contact-empty-show-all'))
    await waitFor(() => expect(location()).not.toContain('type=FAVORITE'))
  })

  test('검색어 앞뒤 공백은 문구에서 뺀다', async () => {
    renderEmpty('/contacts?q=zzz%20')
    const empty = await screen.findByTestId('contact-empty')
    expect(within(empty).getByText('「zzz」에 맞는 연락처가 없습니다')).toBeInTheDocument()
  })
})

// ── 검색 결과 스크린리더 안내(WP-1943) ─────────────────────────────

describe('검색 결과 스크린리더 안내 (WP-1943)', () => {
  /** 안내 영역(sr-only role=status) — 늘 마운트돼 있어 첫 렌더부터 잡힌다. */
  const region = () => screen.getByTestId('contact-result-status')

  test('첫 진입은 안내하지 않는다', async () => {
    renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler([])] })
    await screen.findByTestId('contact-row-MEMBER-1')
    await nextFrames()
    expect(region().textContent).toBe('')
  })

  test('검색 결과가 0건이면 빈 결과를 알린다', async () => {
    renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler([])] })
    await screen.findByTestId('contact-row-MEMBER-1')
    fireEvent.change(screen.getByTestId('contact-search'), { target: { value: 'zzzz' } })
    await waitFor(() => expect(region().textContent).toBe('검색 결과가 없습니다'))
  })

  test('검색 결과 건수를 알린다', async () => {
    renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler([])] })
    await screen.findByTestId('contact-row-MEMBER-1')
    fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '박외부' } })
    await waitFor(() => expect(region().textContent).toBe('연락처 1명'))
  })

  test('보기를 바꾸면 그 결과를 알린다', async () => {
    const { user } = renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler([])] })
    await screen.findByTestId('contact-row-MEMBER-1')
    await user.click(screen.getByTestId('contact-filter-EXTERNAL'))
    await waitFor(() => expect(region().textContent).toBe('연락처 1명'))
  })

  test('다음 페이지가 있으면 이상을 붙인다', async () => {
    const more = http.get('/api/v1/contacts', ({ request }) => {
      const searching = new URL(request.url).searchParams.get('search')
      const items = searching ? [member(), external()] : [member()]
      return HttpResponse.json({ ...makePage(items), hasMore: !!searching, nextCursor: searching ? 'c2' : null })
    })
    renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), more] })
    await screen.findByTestId('contact-row-MEMBER-1')
    fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '김' } })
    await waitFor(() => expect(region().textContent).toBe('연락처 2명 이상'))
  })

  // 즐겨찾기가 하나도 없는 목록에서 즐겨찾기 보기로 바꾸면 일반 빈 결과가 아닌 즐겨찾기 전용 문구를 알려야 한다.
  test('즐겨찾기 보기에서 결과가 없으면 즐겨찾기 빈 안내를 알린다', async () => {
    const { user } = renderContacts('/contacts', {
      handlers: [emptyTree(), facetsHandler(), listHandler([], () => [member(), external()])],
    })
    await screen.findByTestId('contact-row-MEMBER-1')
    await user.click(screen.getByTestId('contact-filter-FAVORITE'))
    await waitFor(() => expect(region().textContent).toBe('즐겨찾기한 연락처가 없습니다'))
  })

  test('즐겨찾기로 거른 채 별을 끄면 안내 건수를 조용히 맞춘다(WP-3395)', async () => {
    const items = [member({ isFavorite: true }), external({ isFavorite: true })]
    const unfavorite = http.delete('/api/v1/contacts/favorites', async ({ request }) => {
      const body = (await request.json()) as { targetId: number }
      const target = items.find((c) => c.id === body.targetId)
      if (target) target.isFavorite = false
      return new HttpResponse(null, { status: 204 })
    })
    const { user } = renderContacts('/contacts', {
      handlers: [emptyTree(), facetsHandler(), listHandler([], () => items), unfavorite],
    })
    await screen.findByTestId('contact-row-MEMBER-1')
    await user.click(screen.getByTestId('contact-filter-FAVORITE'))
    await waitFor(() => expect(region().textContent).toBe('연락처 2명'))
    expect(region()).toHaveAttribute('aria-live', 'polite')

    await user.click(screen.getByTestId('contact-fav-EXTERNAL-100'))

    await waitFor(() => expect(region().textContent).toBe('연락처 1명'))
    expect(region()).toHaveAttribute('aria-live', 'off')
  })

  test('목록 조회가 실패하면 안내하지 않는다', async () => {
    const failing = http.get('/api/v1/contacts', ({ request }) =>
      new URL(request.url).searchParams.get('search')
        ? HttpResponse.json({ message: 'boom' }, { status: 500 })
        : HttpResponse.json(makePage([member()])),
    )
    renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), failing] })
    await screen.findByTestId('contact-row-MEMBER-1')
    fireEvent.change(screen.getByTestId('contact-search'), { target: { value: '김' } })
    await screen.findByTestId('contact-list-error', {}, { timeout: 10_000 })
    await nextFrames()
    expect(region().textContent).toBe('')
  })
})

// WP-2746 — 행의 이름·보조 줄은 말줄임(truncate)이라 긴 글은 뒷부분이 잘린다. 호버 title 로 전체를 읽게 한다(WP-2736 과 같은 방식).
test('목록 행 — 긴 이름과 보조 줄에 전체 글 title 이 붙는다 (WP-2746)', async () => {
  const longName = '매우긴이름을가진연락처최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본'
  const longMail = 'very.long.address.segmentsegmentsegmentsegmentsegmentsegmentsegmentsegmentsegmentsegment@example-corporation-with-long-domain.com'
  const items = [
    external({ id: 300, name: longName, email: longMail }),
    // 이메일·조직·직함이 모두 없는 연락처 — 보조 줄이 비어 title 도 없어야 한다(빈 툴팁 방지).
    external({ id: 301, name: '이름뿐', email: null, organization: null, title: null }),
  ]
  renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), listHandler([], () => items)] })
  const longRow = await screen.findByTestId('contact-row-EXTERNAL-300')
  expect(within(longRow).getByText(longName)).toHaveAttribute('title', longName)
  expect(within(longRow).getByText(longMail)).toHaveAttribute('title', longMail)
  const emptyRow = screen.getByTestId('contact-row-EXTERNAL-301')
  const nameSpan = within(emptyRow).getByText('이름뿐')
  expect(nameSpan).toHaveAttribute('title', '이름뿐')
  // 소속·직책·이메일이 없으면 이름 옆 글도 둘째 줄도 그리지 않는다(WP-3320).
  expect(nameSpan.nextElementSibling).toBeNull()
  expect(emptyRow).toHaveTextContent(/^외부이름뿐$/)
})

// ── 좁은 폭 상세 헤더 제목(WP-3070) ─────────────────────────────
// 좁은 폭에서 상단 바 제목(h1)과 본문 상세 카드 제목(h2)이 같은 이름으로 두 번 보이던 결함 —
// 본문 이름 제목(h2)이 화면에 있는 동안에만 상단 바 제목을 감춘다(titleVisible={!hideBarTitle}).
// 제목이 그려지지 않는 분기(불러오는 중·오류·없음)에서는 상단 바 제목이 이름을 맡고(리뷰 1),
// 스크롤로 본문 제목이 위로 벗어나면 다시 보인다(리뷰 2) — 아래에 있어 아직 닿지 않은 경우는 화면에 있는 것으로 본다(리뷰 후속 1).

/**
 * 모바일 폭에서의 연락처 화면 — 모바일 상세 헤더의 ✦ 단추(DetailAiButton)가 AI 공급자를 읽으므로
 * renderContacts(공급자 없음) 대신 앱 상태 공급자와 함께 띄운다(contactsDeleteFocusMobile 와 같은 모양).
 */
function renderContactsMobile(path: string, handlers: RequestHandler[]) {
  return renderMobileModule(<ContactModuleLayout />, [['/contacts', <ContactsPage />]], { path, handlers })
}

// WP-3070 — 좁은 폭 상세: 상단 바 제목을 감춰 같은 이름이 두 번 보이지 않는다(본문 h2 만 남음).
test('모바일 상세에서 상단 바 제목은 숨고 본문 제목만 남는다 (WP-3070)', async () => {
  // 모바일 폭으로 만든 뒤 상세가 열린 라우트로 렌더 — 폭 변경은 렌더 전(구독 화면 없음)이라 act 는 복원(afterEach)과 형태를 맞춘 것.
  act(() => { viewport.setWidth(390) })
  const { user, location } = renderContactsMobile('/contacts?contact=member:1', [
    emptyTree(),
    listHandler([]),
    memberDetailHandler(),
  ])
  await screen.findByTestId('contact-detail-member')
  const title = screen.getByTestId('mobile-back-title')
  // 상단 제목은 같은 이름이지만 화면·보조기술에서 숨는다 — aria-hidden + opacity-0
  expect(title).toHaveAttribute('aria-hidden', 'true')
  expect(title.className).toContain('opacity-0')
  expect(title).toHaveTextContent(memberDetail().name)
  // 본문 제목은 그대로 — 멤버 상세의 이름 h2 가 유일한 보이는 제목이다
  expect(screen.getByRole('heading', { level: 2, name: memberDetail().name })).toBeInTheDocument()
  // 상세가 열린 동안엔 목록 헤더를 그리지 않는다(상단 제목 자리가 상세 바로 바뀐다).
  expect(screen.queryByTestId('page-header')).not.toBeInTheDocument()

  // 상세를 닫으면(선택 해제) 상세 헤더는 사라지고 목록 헤더 「연락처」 가 다시 보인다 —
  // 상단 바 제목 표시(titleVisible={!hideBarTitle}) 는 상세가 열릴 때만 그 헤더에 넘기는 값이라 닫힌 뒤 제목이 없어지지 않는다(WP-3070 리뷰 초점).
  await user.click(screen.getByTestId('mobile-back'))
  await waitFor(() => expect(location()).not.toContain('contact='))
  expect(screen.queryByTestId('contact-back')).not.toBeInTheDocument()
  expect(screen.getByTestId('page-header')).toHaveTextContent('연락처')
})

// 외부 연락처도 같은 패널 컴포넌트라 본문 제목이 남는다 — 멤버 경로만의 동작이 아님을 겨눈다(WP-3070 리뷰 초점).
test('모바일 외부 연락처 상세에서도 상단 제목이 숨고 본문 제목이 남는다 (WP-3070)', async () => {
  act(() => { viewport.setWidth(390) })
  renderContactsMobile('/contacts?contact=external:100', [
    emptyTree(),
    listHandler([]),
    http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail())),
  ])
  await screen.findByTestId('contact-detail-external')
  const title = screen.getByTestId('mobile-back-title')
  expect(title).toHaveAttribute('aria-hidden', 'true')
  expect(title.className).toContain('opacity-0')
  expect(title).toHaveTextContent(externalDetail().name)
  expect(screen.getByRole('heading', { level: 2, name: externalDetail().name })).toBeInTheDocument()
})

// 데스크톱 폭에서는 상세 헤더(MobileDetailBar)를 그리지 않는다 — 변경이 Page.Header 제목에 닿지 않음을 고정(WP-3070 리뷰 초점).
test('데스크톱 상세에서도 Page.Header 「연락처」 제목이 그대로다 (WP-3070)', async () => {
  renderContacts('/contacts?contact=member:1', {
    handlers: [emptyTree(), listHandler([]), memberDetailHandler()],
  })
  await screen.findByTestId('contact-detail-member')
  expect(screen.getByTestId('page-header')).toHaveTextContent('연락처')
  expect(screen.queryByTestId('contact-back')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mobile-back-title')).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 2, name: memberDetail().name })).toBeInTheDocument()
})

// ── 좁은 폭 상단 바 제목 — 불러오는 중·오류·스크롤(WP-3070 리뷰 1·2) ─────────────────

// WP-3070 리뷰 1 — 본문 이름 제목이 그려지기 전에는 상단 바 제목이 「어느 연락처인지」를 맡는다.
// titleVisible 을 늘 false 로 두던 이전에는 로딩 중 화면 어디에도 이름이 없었다.
test('상세가 불러오는 동안에는 상단 바 제목이 보이고 본문 제목이 붙으면 감춰진다 (WP-3070 리뷰 1)', async () => {
  act(() => { viewport.setWidth(390) })
  renderContactsMobile('/contacts?contact=member:1', [
    emptyTree(),
    listHandler([]),
    http.get('/api/v1/contacts/members/1', async () => {
      await delay(1200)
      return HttpResponse.json(memberDetail())
    }),
  ])
  // 목록이 채워진 뒤(행 이름으로 상단 바 제목이 채워진 뒤) 상세 응답을 기다리는 순간을 본다 —
  // 본문 이름 제목은 아직 없고, 상단 바 제목만 화면·보조기술에 남아 있어야 한다(aria-hidden 없음·opacity 없음).
  await screen.findByTestId('contact-row-MEMBER-1')
  const title = await screen.findByTestId('mobile-back-title')
  expect(screen.queryByTestId('contact-detail-member')).not.toBeInTheDocument()
  expect(title).not.toHaveAttribute('aria-hidden')
  expect(title.className).not.toContain('opacity-0')
  expect(title).toHaveTextContent(memberDetail().name)
  // 본문 제목이 붙으면 같은 이름이 한 번만 보이도록 상단 제목을 감춘다
  await screen.findByTestId('contact-detail-member')
  await waitFor(() => expect(title).toHaveAttribute('aria-hidden', 'true'))
  expect(title.className).toContain('opacity-0')
})

// WP-3070 리뷰 1 — 조회 실패(500)도 같은 분기: 본문 제목이 없으므로 상단 바 제목이 이름을 알린다.
test('상세 조회가 실패하면 상단 바 제목이 그대로 보인다 (WP-3070 리뷰 1)', async () => {
  act(() => { viewport.setWidth(390) })
  renderContactsMobile('/contacts?contact=member:1', [
    emptyTree(),
    listHandler([]),
    http.get('/api/v1/contacts/members/1', () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
  ])
  await screen.findByTestId('contact-detail-load-error')
  const title = screen.getByTestId('mobile-back-title')
  expect(title).not.toHaveAttribute('aria-hidden')
  expect(title.className).not.toContain('opacity-0')
  expect(title).toHaveTextContent(memberDetail().name)
  // 본문 쪽에는 이름 제목이 없다(오류 안내만 있다)
  expect(screen.queryByRole('heading', { level: 2, name: memberDetail().name })).not.toBeInTheDocument()
})

/** 가짜 IntersectionObserver — 본문 제목의 교차 보고를 테스트가 직접 일으킨다(jsdom 은 기하를 재지 못한다). */
class FakeIO {
  static instances: FakeIO[] = []
  readonly observed = new Set<Element>()
  readonly callback: IntersectionObserverCallback
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
    FakeIO.instances.push(this)
  }
  observe(el: Element) { this.observed.add(el) }
  unobserve(el: Element) { this.observed.delete(el) }
  disconnect() { this.observed.clear() }
  takeRecords() { return [] }
  /**
   * el 이 화면에 있음/나감을 보고한다 — 스크롤 판정을 흉내 낸다(jsdom 은 기하를 재지 못한다).
   * `top` 은 제목 위쪽의 y 좌표(루트 top 은 0 으로 둔다) — 음수면 위로 벗어났고, 양수면 아래에 있어 아직 닿지 않았다.
   * 기본값 -1 은 「위로 벗어난」 쪽이다 — 0 은 경계값이라 화면에 있는 쪽으로 판정돼 `report(el, false)` 의 직관을 깨게 된다.
   */
  report(el: Element, isIntersecting: boolean, top = -1) {
    this.callback(
      [
        {
          target: el,
          isIntersecting,
          boundingClientRect: { top },
          rootBounds: { top: 0 },
        } as unknown as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver,
    )
  }
}

// WP-3070 리뷰 2 — 본문 제목이 화면에 있는 동안만 상단 바 제목을 감추고, 스크롤로 화면 밖에 나가면 다시 보인다(메일 상세 useScrolledPast 와 같은 장치).
// 리뷰 후속 1 — 「보이지 않음」은 위로 스크롤돼 벗어난 경우뿐: 아래에 있어 아직 닿지 않은 제목은 화면에 있는 것으로 본다.
test('본문 제목이 화면에서 벗어나면 상단 바 제목이 다시 보인다 (WP-3070 리뷰 2)', async () => {
  FakeIO.instances = []
  vi.stubGlobal('IntersectionObserver', FakeIO)
  act(() => { viewport.setWidth(390) })
  renderContactsMobile('/contacts?contact=member:1', [emptyTree(), listHandler([]), memberDetailHandler()])
  await screen.findByTestId('contact-detail-member')
  const title = screen.getByTestId('mobile-back-title')
  const bodyTitle = screen.getByRole('heading', { level: 2, name: memberDetail().name })
  const io = FakeIO.instances.find((i) => i.observed.has(bodyTitle))
  expect(io).toBeDefined()
  // 본문 제목이 화면에 있는 동안 — 두 제목이 겹치지 않게 상단 제목은 감춰져 있다
  act(() => { io!.report(bodyTitle, true) })
  expect(title).toHaveAttribute('aria-hidden', 'true')
  expect(title.className).toContain('opacity-0')
  // 위로 스크롤돼 화면 위로 벗어나면 — 상단 바 제목이 다시 이름을 알린다(top < 루트 top)
  act(() => { io!.report(bodyTitle, false, -100) })
  expect(title).not.toHaveAttribute('aria-hidden')
  expect(title.className).not.toContain('opacity-0')
  expect(title).toHaveTextContent(memberDetail().name)
  // 아래에 있어 아직 닿지 않은 제목은 화면에 있는 것으로 본다 — 상단 제목은 감춰져 있어야 한다(리뷰 후속 1)
  act(() => { io!.report(bodyTitle, false, 500) })
  expect(title).toHaveAttribute('aria-hidden', 'true')
  expect(title.className).toContain('opacity-0')
  // 다시 화면에 들어오면 또 한 번만 보이도록 감춘다
  act(() => { io!.report(bodyTitle, true) })
  expect(title).toHaveAttribute('aria-hidden', 'true')
})

// WP-3070 리뷰 후속 2 — 폭이 바뀌면 스크롤 조상이 갈릴 수 있다. findScrollRoot 를 h2 가 바뀔 때만 읽으면
// 낡은 조상으로 판정하므로, isMobile 을 effect 의존성에 넣어 관찰을 새로 건다.
test('폭이 바뀌면 본문 제목 관찰을 다시 건다 (WP-3070 리뷰 후속 2)', async () => {
  FakeIO.instances = []
  vi.stubGlobal('IntersectionObserver', FakeIO)
  act(() => { viewport.setWidth(390) })
  renderContactsMobile('/contacts?contact=member:1', [emptyTree(), listHandler([]), memberDetailHandler()])
  await screen.findByTestId('contact-detail-member')
  const bodyTitle = screen.getByRole('heading', { level: 2, name: memberDetail().name })
  const liveBefore = FakeIO.instances.filter((i) => i.observed.has(bodyTitle))
  expect(liveBefore).toHaveLength(1)
  // 좁은 폭 → 넓은 폭: useIsMobile 이 바뀌어 관찰 effect 가 다시 돌고, 앞 관찰은 끊긴다 —
  // 같은 h2 노드를 새 인스턴스가 다시 관찰해야 isMobile dep 만으로 성립한다(h2 재마운트로는 통과할 수 없다).
  act(() => { viewport.setWidth(DESKTOP_WIDTH) })
  const liveAfter = FakeIO.instances.filter((i) => i.observed.has(bodyTitle))
  expect(liveAfter).toHaveLength(1)
  expect(liveAfter[0]).not.toBe(liveBefore[0])
  expect(liveBefore[0].observed.size).toBe(0)
})

// ── 좁은 폭 상세 스크롤 영역(WP-3088) ─────────────────────────────
// 좁은 폭(모바일)에서 상세 카드가 길 때 상단 뒤로가기 바(MobileDetailBar)는 고정하고
// 상세 본문(ContactDetailPanel)만 세로 스크롤되도록 독립 스크롤 컨테이너를 둔다.
test('좁은 폭 상세에서는 MobileDetailBar 밖에 두고 본문만 스크롤 영역에 담는다 (WP-3088)', async () => {
  act(() => { viewport.setWidth(390) })
  renderContactsMobile('/contacts?contact=external:100', [
    emptyTree(),
    listHandler([]),
    http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail())),
  ])
  const externalCard = await screen.findByTestId('contact-detail-external')
  const detail = screen.getByTestId('contact-detail')
  const backBar = screen.getByTestId('contact-back')
  const scroll = screen.getByTestId('contact-detail-scroll')

  // 상세 칸 자체가 flex-col + min-h-0 이어야 자식 스크롤 영역이 높이를 넘기지 않고 줄어든다.
  expect(detail).toHaveClass('min-h-0', 'flex-col')
  // 상단 바(contact-back)는 스크롤 영역 밖에 고정되고, 상세 카드만 스크롤 영역 안에 들어간다.
  expect(scroll).not.toContainElement(backBar)
  expect(scroll).toHaveClass('overflow-y-auto', 'flex-1', 'min-h-0')
  expect(scroll).toContainElement(externalCard)
})

// WP-3179 — 화면 읽기가 연락처 행을 「목록 N개 항목」으로 센다(SC 1.3.1). 더 불러오기 줄은 항목이 아니라 목록 밖에 둔다.
test('통합 목록은 「연락처 목록」 list 이고 연락처 행마다 listitem 이다 (WP-3179)', async () => {
  // 다음 쪽이 있는 첫 쪽 — 더 불러오기 줄이 실제로 그려져야 「목록 밖」 판정이 의미가 있다.
  const firstPage = http.get('/api/v1/contacts', () =>
    HttpResponse.json({ ...makePage([member(), external()]), nextCursor: 'c2', hasMore: true }),
  )
  renderContacts('/contacts', { handlers: [emptyTree(), facetsHandler(), firstPage] })
  await screen.findByTestId('contact-row-MEMBER-1')
  const list = screen.getByRole('list', { name: '연락처 목록' })
  const items = within(list).getAllByRole('listitem')
  expect(items.map((li) => li.getAttribute('data-testid'))).toEqual(['contact-row-MEMBER-1', 'contact-row-EXTERNAL-100'])
  expect(list).not.toContainElement(screen.getByTestId('contact-load-more'))
})
