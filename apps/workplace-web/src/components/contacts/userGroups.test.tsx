// 연락처 사용자 그룹·조직도(사이드바 GroupTree + 본문 GroupContactView) — 화면 테스트(WP-971, WP-995, WP-966).
// 그룹·멤버 행 선택 표시, 그룹 선택 중 꺼진 퀵필터, 접기·수정·삭제 버튼 이름, 개인/공유 그룹 생성·수정·하위 추가·삭제 payload,
// 관리자 전용 노출, 400/409 오류 토스트·인라인 오류는 브라우저 없이 판정되므로 e2e/pages/contacts/user-groups.spec.ts 에서 옮겼다.
// 조직도 선택 → 트리·직속 멤버 배선(@wiring)과 긴 이름이 창 폭을 넘지 않는 것(@layout)은 그 E2E 가 지킨다.
// 사이드바 트리와 본문 그룹 뷰가 URL ?group 으로 이어지므로 모듈 레이아웃 + ContactsPage 를 renderScreen 으로 띄운다(testkit-b8).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { expect, test, vi } from 'vitest'

import type { AuthContextValue } from '@/hooks/auth-context-value'
import { userGroupKeys } from '@/hooks/queries/userGroupKeys'
import { ADMIN, emptyTree, record, type Recorded, renderContacts } from '@/test/kits/contacts/testkit-b8'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'

import { page as makePage } from '../../../e2e/factories/contacts.factory'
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
  http.get('/api/v1/contacts/facets', () => HttpResponse.json({ organizations: [], titles: [] })),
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
