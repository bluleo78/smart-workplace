// 연락처 한 칸 배치(WP-3661) — 본문 폭이 600px 미만이면 목록·상세 중 한 칸만 보인다.
// jsdom 은 레이아웃이 없어 폭을 가짜 ResizeObserver 로 알리고, 칸 숨김은 클래스로 판정한다(실제 기하는 E2E @layout).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { goBack } from '@/test/history'
import { stubPanesResize } from '@/test/kits/contacts/panesResize'
import { emptyTree, renderContacts } from '@/test/kits/contacts/testkit-b8'
import { contactHandlers } from '@/test/kits/mobile/contacts'
import { gate } from '@/test/loadErrorRetry'

import { external, externalDetail, page as makePage } from '../../../e2e/factories/contacts.factory'
import { sharedDetail } from '../../../e2e/factories/userGroups.factory'

/** 두 칸을 감싼 요소의 폭을 알린다. */
let resizePanes: (width: number) => void

beforeEach(() => {
  resizePanes = stubPanesResize()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const render = (path: string) => renderContacts(path, { handlers: [...contactHandlers(), emptyTree()] })

const list = () => screen.getByTestId('contact-list')
const detail = () => screen.getByTestId('contact-detail')
const backButton = () => screen.queryByTestId('contact-back-to-list')

test('폭 599 · 선택 없음: 상세 칸이 숨고 목록 칸은 남는다', async () => {
  render('/contacts')
  await screen.findByTestId('contact-row-MEMBER-1')
  resizePanes(599)
  expect(detail()).toHaveClass('hidden')
  expect(detail()).not.toHaveClass('lg:flex')
  expect(list()).not.toHaveClass('hidden')
  expect(backButton()).not.toBeInTheDocument()
})

test('폭 599 · 선택 있음: 상세와 「목록으로」만 보이고, 누르면 목록으로 돌아온다', async () => {
  const { user, location } = render('/contacts?contact=member:1')
  await screen.findByTestId('contact-detail-member')
  resizePanes(599)
  expect(list()).toHaveClass('hidden')
  expect(list()).not.toHaveClass('lg:flex')
  expect(detail()).not.toHaveClass('hidden')
  const back = screen.getByRole('button', { name: '목록으로' })
  expect(back).toHaveAttribute('data-testid', 'contact-back-to-list')

  await user.click(back)
  await waitFor(() => expect(location()).toBe('/contacts'))
  expect(list()).not.toHaveClass('hidden')
  expect(detail()).toHaveClass('hidden')
  expect(backButton()).not.toBeInTheDocument()
})

test('폭 600: 두 칸 그대로이고 단추가 없다', async () => {
  render('/contacts?contact=member:1')
  await screen.findByTestId('contact-detail-member')
  resizePanes(600)
  expect(list()).toHaveClass('hidden', 'lg:flex')
  expect(detail()).not.toHaveClass('hidden')
  expect(backButton()).not.toBeInTheDocument()
})

test('선택한 채 폭 800 → 500 → 800: 선택이 유지되고 단추가 생겼다 사라진다', async () => {
  const { location } = render('/contacts?contact=member:1')
  await screen.findByTestId('contact-detail-member')
  resizePanes(800)
  expect(backButton()).not.toBeInTheDocument()
  resizePanes(500)
  expect(backButton()).toBeInTheDocument()
  expect(location()).toBe('/contacts?contact=member:1')
  resizePanes(800)
  expect(backButton()).not.toBeInTheDocument()
  expect(list()).toHaveClass('lg:flex')
  expect(location()).toBe('/contacts?contact=member:1')
})

// ── 한 칸 전환 때 초점 잇기 ── jsdom 은 hidden 클래스로 초점을 잃지 않는다(실제 증명은 E2E @input). 초점이 간 자리를 단언한다.

/** 연락처 행의 이름 단추. */
const rowButton = (testId: string) => within(screen.getByTestId(testId)).getAllByRole('button')[0]

/** 폭을 알리고 행에 초점을 둔 채 Enter 로 고른다. */
async function openByKeyboard(width: number) {
  const view = render('/contacts')
  await screen.findByTestId('contact-row-EXTERNAL-100')
  resizePanes(width)
  rowButton('contact-row-EXTERNAL-100').focus()
  await view.user.keyboard('{Enter}')
  await screen.findByTestId('contact-detail-external')
  return view
}

test('폭 599: 행에서 Enter 로 고르면 「목록으로」에 초점이 간다', async () => {
  await openByKeyboard(599)
  expect(backButton()).toHaveFocus()
})

test('폭 599: 「목록으로」를 Enter 로 누르면 방금 본 연락처의 행에 초점이 간다', async () => {
  const { user } = await openByKeyboard(599)
  backButton()!.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(rowButton('contact-row-EXTERNAL-100')).toHaveFocus())
})

test('폭 599: 단추에 초점을 주지 않는 클릭(Safari)으로 돌아와도 방금 본 행에 초점이 간다', async () => {
  await openByKeyboard(599)
  // Safari 는 눌러도 단추에 초점을 주지 않고 있던 초점만 뗀다 — user.click 은 초점을 줘 버려 fireEvent 로 흉내 낸다.
  await act(async () => backButton()!.blur())
  fireEvent.click(backButton()!)
  await waitFor(() => expect(rowButton('contact-row-EXTERNAL-100')).toHaveFocus())
})

test('폭 599: 상세에 초점을 둔 채 브라우저 뒤로 가도 방금 본 행에 초점이 간다', async () => {
  const { location } = await openByKeyboard(599)
  backButton()!.focus()
  await goBack()
  await waitFor(() => expect(location()).toBe('/contacts'))
  await waitFor(() => expect(rowButton('contact-row-EXTERNAL-100')).toHaveFocus())
})

test('폭 599: 상세를 연 채 초점을 두 칸 밖으로 옮겼으면 닫혀도 빼앗지 않는다', async () => {
  const { location } = await openByKeyboard(599)
  const create = screen.getByTestId('contact-create')
  create.focus()
  await goBack()
  await waitFor(() => expect(location()).toBe('/contacts'))
  expect(create).toHaveFocus()
})

test('폭 599: 돌아갈 행이 목록에 없으면 첫 행에 초점이 간다', async () => {
  const { user } = render('/contacts?contact=member:999')
  await screen.findByTestId('contact-row-MEMBER-1')
  resizePanes(599)
  backButton()!.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(rowButton('contact-row-MEMBER-1')).toHaveFocus())
})

