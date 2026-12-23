// 설정 › 구성원 목록(/settings/users)과 「구성원 추가」 대화상자 — 화면 컴포넌트 테스트(WP-971, WP-995).
// 추가 폼 → POST payload, 취소 뒤 초기화, 계속 추가, 같은 틱 두 번 클릭 1회 요청, 서버 필드 오류 우선, zod 아이디 규칙,
// SSO 켜짐/꺼짐에 따른 로그인 방식, 아이디·이메일 보조 줄, 다음 페이지 실패 → 다시 시도는 브라우저 없이 판정되므로
// e2e/pages/admin/member-add.spec.ts · member-add-sso.spec.ts · settings-list-infinite-scroll.spec.ts 에서 옮겼다.
// 설정 사이드바의 워크스페이스 관리 항목 순서(admin-sidebar.spec.ts)도 여기서 본다 — 구성원 화면 옆에 놓이는 사이드바라 한 파일에 모았다.
// 사람만 요청·「구분」 열 없음(WP-1075)도 여기서 본다. E2E 에 남는 것: 목록 배선(user-list-kind.spec.ts @wiring), 스크롤로 다음 페이지 이어 붙이기(@layout).
// 대화상자·푸터가 목록 화면 안에 있어 UserListPage 를 renderScreen 으로 띄운다(앱 셸·라우트는 거치지 않는다).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import { SettingsSidebar } from '@/components/layout/SettingsSidebar'
import { PASSWORD_HINT } from '@/lib/validations/user'
import { controlIntersection } from '@/test/kits/layout'
import { myPermissionsHandler } from '@/test/msw/myPermissionsHandler'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'

import { createUserListItem } from '../../../e2e/factories/auth.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'
import UserListPage from './UserListPage'

// 행마다 달린 UserAvatar 의 렌더 횟수를 센다 — 실제 컴포넌트를 그대로 그리되 호출 수만 센다(WP-2622).
const { avatarRenders } = vi.hoisted(() => ({ avatarRenders: vi.fn() }))
vi.mock('@/components/users/UserAvatar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/users/UserAvatar')>()
  return {
    ...actual,
    UserAvatar: (props: React.ComponentProps<typeof actual.UserAvatar>) => {
      avatarRenders()
      return actual.UserAvatar(props)
    },
  }
})

/** 역할 필터 옵션(GET /roles, WP-2633) — 목록 화면이 늘 부르므로 모든 화면 테스트에 깐다. AGENT 는 옵션에서 빠져야 한다. */
const ROLES = [
  { id: 1, name: 'ADMIN', description: null, isSystem: true, grantsAdmin: true },
  { id: 2, name: 'USER', description: null, isSystem: true, grantsAdmin: false },
  { id: 3, name: 'PROJECT_MANAGER', description: null, isSystem: false, grantsAdmin: false },
  { id: 4, name: 'AGENT', description: null, isSystem: true, grantsAdmin: false },
]
const rolesHandler = http.get('/api/v1/roles', () => HttpResponse.json(ROLES))
const renderUserList: typeof renderScreen = (ui, options) =>
  // 기본은 ADMIN — 권한 조회 없이 모든 단추가 보인다. 권한별 판정은 아래 WP-3109 테스트가 auth 를 바꿔 따로 본다.
  renderScreen(ui, { auth: { isAdmin: true }, ...options, handlers: [...(options?.handlers ?? []), rolesHandler] })

const sso = (enabled: boolean) => ({ available: true, enabled, adminConsentUrl: null, passwordlessMemberCount: 0 })

const created = (n: number) => ({
  userId: n,
  username: `user${n}`,
  name: `사용자${n}`,
  email: null,
  role: 'USER',
  status: 'ACTIVE',
})

/**
 * 목록(빈 페이지)·SSO 설정·구성원 생성 API. POST 본문은 posts 에 모은다.
 * postResponse 로 응답을 바꾼다(기본 201). delayMs 는 경합 재현용 지연.
 */
function memberApi(opts: { ssoEnabled?: boolean; postResponse?: () => Response; delayMs?: number } = {}) {
  const posts: unknown[] = []
  const handlers = [
    http.get('/api/v1/users', () => HttpResponse.json(createPageResponse([]))),
    http.get('/api/v1/admin/sso', () => HttpResponse.json(sso(opts.ssoEnabled ?? false))),
    http.post('/api/v1/users', async ({ request }) => {
      posts.push(await request.json())
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
      return opts.postResponse ? opts.postResponse() : HttpResponse.json(created(posts.length), { status: 201 })
    }),
  ]
  return { posts, handlers }
}

/** 목록을 띄우고 「구성원 추가」 대화상자를 연다. */
async function openAddDialog(opts: Parameters<typeof memberApi>[0] = {}) {
  const api = memberApi(opts)
  const view = renderUserList(<UserListPage />, { path: '/settings/users', handlers: api.handlers })
  await view.user.click(await screen.findByRole('button', { name: '구성원 추가' }))
  await screen.findByTestId('add-member-submit')
  return { ...view, posts: api.posts }
}

/** 사용자 둘(같은값·다른값)을 주는 목록 핸들러 */
const twoMembers = () => [
  http.get('/api/v1/users', () =>
    HttpResponse.json(
      createPageResponse([
        createUserListItem({ id: 1, name: '같은값', username: 'same@example.com', email: 'same@example.com' }),
        createUserListItem({ id: 2, name: '다른값', username: 'diff', email: 'diff@example.com' }),
      ]),
    ),
  ),
]

type User = ReturnType<typeof renderScreen>['user']

/** 칸에 값을 붙여 넣는다(키 하나하나는 의미가 없다). */
async function fill(user: User, testId: string, value: string) {
  await user.click(screen.getByTestId(testId))
  await user.paste(value)
}

/** 비밀번호 구성원 기본 입력 — 아이디·이름·비밀번호. */
async function fillMember(user: User, username: string, name: string) {
  await fill(user, 'add-member-username', username)
  await fill(user, 'add-member-name', name)
  await fill(user, 'add-member-password', 'Password123')
}

