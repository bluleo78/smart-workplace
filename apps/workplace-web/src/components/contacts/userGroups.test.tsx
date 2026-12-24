// 연락처 사용자 그룹·조직도(사이드바 GroupTree + 본문 GroupContactView) — 화면 테스트(WP-971, WP-995, WP-966).
// 그룹·멤버 행 선택 표시, 그룹 선택 중 꺼진 퀵필터, 접기·수정·삭제 버튼 이름, 개인/공유 그룹 생성·수정·하위 추가·삭제 payload,
// 관리자 전용 노출, 400/409 오류 토스트·인라인 오류는 브라우저 없이 판정되므로 e2e/pages/contacts/user-groups.spec.ts 에서 옮겼다.
// 조직도 선택 → 트리·직속 멤버 배선(@wiring)과 긴 이름이 창 폭을 넘지 않는 것(@layout)은 그 E2E 가 지킨다.
// 사이드바 트리와 본문 그룹 뷰가 URL ?group 으로 이어지므로 모듈 레이아웃 + ContactsPage 를 renderScreen 으로 띄운다(testkit-b8).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { toast } from 'sonner'
import { afterEach, expect, test, vi } from 'vitest'

import { contactsApi } from '@/api/contacts'
import { userGroupsApi } from '@/api/userGroups'
import type { AuthContextValue } from '@/hooks/auth-context-value'
import { userGroupKeys } from '@/hooks/queries/userGroupKeys'
import { ADMIN, emptyTree, record, type Recorded, renderContacts } from '@/test/kits/contacts/testkit-b8'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'

import { external, member, page as makePage } from '../../../e2e/factories/contacts.factory'
import {
  personalDetail,
  personalNode,
  sharedDetail,
  sharedNode,
  tree,
} from '../../../e2e/factories/userGroups.factory'
import type { UserGroupTree } from '../../types/userGroup'
import { GroupContactView } from './GroupContactView'

/** 연락처 목록(빈)·그룹 트리·그룹 10/20 상세 GET. 쓰기 핸들러는 테스트가 앞에 둔다(먼저 둔 핸들러가 우선). */
const base = (t: UserGroupTree = tree()): RequestHandler[] => [
  http.get('/api/v1/contacts', () => HttpResponse.json(makePage([]))),
  http.get('/api/v1/user-groups', () => HttpResponse.json(t)),
  http.get('/api/v1/user-groups/10', () => HttpResponse.json(sharedDetail())),
  http.get('/api/v1/user-groups/20', () => HttpResponse.json(personalDetail())),
]

/** /contacts 를 띄우고 그룹 트리가 그려질 때까지 기다린다. */
async function open(path: string, handlers: RequestHandler[], auth?: Partial<AuthContextValue>) {
  const view = renderContacts(path, { handlers, auth })
  await screen.findByTestId('group-node-10')
  return view
}

/** 「그룹 폼」의 이름 칸을 채우고 저장한다. */
async function saveName(user: ReturnType<typeof renderContacts>['user'], name: string) {
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: name } })
  await user.click(screen.getByTestId('g-save'))
}

// ── 선택 표시·퀵필터·버튼 이름 ─────────────────────────────────────────────

// WP-368 — 고른 그룹 노드 행만 선택 표시(막대 + bg-selected), 다른 그룹으로 옮기면 따라간다. 개인 그룹 멤버 행도 같은 규칙.
// 그룹 노드는 사이드바 「보기」 항목이라 현재 위치를 aria-current="page" 로 알린다(WP-976 — 토글이 아니다).
test('그룹 트리·그룹 멤버 행 선택 표시 (WP-368)', async () => {
  const { user } = await open('/contacts', [
    ...base(),
    http.get('/api/v1/contacts/members/1', () =>
      HttpResponse.json({ id: 1, username: 'kim', name: '김멤버', email: 'kim@example.com', title: '팀장', kind: 'HUMAN', groups: [], isFavorite: false }),
    ),
  ])
  const node10 = screen.getByTestId('group-node-10')
  const node20 = screen.getByTestId('group-node-20')
  // 행 컨테이너 = 이름 버튼의 부모.
  const row10 = node10.parentElement!
  const row20 = node20.parentElement!
  await user.click(node10)
  expect(await screen.findByTestId('group-contact-view')).toBeInTheDocument()
  expect(row10).toHaveClass('bg-selected', 'selection-bar')
  expect(row20).not.toHaveClass('bg-selected')
  expect(node10).toHaveAttribute('aria-current', 'page')
  expect(node20).not.toHaveAttribute('aria-current')

  await user.click(node20)
  const memberRow = await screen.findByTestId('group-member-MEMBER-1')
  expect(row20).toHaveClass('bg-selected', 'selection-bar')
  expect(row10).not.toHaveClass('bg-selected')
  expect(node20).toHaveAttribute('aria-current', 'page')
  expect(node10).not.toHaveAttribute('aria-current')
  expect(memberRow).toHaveAttribute('aria-pressed', 'false')
  expect(memberRow).not.toHaveClass('bg-selected')
  await user.click(memberRow)
  await waitFor(() => expect(screen.getByTestId('group-member-MEMBER-1')).toHaveAttribute('aria-pressed', 'true'))
  expect(screen.getByTestId('group-member-MEMBER-1')).toHaveClass('bg-selected', 'selection-bar')
})

// WP-898·WP-976 — 그룹을 고른 동안 「전체」 퀵필터는 현재 항목이 아니지만 잠기지 않고, 누르면 그룹 선택이 풀리며 「전체」가 현재 항목이 된다.
test('그룹을 고르면 「전체」는 현재 항목이 아니되 잠기지 않고, 누르면 그룹을 떠난다 (WP-898·WP-976)', async () => {
  const { user, location } = await open('/contacts', base())
  const all = screen.getByTestId('contact-filter-ALL')
  expect(all).toHaveAttribute('aria-current', 'page')
  expect(all).toHaveClass('bg-selected')

  await user.click(screen.getByTestId('group-node-10'))
  await screen.findByTestId('group-contact-view')
  expect(all).toBeEnabled()
  expect(all).not.toHaveAttribute('aria-current')
  expect(all).not.toHaveClass('bg-selected')
  expect(screen.getByTestId('contact-sidebar').querySelectorAll('[data-testid^="contact-filter-"][aria-current]')).toHaveLength(0)

  await user.click(all)
  await waitFor(() => expect(screen.queryByTestId('group-contact-view')).not.toBeInTheDocument())
  expect(all).toHaveAttribute('aria-current', 'page')
  expect(all).toHaveClass('bg-selected')
  expect(screen.getByTestId('group-node-10')).not.toHaveAttribute('aria-current')
  expect(location()).toBe('/contacts')
})

// WP-923: 접기·수정·삭제 버튼 이름에 그룹 이름이 들어가고, 접기 상태는 aria-expanded 로 전한다. 하위가 없으면 접기 버튼이 없다.
test('그룹 트리 — 접기·⋯ 버튼 이름에 그룹 이름이 들어간다', async () => {
  const { user } = await open(
    '/contacts',
    base(
      tree({
        shared: [sharedNode({ children: [sharedNode({ id: 11, name: '플랫폼팀', parentId: 10 })] })],
        personal: [personalNode()],
      }),
    ),
  )
  const collapse = screen.getByRole('button', { name: '개발본부 접기' })
  expect(collapse).toHaveAttribute('aria-expanded', 'true')
  await user.click(collapse)
  expect(screen.queryByTestId('group-node-11')).not.toBeInTheDocument()
  const expand = screen.getByRole('button', { name: '개발본부 펼치기' })
  expect(expand).toHaveAttribute('aria-expanded', 'false')
  await user.click(expand)
  expect(screen.getByTestId('group-node-11')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^플랫폼팀 (접기|펼치기)$/ })).not.toBeInTheDocument()

  // 행 ⋯ 메뉴 버튼 이름에 그룹 이름이 들어간다(WP-978 — 수정·삭제는 이 메뉴 안으로 옮겼다).
  expect(screen.getByTestId('group-more-20')).toHaveAccessibleName('내 분류 더보기')
})

// ── 개인 그룹 ─────────────────────────────────────────────