test('?contact= 로 바로 들어오면 초점을 옮기지 않는다', async () => {
  render('/contacts?contact=member:1')
  await screen.findByTestId('contact-detail-member')
  await screen.findByTestId('contact-row-MEMBER-1')
  resizePanes(599)
  expect(document.body).toHaveFocus()
})

test('폭 800: 행을 눌러도 초점은 그 행에 남는다', async () => {
  await openByKeyboard(800)
  expect(rowButton('contact-row-EXTERNAL-100')).toHaveFocus()
})

test('폭 800 에서 행에 초점을 둔 채 좁아지면 「목록으로」에 초점이 간다', async () => {
  await openByKeyboard(800)
  resizePanes(599)
  expect(backButton()).toHaveFocus()
})

test('폭 599 · 그룹 보기: 「목록으로」로 돌아오면 방금 본 구성원 행에 초점이 간다', async () => {
  const groupHandlers = [
    http.get('/api/v1/user-groups/:id', () =>
      HttpResponse.json({
        id: 7,
        name: '개발팀',
        visibility: 'SHARED',
        members: [
          { targetType: 'MEMBER', targetId: 2, name: '앞사람', email: null, title: null, organization: null, leader: false },
          { targetType: 'MEMBER', targetId: 1, name: '홍길동', email: null, title: null, organization: null, leader: false },
        ],
      }),
    ),
  ]
  const { user } = renderContacts('/contacts?group=7', { handlers: [...groupHandlers, ...contactHandlers(), emptyTree()] })
  const row = await screen.findByTestId('group-member-MEMBER-1')
  resizePanes(599)
  row.focus()
  await user.keyboard('{Enter}')
  await screen.findByTestId('contact-detail-member')
  expect(backButton()).toHaveFocus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('group-member-MEMBER-1')).toHaveFocus())
})