test('구성원 추가 — 아이디·이메일·이름·역할이 그대로 전송되고 대화상자가 닫힌다', async () => {
  const { user, posts } = await openAddDialog()
  await fill(user, 'add-member-username', 'jane@acme.com')
  await fill(user, 'add-member-email', 'jane@acme.com')
  await fill(user, 'add-member-name', '김제인')
  await fill(user, 'add-member-password', 'Password123')
  await user.click(screen.getByTestId('add-member-submit'))

  await waitFor(() => expect(screen.queryByTestId('add-member-submit')).not.toBeInTheDocument())
  expect(posts).toHaveLength(1)
  expect(posts[0]).toMatchObject({ username: 'jane@acme.com', email: 'jane@acme.com', name: '김제인', role: 'USER' })
})

test('취소하고 다시 열면 이전 입력값·역할 선택이 남지 않는다', async () => {
  const { user } = await openAddDialog()
  await fill(user, 'add-member-username', 'leftover@acme.com')
  await fill(user, 'add-member-email', 'leftover@acme.com')
  await fill(user, 'add-member-name', '잔여값')
  await fill(user, 'add-member-password', 'Password123')
  await user.click(screen.getByTestId('add-member-role-admin'))
  await user.click(screen.getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByTestId('add-member-submit')).not.toBeInTheDocument())

  await user.click(screen.getByRole('button', { name: '구성원 추가' }))
  expect(await screen.findByTestId('add-member-username')).toHaveValue('')
  expect(screen.getByTestId('add-member-email')).toHaveValue('')
  expect(screen.getByTestId('add-member-name')).toHaveValue('')
  expect(screen.getByTestId('add-member-password')).toHaveValue('')
  expect(screen.getByTestId('add-member-role-user')).toBeChecked()
})

test('계속 추가를 켜면 저장해도 대화상자가 남고 폼만 비워져, 두 번째 구성원도 이어서 추가된다 (#593)', async () => {
  const { user, posts } = await openAddDialog()
  await user.click(screen.getByTestId('add-member-keep-open'))

  await fillMember(user, 'user1@acme.com', '사용자1')
  await user.click(screen.getByTestId('add-member-submit'))
  await waitFor(() => expect(posts).toHaveLength(1))
  await waitFor(() => expect(screen.getByTestId('add-member-username')).toHaveValue(''))
  expect(screen.getByTestId('add-member-name')).toHaveValue('')
  expect(screen.getByTestId('add-member-password')).toHaveValue('')
  // 체크박스가 form reset 에 반응해 풀리던 결함 — 체크가 남아 있어야 두 번째 저장에도 닫히지 않는다.
  expect(screen.getByTestId('add-member-keep-open')).toBeChecked()

  await fillMember(user, 'user2@acme.com', '사용자2')
  await user.click(screen.getByTestId('add-member-submit'))
  await waitFor(() => expect(posts).toHaveLength(2))
  await waitFor(() => expect(screen.getByTestId('add-member-username')).toHaveValue(''))
  expect(screen.getByTestId('add-member-submit')).toBeInTheDocument()
})

test('추가 버튼을 같은 틱에 두 번 눌러도 생성 요청은 1번만 나간다 (#583)', async () => {
  const { user, posts } = await openAddDialog({ delayMs: 100 })
  await fillMember(user, 'dupe@acme.com', '중복테스트')
  // isPending 리렌더 전 두 번째 클릭 — fireEvent 는 클릭마다 다시 그려 disabled 에 막히므로 원시 이벤트를 연달아 보낸다.
  const submit = screen.getByTestId('add-member-submit')
  act(() => {
    submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await waitFor(() => expect(screen.queryByTestId('add-member-submit')).not.toBeInTheDocument())
  expect(posts).toHaveLength(1)
})

test('서버 검증 오류는 최상위 message 대신 errors 필드 맵의 메시지를 보인다 (#580)', async () => {
  const { user } = await openAddDialog({
    postResponse: () =>
      HttpResponse.json(
        { message: 'Validation failed', errors: { username: '아이디는 공백일 수 없습니다.' } },
        { status: 400 },
      ),
  })
  await fillMember(user, 'validlookingbutrejected@acme.com', '테스트')
  await user.click(screen.getByTestId('add-member-submit'))

  expect(await screen.findByTestId('add-member-error')).toHaveTextContent('아이디는 공백일 수 없습니다.')
  expect(screen.getByTestId('add-member-error')).not.toHaveTextContent('Validation failed')
})

test('아이디 중복 오류는 아이디를 고치면 사라지고, 이름을 비워 막힌 재제출에도 되살아나지 않는다 (WP-1558)', async () => {
  const { user, posts } = await openAddDialog({
    postResponse: () => HttpResponse.json({ message: '이미 사용 중인 아이디입니다.' }, { status: 409 }),
  })
  await fillMember(user, 'dup@acme.com', '중복')
  await user.click(screen.getByTestId('add-member-submit'))
  expect(await screen.findByTestId('add-member-error')).toHaveTextContent('이미 사용 중인 아이디입니다.')

  // 제출 전, 아이디를 고치기만 해도 옛 서버 오류가 사라진다.
  await user.clear(screen.getByTestId('add-member-username'))
  await fill(user, 'add-member-username', 'new@acme.com')
  expect(screen.queryByTestId('add-member-error')).not.toBeInTheDocument()

  // 이름을 비워 추가 — 클라이언트 검증이 막아 칸 오류만 보이고 서버 오류 문구는 없다.
  await user.clear(screen.getByTestId('add-member-name'))
  await user.click(screen.getByTestId('add-member-submit'))
  expect(await screen.findByText('이름을 입력하세요')).toBeInTheDocument()
  expect(screen.queryByText('이미 사용 중인 아이디입니다.')).not.toBeInTheDocument()
  expect(posts).toHaveLength(1)
})

test('비밀번호 구성원도 이메일이 아닌 아이디는 클라이언트 검증에서 막혀 전송되지 않는다 (WP-181)', async () => {
  const { user, posts } = await openAddDialog()
  await fillMember(user, 'max.lee', '맥스')
  await user.click(screen.getByTestId('add-member-submit'))

  expect(await screen.findByText('아이디는 이메일 형식이어야 합니다')).toBeInTheDocument()
  expect(posts).toEqual([])
})

test('초기 비밀번호 규칙은 칸 아래에 늘 보이고, 어긋난 규칙은 한 번에 모두 알린다 (WP-3248)', async () => {
  const { user, posts } = await openAddDialog()
  const password = screen.getByTestId('add-member-password')
  expect(screen.getByText(PASSWORD_HINT)).toBeInTheDocument()
  expect(password).not.toHaveAttribute('placeholder')
  expect(password).toHaveAttribute('aria-describedby', 'member-password-hint')

  await fill(user, 'add-member-username', 'jane@acme.com')
  await fill(user, 'add-member-name', '김제인')
  await fill(user, 'add-member-password', 'ab')
  await user.click(screen.getByTestId('add-member-submit'))

  expect(await screen.findByRole('alert')).toHaveTextContent(
    '비밀번호는 8자 이상이어야 합니다. 대문자·숫자를 각각 1자 이상 포함해야 합니다',
  )
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(screen.getByText(PASSWORD_HINT)).toBeInTheDocument()
  expect(password).toHaveAttribute('aria-describedby', 'member-password-hint member-password-error')
  expect(posts).toEqual([])
})

test('SSO 가 켜져 있으면 SSO 전용이 기본이고, 비밀번호 없이 아이디·이름·역할만 보낸다 (WP-48)', async () => {
  const { user, posts } = await openAddDialog({ ssoEnabled: true })
  expect(await screen.findByLabelText('SSO 전용 (비밀번호 없음)')).toBeChecked()
  expect(screen.queryByTestId('add-member-password')).not.toBeInTheDocument()
  expect(screen.getByText('회사 계정 주소(이메일)를 입력하세요.')).toBeInTheDocument()

  await fill(user, 'add-member-username', 'hong@acme.com')
  await fill(user, 'add-member-name', '홍')
  await user.click(screen.getByTestId('add-member-submit'))

  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0]).toEqual({ username: 'hong@acme.com', name: '홍', role: 'USER' })
})