// 새 그룹: 이름 + 멤버 검색(contacts 목록 재사용, 300ms 디바운스) → 고른 멤버 칩 → 생성 POST(PERSONAL) 뒤 멤버 편입 POST.
test('개인 그룹 생성 + 멤버 편입 — 생성·편입 payload', async () => {
  const creates: Recorded[] = []
  const adds: Recorded[] = []
  const { user } = await open('/contacts', [
    http.get('/api/v1/contacts', ({ request }) =>
      HttpResponse.json(
        makePage(
          new URL(request.url).searchParams.get('search')
            ? [{ type: 'MEMBER', id: 1, name: '김멤버', email: 'kim@example.com', title: null, organization: null, isFavorite: false }]
            : [],
        ),
      ),
    ),
    http.post('/api/v1/user-groups', async ({ request }) => {
      await record(creates, request)
      return HttpResponse.json(personalDetail({ id: 99, name: '신규 그룹', members: [] }), { status: 201 })
    }),
    http.post('/api/v1/user-groups/99/members', async ({ request }) => {
      await record(adds, request)
      return HttpResponse.json(personalDetail({ id: 99, name: '신규 그룹' }))
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '신규 그룹' } })
  fireEvent.change(screen.getByTestId('g-member-search'), { target: { value: '김멤버' } })
  await user.click(await screen.findByTestId('g-member-result-MEMBER-1'))
  expect(screen.getByTestId('g-picked-remove-MEMBER-1')).toBeInTheDocument()
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(creates[0].body).toMatchObject({ name: '신규 그룹', visibility: 'PERSONAL' })
  expect(adds[0].body).toMatchObject({ targetType: 'MEMBER', targetId: 1 })
})

// ── 멤버 추가 실패 뒤 다시 저장 (WP-3275) ─────────────────────────────

/** 「멤버」 검색에 멤버 1·2 를 돌려주는 연락처 목록. */
const twoMembers = () =>
  http.get('/api/v1/contacts', ({ request }) =>
    HttpResponse.json(
      makePage(new URL(request.url).searchParams.get('search') ? [member({ id: 1, name: '김멤버' }), member({ id: 2, name: '이개발' })] : []),
    ),
  )

/** 새 그룹 창에서 「멤버」를 검색해 결과가 뜰 때까지 기다린다. */
async function searchMembers() {
  fireEvent.change(screen.getByTestId('g-member-search'), { target: { value: '멤버' } })
  await screen.findByTestId('g-member-result-MEMBER-1')
}

/** 새 그룹(id 99) 저장에서 생성은 되고 멤버 2 편입만 400 으로 실패하는 서버. 쓰기 요청을 종류별로 모은다. */
function failingMemberServer() {
  const sent = { creates: [] as Recorded[], adds: [] as Recorded[], updates: [] as Recorded[], removes: [] as Recorded[] }
  const created = () => personalDetail({ id: 99, name: '신규 그룹', members: [] })
  const handlers = [
    twoMembers(),
    // 생성 뒤 다시 읽는 트리에는 만든 그룹이 들어 있다.
    http.get('/api/v1/user-groups', () =>
      HttpResponse.json(
        sent.creates.length
          ? tree({ personal: [personalNode(), personalNode({ id: 99, name: '신규 그룹' })] })
          : tree(),
      ),
    ),
    http.post('/api/v1/user-groups', async ({ request }) => {
      await record(sent.creates, request)
      return HttpResponse.json(created(), { status: 201 })
    }),
    http.post('/api/v1/user-groups/99/members', async ({ request }) => {
      await record(sent.adds, request)
      if ((sent.adds.at(-1)?.body as { targetId: number }).targetId === 2) {
        return HttpResponse.json({ message: '편입할 수 없는 멤버입니다' }, { status: 400 })
      }
      return HttpResponse.json(created())
    }),
    http.patch('/api/v1/user-groups/99', async ({ request }) => {
      await record(sent.updates, request)
      return HttpResponse.json(created())
    }),
    http.delete('/api/v1/user-groups/99/members/:type/:id', async ({ request }) => {
      await record(sent.removes, request)
      return new HttpResponse(null, { status: 204 })
    }),
    ...base(),
  ]
  return { sent, handlers }
}

/** 새 개인 그룹에 멤버 1·2 를 골라 저장하고, 2 편입 실패 뒤 다시 저장할 수 있을 때까지 기다린다. */
async function saveWithFailingMember() {
  const { sent, handlers } = failingMemberServer()
  const { user } = await open('/contacts', handlers)
  await user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '신규 그룹' } })
  await searchMembers()
  await user.click(screen.getByTestId('g-member-result-MEMBER-1'))
  await user.click(screen.getByTestId('g-member-result-MEMBER-2'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(sent.adds).toHaveLength(2))
  await waitFor(() => expect(screen.getByTestId('g-save')).not.toHaveAttribute('aria-disabled'))
  return { sent, user }
}