test('폭 599: 삭제로 닫히면 방금 본 행이 아니라 이웃 행에 초점이 간다', async () => {
  const deleted = new Set<number>()
  // 삭제 뒤 목록 재조회를 붙잡는다 — 지운 행이 아직 남은 때를 봐야 「방금 본 행」 복귀를 건너뛰는지 드러난다
  // (재조회가 바로 오면 useListFocusRescue 가 이웃 행으로 옮겨 건너뛰지 않아도 통과한다).
  const refetchGate = gate()
  // 삭제 응답도 붙잡는다 — 실제처럼 확인 창이 초점을 상세의 「삭제」로 돌린 뒤에 상세가 닫히게 순서를 고정한다.
  const deleteGate = gate()
  const handlers = [
    emptyTree(),
    http.get('/api/v1/contacts', async () => {
      if (deleted.size > 0) await refetchGate.promise
      return HttpResponse.json(makePage([100, 101, 102].filter((i) => !deleted.has(i)).map((i) => external({ id: i, name: `연락처${i}` }))))
    }),
    http.get('/api/v1/contacts/external/:id', ({ params }) =>
      HttpResponse.json(externalDetail({ id: Number(params.id), name: `연락처${params.id}` })),
    ),
    http.delete('/api/v1/contacts/external/:id', async ({ params }) => {
      await deleteGate.promise
      deleted.add(Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  const { user } = renderContacts('/contacts', { handlers })
  await screen.findByTestId('contact-row-EXTERNAL-101')
  resizePanes(599)
  await user.click(rowButton('contact-row-EXTERNAL-101'))
  await user.click(await screen.findByTestId('contact-delete'))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(screen.getByTestId('contact-delete')).toHaveFocus())
  deleteGate.release()
  await waitFor(() => expect(rowButton('contact-row-EXTERNAL-102')).toHaveFocus())
  expect(screen.getByTestId('contact-row-EXTERNAL-101')).toBeInTheDocument()
  refetchGate.release()
  await waitFor(() => expect(screen.queryByTestId('contact-row-EXTERNAL-101')).not.toBeInTheDocument())
  expect(rowButton('contact-row-EXTERNAL-102')).toHaveFocus()
})

// ── 최종 검토 고침 ──

test('「목록으로」에 초점을 둔 채 넓어지면 선택한 연락처의 행에 초점이 간다', async () => {
  await openByKeyboard(599)
  expect(backButton()).toHaveFocus()
  resizePanes(800)
  expect(rowButton('contact-row-EXTERNAL-100')).toHaveFocus()
})

test('상세의 다른 컨트롤에 초점을 둔 채 넓어지면 초점이 그대로다', async () => {
  await openByKeyboard(599)
  const fav = screen.getByTestId('contact-detail-fav')
  fav.focus()
  resizePanes(800)
  expect(fav).toHaveFocus()
})

test('폭 599 · 없는 연락처: 「목록으로」가 하나만 있고 누르면 목록으로 돌아온다', async () => {
  const { user, location } = render('/contacts?contact=member:999')
  await screen.findByTestId('contact-detail-not-found')
  resizePanes(599)
  const buttons = screen.getAllByRole('button', { name: '목록으로' })
  expect(buttons).toHaveLength(1)
  await user.click(buttons[0])
  await waitFor(() => expect(location()).toBe('/contacts'))
})

test('폭 599: 즐겨찾기를 풀어 목록이 비면 「목록으로」 뒤 빈 안내의 단추에 초점이 간다', async () => {
  let favorite = true
  const handlers = [
    emptyTree(),
    http.get('/api/v1/contacts', () => HttpResponse.json(makePage(favorite ? [external({ isFavorite: true })] : []))),
    http.get('/api/v1/contacts/external/100', () => HttpResponse.json(externalDetail({ isFavorite: favorite }))),
    http.delete('/api/v1/contacts/favorites', () => {
      favorite = false
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  const { user } = renderContacts('/contacts?type=FAVORITE', { handlers })
  await screen.findByTestId('contact-row-EXTERNAL-100')
  resizePanes(599)
  rowButton('contact-row-EXTERNAL-100').focus()
  await user.keyboard('{Enter}')
  await user.click(await screen.findByTestId('contact-detail-fav'))
  await screen.findByTestId('contact-empty')
  backButton()!.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('contact-empty-show-all')).toHaveFocus())
})

// ── 코드 리뷰 고침 ──

test('폭 599: 다른 화면에서 바로 들어온 상세도 「목록으로」는 출발 화면이 아니라 목록을 보인다', async () => {
  const { user, location } = render('/contacts?q=from')
  await screen.findByTestId('contact-list')
  // 사람 카드·전체 검색의 링크처럼 연 표시 없이 한 항목 쌓는다.
  act(() => {
    window.history.pushState({ idx: 1, key: 'linked' }, '', '/contacts?contact=member:1')
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
  })
  await screen.findByTestId('contact-detail-member')
  resizePanes(599)
  await user.click(backButton()!)
  await waitFor(() => expect(location()).toBe('/contacts'))
  expect(list()).not.toHaveClass('hidden')
})

test('폭 599: 돌아온 목록에 행도 안내 단추도 없으면(불러오는 중) 검색 칸에 초점이 간다', async () => {
  const { user } = renderContacts('/contacts?contact=external:100', {
    handlers: [http.get('/api/v1/contacts', () => new Promise<never>(() => {})), ...contactHandlers(), emptyTree()],
  })
  await screen.findByTestId('contact-detail-external')
  resizePanes(599)
  backButton()!.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('contact-search')).toHaveFocus())
})

test('없는 연락처 안내의 「목록으로」에 초점을 둔 채 좁아지면 위의 「목록으로」로 초점이 간다', async () => {
  render('/contacts?contact=member:999')
  const inner = await screen.findByTestId('contact-detail-back-to-list')
  resizePanes(800)
  inner.focus()
  resizePanes(599)
  expect(inner).not.toBeInTheDocument()
  expect(backButton()).toHaveFocus()
})

test('폭 599: 수정 창을 연 채 뒤로 가면 방금 본 행에 초점이 간다', async () => {
  const { user } = await openByKeyboard(599)
  await user.click(await screen.findByTestId('contact-edit'))
  const dialog = await screen.findByRole('dialog')
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))
  await goBack()
  await waitFor(() => expect(rowButton('contact-row-EXTERNAL-100')).toHaveFocus())
})