test('SSO 가 꺼져 있으면 로그인 방식 선택이 없고 비밀번호 칸이 보인다', async () => {
  await openAddDialog({ ssoEnabled: false })
  expect(screen.queryByText('로그인 방식')).not.toBeInTheDocument()
  expect(screen.getByTestId('add-member-password')).toBeInTheDocument()
})

test('아이디는 이름 아래 보조 줄에 보이고, 이메일은 아이디와 다를 때만 덧붙는다 (WP-182)', async () => {
  renderUserList(<UserListPage />, { path: '/settings/users', handlers: twoMembers() })
  const same = (await screen.findByRole('link', { name: '같은값' })).closest('tr')!
  // 아이디·이메일 별도 열은 없다.
  expect(screen.queryByRole('columnheader', { name: '아이디' })).not.toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: '이메일' })).not.toBeInTheDocument()
  expect(within(same).getByTestId('user-list-username')).toHaveTextContent(/^same@example\.com$/)
  const diff = screen.getByRole('link', { name: '다른값' }).closest('tr')!
  expect(within(diff).getByTestId('user-list-username')).toHaveTextContent('diff · diff@example.com')
})

// 다이얼로그 열림 상태를 페이지가 들면 「구성원 추가」 클릭이 행 전체(행마다 UserAvatar)를 다시 그려 행 수에 비례해 느려진다(WP-2622).
// 상태를 작은 컴포넌트가 들어 목록 행은 그대로 둔다.
test('userList_openAddMemberDialog_doesNotRerenderRows — 구성원 추가를 눌러 다이얼로그를 열어도 목록 행을 다시 그리지 않는다 (WP-2622)', async () => {
  const { user } = renderUserList(<UserListPage />, {
    path: '/settings/users',
    handlers: [...twoMembers(), http.get('/api/v1/admin/sso', () => HttpResponse.json(sso(false)))],
  })
  await screen.findByRole('link', { name: '같은값' })
  // 첫 조회가 끝나 총 인원이 보일 때까지 기다린 뒤 센다
  await screen.findByTestId('user-list-total')
  avatarRenders.mockClear()

  await user.click(screen.getByRole('button', { name: '구성원 추가' }))
  await screen.findByTestId('add-member-submit')

  expect(avatarRenders).not.toHaveBeenCalled()
})

test('구성원 이름이 상세 링크이고 행에는 tabindex·aria-label 이 없다 (WP-2529)', async () => {
  // 키보드·스크린 리더 진입점은 이름 링크 — 행은 포커스 대상이 아니다(RoleListPage 와 같은 방식)
  renderUserList(<UserListPage />, { path: '/settings/users', handlers: twoMembers() })
  const link = await screen.findByRole('link', { name: '같은값' })
  expect(link).toHaveAttribute('href', '/settings/users/1')
  const row = link.closest('tr')!
  expect(row).not.toHaveAttribute('tabindex')
  expect(row).not.toHaveAttribute('aria-label')
  expect(link).toHaveClass('focus-visible:ring-2')
})

test('이름 링크 클릭은 상세로 한 번만 이동한다 (WP-2529)', async () => {
  const { user, location } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: twoMembers() })
  const link = await screen.findByRole('link', { name: '같은값' })
  const before = window.history.length
  await user.click(link)
  await waitFor(() => expect(location()).toBe('/settings/users/1'))
  // 링크 클릭이 행 onClick 과 겹쳐 두 번 이동하지 않는다
  expect(window.history.length - before).toBe(1)
})

test('구성원 이름 링크를 ctrl 클릭하면 행 클릭으로 이동하지 않는다 (WP-2529)', async () => {
  // ctrl 클릭은 브라우저가 새 탭으로 여는 동작 — 행 onClick 이 끼어들어 현재 탭이 이동하면 안 된다
  const { user, location } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: twoMembers() })
  const link = await screen.findByRole('link', { name: '같은값' })
  await user.keyboard('{Control>}')
  await user.click(link)
  await user.keyboard('{/Control}')
  expect(location()).toBe('/settings/users')
})

test('상태 칸을 눌러도 행 클릭으로 상세로 이동한다 (WP-2529)', async () => {
  const { user, location } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: twoMembers() })
  const row = (await screen.findByRole('link', { name: '다른값' })).closest('tr')!
  await user.click(within(row).getByText('활성'))
  await waitFor(() => expect(location()).toBe('/settings/users/2'))
})