test('멤버 추가가 실패한 뒤 다시 저장하면 만든 그룹에 남은 멤버만 넣는다 (WP-3275)', async () => {
  const { sent, user } = await saveWithFailingMember()
  await user.click(screen.getByTestId('g-picked-remove-MEMBER-2'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(sent.creates).toHaveLength(1)
  expect(sent.adds.map((a) => (a.body as { targetId: number }).targetId)).toEqual([1, 2])
  expect(sent.updates).toHaveLength(0)
  expect(sent.removes).toHaveLength(0)
})

test('실패 뒤 이름을 바꾸고 넣은 멤버를 빼서 저장하면 만든 그룹을 고친다 (WP-3275)', async () => {
  const { sent, user } = await saveWithFailingMember()
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '바꾼 이름' } })
  await user.click(screen.getByTestId('g-picked-remove-MEMBER-1'))
  await user.click(screen.getByTestId('g-picked-remove-MEMBER-2'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(sent.creates).toHaveLength(1)
  expect(sent.updates.map((u) => u.body)).toEqual([{ name: '바꾼 이름' }])
  expect(sent.removes.map((r) => r.url.pathname)).toEqual(['/api/v1/user-groups/99/members/MEMBER/1'])
})

test('실패 뒤 상위 그룹만 바꿔 저장해도 만든 그룹을 고친다 (WP-3275)', async () => {
  const { sent, user } = await saveWithFailingMember()
  await user.click(screen.getByTestId('g-picked-remove-MEMBER-2'))
  await user.click(screen.getByTestId('g-parent'))
  await user.click(await screen.findByRole('option', { name: '내 분류' }))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(sent.creates).toHaveLength(1)
  expect(sent.updates.map((u) => u.body)).toEqual([{ parentId: 20 }])
})

// 수정 창도 같은 길 — 첫 저장에서 이미 뺀 멤버를 다시 저장할 때 또 빼지 않는다.
test('수정 창에서 멤버 추가가 실패한 뒤 다시 저장하면 이미 뺀 멤버를 다시 보내지 않는다 (WP-3275)', async () => {
  const adds: Recorded[] = []
  const removes: Recorded[] = []
  const { user } = await open('/contacts', [
    http.get('/api/v1/contacts', ({ request }) =>
      HttpResponse.json(makePage(new URL(request.url).searchParams.get('search') ? [member({ id: 2, name: '이개발' })] : [])),
    ),
    http.patch('/api/v1/user-groups/20', () => HttpResponse.json(personalDetail())),
    http.delete('/api/v1/user-groups/20/members/:type/:id', async ({ request }) => {
      await record(removes, request)
      return new HttpResponse(null, { status: 204 })
    }),
    http.post('/api/v1/user-groups/20/members', async ({ request }) => {
      await record(adds, request)
      return HttpResponse.json({ message: '편입할 수 없는 멤버입니다' }, { status: 400 })
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-edit-20'))
  await user.click(await screen.findByTestId('g-picked-remove-MEMBER-1'))
  fireEvent.change(screen.getByTestId('g-member-search'), { target: { value: '이' } })
  await user.click(await screen.findByTestId('g-member-result-MEMBER-2'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(adds).toHaveLength(1))
  await waitFor(() => expect(screen.getByTestId('g-save')).not.toHaveAttribute('aria-disabled'))

  await user.click(screen.getByTestId('g-picked-remove-MEMBER-2'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(removes.map((r) => r.url.pathname)).toEqual(['/api/v1/user-groups/20/members/MEMBER/1'])
  expect(adds).toHaveLength(1)
})

// 저장 중 취소하고 다시 연 수정 창은 옛 이름을 들고 있을 수 있다 — 멤버만 고친 저장이 이름을 되돌리지 않게 이름은 보내지 않는다.
test('수정 창에서 멤버만 고치면 이름을 보내지 않고 수정했다고 알린다 (WP-3275)', async () => {
  const updates: Recorded[] = []
  const removes: Recorded[] = []
  const toastSuccess = vi.spyOn(toast, 'success')
  const { user } = await open('/contacts', [
    http.patch('/api/v1/user-groups/20', async ({ request }) => {
      await record(updates, request)
      return HttpResponse.json(personalDetail())
    }),
    http.delete('/api/v1/user-groups/20/members/:type/:id', async ({ request }) => {
      await record(removes, request)
      return new HttpResponse(null, { status: 204 })
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-edit-20'))
  await user.click(await screen.findByTestId('g-picked-remove-MEMBER-1'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(removes).toHaveLength(1)
  expect(updates).toHaveLength(0)
  expect(toastSuccess).toHaveBeenCalledWith('그룹을 수정했습니다')
})

test('실패 뒤 상위 그룹 후보에 방금 만든 그룹이 없다 (WP-3275)', async () => {
  const { user } = await saveWithFailingMember()
  await screen.findByTestId('group-node-99')
  await user.click(screen.getByTestId('g-parent'))
  expect(await screen.findByRole('option', { name: '내 분류' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: '신규 그룹' })).not.toBeInTheDocument()
})

test('저장 중 취소하고 새 창을 열면 앞 저장이 끝나도 새 창이 남는다 (WP-3275)', async () => {
  const creates: Recorded[] = []
  const updates: Recorded[] = []
  const { promise, release } = gate()
  const { user } = await open('/contacts', [
    http.post('/api/v1/user-groups', async ({ request }) => {
      await record(creates, request)
      await promise
      return HttpResponse.json(personalDetail({ id: 99, name: '첫째', members: [] }), { status: 201 })
    }),
    http.patch('/api/v1/user-groups/99', async ({ request }) => {
      await record(updates, request)
      return HttpResponse.json(personalDetail({ id: 99 }))
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-create'))
  await saveName(user, '첫째')
  await waitFor(() => expect(creates).toHaveLength(1))
  await user.click(screen.getByRole('button', { name: '취소' }))
  await user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '둘째' } })

  await act(async () => { release() })
  // 앞 저장이 끝나면 「저장 중…」이 풀린다 — 그 뒤에도 새 창과 입력이 남아야 한다.
  await waitFor(() => expect(screen.getByTestId('g-save')).not.toHaveAttribute('aria-disabled'))
  expect(screen.getByTestId('g-name')).toHaveValue('둘째')

  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(creates.map((c) => (c.body as { name: string }).name)).toEqual(['첫째', '둘째'])
  expect(updates).toHaveLength(0)
})

// 새 그룹 창에서도 이미 만든 그룹에 멤버만 다시 저장하면 생성·수정 요청의 알림이 없다 — 마지막 글이 실패 알림으로 남지 않게 한다.
test('실패 뒤 멤버만 고쳐 다시 저장하면 수정했다고 알린다 (WP-3275)', async () => {
  const toastSuccess = vi.spyOn(toast, 'success')
  const { user } = await saveWithFailingMember()
  expect(toastSuccess.mock.calls).toEqual([['그룹을 생성했습니다']])
  await user.click(screen.getByTestId('g-picked-remove-MEMBER-2'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(toastSuccess.mock.calls).toEqual([['그룹을 생성했습니다'], ['그룹을 수정했습니다']])
})

// ── 닫히는 동안 눌린 저장 (WP-3275) ─────────────────────────────

/** 창이 닫힘 애니메이션 동안 DOM 에 남게 한다 — jsdom 에는 애니메이션이 없어 Radix 가 창을 바로 뗀다. */
function keepClosingDialog() {
  const original = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = original(el, pseudo)
    if (el.getAttribute('data-testid') !== 'group-form-dialog') return style
    // Radix 는 열 때 받은 스타일 객체를 계속 쓴다 — 읽는 순간의 열림 상태로 답한다.
    return new Proxy(style, {
      get(target, prop) {
        if (prop === 'animationName') return el.getAttribute('data-state') === 'closed' ? 'exit' : 'enter'
        const value = Reflect.get(target, prop)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  })
}

/** 닫히는 중인 창의 「저장」을 누르고, 잘못된 요청이 있었다면 나갔을 만큼 기다린다. */
async function saveWhileClosing() {
  await waitFor(() => expect(screen.getByTestId('group-form-dialog')).toHaveAttribute('data-state', 'closed'))
  fireEvent.click(screen.getByTestId('g-save'))
  await settleAbsence()
}

test('수정 창을 취소한 뒤 닫히는 동안 저장이 눌려도 아무것도 보내지 않는다 (WP-3275)', async () => {
  keepClosingDialog()
  const writes: Recorded[] = []
  const { user } = await open('/contacts', [
    http.post('/api/v1/user-groups', async ({ request }) => {
      await record(writes, request)
      return HttpResponse.json(personalDetail({ id: 99 }), { status: 201 })
    }),
    http.patch('/api/v1/user-groups/20', async ({ request }) => {
      await record(writes, request)
      return HttpResponse.json(personalDetail())
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-edit-20'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '바꾼 이름' } })
  fireEvent.click(screen.getByRole('button', { name: '취소' }))
  await saveWhileClosing()
  expect(writes).toHaveLength(0)
})

test('저장에 성공해 닫히는 동안 저장이 또 눌려도 그룹을 하나만 만든다 (WP-3275)', async () => {
  keepClosingDialog()
  const creates: Recorded[] = []
  const { user } = await open('/contacts', [
    http.post('/api/v1/user-groups', async ({ request }) => {
      await record(creates, request)
      return HttpResponse.json(personalDetail({ id: 99, name: '신규 그룹', members: [] }), { status: 201 })
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-create'))
  await saveName(user, '신규 그룹')
  await saveWhileClosing()
  expect(creates).toHaveLength(1)
})

// 저장한 적 없는 새 창은 잠금도 저장 중 표시도 없어, 닫히는 동안의 저장을 막는 것은 창 열림 확인뿐이다.
test('새 그룹 창을 취소한 뒤 닫히는 동안 저장이 눌려도 만들지 않는다 (WP-3291)', async () => {
  keepClosingDialog()
  const { creates, handler, release } = heldCreate()
  release()
  const { user } = await openCreate([handler])
  await user.click(screen.getByRole('button', { name: '취소' }))
  await saveWhileClosing()
  expect(creates).toHaveLength(0)
})

// ── 저장하는 동안 (WP-3291) ─────────────────────────────

/** 만들기 응답(기본은 성공)을 release() 까지 붙드는 서버. 받은 만들기 요청을 모은다. */
function heldCreate(
  respond = () => HttpResponse.json(personalDetail({ id: 99, name: '신규 그룹', members: [] }), { status: 201 }),
) {
  const creates: Recorded[] = []
  const { promise, release } = gate()
  const handler = http.post('/api/v1/user-groups', async ({ request }) => {
    await record(creates, request)
    await promise
    return respond()
  })
  return { creates, handler, release }
}

/** 새 개인 그룹 창을 열고 이름을 채운다. */
async function openCreate(handlers: RequestHandler[]) {
  const view = await open('/contacts', [...handlers, ...base()])
  await view.user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '신규 그룹' } })
  return view
}

test('같은 틱에 저장이 두 번 눌려도 만들기 요청은 한 번이다 (WP-3291)', async () => {
  const toastSuccess = vi.spyOn(toast, 'success')
  const { creates, handler, release } = heldCreate()
  await openCreate([handler])
  const save = screen.getByTestId('g-save')
  // fireEvent 는 매번 다시 그리므로, 다시 그리기 전의 두 번 누름은 한 act 안에서 만든다.
  act(() => {
    save.click()
    save.click()
  })
  await waitFor(() => expect(creates).toHaveLength(1))
  await act(async () => { release() })
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(creates).toHaveLength(1)
  expect(toastSuccess.mock.calls).toEqual([['그룹을 생성했습니다']])
})

test('저장하는 동안 Enter 로 또 제출해도 요청은 한 번이다 (WP-3291)', async () => {
  const { creates, handler, release } = heldCreate()
  const { user } = await openCreate([handler])
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(creates).toHaveLength(1))
  // jsdom 은 Enter 의 암묵 제출 대신 폼 submit 을 직접 일으킨다.
  fireEvent.submit(screen.getByTestId('g-name').closest('form')!)
  await settleAbsence()
  expect(creates).toHaveLength(1)
  await act(async () => { release() })
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
})

test('이름 중복으로 실패하면 이름을 고쳐 다시 저장할 수 있다 (WP-3291)', async () => {
  const creates: Recorded[] = []
  const { user } = await openCreate([
    http.post('/api/v1/user-groups', async ({ request }) => {
      await record(creates, request)
      return creates.length === 1
        ? HttpResponse.json({ message: '이미 존재하는 그룹 이름입니다: 신규 그룹' }, { status: 400 })
        : HttpResponse.json(personalDetail({ id: 99, name: '고친 그룹', members: [] }), { status: 201 })
    }),
  ])
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(document.getElementById('g-name-error')).toHaveTextContent('이미 존재하는 그룹 이름입니다'))
  expect(screen.getByTestId('g-save')).not.toHaveAttribute('aria-disabled')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '고친 그룹' } })
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(creates.map((c) => (c.body as { name: string }).name)).toEqual(['신규 그룹', '고친 그룹'])
})

test('저장하는 동안 저장 단추는 꺼지지 않고 바쁨만 알린다 (WP-3291)', async () => {
  const { creates, handler, release } = heldCreate()
  const { user } = await openCreate([handler])
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(creates).toHaveLength(1))
  const save = screen.getByTestId('g-save')
  expect(save).toBeEnabled()
  expect(save).toHaveAttribute('aria-disabled', 'true')
  expect(save).toHaveAttribute('aria-busy', 'true')
  expect(save).toHaveTextContent('저장 중…')
  await act(async () => { release() })
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
})

test('저장하는 동안 이름과 멤버를 바꿀 수 없다 (WP-3291)', async () => {
  const adds: Recorded[] = []
  const { creates, handler, release } = heldCreate()
  const { user } = await openCreate([
    twoMembers(),
    handler,
    http.post('/api/v1/user-groups/99/members', async ({ request }) => {
      await record(adds, request)
      return HttpResponse.json(personalDetail({ id: 99, name: '신규 그룹' }))
    }),
  ])
  await searchMembers()
  await user.click(screen.getByTestId('g-member-result-MEMBER-1'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(creates).toHaveLength(1))

  const name = screen.getByTestId('g-name')
  expect(name).toHaveAttribute('readonly')
  expect(screen.getByTestId('g-member-search')).toHaveAttribute('readonly')
  await user.type(name, '추가')
  expect(name).toHaveValue('신규 그룹')
  await user.click(screen.getByTestId('g-member-result-MEMBER-2'))
  await user.click(screen.getByTestId('g-picked-remove-MEMBER-1'))
  // 잠긴 동안은 초점도 옮기지 않는다(WP-3353).
  expect(screen.getByTestId('g-picked-remove-MEMBER-1')).toHaveFocus()
  expect(screen.getByTestId('g-picked-remove-MEMBER-1')).toBeInTheDocument()
  expect(screen.queryByTestId('g-picked-remove-MEMBER-2')).not.toBeInTheDocument()
  // 눌리지 않는 것은 알리되 disabled 로 끄지는 않는다(초점이 남게).
  for (const button of [screen.getByTestId('g-member-result-MEMBER-2'), screen.getByTestId('g-picked-remove-MEMBER-1')]) {
    expect(button).toBeEnabled()
    expect(button).toHaveAttribute('aria-disabled', 'true')
  }

  await act(async () => { release() })
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(adds.map((a) => (a.body as { targetId: number }).targetId)).toEqual([1])
})

test('저장하는 동안 상위 그룹을 바꿀 수 없다 (WP-3291)', async () => {
  const { creates, handler, release } = heldCreate(() => HttpResponse.json({ message: 'boom' }, { status: 500 }))
  const { user } = await openCreate([handler])
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(creates).toHaveLength(1))

  const parent = screen.getByTestId('g-parent')
  await user.click(parent)
  await settleAbsence()
  expect(screen.queryByRole('option')).not.toBeInTheDocument()
  // Radix 는 닫힌 칸에서 글자를 치면 값을 바꾼다 — 그것도 막아야 한다.
  act(() => parent.focus())
  await user.keyboard('내')
  expect(parent).toHaveTextContent('최상위')
  expect(parent).toBeEnabled()
  expect(parent).toHaveAttribute('aria-disabled', 'true')

  // 실패하면 다시 열려 고를 수 있다.
  await act(async () => { release() })
  await waitFor(() => expect(parent).not.toHaveAttribute('aria-disabled'))
  await user.click(parent)
  await user.click(await screen.findByRole('option', { name: '내 분류' }))
  expect(parent).toHaveTextContent('내 분류')
})

test('저장 중 취소하고 연 새 창은 입력을 받는다 (WP-3291)', async () => {
  const { creates, handler, release } = heldCreate()
  const { user } = await openCreate([handler])
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(creates).toHaveLength(1))
  await user.click(screen.getByRole('button', { name: '취소' }))
  await user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')

  expect(screen.getByTestId('g-name')).not.toHaveAttribute('readonly')
  expect(screen.getByTestId('g-member-search')).not.toHaveAttribute('readonly')
  expect(screen.getByTestId('g-parent')).not.toHaveAttribute('aria-disabled')
  // 앞 저장이 도는 동안에는 저장만 막힌다.
  expect(screen.getByTestId('g-save')).toHaveAttribute('aria-disabled', 'true')

  await act(async () => { release() })
  await waitFor(() => expect(screen.getByTestId('g-save')).not.toHaveAttribute('aria-disabled'))
})

test('멤버를 여럿 넣는 동안에도 잠금이 풀리지 않는다 (WP-3291)', async () => {
  const adds: Recorded[] = []
  const second = gate()
  const { creates, handler, release } = heldCreate()
  const { user } = await openCreate([
    twoMembers(),
    handler,
    http.post('/api/v1/user-groups/99/members', async ({ request }) => {
      await record(adds, request)
      if (adds.length === 2) await second.promise
      return HttpResponse.json(personalDetail({ id: 99, name: '신규 그룹' }))
    }),
  ])
  await searchMembers()
  await user.click(screen.getByTestId('g-member-result-MEMBER-1'))
  await user.click(screen.getByTestId('g-member-result-MEMBER-2'))
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(creates).toHaveLength(1))

  // 만들기 응답부터 두 번째 멤버 요청까지, 요청 사이에 readonly 가 한 번이라도 빠졌다 붙었는지 지켜본다.
  const name = screen.getByTestId('g-name')
  expect(name).toHaveAttribute('readonly')
  const changes: MutationRecord[] = []
  const observer = new MutationObserver((records) => changes.push(...records))
  observer.observe(name, { attributeFilter: ['readonly'] })
  await act(async () => { release() })
  await waitFor(() => expect(adds).toHaveLength(2))
  changes.push(...observer.takeRecords())
  observer.disconnect()
  expect(name).toHaveAttribute('readonly')
  expect(changes).toHaveLength(0)

  await act(async () => { second.release() })
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
})

// ── 검색 칸 Enter (WP-3323) ─────────────────────────────
// 검색 칸이 폼 안에 있어 Enter 의 암묵 제출이 저장이 된다 — user.type 의 {Enter} 는 브라우저처럼 폼을 제출한다.

test('새 그룹 창의 멤버 검색 칸에서 Enter 를 눌러도 저장하지 않는다 (WP-3323)', async () => {
  const { creates, handler, release } = heldCreate()
  release()
  const { user } = await openCreate([twoMembers(), handler])
  await searchMembers()
  const search = screen.getByTestId('g-member-search')
  await user.type(search, '{Enter}')
  await settleAbsence()
  expect(creates).toHaveLength(0)
  expect(screen.getByTestId('group-form-dialog')).toBeInTheDocument()
  expect(search).toHaveValue('멤버')
  expect(screen.getByTestId('g-member-result-MEMBER-1')).toBeInTheDocument()
  // 한글 조합 중의 Enter 도 기본 동작(암묵 제출)을 막는다.
  expect(fireEvent.keyDown(search, { key: 'Enter', isComposing: true, keyCode: 229 })).toBe(false)
})

test('수정 창의 멤버 검색 칸에서 Enter 를 눌러도 저장하지 않는다 (WP-3323)', async () => {
  const updates: Recorded[] = []
  const { user } = await open('/contacts', [
    http.patch('/api/v1/user-groups/20', async ({ request }) => {
      await record(updates, request)
      return HttpResponse.json(personalDetail())
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-edit-20'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '고친 이름' } })
  await user.type(screen.getByTestId('g-member-search'), '이{Enter}')
  await settleAbsence()
  expect(updates).toHaveLength(0)
  expect(screen.getByTestId('group-form-dialog')).toBeInTheDocument()
  expect(screen.getByTestId('g-name')).toHaveValue('고친 이름')
  expect(screen.getByTestId('g-member-search')).toHaveValue('이')
})

test('이름 칸의 Enter 는 그대로 저장한다 (WP-3323)', async () => {
  const { creates, handler, release } = heldCreate()
  release()
  const { user } = await openCreate([handler])
  await user.type(screen.getByTestId('g-name'), '{Enter}')
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(creates.map((c) => (c.body as { name: string }).name)).toEqual(['신규 그룹'])
})

// ── 늦게 온 수정 정보 (WP-3275) ─────────────────────────────

afterEach(() => vi.restoreAllMocks())

/** 그룹 상세 GET 을 release() 까지 붙들고, 그 뒤 status 로 답한다. */
function heldDetail(id: 10 | 20, status = 200) {
  const { promise, release } = gate()
  const handler = http.get(`/api/v1/user-groups/${id}`, async () => {
    await promise
    return HttpResponse.json(id === 10 ? sharedDetail() : personalDetail(), { status })
  })
  return { handler, release }
}

/** 붙든 응답을 풀고, 화면이 그 응답(성공·실패)을 처리할 때까지 기다린다. */
async function releaseAndSettle(release: () => void, pending: Promise<unknown>) {
  await act(async () => {
    release()
    await Promise.allSettled([pending])
  })
}

test('수정 정보가 늦게 오면 그사이 연 새 그룹 창을 덮지 않는다 (WP-3275)', async () => {
  const creates: Recorded[] = []
  const updates: Recorded[] = []
  const { handler, release } = heldDetail(20)
  const spy = vi.spyOn(userGroupsApi, 'detail')
  const { user } = await open('/contacts', [
    handler,
    http.post('/api/v1/user-groups', async ({ request }) => {
      await record(creates, request)
      return HttpResponse.json(personalDetail({ id: 99, name: '쓰던 이름', members: [] }), { status: 201 })
    }),
    http.patch('/api/v1/user-groups/20', async ({ request }) => {
      await record(updates, request)
      return HttpResponse.json(personalDetail())
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-edit-20'))
  await user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '쓰던 이름' } })

  await releaseAndSettle(release, spy.mock.results[0].value)
  expect(screen.getByTestId('g-name')).toHaveValue('쓰던 이름')

  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(creates).toHaveLength(1)
  expect(updates).toHaveLength(0)
})

test('수정을 잇달아 누르면 마지막에 누른 그룹만 열린다 (WP-3275)', async () => {
  const { handler, release } = heldDetail(10, 500)
  const spy = vi.spyOn(userGroupsApi, 'detail')
  const toastError = vi.spyOn(toast, 'error')
  const { user } = await open('/contacts', [handler, ...base()], ADMIN)
  await user.click(screen.getByTestId('org-more-10'))
  await user.click(await screen.findByTestId('org-edit-10'))
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-edit-20'))
  await screen.findByTestId('group-form-dialog')
  expect(screen.getByTestId('g-name')).toHaveValue('내 분류')

  await releaseAndSettle(release, spy.mock.results[0].value)
  expect(screen.getByTestId('g-name')).toHaveValue('내 분류')
  expect(toastError).not.toHaveBeenCalled()
})

test('수정 정보가 늦게 오면 그사이 연 삭제 확인창 위에 뜨지 않는다 (WP-3275)', async () => {
  const { handler, release } = heldDetail(20)
  const spy = vi.spyOn(userGroupsApi, 'detail')
  const { user } = await open('/contacts', [handler, ...base()])
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-edit-20'))
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-delete-20'))
  await screen.findByTestId('group-delete-confirm')

  await releaseAndSettle(release, spy.mock.results[0].value)
  expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument()
  expect(screen.getByTestId('group-delete-confirm')).toBeInTheDocument()
})

// ── 늦게 온 검색 결과 (WP-3275) ─────────────────────────────

/** 「김」 검색 응답만 release() 까지 붙들고(그 뒤 status 로 답한다), 「이」 검색은 바로 답하는 연락처 목록. requested 는 붙든 요청이 온 검색어. */
function heldSearch(status: number) {
  const { promise, release } = gate()
  const requested: string[] = []
  const handler = http.get('/api/v1/contacts', async ({ request }) => {
    const search = new URL(request.url).searchParams.get('search')
    if (search === '김') {
      requested.push(search)
      await promise
      return HttpResponse.json(makePage([member({ id: 1, name: '김멤버' })]), { status })
    }
    return HttpResponse.json(makePage(search ? [member({ id: 2, name: '이개발' })] : []))
  })
  return { handler, release, requested }
}

/** 새 그룹 창에서 「김」을 검색해 그 요청이 붙들린 상태까지 만든다. */
async function searchHeld(status = 200) {
  const { handler, release, requested } = heldSearch(status)
  const spy = vi.spyOn(contactsApi, 'list')
  const { user } = await open('/contacts', [handler, ...base()])
  await user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-member-search'), { target: { value: '김' } })
  await waitFor(() => expect(requested).toHaveLength(1))
  const held = spy.mock.calls.findIndex(([params]) => params.search === '김')
  return { release, pending: spy.mock.results[held].value as Promise<unknown> }
}

test('검색어를 바꾸면 늦게 온 앞 검색 결과가 목록을 덮지 않는다 (WP-3275)', async () => {
  const { release, pending } = await searchHeld()
  fireEvent.change(screen.getByTestId('g-member-search'), { target: { value: '이' } })
  await screen.findByTestId('g-member-result-MEMBER-2')

  await releaseAndSettle(release, pending)
  expect(screen.getByTestId('g-member-result-MEMBER-2')).toBeInTheDocument()
  expect(screen.queryByTestId('g-member-result-MEMBER-1')).not.toBeInTheDocument()
})

test('검색어를 바꾸면 늦게 온 앞 검색의 실패가 목록을 비우지 않는다 (WP-3275)', async () => {
  const { release, pending } = await searchHeld(500)
  fireEvent.change(screen.getByTestId('g-member-search'), { target: { value: '이' } })
  await screen.findByTestId('g-member-result-MEMBER-2')

  await releaseAndSettle(release, pending)
  expect(screen.getByTestId('g-member-result-MEMBER-2')).toBeInTheDocument()
})

test('검색어를 지우면 늦게 온 앞 결과가 다시 뜨지 않는다 (WP-3275)', async () => {
  const { release, pending } = await searchHeld()
  fireEvent.change(screen.getByTestId('g-member-search'), { target: { value: '' } })

  await releaseAndSettle(release, pending)
  expect(screen.queryByTestId('g-member-result-MEMBER-1')).not.toBeInTheDocument()
})

// ── 검색 실패·결과 없음 (WP-3336) ─────────────────────────────

/**
 * 검색 요청마다 reply(몇 번째, 검색어)로 답하는 연락처 목록. 검색어 없는 요청(화면 목록)은 빈 목록.
 * asked 는 서버에 온 검색어 — 요청 수를 센다.
 */
function searchReplies(reply: (n: number, search: string) => Response | Promise<Response>) {
  const asked: string[] = []
  const handler = http.get('/api/v1/contacts', ({ request }) => {
    const search = new URL(request.url).searchParams.get('search')
    if (!search) return HttpResponse.json(makePage([]))
    asked.push(search)
    return reply(asked.length, search)
  })
  return { handler, asked }
}

const failed = () => HttpResponse.json({ message: 'boom' }, { status: 500 })
const found = (...items: ReturnType<typeof member>[]) => HttpResponse.json(makePage(items))

/** 멤버 검색 칸의 값을 바꾼다. */
const typeSearch = (value: string) => fireEvent.change(screen.getByTestId('g-member-search'), { target: { value } })

/** 새 그룹 창을 열고 term 을 검색한다. */
async function searchInNewGroup(handler: RequestHandler, term = '김') {
  const view = await open('/contacts', [handler, ...base()])
  await view.user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  typeSearch(term)
  return view
}

test('멤버 검색이 실패하면 안내하고, 다시 시도하면 결과가 뜬다 (WP-3336)', async () => {
  const { promise, release } = gate()
  const { handler, asked } = searchReplies(async (n) => {
    if (n === 1) return failed()
    await promise
    return found(member({ id: 1 }))
  })
  const { user } = await searchInNewGroup(handler)

  expect(await screen.findByTestId('g-member-search-error')).toHaveTextContent('검색에 실패했습니다')
  expect(screen.queryByTestId('g-member-search-empty')).toBeNull()

  await clickRetryAndExpectErrorKept(user, 'g-member-search-error', () => asked.length)
  await act(async () => { release() })
  const row = await screen.findByTestId('g-member-result-MEMBER-1')
  expect(screen.queryByTestId('g-member-search-error')).toBeNull()
  await waitFor(() => expect(row).toHaveFocus())
})

test('다시 시도가 또 실패하면 안내가 남아 다시 누를 수 있다 (WP-3336)', async () => {
  const { promise, release } = gate()
  const { handler, asked } = searchReplies(async (n) => {
    if (n === 2) await promise
    return failed()
  })
  const { user } = await searchInNewGroup(handler)

  const retry = await clickRetryAndExpectErrorKept(user, 'g-member-search-error', () => asked.length)
  await act(async () => { release() })
  await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'))
  expect(screen.getByTestId('g-member-search-error')).toBeInTheDocument()
  await user.click(retry)
  await waitFor(() => expect(asked).toHaveLength(3))
})

test('다시 시도해 맞는 사람이 없으면 초점이 검색 칸으로 간다 (WP-3336)', async () => {
  const { handler } = searchReplies((n) => (n === 1 ? failed() : found()))
  const { user } = await searchInNewGroup(handler)

  await user.click(await screen.findByTestId('g-member-search-error-retry'))
  expect(await screen.findByTestId('g-member-search-empty')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('g-member-search')).toHaveFocus())
})

test('맞는 사람이 없으면 결과가 없다고 보이고 읽힌다 (WP-3336)', async () => {
  const { handler } = searchReplies(() => found())
  await searchInNewGroup(handler)

  expect(await screen.findByTestId('g-member-search-empty')).toHaveTextContent('검색 결과가 없습니다')
  await waitFor(() => expect(screen.getByTestId('g-member-search-status')).toHaveTextContent('검색 결과가 없습니다'))
  expect(screen.queryByTestId('g-member-search-error')).toBeNull()
})

test('검색어를 바꾸면 앞 검색어의 안내가 바로 사라진다 (WP-3336)', async () => {
  // 「김」은 결과 없음, 「박」은 실패. 「이」·「최」는 디바운스 전에 바꾸거나 테스트가 끝나 요청이 나가지 않는다 —
  // 새 응답을 기다리지 않고 글자를 바꾸는 즉시 앞 안내가 없어야 한다.
  const { handler, asked } = searchReplies((_n, search) => (search === '박' ? failed() : found()))
  await searchInNewGroup(handler)

  await screen.findByTestId('g-member-search-empty')
  typeSearch('이')
  expect(screen.queryByTestId('g-member-search-empty')).toBeNull()

  typeSearch('박')
  await screen.findByTestId('g-member-search-error')
  // 끝에 공백만 더한 것은 같은 검색이라 안내가 남고 다시 부르지 않는다.
  const count = asked.length
  typeSearch('박 ')
  await settleAbsence(400)
  expect(screen.getByTestId('g-member-search-error')).toBeInTheDocument()
  expect(asked).toHaveLength(count)

  typeSearch('최')
  expect(screen.queryByTestId('g-member-search-error')).toBeNull()
})

test('다시 시도하는 중에 검색어를 바꾸면 늦게 온 결과가 덮지 않는다 (WP-3336)', async () => {
  const { promise, release } = gate()
  const { handler, asked } = searchReplies(async (n, search) => {
    if (search !== '김') return found(member({ id: 2, name: '이개발' }))
    if (n === 1) return failed()
    await promise
    return found(member({ id: 1, name: '김멤버' }))
  })
  const spy = vi.spyOn(contactsApi, 'list')
  const { user } = await searchInNewGroup(handler)

  await user.click(await screen.findByTestId('g-member-search-error-retry'))
  await waitFor(() => expect(asked).toHaveLength(2))
  const held = spy.mock.calls.map(([params]) => params.search).lastIndexOf('김')
  typeSearch('이')
  await screen.findByTestId('g-member-result-MEMBER-2')

  await releaseAndSettle(release, spy.mock.results[held].value as Promise<unknown>)
  expect(screen.getByTestId('g-member-result-MEMBER-2')).toBeInTheDocument()
  expect(screen.queryByTestId('g-member-result-MEMBER-1')).toBeNull()
})

// 검색 칸은 placeholder 만으로는 이름이 약하고, × 단추는 누구를 빼는지 읽히지 않는다.
test('멤버 검색 칸과 멤버 빼기 단추에 이름이 있다 (WP-3336)', async () => {
  const { user } = await searchInNewGroup(twoMembers(), '멤버')
  await user.click(await screen.findByTestId('g-member-result-MEMBER-1'))
  await user.click(screen.getByTestId('g-member-result-MEMBER-2'))

  expect(screen.getByLabelText('멤버')).toBe(screen.getByTestId('g-member-search'))
  expect(screen.getByTestId('g-picked-remove-MEMBER-1')).toHaveAccessibleName('김멤버 빼기')
  expect(screen.getByTestId('g-picked-remove-MEMBER-2')).toHaveAccessibleName('이개발 빼기')
})

// 빼면 누른 단추가 사라지므로 초점을 옮겨야 키보드로 이어서 쓸 수 있다. 누르고 있는 Enter 는 E2E(user-groups.spec.ts)가 지킨다.
test('멤버를 빼면 초점이 다음, 없으면 앞 멤버의 빼기 단추로, 다 빼면 검색 칸으로 간다 (WP-3353)', async () => {
  // 외부 연락처는 멤버 1 과 id 가 같다 — 종류까지 봐야 갈린다.
  const { handler } = searchReplies(() => found(member({ id: 1 }), member({ id: 2, name: '이개발' }), external({ id: 1 })))
  const { user } = await searchInNewGroup(handler)
  await user.click(await screen.findByTestId('g-member-result-MEMBER-1'))
  await user.click(screen.getByTestId('g-member-result-MEMBER-2'))
  await user.click(screen.getByTestId('g-member-result-EXTERNAL-1'))
  const removeByKeyboard = async (key: string) => {
    screen.getByTestId(`g-picked-remove-${key}`).focus()
    await user.keyboard('{Enter}')
  }

  await removeByKeyboard('MEMBER-2')
  expect(screen.getByTestId('g-picked-remove-EXTERNAL-1')).toHaveFocus()
  await removeByKeyboard('EXTERNAL-1')
  expect(screen.getByTestId('g-picked-remove-MEMBER-1')).toHaveFocus()
  await removeByKeyboard('MEMBER-1')
  expect(screen.getByTestId('g-picked')).toBeEmptyDOMElement()
  expect(screen.getByTestId('g-member-search')).toHaveFocus()
})

test('수정 창에서 멤버를 빼도 초점이 검색 칸으로 간다 (WP-3353)', async () => {
  const { user } = await open('/contacts', base())
  await user.click(screen.getByTestId('group-more-20'))
  await user.click(await screen.findByTestId('group-edit-20'))
  await screen.findByTestId('group-form-dialog')
  await user.click(await screen.findByTestId('g-picked-remove-MEMBER-1'))
  expect(screen.getByTestId('g-member-search')).toHaveFocus()
})

// ── 이어 불러오기 (WP-3352) ─────────────────────────────

/** 만들어진 관찰자 — jsdom 은 교차를 계산하지 않으므로 끝에 닿은 것을 테스트가 직접 알린다. */
interface Watcher {
  callback: IntersectionObserverCallback
  root: IntersectionObserverInit['root']
  targets: Element[]
  disconnected: boolean
}
let watchers: Watcher[] = []

afterEach(() => vi.unstubAllGlobals())

/** 관찰자의 콜백·root·관찰 요소를 기록하는 IntersectionObserver 를 건다. */
function stubObserver() {
  watchers = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly watcher: Watcher
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.watcher = { callback, root: options?.root, targets: [], disconnected: false }
        watchers.push(this.watcher)
      }
      observe(target: Element) {
        this.watcher.targets.push(target)
      }
      unobserve() {}
      disconnect() {
        this.watcher.disconnected = true
      }
      takeRecords() {
        return []
      }
    },
  )
}

/** 검색 결과 끝을 지켜보고 있는(끊지 않은) 관찰자. */
const endWatcher = () =>
  watchers.find((w) => !w.disconnected && w.targets.some((t) => t.getAttribute('data-testid') === 'g-member-search-more'))

/** 관찰자에게 「화면에 들어왔다」를 알린다. */
const intersect = (w: Watcher) =>
  w.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)

/** 결과 끝 푸터가 관찰되기를 기다린다. */
const waitForEnd = () =>
  waitFor(() => {
    const w = endWatcher()
    expect(w).toBeDefined()
    return w!
  })

/** 목록을 끝까지 내린다. */
async function reachEnd() {
  const watcher = await waitForEnd()
  await act(async () => intersect(watcher))
}

type Asked = { search: string; cursor: string | null }

/** 검색 요청의 검색어·커서를 기록하고 reply 로 답하는 연락처 목록. 검색어 없는 요청(화면 목록)은 빈 목록. */
function pagedReplies(reply: (req: Asked, n: number) => Response | Promise<Response>) {
  const asked: Asked[] = []
  const handler = http.get('/api/v1/contacts', ({ request }) => {
    const params = new URL(request.url).searchParams
    const search = params.get('search')
    if (!search) return HttpResponse.json(makePage([]))
    const req = { search, cursor: params.get('cursor') }
    asked.push(req)
    return reply(req, asked.length)
  })
  return { handler, asked, more: () => asked.filter((a) => a.cursor !== null) }
}

/** 다음 쪽이 더 있는 응답. */
const foundWithNext = (cursor: string, ...items: ReturnType<typeof member>[]) =>
  HttpResponse.json({ ...makePage(items), nextCursor: cursor, hasMore: true })

const kim1 = () => member({ id: 1, name: '김멤버' })
const kim2 = () => member({ id: 31, name: '김서른' })

test('결과 끝에 닿으면 다음 쪽을 이어 불러오고, 그 사람도 골라 저장한다 (WP-3352)', async () => {
  stubObserver()
  const adds: Recorded[] = []
  const { handler, asked } = pagedReplies(({ cursor }) => (cursor ? found(kim2()) : foundWithNext('c2', kim1())))
  const { user } = await open('/contacts', [
    handler,
    http.post('/api/v1/user-groups', () => HttpResponse.json(personalDetail({ id: 99, members: [] }), { status: 201 })),
    http.post('/api/v1/user-groups/99/members', async ({ request }) => {
      await record(adds, request)
      return HttpResponse.json(personalDetail({ id: 99 }))
    }),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-name'), { target: { value: '신규 그룹' } })
  typeSearch('김')
  const first = await screen.findByTestId('g-member-result-MEMBER-1')
  // 목록 자체가 스크롤하므로 그 상자를 root 로 지켜본다.
  expect((await waitForEnd()).root).toBe(first.parentElement)

  await reachEnd()
  const second = await screen.findByTestId('g-member-result-MEMBER-31')
  expect(asked.at(-1)).toEqual({ search: '김', cursor: 'c2' })
  expect(screen.getByTestId('g-member-result-MEMBER-1')).toBeInTheDocument()
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByTestId('g-member-search-more')).toBeNull()

  await user.click(second)
  await user.click(screen.getByTestId('g-save'))
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(adds.map((a) => a.body)).toEqual([{ targetType: 'MEMBER', targetId: 31 }])
})

test('첫 쪽에 다 들어오면 이어 불러오기 표시가 없다 (WP-3352)', async () => {
  const { handler } = pagedReplies(() => found(kim1()))
  await searchInNewGroup(handler)

  await screen.findByTestId('g-member-result-MEMBER-1')
  expect(screen.queryByTestId('g-member-search-more')).toBeNull()
})

test('다음 쪽을 받는 중 검색어를 바꾸면 늦은 응답이 섞이지 않고 새 검색도 이어 불러온다 (WP-3352)', async () => {
  stubObserver()
  const { promise, release } = gate()
  const { handler, asked } = pagedReplies(async ({ search, cursor }) => {
    if (search === '김') {
      if (!cursor) return foundWithNext('c2', kim1())
      await promise
      return found(kim2())
    }
    return cursor ? found(member({ id: 32, name: '이서른' })) : foundWithNext('d2', member({ id: 2, name: '이개발' }))
  })
  const spy = vi.spyOn(contactsApi, 'list')
  await searchInNewGroup(handler)
  await screen.findByTestId('g-member-result-MEMBER-1')
  await reachEnd()
  await waitFor(() => expect(asked).toHaveLength(2))
  const held = spy.mock.calls.findIndex(([params]) => params.search === '김' && params.cursor === 'c2')

  typeSearch('이')
  await screen.findByTestId('g-member-result-MEMBER-2')
  await releaseAndSettle(release, spy.mock.results[held].value as Promise<unknown>)
  expect(screen.queryByTestId('g-member-result-MEMBER-31')).toBeNull()

  await reachEnd()
  expect(await screen.findByTestId('g-member-result-MEMBER-32')).toBeInTheDocument()
  expect(asked.at(-1)).toEqual({ search: '이', cursor: 'd2' })
})

test('검색어를 바꾼 직후에는 앞 검색의 다음 쪽을 부르지 않는다 (WP-3352)', async () => {
  stubObserver()
  const { handler, more } = pagedReplies(() => foundWithNext('c2', kim1()))
  await searchInNewGroup(handler)
  await screen.findByTestId('g-member-result-MEMBER-1')
  const stale = await waitForEnd()

  typeSearch('이')
  expect(screen.queryByTestId('g-member-search-more')).toBeNull()
  // 끊기 전에 받아 둔 신호가 늦게 도는 경우.
  await act(async () => intersect(stale))
  await settleAbsence()
  expect(more()).toHaveLength(0)
})

test('끝에 닿은 신호가 겹쳐도 다음 쪽은 한 번만 부른다 (WP-3352)', async () => {
  stubObserver()
  const { handler, more } = pagedReplies(({ cursor }) => (cursor ? found(kim2()) : foundWithNext('c2', kim1())))
  await searchInNewGroup(handler)
  await screen.findByTestId('g-member-result-MEMBER-1')
  const watcher = await waitForEnd()

  await act(async () => {
    intersect(watcher)
    intersect(watcher)
  })
  await settleAbsence()
  expect(more()).toHaveLength(1)
  expect(await screen.findByTestId('g-member-result-MEMBER-31')).toBeInTheDocument()
})

test('다음 쪽이 실패하면 받은 목록을 두고 다시 시도한다 (WP-3352)', async () => {
  stubObserver()
  const { promise, release } = gate()
  let tries = 0
  const { handler, more } = pagedReplies(async ({ cursor }) => {
    if (!cursor) return foundWithNext('c2', kim1())
    if (++tries === 1) return failed()
    await promise
    return found(kim2())
  })
  const { user } = await searchInNewGroup(handler)
  await screen.findByTestId('g-member-result-MEMBER-1')

  await reachEnd()
  const retry = await screen.findByRole('button', { name: '불러오지 못했습니다 — 다시 시도' })
  expect(screen.getByTestId('g-member-result-MEMBER-1')).toBeInTheDocument()
  expect(screen.queryByTestId('g-member-search-error')).toBeNull()

  await user.click(retry)
  await waitFor(() => expect(more()).toHaveLength(2))
  expect(more().map((a) => a.cursor)).toEqual(['c2', 'c2'])
  expect(retry).toHaveTextContent('불러오는 중…')
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  await act(async () => { release() })
  expect(await screen.findByTestId('g-member-result-MEMBER-31')).toBeInTheDocument()
  // 누른 단추가 사라져도 초점이 목록 안에 남아, 다음 Tab 이 새로 온 사람으로 간다.
  expect(screen.getByTestId('g-member-result-MEMBER-1')).toHaveFocus()
})

test('두 쪽에 모두 온 사람은 한 번만 보인다 (WP-3352)', async () => {
  stubObserver()
  const { handler } = pagedReplies(({ cursor }) => (cursor ? found(kim1(), kim2()) : foundWithNext('c2', kim1())))
  await searchInNewGroup(handler)
  await screen.findByTestId('g-member-result-MEMBER-1')

  await reachEnd()
  await screen.findByTestId('g-member-result-MEMBER-31')
  expect(screen.getAllByTestId('g-member-result-MEMBER-1')).toHaveLength(1)
})

test('새 검색의 목록은 맨 위에서 시작한다 (WP-3352)', async () => {
  const { handler } = pagedReplies(({ search }) => (search === '김' ? found(kim1()) : found(kim2())))
  await searchInNewGroup(handler)
  const list = (await screen.findByTestId('g-member-result-MEMBER-1')).parentElement!
  list.scrollTop = 120

  typeSearch('이')
  const row = await screen.findByTestId('g-member-result-MEMBER-31')
  expect(row.parentElement!.scrollTop).toBe(0)
})

test('검색어를 바꿨다 되돌린 새 첫 쪽을 받는 동안에는 앞 목록의 다음 쪽을 부르지 않는다 (WP-3352)', async () => {
  stubObserver()
  const { promise, release } = gate()
  let firstPages = 0
  const { handler, asked } = pagedReplies(async ({ cursor }) => {
    if (cursor === 'c2') return foundWithNext('c3', kim2())
    if (cursor) return found(member({ id: 61, name: '김예순' }))
    if (++firstPages === 2) await promise
    return foundWithNext('c2', kim1())
  })
  await searchInNewGroup(handler)
  await screen.findByTestId('g-member-result-MEMBER-1')
  await reachEnd()
  await screen.findByTestId('g-member-result-MEMBER-31')

  // 디바운스 전에 되돌리면 앞 「김」 목록이 그대로 남은 채 새 첫 쪽을 부른다.
  typeSearch('이')
  typeSearch('김')
  await waitFor(() => expect(firstPages).toBe(2))
  await reachEnd()
  await settleAbsence()
  expect(asked.filter((a) => a.cursor === 'c3')).toHaveLength(0)

  await act(async () => { release() })
  await waitFor(() => expect(screen.queryByTestId('g-member-result-MEMBER-31')).toBeNull())
  await reachEnd()
  expect(await screen.findByTestId('g-member-result-MEMBER-31')).toBeInTheDocument()
  expect(asked.at(-1)).toEqual({ search: '김', cursor: 'c2' })
})

// ── 관리자 조직도 편집 ─────────────────────────────────────────────

// 일반 사용자는 조직도 헤더 ＋ 도, 조직도 노드의 하위 추가·수정·삭제 액션도 없다(읽기 전용).
test('비-admin: 조직도 헤더 + 버튼과 노드 편집 액션이 없다', async () => {
  const { user } = await open('/contacts', base())
  expect(screen.queryByTestId('org-create')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('group-node-10'))
  await screen.findByTestId('group-contact-view')
  expect(screen.queryByTestId('org-add-10')).not.toBeInTheDocument()
  expect(screen.queryByTestId('org-edit-10')).not.toBeInTheDocument()
  expect(screen.queryByTestId('org-delete-10')).not.toBeInTheDocument()
})

test('admin: 조직도 헤더에서 최상위 공유 그룹 생성(SHARED·parentId null)', async () => {
  const creates: Recorded[] = []
  const { user } = await open(
    '/contacts',
    [
      http.post('/api/v1/user-groups', async ({ request }) => {
        await record(creates, request)
        return HttpResponse.json(sharedDetail({ id: 98, name: '신규 본부', members: [] }), { status: 201 })
      }),
      ...base(),
    ],
    ADMIN,
  )
  await user.click(screen.getByTestId('org-create'))
  await saveName(user, '신규 본부')
  await waitFor(() => expect(screen.queryByTestId('group-form-dialog')).not.toBeInTheDocument())
  expect(creates[0].body).toMatchObject({ name: '신규 본부', visibility: 'SHARED', parentId: null })
})

// #803 — 이름 중복(400 「이미 존재하는 그룹 이름입니다」)은 토스트에 더해 이름 칸 인라인 오류로 보이고 창이 남는다.
test('admin: 최상위 공유 그룹 이름 중복(400) → 인라인 에러 + 다이얼로그 유지 (#803)', async () => {
  const { user } = await open(
    '/contacts',
    [
      http.post('/api/v1/user-groups', () =>
        HttpResponse.json({ message: '이미 존재하는 그룹 이름입니다: 테스트그룹A' }, { status: 400 }),
      ),
      ...base(),
    ],
    ADMIN,
  )
  await user.click(screen.getByTestId('org-create'))
  await saveName(user, '테스트그룹A')
  await waitFor(() =>
    expect(document.getElementById('g-name-error')).toHaveTextContent('이미 존재하는 그룹 이름입니다: 테스트그룹A'),
  )
  expect(screen.getByTestId('group-form-dialog')).toBeInTheDocument()
})

test('admin: 만들기 창 제목·설명이 연 단추의 그룹 종류와 같다 (WP-3265)', async () => {
  const { user } = await open('/contacts', base(), ADMIN)
  // 조직도 ＋
  await user.click(screen.getByTestId('org-create'))
  expect(await screen.findByRole('dialog', { name: '새 조직 그룹' })).toHaveAccessibleDescription('새 조직 그룹')
  await user.click(screen.getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  // 내 그룹 ＋ — 앞 창의 제목이 남지 않는다
  await user.click(screen.getByTestId('group-create'))
  expect(await screen.findByRole('dialog', { name: '새 그룹' })).toHaveAccessibleDescription('새 그룹')
})

// 행 ⋯ 「하위 조직 추가」도 조직 그룹 생성이다.
test('admin: 「하위 조직 추가」로 연 창도 「새 조직 그룹」이다 (WP-3265)', async () => {
  const { user } = await open('/contacts', base(), ADMIN)
  await user.click(screen.getByTestId('org-more-10'))
  await user.click(await screen.findByTestId('org-add-10'))
  expect(await screen.findByRole('dialog', { name: '새 조직 그룹' })).toHaveAccessibleDescription('새 조직 그룹')
})

test('admin: 조직 그룹 수정 창은 「그룹 수정」 그대로다 (WP-3265)', async () => {
  const { user } = await open('/contacts', base(), ADMIN)
  await user.click(screen.getByTestId('org-more-10'))
  await user.click(await screen.findByTestId('org-edit-10'))
  expect(await screen.findByRole('dialog', { name: '그룹 수정' })).toHaveAccessibleDescription('그룹 수정')
})

// WP-1870: 머리 + 단추는 아이콘만 있어 hover·focus 툴팁으로 이름을 보인다(실제 크기는 E2E @layout 「user-groups」 가 잰다).
test('WP-1870 그룹 추가 + 단추에 마우스를 올리면 툴팁 「새 그룹」', async () => {
  const { user } = await open('/contacts', base())
  const add = screen.getByTestId('group-create')
  await user.hover(add)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('새 그룹')
})

// 프로그램 초점(add.focus())은 가드가 막으려는 경우라 쓰지 않고 실제 Tab 으로 초점을 옮긴다.
// jsdom 은 :focus-visible 을 마우스·키보드로 가르지 못하므로 「프로그램 초점이면 툴팁 없음」은 E2E @input(user-groups)이 지킨다.
test('WP-1870 admin: 조직도 + 단추에 Tab 으로 초점을 옮기면 툴팁 「새 조직 그룹」', async () => {
  const { user } = await open('/contacts', base(), ADMIN)
  const add = screen.getByTestId('org-create')
  // 앞쪽 초점 대상 수는 화면 구성에 따라 달라 상한을 두고 Tab 을 되풀이한다.
  for (let i = 0; i < 50 && document.activeElement !== add; i++) await user.tab()
  expect(add).toHaveFocus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent('새 조직 그룹')
})

// WP-1937 — 삭제된 그룹 주소(404)의 안내에서 「전체 연락처 보기」를 누르면 ContactsPage 의 leaveGroup 으로 그룹 범위가 풀린다.
test('삭제된 그룹 주소에서 전체 연락처 보기를 누르면 그룹 범위가 풀린다 (WP-1937)', async () => {
  const { user, location } = await open('/contacts?group=99', [
    http.get('/api/v1/user-groups/99', () => new HttpResponse(null, { status: 404 })),
    ...base(),
  ])
  await screen.findByTestId('group-not-found')

  await user.click(screen.getByTestId('group-not-found-leave'))

  await waitFor(() => expect(screen.queryByTestId('group-not-found')).not.toBeInTheDocument())
  expect(location()).toBe('/contacts')
})

// ── GroupContactView 오류 분기(WP-1937) — 404 는 사유 + 전체 연락처 보기, 일시 오류는 다시 시도로 복구 ──────────

const URL77 = '/api/v1/user-groups/77'

test('404 면 사유와 전체 연락처 보기, 다시 시도는 없다', async () => {
  const onLeaveGroup = vi.fn()
  const { user } = renderScreen(
    <GroupContactView groupId={77} selected={null} onSelect={() => {}} onLeaveGroup={onLeaveGroup} />,
    { handlers: [http.get(URL77, () => HttpResponse.json({ message: 'not found' }, { status: 404 }))] },
  )
  const box = await screen.findByTestId('group-not-found')
  expect(box).toHaveTextContent('그룹을 찾을 수 없거나 볼 수 없습니다')
  expect(box).toHaveTextContent('삭제되었거나 볼 수 있는 권한이 없는 그룹입니다')
  // 스크린리더에 알려지도록 role=status 안에 사유가 있다.
  expect(screen.getByRole('status')).toHaveTextContent('그룹을 찾을 수 없거나 볼 수 없습니다')
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
  await user.click(screen.getByTestId('group-not-found-leave'))
  expect(onLeaveGroup).toHaveBeenCalledTimes(1)
})

test('404 에 onLeaveGroup 이 없으면 버튼을 그리지 않는다', async () => {
  renderScreen(<GroupContactView groupId={77} selected={null} onSelect={() => {}} />, {
    handlers: [http.get(URL77, () => HttpResponse.json({ message: 'not found' }, { status: 404 }))],
  })
  await screen.findByTestId('group-not-found')
  expect(screen.queryByTestId('group-not-found-leave')).toBeNull()
})

test('일시 오류는 다시 시도로 복구된다', async () => {
  let calls = 0
  const { user } = renderScreen(<GroupContactView groupId={77} selected={null} onSelect={() => {}} />, {
    handlers: [
      http.get(URL77, () => (++calls === 1 ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : HttpResponse.json(sharedDetail({ id: 77 })))),
    ],
  })
  const err = await screen.findByTestId('group-load-error')
  expect(err).toHaveTextContent('그룹을 불러오지 못했습니다')
  await user.click(screen.getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByTestId('group-member-MEMBER-2')).toBeInTheDocument()
})

test('404 그룹을 다시 부르는 동안에도 없음 안내를 유지한다 (WP-1937)', async () => {
  const { queryClient } = renderScreen(<GroupContactView groupId={77} selected={null} onSelect={() => {}} />, {
    handlers: [http.get(URL77, () => HttpResponse.json({ message: 'not found' }, { status: 404 }))],
  })
  await screen.findByTestId('group-not-found')
  // 다시 부르는 응답을 붙들어 둔다 — 그동안 쿼리는 pending(error 비움)이다.
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(
    http.get(URL77, async () => {
      await gate
      return HttpResponse.json({ message: 'not found' }, { status: 404 })
    }),
  )
  const refetch = queryClient.invalidateQueries({ queryKey: userGroupKeys.all })
  await waitFor(() => expect(queryClient.isFetching()).toBeGreaterThan(0))
  expect(screen.getByTestId('group-not-found')).toBeInTheDocument()
  expect(screen.queryByTestId('group-load-error')).toBeNull()
  release()
  await refetch
  expect(await screen.findByTestId('group-not-found')).toBeInTheDocument()
})

// WP-2746 — 구성원 찾기 결과 행의 이름은 말줄임(truncate)이라 긴 이름의 뒷부분이 잘린다 — 호버 title 로 전체 이름을 읽게 한다.
test('그룹 만들기 — 구성원 찾기 결과 행의 긴 이름에 title 이 붙는다 (WP-2746)', async () => {
  const longName = '매우긴이름을가진연락처' + '최종검토의견취합본'.repeat(8)
  const { user } = await open('/contacts', [
    http.get('/api/v1/contacts', ({ request }) =>
      HttpResponse.json(
        makePage(
          new URL(request.url).searchParams.get('search')
            ? [{ type: 'MEMBER', id: 1, name: longName, email: 'kim@example.com', title: null, organization: null, isFavorite: false }]
            : [],
        ),
      ),
    ),
    ...base(),
  ])
  await user.click(screen.getByTestId('group-create'))
  await screen.findByTestId('group-form-dialog')
  fireEvent.change(screen.getByTestId('g-member-search'), { target: { value: '매우긴' } })
  const row = await screen.findByTestId('g-member-result-MEMBER-1')
  expect(within(row).getByText(longName, { exact: false })).toHaveAttribute('title', longName)
})

// ── 조회 실패 안내 (WP-3054) ─────────────────────────────────────────────
// 실패를 「조직도가 없습니다」·「그룹이 없습니다」로 그리면 데이터가 사라진 것처럼 읽히므로 실패 안내와 다시 시도를 보인다.

/** 사이드바가 늘 부르는 목록·조직 후보 GET — 아래 조회 실패 테스트는 그룹 트리만 본다. */
const listHandlers = () => [
  http.get('/api/v1/contacts', () => HttpResponse.json(makePage([]))),
  http.get('/api/v1/contacts/facets', () => HttpResponse.json({ organizations: [], titles: [], organizationCounts: [] })),
]

/** 사이드바 영역 — 본문 목록의 「불러오는 중…」과 섞이지 않게 범위를 좁힌다. */
const sidebar = () => screen.findByRole('complementary', { name: '연락처 사이드바' })

test('user-groups 500 → 그룹 영역에 실패 안내 하나, 「없습니다」 없음', async () => {
  renderContacts('/contacts', {
    handlers: [http.get('/api/v1/user-groups', () => HttpResponse.json({ message: 'boom' }, { status: 500 })), ...listHandlers()],
  })
  expect(await screen.findByTestId('group-tree-error')).toHaveTextContent('조직도·내 그룹을 불러오지 못했습니다')
  // 한 요청의 실패라 알림·다시 시도는 하나뿐 — 화면 읽기 도구가 같은 실패를 두 번 읽지 않는다(WP-3054 리뷰 후속).
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: /다시 시도/ })).toHaveLength(1)
  expect(screen.queryByText('조직도가 없습니다')).toBeNull()
  expect(screen.queryByText('그룹이 없습니다')).toBeNull()
})

test('다시 시도 성공 → 목록 표시, 안내 사라짐', async () => {
  let calls = 0
  const { user } = renderContacts('/contacts', {
    handlers: [
      http.get('/api/v1/user-groups', () => {
        calls += 1
        if (calls === 1) return HttpResponse.json({ message: 'boom' }, { status: 500 })
        return HttpResponse.json(tree({ personal: [personalNode({ name: '내 팀' })] }))
      }),
      ...listHandlers(),
    ],
  })
  const error = await screen.findByTestId('group-tree-error')
  await user.click(within(error).getByRole('button', { name: /다시 시도/ }))
  expect(await screen.findByText('개발본부')).toBeInTheDocument()
  expect(screen.getByText('내 팀')).toBeInTheDocument()
  expect(screen.queryByTestId('group-tree-error')).toBeNull()
})

test('다시 시도도 실패 → 안내가 남고 초점이 단추에 있다', async () => {
  let calls = 0
  const { promise, release } = gate()
  const { user } = renderContacts('/contacts', {
    handlers: [
      http.get('/api/v1/user-groups', async () => {
        calls += 1
        if (calls >= 2) await promise
        return HttpResponse.json({ message: 'boom' }, { status: 500 })
      }),
      ...listHandlers(),
    ],
  })
  await clickRetryAndExpectErrorKept(user, 'group-tree-error', () => calls)
  await act(async () => { release() })
  await waitFor(() => expect(screen.getByTestId('group-tree-error-retry')).not.toHaveAttribute('aria-busy'))
  expect(screen.getByTestId('group-tree-error')).toBeInTheDocument()
})

test('성공 + 빈 목록 → 「없습니다」, 안내 없음', async () => {
  renderContacts('/contacts', { handlers: [emptyTree(), ...listHandlers()] })
  expect(await screen.findByText('조직도가 없습니다')).toBeInTheDocument()
  expect(screen.getByText('그룹이 없습니다')).toBeInTheDocument()
  expect(screen.queryByTestId('group-tree-error')).toBeNull()
})

test('조회 중에는 조직도·내 그룹 두 칸 모두 「불러오는 중…」', async () => {
  const { promise, release } = gate()
  renderContacts('/contacts', {
    handlers: [
      http.get('/api/v1/user-groups', async () => {
        await promise
        return HttpResponse.json({ shared: [], personal: [] })
      }),
      ...listHandlers(),
    ],
  })
  const aside = await sidebar()
  await waitFor(() => expect(within(aside).getAllByText('불러오는 중…')).toHaveLength(2))
  expect(within(aside).queryByText('그룹이 없습니다')).toBeNull()
  await act(async () => { release() })
  expect(await within(aside).findByText('그룹이 없습니다')).toBeInTheDocument()
})