// ── 리뷰 후속(PR #3821) ──

/** 외부 연락처 100~103 의 즐겨찾기 목록 — 상세에서 별을 풀면 다음 조회에서 빠진다. */
async function openFavoriteAndUnstar(id: number) {
  const removed = new Set<number>()
  const handlers = [
    emptyTree(),
    http.get('/api/v1/contacts', () =>
      HttpResponse.json(
        makePage([100, 101, 102, 103].filter((i) => !removed.has(i)).map((i) => external({ id: i, name: `연락처${i}`, isFavorite: true }))),
      ),
    ),
    http.get('/api/v1/contacts/external/:id', ({ params }) =>
      HttpResponse.json(externalDetail({ id: Number(params.id), name: `연락처${params.id}`, isFavorite: !removed.has(Number(params.id)) })),
    ),
    http.delete('/api/v1/contacts/favorites', () => {
      removed.add(id)
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  const view = renderContacts('/contacts?type=FAVORITE', { handlers })
  await screen.findByTestId(`contact-row-EXTERNAL-${id}`)
  resizePanes(599)
  rowButton(`contact-row-EXTERNAL-${id}`).focus()
  await view.user.keyboard('{Enter}')
  await view.user.click(await screen.findByTestId('contact-detail-fav'))
  await waitFor(() => expect(screen.queryByTestId(`contact-row-EXTERNAL-${id}`)).not.toBeInTheDocument())
  return view
}

test.each([
  { id: 102, to: 103, where: '다음 행' },
  { id: 103, to: 102, where: '마지막이면 앞 행' },
])('폭 599: 보던 연락처($id)가 즐겨찾기 목록에서 빠졌으면 「목록으로」 뒤 있던 자리의 $where 에 초점이 간다', async ({ id, to }) => {
  const { user } = await openFavoriteAndUnstar(id)
  backButton()!.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(rowButton(`contact-row-EXTERNAL-${to}`)).toHaveFocus())
})

test('보던 연락처가 목록에서 빠진 채 「목록으로」에 초점을 두고 넓어지면 있던 자리의 이웃 행에 초점이 간다', async () => {
  await openFavoriteAndUnstar(102)
  backButton()!.focus()
  resizePanes(800)
  expect(rowButton('contact-row-EXTERNAL-103')).toHaveFocus()
})

test('목록을 불러오는 중에 「목록으로」에 초점을 둔 채 넓어지면 검색 칸에 초점이 간다', async () => {
  renderContacts('/contacts?contact=external:100', {
    handlers: [http.get('/api/v1/contacts', () => new Promise<never>(() => {})), ...contactHandlers(), emptyTree()],
  })
  await screen.findByTestId('contact-detail-external')
  resizePanes(599)
  backButton()!.focus()
  resizePanes(800)
  expect(screen.getByTestId('contact-search')).toHaveFocus()
})

test('그룹 보기에서 외부 연락처를 삭제하면 다음 구성원 행에 초점이 간다', async () => {
  const deleted = new Set<number>()
  const members = () =>
    [500, 501, 502]
      .filter((i) => !deleted.has(i))
      .map((i) => ({ targetType: 'EXTERNAL' as const, targetId: i, name: `외부${i}`, email: null, title: null, organization: null, leader: false }))
  const handlers = [
    emptyTree(),
    http.get('/api/v1/user-groups/:id', () => HttpResponse.json(sharedDetail({ id: 7, name: '개발팀', members: members() }))),
    http.get('/api/v1/contacts', () => HttpResponse.json(makePage([]))),
    http.get('/api/v1/contacts/external/:id', ({ params }) =>
      HttpResponse.json(externalDetail({ id: Number(params.id), name: `외부${params.id}` })),
    ),
    http.delete('/api/v1/contacts/external/:id', ({ params }) => {
      deleted.add(Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  ]
  const { user } = renderContacts('/contacts?group=7', { handlers })
  await user.click(await screen.findByTestId('group-member-EXTERNAL-501'))
  await user.click(await screen.findByTestId('contact-delete'))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(screen.queryByTestId('group-member-EXTERNAL-501')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('group-member-EXTERNAL-502')).toHaveFocus())
})