test('다음 페이지가 실패하면 받은 행은 남고 「다시 시도」가 나오며, 자동 로드는 멈추고 누르면 이어 붙는다 (WP-182)', async () => {
  // 교차는 레이아웃이라 jsdom 이 재지 못한다 — sentinel 이 보였다고 테스트가 직접 알린다(스크롤 자체는 E2E @layout).
  const io = controlIntersection()

  const members = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) =>
      createUserListItem({ id: from + i, name: `구성원 ${from + i}`, username: `user${from + i}@example.com`, email: `user${from + i}@example.com` }),
    )
  const pages = [members(1, 50), members(1001, 2)]
  let allowSecond = false
  let secondRequests = 0
  const { user } = renderUserList(<UserListPage />, {
    path: '/settings/users',
    handlers: [
      http.get('/api/v1/users', ({ request }) => {
        const n = Number(new URL(request.url).searchParams.get('page') ?? 0)
        if (n === 1) {
          secondRequests += 1
          if (!allowSecond) return HttpResponse.json({}, { status: 500 })
        }
        return HttpResponse.json(createPageResponse(pages[n] ?? [], { page: n, size: 50, totalElements: 52, totalPages: 2 }))
      }),
    ],
  })
  await screen.findByRole('link', { name: '구성원 1' })
  expect(screen.getByTestId('user-list-total')).toHaveTextContent('총 52명')
  // 페이지 번호 버튼(1·2…) 대신 무한 스크롤.
  expect(screen.queryByRole('button', { name: '2' })).not.toBeInTheDocument()

  const retry = await io.setUntil(() => screen.getByRole('button', { name: '불러오지 못했습니다 — 다시 시도' }))
  // 다음 페이지 실패가 이미 받은 행을 오류 화면으로 덮지 않는다(첫 페이지 실패만 오류 행).
  expect(screen.getByRole('link', { name: '구성원 1' })).toBeInTheDocument()
  expect(screen.queryByText('데이터를 불러오는데 실패했습니다.')).not.toBeInTheDocument()
  // 실패 뒤엔 sentinel 이 다시 보여도 요청을 다시 보내지 않는다(실패 요청 무한 반복 방지).
  expect(secondRequests).toBe(1)
  // 잘못 다시 지켜본다면 그 지켜보기가 붙을 틈을, 요청을 다시 보낸다면 서버에 닿을 틈을 준 뒤에 센다(WP-3288).
  await settleAbsence(50)
  io.set(() => true)
  await settleAbsence(50)
  expect(secondRequests).toBe(1)

  allowSecond = true
  await user.click(retry)
  expect(await screen.findByRole('link', { name: '구성원 1002' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '불러오지 못했습니다 — 다시 시도' })).not.toBeInTheDocument()
})


test('설정 사이드바 워크스페이스 관리 그룹은 구성원 → 에이전트 → AI 현황 → AI 정책 → 역할 → SSO → 휴무일 → 감사 로그 순이다', async () => {
  // 실행 환경은 에이전트 화면의 탭(WP-1281)이라 사이드바에 따로 없다.
  // 관리자에게만 그려지는 그룹 — 노트 공유는 WP-887 에서 「앱 설정 › 노트」로 옮겼다.
  renderScreen(<SettingsSidebar />, { path: '/settings/users', auth: { isAdmin: true } })
  const group = await screen.findByTestId('settings-admin-group')
  expect(within(group).getAllByRole('link').map((link) => link.textContent?.trim())).toEqual([
    '구성원',
    '에이전트',
    'AI 현황',
    // WP-3368 AI 정책
    'AI 정책',
    '역할',
    'SSO',
    // 회사 휴무일 관리(WP-3037)
    '휴무일',
    '감사 로그',
    '도움말 측정',
  ])
})

test('구성원 목록은 사람만(kind=HUMAN) 요청하고, 모두 사람이라 「구분」 열이 없다 (WP-1075)', async () => {
  const kinds: (string | null)[] = []
  renderUserList(<UserListPage />, {
    path: '/settings/users',
    handlers: [
      http.get('/api/v1/users', ({ request }) => {
        kinds.push(new URL(request.url).searchParams.get('kind'))
        return HttpResponse.json(createPageResponse([createUserListItem({ id: 1, name: '사람1', username: 'p1' })]))
      }),
    ],
  })
  await screen.findByRole('link', { name: '사람1' })
  expect(kinds).toEqual(['HUMAN'])
  expect(screen.queryByRole('columnheader', { name: '구분' })).not.toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: '상태' })).toBeInTheDocument()
})

// WP-2613: 검색 결과 인원을 스크린리더에 공지한다(ResultStatus, WP-1943 관례).
function renderUsersWithTotal(total: () => number, status = 200, hits = { n: 0 }) {
  return renderUserList(<UserListPage />, {
    path: '/settings/users',
    handlers: [
      http.get('/api/v1/users', () => {
        hits.n += 1
        return status === 200
          ? HttpResponse.json(
              createPageResponse(total() === 0 ? [] : [createUserListItem({ id: 1, name: '사람1', username: 'p1' })], {
                totalElements: total(),
              }),
            )
          : new HttpResponse(null, { status })
      }),
    ],
  })
}

test('구성원 목록 — 첫 진입에는 공지하지 않고, 검색 결과가 오면 「총 N명」을 공지한다 (WP-2613)', async () => {
  let total = 9
  const { user } = renderUsersWithTotal(() => total)
  await screen.findByTestId('user-list-total')
  expect(screen.getByTestId('user-list-result-status')).toBeEmptyDOMElement()
  total = 3
  await user.click(screen.getByPlaceholderText('이름 또는 아이디로 검색...'))
  await user.paste('사람')
  await waitFor(() => expect(screen.getByTestId('user-list-result-status')).toHaveTextContent('총 3명'))
})

test('구성원 목록 — 검색 결과가 0명이면 「검색 결과가 없습니다.」를 공지한다 (WP-2613)', async () => {
  let total = 2
  const { user } = renderUsersWithTotal(() => total)
  await screen.findByTestId('user-list-total')
  total = 0
  await user.click(screen.getByPlaceholderText('이름 또는 아이디로 검색...'))
  await user.paste('없는사람')
  await waitFor(() => expect(screen.getByTestId('user-list-result-status')).toHaveTextContent('검색 결과가 없습니다.'))
})

test('구성원 목록 — 조회가 실패하면 공지하지 않는다 (WP-2613)', async () => {
  const hits = { n: 0 }
  const { user } = renderUsersWithTotal(() => 1, 500, hits)
  await screen.findByText('데이터를 불러오는데 실패했습니다.')
  await user.click(screen.getByPlaceholderText('이름 또는 아이디로 검색...'))
  await user.paste('x')
  // 실패 문구는 첫 요청 때부터 떠 있어 문구만 기다리면 검색 요청 전에 지나간다 — 두 번째 요청이 실제로 나가 실패할 때까지 기다린다.
  await waitFor(() => expect(hits.n).toBeGreaterThanOrEqual(2))
  // ResultStatus 는 한 틱(setTimeout 0) 뒤에 채우므로, 그 틱이 지난 뒤에도 비어 있는지 본다(가드를 지우면 여기서 채워진다).
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.getByTestId('user-list-result-status')).toBeEmptyDOMElement()
})

test('구성원 목록 — 캐시된 검색어로 돌아오면 옛 건수가 아니라 다시 불러온 새 건수를 공지한다 (WP-2613 리뷰 후속)', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    let total = 9
    const { user } = renderUsersWithTotal(() => total)
    await screen.findByTestId('user-list-total')
    const box = screen.getByPlaceholderText('이름 또는 아이디로 검색...')
    await user.click(box)
    await user.paste('사람')
    total = 3
    await waitFor(() => expect(screen.getByTestId('user-list-result-status')).toHaveTextContent('총 3명'))
    // 첫 조회(빈 검색어)의 캐시가 남은 채 돌아오고, 그 사이 서버 건수가 바뀌었다 — 옛 9명이 아니라 새 값을 알려야 한다.
    // 구성원 목록 캐시는 30초 동안 신선하다 — 시계만 앞당겨 낡은 캐시로 만들어, 돌아올 때 캐시를 보이며 다시 불러오게 한다.
    vi.setSystemTime(Date.now() + 60_000)
    total = 5
    await user.clear(box)
    await waitFor(() => expect(screen.getByTestId('user-list-result-status')).toHaveTextContent('총 5명'))
  } finally {
    vi.useRealTimers()
  }
})

// WP-2633: 역할 열·역할 필터 — 관리자 전용 /users 를 읽어 행마다 역할 배지를 보이고, 역할로 거른다.
/** 요청 쿼리를 모으는 /users 목록 핸들러 — 역할 필터가 걸리면 그 역할의 사람만 준다. */
function rolesUsersApi(rows: ReturnType<typeof createUserListItem>[]) {
  const queries: URLSearchParams[] = []
  const handler = http.get('/api/v1/users', ({ request }) => {
    const q = new URL(request.url).searchParams
    queries.push(q)
    const roleId = q.get('roleId')
    const hit = rows.filter((r) => (roleId ? r.roles.some((x) => String(x.id) === roleId) : true))
    return HttpResponse.json(createPageResponse(hit, { totalElements: hit.length }))
  })
  return { queries, handler }
}

const ROLE_ROWS = [
  createUserListItem({ id: 1, name: '박서연', username: 'seoyeon', roles: ROLES.slice(0, 3).map(({ id, name }) => ({ id, name })).concat({ id: 5, name: 'AUDITOR' }) }),
  createUserListItem({ id: 2, name: '김하나', username: 'hana', roles: [{ id: 2, name: 'USER' }] }),
  createUserListItem({ id: 3, name: '이없음', username: 'none', roles: [] }),
]

test('역할 열 — 역할 이름 배지를 2개까지 보이고 넘치면 +N(나머지 이름은 aria-label), 역할이 없으면 「없음」 (WP-2633)', async () => {
  const api = rolesUsersApi(ROLE_ROWS)
  renderUserList(<UserListPage />, { path: '/settings/users', handlers: [api.handler] })
  await screen.findByRole('link', { name: '박서연' })
  expect(screen.getByRole('columnheader', { name: '역할' })).toBeInTheDocument()

  // 행마다 데스크톱 열과 모바일 줄 두 곳에 같은 배지가 있다(CSS 로 한쪽만 보인다) — 첫 행의 열 쪽을 본다.
  const rows = screen.getAllByRole('row').slice(1)
  const first = within(rows[0]).getAllByTestId('user-list-roles')[0]
  expect(within(first).getByText('ADMIN')).toBeInTheDocument()
  expect(within(first).getByText('USER')).toBeInTheDocument()
  expect(within(first).queryByText('PROJECT_MANAGER')).not.toBeInTheDocument()
  expect(within(first).getByLabelText('역할 2개 더: PROJECT_MANAGER, AUDITOR')).toHaveTextContent('+2')

  expect(within(within(rows[1]).getAllByTestId('user-list-roles')[0]).queryByText(/^\+/)).not.toBeInTheDocument()
  expect(within(rows[2]).getAllByText('없음').length).toBeGreaterThan(0)
  // 모바일(md 미만)은 이름 아래 줄에도 같은 배지가 있다 — 이름 칸 안에 배지 줄이 한 번 더 있다
  expect(within(rows[0]).getAllByTestId('user-list-roles')).toHaveLength(2)
})

test('+N 배지를 눌러도 행 클릭(상세 이동)으로 번지지 않는다 — 터치에서 툴팁을 보려는 동작 (WP-2633)', async () => {
  const api = rolesUsersApi(ROLE_ROWS)
  const { user, location } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: [api.handler] })
  await screen.findByRole('link', { name: '박서연' })
  const rows = screen.getAllByRole('row').slice(1)
  const more = within(within(rows[0]).getAllByTestId('user-list-roles')[0]).getByLabelText('역할 2개 더: PROJECT_MANAGER, AUDITOR')
  await user.click(more)
  expect(location()).toBe('/settings/users')
})

test('역할 필터 — 옵션에서 AGENT 가 빠지고, 고르면 roleId 로 요청해 총 인원·칩이 따라가며, 칩 × 로 전체로 돌아온다 (WP-2633)', async () => {
  const api = rolesUsersApi(ROLE_ROWS)
  const { user } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: [api.handler] })
  await screen.findByRole('link', { name: '박서연' })
  expect(screen.getByTestId('user-list-total')).toHaveTextContent('총 3명')

  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-role'))
  expect(await screen.findByTestId('facet-value-role-3')).toBeInTheDocument()
  expect(screen.queryByTestId('facet-value-role-4')).not.toBeInTheDocument() // AGENT
  await user.click(screen.getByTestId('facet-value-role-2')) // USER
  await user.keyboard('{Escape}')

  await waitFor(() => expect(api.queries.at(-1)?.get('roleId')).toBe('2'))
  await waitFor(() => expect(screen.getByTestId('user-list-total')).toHaveTextContent('총 2명'))
  expect(screen.queryByRole('link', { name: '이없음' })).not.toBeInTheDocument()
  expect(screen.getByTestId('filter-chip-role')).toHaveTextContent('USER')
  await waitFor(() => expect(screen.getByTestId('user-list-result-status')).toHaveTextContent('총 2명'))

  await user.click(screen.getByTestId('filter-chip-role-remove'))
  await waitFor(() => expect(screen.getByTestId('user-list-total')).toHaveTextContent('총 3명'))
  // 걸기 전 전체 목록은 캐시에 있어 새 요청 없이 돌아온다 — 요청이 아니라 화면 상태로 판정한다.
  expect(screen.queryByTestId('filter-chip-role')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: '이없음' })).toBeInTheDocument()
})

test('역할 필터와 검색어를 함께 걸면 둘 다 요청에 실린다 (WP-2633)', async () => {
  const api = rolesUsersApi(ROLE_ROWS)
  const { user } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: [api.handler] })
  await screen.findByRole('link', { name: '박서연' })
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-role'))
  await user.click(await screen.findByTestId('facet-value-role-3')) // PROJECT_MANAGER — 박서연만
  await user.keyboard('{Escape}')
  await user.click(screen.getByPlaceholderText('이름 또는 아이디로 검색...'))
  await user.paste('hana')
  await waitFor(() => {
    const q = api.queries.at(-1)
    expect(q?.get('roleId')).toBe('3')
    expect(q?.get('search')).toBe('hana')
  })
})

test('역할 필터로 결과가 없으면 빈 상태의 「필터 지우기」로 전체로 돌아온다 (WP-2633)', async () => {
  const api = rolesUsersApi(ROLE_ROWS.slice(1))
  const { user } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: [api.handler] })
  await screen.findByRole('link', { name: '김하나' })
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-role'))
  await user.click(await screen.findByTestId('facet-value-role-3')) // 이 목록엔 PROJECT_MANAGER 가 없다
  await user.keyboard('{Escape}')

  await screen.findByText('조건에 맞는 구성원이 없습니다.')
  await user.click(screen.getByRole('button', { name: '필터 지우기' }))
  expect(await screen.findByRole('link', { name: '김하나' })).toBeInTheDocument()
  expect(screen.queryByTestId('filter-chip-role')).not.toBeInTheDocument()
})

test('역할 목록을 읽을 수 없으면(role:read 없음) 역할 필터를 숨기고 목록은 그대로 보인다 (WP-2633 리뷰 후속)', async () => {
  const api = rolesUsersApi(ROLE_ROWS)
  const denied = http.get('/api/v1/roles', () => HttpResponse.json({ status: 403, message: '권한이 없습니다' }, { status: 403 }))
  renderUserList(<UserListPage />, { path: '/settings/users', handlers: [denied, api.handler] })
  await screen.findByRole('link', { name: '박서연' })
  // 역할 조회가 끝나(실패) 필터가 그려질 시간을 준 뒤에도 필터 단추가 없다.
  await new Promise((r) => setTimeout(r, 300))
  expect(screen.queryByTestId('add-filter-trigger')).not.toBeInTheDocument()
})

test('고른 역할이 지워지면 필터를 풀어 전체 목록으로 돌아온다 (WP-2633 리뷰 후속)', async () => {
  const api = rolesUsersApi(ROLE_ROWS)
  let roles = ROLES
  const rolesNow = http.get('/api/v1/roles', () => HttpResponse.json(roles))
  const { user, queryClient } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: [rolesNow, api.handler] })
  await screen.findByRole('link', { name: '박서연' })
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-role'))
  await user.click(await screen.findByTestId('facet-value-role-3')) // PROJECT_MANAGER
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByTestId('filter-chip-role')).toBeInTheDocument())

  // 다른 화면에서 그 역할이 지워진 뒤 이 화면으로 돌아와 역할 목록이 다시 읽힌다.
  roles = ROLES.filter((r) => r.id !== 3)
  await act(() => queryClient.invalidateQueries({ queryKey: ['roles'] }))
  await waitFor(() => expect(screen.queryByTestId('filter-chip-role')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('user-list-total')).toHaveTextContent('총 3명'))
})

test('역할을 고른 뒤 역할 목록 다시 읽기가 실패해도 필터·칩이 남고 목록은 그 역할로 걸린 채 풀 수 있다 (WP-2633 리뷰 후속)', async () => {
  const api = rolesUsersApi(ROLE_ROWS)
  let fail = false
  const rolesNow = http.get('/api/v1/roles', () => (fail ? HttpResponse.json({ status: 500, message: '오류' }, { status: 500 }) : HttpResponse.json(ROLES)))
  const { user, queryClient } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: [rolesNow, api.handler] })
  await screen.findByRole('link', { name: '박서연' })
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-role'))
  await user.click(await screen.findByTestId('facet-value-role-3')) // PROJECT_MANAGER — 박서연만
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByTestId('user-list-total')).toHaveTextContent('총 1명'))

  // 역할 목록 다시 읽기가 실패 — 칩은 마지막으로 읽은 목록으로 남아 있어야 걸린 줄 알고 × 로 풀 수 있다.
  fail = true
  await act(() => queryClient.invalidateQueries({ queryKey: ['roles'] }))
  await new Promise((r) => setTimeout(r, 200))
  expect(screen.getByTestId('filter-chip-role')).toHaveTextContent('PROJECT_MANAGER')
  expect(screen.getByTestId('user-list-total')).toHaveTextContent('총 1명')
  await user.click(screen.getByTestId('filter-chip-role-remove'))
  await waitFor(() => expect(screen.getByTestId('user-list-total')).toHaveTextContent('총 3명'))
})

test('0건 안내의 검색 초기화를 누르면 검색칸에 포커스한다 (WP-2786)', async () => {
  const api = memberApi()
  const { user } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: api.handlers })
  const box = await screen.findByPlaceholderText('이름 또는 아이디로 검색...')
  await user.click(box)
  await user.paste('없는사람')
  const reset = await screen.findByRole('button', { name: '검색 초기화' })
  reset.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(box).toHaveValue(''))
  expect(document.activeElement).toBe(box)
})

test('역할 필터 빈 상태의 검색 초기화·필터 지우기도 검색칸으로 (WP-2786)', async () => {
  const api = rolesUsersApi([ROLE_ROWS[1]]) // USER 만 있어 PROJECT_MANAGER 로 거르면 0건
  const { user } = renderUserList(<UserListPage />, { path: '/settings/users', handlers: [api.handler] })
  const box = await screen.findByPlaceholderText('이름 또는 아이디로 검색...')
  await screen.findByRole('link', { name: '김하나' })
  await user.click(screen.getByTestId('add-filter-trigger'))
  await user.click(await screen.findByTestId('add-filter-facet-role'))
  await user.click(await screen.findByTestId('facet-value-role-3'))
  await user.keyboard('{Escape}')
  await user.click(box)
  await user.paste('x')

  const reset = await screen.findByRole('button', { name: '검색 초기화' })
  reset.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(box).toHaveValue(''))
  expect(document.activeElement).toBe(box)

  const clear = await screen.findByRole('button', { name: '필터 지우기' })
  clear.focus()
  await user.keyboard('{Enter}')
  await screen.findByRole('link', { name: '김하나' })
  expect(document.activeElement).toBe(box)
})

// WP-3109 — 「구성원 추가」는 user:write + role:assign, 역할 필터용 GET /roles 는 role:read 가 있을 때만.
function renderListWithPermissions(permissions: string[]) {
  const roleGets = { n: 0 }
  const view = renderScreen(<UserListPage />, {
    path: '/settings/users',
    auth: { isAdmin: false },
    handlers: [
      myPermissionsHandler(permissions),
      http.get('/api/v1/users', () => HttpResponse.json(createPageResponse([createUserListItem({ id: 1, name: '권한행', username: 'row' })]))),
      http.get('/api/v1/roles', () => {
        roleGets.n += 1
        return HttpResponse.json(ROLES)
      }),
      http.get('/api/v1/admin/sso', () => HttpResponse.json(sso(false))),
    ],
  })
  return { ...view, roleGets }
}

test('user:read 만 있으면 「구성원 추가」가 없고 역할 목록을 부르지 않는다 (WP-3109)', async () => {
  const { roleGets } = renderListWithPermissions(['user:read'])
  await screen.findByRole('link', { name: '권한행' })
  await new Promise((r) => setTimeout(r, 200))
  expect(screen.queryByRole('button', { name: '구성원 추가' })).not.toBeInTheDocument()
  expect(screen.queryByTestId('add-filter-trigger')).not.toBeInTheDocument()
  expect(roleGets.n).toBe(0)
})

test('user:write 만 있고 role:assign 이 없으면 「구성원 추가」가 없다 (WP-3109)', async () => {
  renderListWithPermissions(['user:read', 'user:write'])
  await screen.findByRole('link', { name: '권한행' })
  await new Promise((r) => setTimeout(r, 200))
  expect(screen.queryByRole('button', { name: '구성원 추가' })).not.toBeInTheDocument()
})

test('user:write + role:assign (+role:read) 가 있으면 「구성원 추가」와 역할 필터가 보인다 (WP-3109)', async () => {
  const { roleGets } = renderListWithPermissions(['user:read', 'user:write', 'role:assign', 'role:read'])
  expect(await screen.findByRole('button', { name: '구성원 추가' })).toBeInTheDocument()
  expect(await screen.findByTestId('add-filter-trigger')).toBeInTheDocument()
  expect(roleGets.n).toBeGreaterThan(0)
})

// 행이 100개를 넘으면 화면 근처 행만 그린다(WP-3292). jsdom 은 레이아웃이 없어 스크롤 영역(page-body)의 clientHeight 와
// tbody 의 화면 위치만 흉내 낸다. 행 높이는 잴 수 없어 어림값(53px)이 쓰인다. 기하는 e2e/pages/admin/user-list-window.spec.ts.
describe('행 창 렌더링 (WP-3292)', () => {
  const ROW_H = 53
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.testid === 'page-body' ? 800 : 0
      },
    })
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const body = this.tagName === 'TBODY' ? this.closest('[data-testid="page-body"]') : null
      return body ? new DOMRect(0, -body.scrollTop, 0, 0) : originalRect.call(this)
    }
  })
  afterAll(() => {
    if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight)
    else delete (HTMLElement.prototype as unknown as { clientHeight?: number }).clientHeight
    HTMLElement.prototype.getBoundingClientRect = originalRect
  })

  const nameOf = (n: number) => `구성원 ${String(n).padStart(4, '0')}`
  const many = (count: number, from = 1) =>
    Array.from({ length: count }, (_, i) =>
      createUserListItem({ id: from + i, name: nameOf(from + i), username: `user${from + i}@example.com` }),
    )

  /** 첫 쪽에 전부 담아 주는 목록 — search 는 이름으로 거른다. */
  const listOf = (rows: ReturnType<typeof many>) =>
    http.get('/api/v1/users', ({ request }) => {
      const search = new URL(request.url).searchParams.get('search')
      const hit = search ? rows.filter((r) => r.name.includes(search)) : rows
      return HttpResponse.json(createPageResponse(hit, { size: 50, totalElements: hit.length, totalPages: 1 }))
    })

  async function openList(count: number) {
    const view = renderUserList(<UserListPage />, { path: '/settings/users', handlers: [listOf(many(count))] })
    await screen.findByRole('link', { name: nameOf(1) })
    return view
  }

  const bodyRows = () => [...document.querySelectorAll<HTMLElement>('tbody tr:not([aria-hidden="true"])')]
  const link = (n: number) => screen.queryByRole('link', { name: nameOf(n) })
  const table = () => screen.getByRole('table', { name: '사용자 목록' })

  /** 설정 본문을 top 으로 옮기고 scroll 을 알린다. */
  async function scrollTo(top: number) {
    const body = screen.getByTestId('page-body')
    await act(async () => {
      body.scrollTop = top
      fireEvent.scroll(body)
    })
  }

  test('100명을 넘으면 첫 커밋부터 일부만 그린다', async () => {
    avatarRenders.mockClear()
    await openList(1000)
    expect(avatarRenders.mock.calls.length).toBeLessThan(150)
    expect(bodyRows().length).toBeGreaterThan(0)
    expect(bodyRows().length).toBeLessThan(60)
    expect(table()).toHaveAttribute('aria-rowcount', '1001')
    expect(bodyRows()[0]).toHaveAttribute('aria-rowindex', '2')
  })

  test('정확히 100명이면 전부 그리고 창 표식이 없다', async () => {
    await openList(100)
    expect(bodyRows()).toHaveLength(100)
    expect(document.querySelector('tr[aria-hidden="true"], [aria-rowcount], [aria-rowindex]')).toBeNull()
    for (const head of screen.getAllByRole('columnheader')) expect(head).not.toHaveAttribute('style')
  })

  test('스크롤하면 그 자리의 행을 그리고 앞 행은 뺀다', async () => {
    await openList(1000)
    await scrollTo(ROW_H * 500)
    expect(link(501)!.closest('tr')).toHaveAttribute('aria-rowindex', '502')
    expect(link(1)).toBeNull()
    expect(bodyRows().length).toBeLessThan(60)
  })

  test('초점이 있는 이름 링크와 앞뒤 행은 멀리 스크롤해도 남는다', async () => {
    await openList(1000)
    const focused = link(5)!
    act(() => focused.focus())
    await scrollTo(ROW_H * 500)
    expect(link(501)).not.toBeNull()
    expect(focused.isConnected).toBe(true)
    expect(document.activeElement).toBe(focused)
    expect(link(4)).not.toBeNull()
    expect(link(6)).not.toBeNull()
    expect(link(3)).toBeNull()
    expect(link(7)).toBeNull()
  })

  /**
   * 100명 한 쪽 + 50명 한 쪽 목록을 띄운다. 돌려주는 loadNext 는 목록 끝을 보이게 해 150명이 될 때까지 기다린다 —
   * 느린 CI 에서 목록 끝을 지켜보기 전에 보낸 신호가 사라져도 다시 보낸다(WP-3288).
   */
  function openTwoPages() {
    const io = controlIntersection()
    const pages = [many(100), many(50, 101)]
    renderUserList(<UserListPage />, {
      path: '/settings/users',
      handlers: [
        http.get('/api/v1/users', ({ request }) => {
          const n = Number(new URL(request.url).searchParams.get('page') ?? 0)
          return HttpResponse.json(createPageResponse(pages[n] ?? [], { page: n, size: 100, totalElements: 150, totalPages: 2 }))
        }),
      ],
    })
    return { loadNext: () => io.setUntil(() => expect(table()).toHaveAttribute('aria-rowcount', '151')) }
  }

  test('다음 쪽이 붙어 100명을 넘어도 화면의 행이 같은 요소로 남는다', async () => {
    const { loadNext } = openTwoPages()
    const first = await screen.findByRole('link', { name: nameOf(1) })
    const row = first.closest('tr')
    expect(row).not.toHaveAttribute('aria-rowindex')

    await loadNext()
    expect(link(1)).toBe(first)
    expect(first.closest('tr')).toBe(row)
    expect(row).toHaveAttribute('data-index', '0')
  })

  test('높이가 섞인 100명을 바닥까지 내린 채 150명이 돼도 보던 구성원과 초점이 그대로다', async () => {
    // 5번째마다 91px, 나머지는 53px — 창이 켜지는 순간 어림값으로 자리를 잡으면 보던 행이 건너뛴다.
    const heightOf = (tr: HTMLElement) => {
      const name = tr.querySelector('a')?.textContent
      if (!name) return parseFloat(tr.style.height || '0')
      return Number(name.slice(-4)) % 5 === 0 ? 91 : ROW_H
    }
    const flatRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.tagName === 'TR' && this.closest('tbody')) return new DOMRect(0, 0, 0, heightOf(this))
      return flatRect.call(this)
    }
    try {
      const { loadNext } = openTwoPages()
      const focused = await screen.findByRole('link', { name: nameOf(5) })
      /** 화면 맨 위에 걸친 행의 이름과 화면 위에서의 위치. */
      const topRow = () => {
        const { scrollTop } = screen.getByTestId('page-body')
        let y = 0
        for (const tr of document.querySelectorAll<HTMLElement>('tbody tr')) {
          if (y + heightOf(tr) > scrollTop) return { name: tr.querySelector('a')?.textContent, y: y - scrollTop }
          y += heightOf(tr)
        }
        return null
      }
      await scrollTo(20 * 91 + 80 * ROW_H - 800)
      act(() => focused.focus())
      const before = topRow()

      await loadNext()
      expect(topRow()).toEqual(before)
      expect(focused.isConnected).toBe(true)
      expect(document.activeElement).toBe(focused)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = flatRect
    }
  })

  test('최소 폭보다 1px 안쪽으로 넓게 재지는 머리 칸은 렌더마다 자라지 않는다', async () => {
    // 분수 배율에서는 최소 폭을 준 칸이 그보다 조금 넓게 재진다 — 그때마다 키우면 끝없이 다시 그린다.
    const flatRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.tagName !== 'TH') return flatRect.call(this)
      return new DOMRect(0, 0, this.style.minWidth ? parseFloat(this.style.minWidth) + 0.6 : 100.4, 0)
    }
    try {
      await openList(150)
      await scrollTo(ROW_H * 50)
      await scrollTo(ROW_H * 60)
      expect(screen.getByRole('columnheader', { name: '역할' }).style.minWidth).toBe('101px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = flatRect
    }
  })

  test('검색칸에 글자를 넣어도 행을 다시 그리지 않는다', async () => {
    await openList(1000)
    await screen.findByTestId('user-list-total')
    avatarRenders.mockClear()
    // 디바운스(300ms) 전, 타이핑 직후를 본다.
    fireEvent.change(screen.getByPlaceholderText('이름 또는 아이디로 검색...'), { target: { value: '구' } })
    expect(avatarRenders).not.toHaveBeenCalled()
  })

  test('내려 둔 채 검색해 1명만 남아도 그 행이 보인다', async () => {
    const { user } = await openList(1000)
    await scrollTo(ROW_H * 500)
    await user.click(screen.getByPlaceholderText('이름 또는 아이디로 검색...'))
    await user.paste(nameOf(700))
    await waitFor(() => expect(bodyRows()).toHaveLength(1))
    expect(link(700)).not.toBeNull()
    expect(document.querySelector('tr[aria-hidden="true"]')).toBeNull()
  })
})
