// 설정 › 구성원 상세(/settings/users/:id) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 역할 0개 저장 가드(#150), 활성 상태 끄기 문구·payload(WP-417), 내 계정 스위치 잠금(WP-909), 사람 대상 역할 숨김(WP-728), AI 옛 주소 이동(WP-1075)은
// 응답 → 화면, 입력 → payload 라 브라우저 없이 판정되므로 e2e/pages/admin/user-detail-roles.spec.ts 에서 옮겼다.
// 역할 저장 → PUT → 성공 토스트 배선 1건(@wiring)은 E2E 에 남는다.
// useParams 가 id 를 읽으므로 UserDetailPage 를 라우트 패턴으로 감싸 renderScreen 으로 띄운다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { useState } from 'react'
import { Route, Routes } from 'react-router-dom'
import { expect, test, vi } from 'vitest'

import type { AuthContextValue } from '@/hooks/auth-context-value'
import { renderScreen } from '@/test/renderScreen'
import type { RoleResponse } from '@/types/role'

import { createRole, createUserDetail } from '../../../e2e/factories/auth.factory'
import { UserRolesSection } from './components/UserAccessSections'
import UserDetailPage from './UserDetailPage'

const USER_ID = 4

/** 권한 응답을 화면이 받아 다시 그릴 틈 — 응답 도착(permGets)을 먼저 기다린 뒤 한 번 비운다. */
async function settlePermissions() {
  await act(async () => {})
}

const ROLES_LIST = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
]

/** USER 역할만 가진 사람 대상. */
const INITIAL_USER = createUserDetail({
  id: USER_ID,
  name: '테스트 사용자',
  username: `user${USER_ID}`,
  email: `user${USER_ID}@example.com`,
  roles: [ROLES_LIST[0]],
})

// WP-728 — 대상 종류에 맞는 역할만 보인다(AI: ADMIN·관리 권한 역할 숨김, 사람: AGENT 숨김).
const KIND_ROLES: RoleResponse[] = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  { ...createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }), grantsAdmin: true },
  createRole({ id: 3, name: 'AGENT', description: 'AI 에이전트', isSystem: true }),
  { ...createRole({ id: 4, name: 'HR', description: '인사', isSystem: false }), grantsAdmin: true },
  createRole({ id: 5, name: 'VIEWER', description: '보기 전용', isSystem: false }),
]

/**
 * 상세·역할 목록과 쓰기 API. 역할 저장(PUT roles)·활성 변경(PUT active) 본문을 모은다.
 * 로그인 사용자는 testAuthValue(id 1) — 내 계정 상세는 id 1 로 연다.
 * activeResponse 로 활성 변경 응답을 갈아 끼워 서버 거절(409) 같은 경우를 재현한다(WP-2921).
 */
function renderDetail(
  user = INITIAL_USER,
  roles: RoleResponse[] = ROLES_LIST,
  overrides: RequestHandler[] = [],
  // HttpResponse 는 본문 타입 제네릭(MSW 2.14)이라 타입 인자 없이는 못 써서 Response 로 받는다.
  activeResponse: () => Response = () => new HttpResponse(null, { status: 204 }),
  // 기본은 ADMIN(모든 단추가 보이고 권한 조회 없음, WP-3109). 권한별 판정은 permissions 를 주면 일반 사용자 + 그 권한으로 연다.
  permissions?: string[],
  // 로그인 사용자 값을 더 덮는다(내 계정 역할 저장 테스트 등).
  authExtra: Partial<AuthContextValue> = {},
) {
  const calls = { roleSaves: [] as unknown[], actives: [] as unknown[], roleGets: 0, permGets: 0 }
  const view = renderScreen(
    <Routes>
      <Route path="/settings/users/:id" element={<UserDetailPage />} />
    </Routes>,
    {
      path: `/settings/users/${user.id}`,
      auth: { isAdmin: permissions === undefined, ...authExtra },
      handlers: [
        // 앞선 핸들러가 이기므로 충돌 테스트가 PUT 실패·다시 읽기 응답을 덮어쓴다(WP-2919).
        ...overrides,
        http.get('/api/v1/auth/me/permissions', () => {
          calls.permGets += 1
          return HttpResponse.json(permissions ?? [])
        }),
        http.get(`/api/v1/users/${user.id}`, () => HttpResponse.json(user)),
        http.get('/api/v1/roles', () => {
          calls.roleGets += 1
          return HttpResponse.json(roles)
        }),
        http.put(`/api/v1/users/${user.id}/roles`, async ({ request }) => {
          calls.roleSaves.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
        http.put(`/api/v1/users/${user.id}/active`, async ({ request }) => {
          calls.actives.push(await request.json())
          return activeResponse()
        }),
      ],
    },
  )
  return { ...view, calls }
}

test('역할을 모두 해제하고 저장하면 오류 토스트만 띄우고 요청하지 않는다 (#150)', async () => {
  const { user, calls } = renderDetail()
  const userBox = await screen.findByRole('checkbox', { name: /USER/ })
  expect(userBox).toBeChecked()
  await user.click(userBox)
  expect(userBox).not.toBeChecked()
  await user.click(screen.getByRole('button', { name: '역할 저장' }))

  expect(await screen.findByText('역할은 최소 1개 이상 선택해야 합니다.')).toBeInTheDocument()
  expect(calls.roleSaves).toEqual([])
})

test('활성 상태 끄기는 이 워크스페이스 범위로 안내하고, 확인하면 active=false 로 저장된다 (WP-417)', async () => {
  // 저장 뒤 다시 읽기(WP-3072)가 서버의 꺼진 값을 돌려준다.
  let gets = 0
  const { user, calls } = renderDetail(INITIAL_USER, ROLES_LIST, [
    http.get(`/api/v1/users/${USER_ID}`, () => {
      gets += 1
      return HttpResponse.json(gets === 1 ? INITIAL_USER : { ...INITIAL_USER, isActive: false })
    }),
  ])
  expect(
    await screen.findByText('비활성 구성원은 이 워크스페이스에 들어올 수 없습니다. 다른 워크스페이스에는 영향이 없습니다.'),
  ).toBeInTheDocument()

  await user.click(screen.getByRole('switch', { name: '활성 상태' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent(
    '비활성화하면 이 사용자는 이 워크스페이스에 들어올 수 없어요. 다른 워크스페이스와 계정은 그대로예요. 계속할까요?',
  )
  await user.click(within(dialog).getByRole('button', { name: '비활성화' }))

  await waitFor(() => expect(calls.actives).toEqual([{ active: false, expectedActive: true }]))
  await waitFor(() => expect(screen.getByRole('switch', { name: '활성 상태' })).not.toBeChecked())
})

test('내 계정 상세에서는 활성 상태 스위치가 처음부터 막혀 있고 이유가 보인다 (WP-909)', async () => {
  const me = createUserDetail({ id: 1, name: '나', username: 'me', email: 'me@example.com', roles: ROLES_LIST })
  const { calls } = renderDetail(me)
  const toggle = await screen.findByRole('switch', { name: '활성 상태' })
  expect(toggle).toBeChecked()
  expect(toggle).toBeDisabled()
  expect(screen.getByText('내 계정은 비활성화할 수 없습니다.')).toBeInTheDocument()
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  expect(calls.actives).toEqual([])
})

// AI 대상의 역할 거르기(WP-728)는 에이전트 상세로 옮겨 agentManagement.test.tsx 가 본다(WP-1075).
test('AI 계정 상세를 ADMIN 이 아닌 구성원이 열면 이동하지 않고 읽기 전용 안내를 보이며 역할 목록을 부르지 않는다 (WP-3109)', async () => {
  const { location, calls } = renderDetail({ ...INITIAL_USER, kind: 'AGENT' }, ROLES_LIST, [], undefined, ['user:read', 'role:assign', 'role:read'])
  expect(await screen.findByText('이 계정은 AI 입니다. 에이전트 화면은 ADMIN 역할이 필요합니다.')).toBeInTheDocument()
  expect(location()).toBe(`/settings/users/${USER_ID}`)
  expect(screen.queryByRole('switch', { name: '활성 상태' })).not.toBeInTheDocument()
  expect(calls.roleGets).toBe(0)
})

test('내 계정의 역할을 저장하면 내 권한을 다시 부르고 세션도 새로 받는다 (WP-3109)', async () => {
  const refreshUser = vi.fn(() => Promise.resolve())
  // 로그인 사용자는 id 1 — 내 계정 상세를 연다.
  const me = createUserDetail({ id: 1, name: '나', username: 'me', email: 'me@example.com', roles: [ROLES_LIST[0]] })
  const { user, calls } = renderDetail(me, [...ROLES_LIST, createRole({ id: 5, name: 'VIEWER', description: '보기 전용', isSystem: false })], [], undefined, ['user:read', 'role:assign', 'role:read'], { refreshUser })
  // 내 계정의 ADMIN 체크는 잠겨 있어 다른 역할로 바꾼다.
  const box = await screen.findByRole('checkbox', { name: /VIEWER/ })
  await waitFor(() => expect(calls.permGets).toBe(1))
  await user.click(box)
  await user.click(screen.getByRole('button', { name: '역할 저장' }))
  await waitFor(() => expect(calls.roleSaves).toHaveLength(1))
  await waitFor(() => expect(calls.permGets).toBe(2))
  expect(refreshUser).toHaveBeenCalled()
})

test('다른 사람의 역할을 저장해도 내 권한은 다시 부르지 않는다 (WP-3109)', async () => {
  const { user, calls } = renderDetail(INITIAL_USER, ROLES_LIST, [], undefined, ['user:read', 'role:assign', 'role:read'])
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))
  await waitFor(() => expect(calls.roleSaves).toHaveLength(1))
  expect(calls.permGets).toBe(1)
})

test('AI 계정의 옛 주소로 들어오면 에이전트 화면의 그 상세로 넘긴다 (WP-1075)', async () => {
  const { location, calls } = renderDetail({ ...INITIAL_USER, kind: 'AGENT' })
  await waitFor(() => expect(location()).toBe(`/settings/agents/${USER_ID}`))
  expect(screen.queryByRole('switch', { name: '활성 상태' })).not.toBeInTheDocument()
  expect(calls.roleSaves).toEqual([])
})

test('사람 대상에게는 AGENT 역할만 보이지 않는다 (WP-728)', async () => {
  renderDetail(INITIAL_USER, KIND_ROLES)
  await screen.findByRole('checkbox', { name: /USER/ })
  expect(document.getElementById('role-2')).toBeInTheDocument()
  expect(document.getElementById('role-4')).toBeInTheDocument()
  expect(document.getElementById('role-3')).not.toBeInTheDocument()
})

test('상세를 열어도 React 중복 key 오류가 나지 않는다 (WP-1591)', async () => {
  // 활성 상태·역할 섹션이 같은 key(user.id)를 쓰면 React 가 「same key」 오류를 console.error 로 낸다.
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    renderDetail()
    await screen.findByRole('checkbox', { name: /USER/ })
    const dupKey = errors.mock.calls.filter((args) => args.some((a) => String(a).includes('same key')))
    expect(dupKey).toEqual([])
  } finally {
    errors.mockRestore()
  }
})

// WP-2919 — 저장 전에 다른 관리자가 먼저 바꿨으면 서버가 409 MEMBER_CONFLICT 로 막는다. 화면은 본 값을 같이 보내고, 충돌이면 최신으로 맞춘다.
const ROLE_CONFLICT_MESSAGE = '다른 관리자가 먼저 이 구성원의 역할을 바꿨습니다. 최신 상태를 확인한 뒤 다시 저장해 주세요.'
const ACTIVE_CONFLICT_MESSAGE = '다른 관리자가 먼저 이 구성원의 활성 상태를 바꿨습니다. 최신 상태를 확인한 뒤 다시 시도해 주세요.'

test('역할 저장은 화면이 받은 역할 id 를 expectedRoleIds 로 보낸다 (WP-2919)', async () => {
  const { user, calls } = renderDetail()
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))

  // 체크한 선택([1, 2])이 아니라 처음 읽은 역할([1])이 본 값이다.
  await waitFor(() => expect(calls.roleSaves).toEqual([{ roleIds: [1, 2], expectedRoleIds: [1] }]))
})

test('역할 저장이 MEMBER_CONFLICT 면 서버 문구를 띄우고 최신 역할로 체크를 되돌린다 (WP-2919)', async () => {
  let gets = 0
  const { user } = renderDetail(INITIAL_USER, ROLES_LIST, [
    http.put(`/api/v1/users/${USER_ID}/roles`, () =>
      HttpResponse.json({ message: ROLE_CONFLICT_MESSAGE, errors: { code: 'MEMBER_CONFLICT' } }, { status: 409 }),
    ),
    // 첫 읽기는 USER, 충돌 뒤 다시 읽기는 다른 관리자가 바꾼 ADMIN.
    http.get(`/api/v1/users/${USER_ID}`, () => {
      gets += 1
      return HttpResponse.json(gets === 1 ? INITIAL_USER : { ...INITIAL_USER, roles: [ROLES_LIST[1]] })
    }),
  ])
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))

  expect(await screen.findByText(ROLE_CONFLICT_MESSAGE)).toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked())
  expect(screen.getByRole('checkbox', { name: /USER/ })).not.toBeChecked()
  expect(screen.queryByText('역할이 저장되었습니다.')).not.toBeInTheDocument()
})

test('역할 저장의 다른 오류는 다시 읽지 않고 기존 실패 문구를 띄운다 (WP-2919)', async () => {
  let gets = 0
  const { user } = renderDetail(INITIAL_USER, ROLES_LIST, [
    http.put(`/api/v1/users/${USER_ID}/roles`, () => HttpResponse.json({}, { status: 400 })),
    http.get(`/api/v1/users/${USER_ID}`, () => {
      gets += 1
      return HttpResponse.json(INITIAL_USER)
    }),
  ])
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))

  expect(await screen.findByText('역할 저장에 실패했습니다.')).toBeInTheDocument()
  expect(gets).toBe(1)
})

test('활성 스위치는 expectedActive 로 지금 본 값을 보낸다 (WP-2919)', async () => {
  const { user, calls } = renderDetail()
  await user.click(await screen.findByRole('switch', { name: '활성 상태' }))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '비활성화' }))

  await waitFor(() => expect(calls.actives).toEqual([{ active: false, expectedActive: true }]))
})

test('활성 스위치가 MEMBER_CONFLICT 면 문구를 띄우고 최신 상태로 갱신한다 (WP-2919)', async () => {
  let gets = 0
  const { user } = renderDetail(INITIAL_USER, ROLES_LIST, [
    http.put(`/api/v1/users/${USER_ID}/active`, () =>
      HttpResponse.json({ message: ACTIVE_CONFLICT_MESSAGE, errors: { code: 'MEMBER_CONFLICT' } }, { status: 409 }),
    ),
    // 다른 관리자가 이미 비활성으로 바꾼 뒤라 다시 읽으면 isActive=false.
    http.get(`/api/v1/users/${USER_ID}`, () => {
      gets += 1
      return HttpResponse.json(gets === 1 ? INITIAL_USER : { ...INITIAL_USER, isActive: false })
    }),
  ])
  const toggle = await screen.findByRole('switch', { name: '활성 상태' })
  expect(toggle).toBeChecked()
  await user.click(toggle)
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '비활성화' }))

  expect(await screen.findByText(ACTIVE_CONFLICT_MESSAGE)).toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('switch', { name: '활성 상태' })).not.toBeChecked())
})

test('활성 변경이 늦게 끝나도 그사이 저장한 역할을 되돌리지 않는다 — 다음 저장의 본 값이 새 역할이다 (WP-2919)', async () => {
  // 활성 PUT 을 붙잡아 두고 그동안 역할을 저장한다. 활성 응답이 나중에 오면 옛 user 로 화면을 덮지 않아야
  // 다음 역할 저장이 새 역할([1, 2])을 expectedRoleIds 로 보낸다(옛 [1] 이면 거짓 409).
  let releaseActive: () => void = () => {}
  const activeHeld = new Promise<void>((resolve) => {
    releaseActive = resolve
  })
  let gets = 0
  const roleSaves: unknown[] = []
  const { user } = renderDetail(INITIAL_USER, ROLES_LIST, [
    http.put(`/api/v1/users/${USER_ID}/active`, async () => {
      await activeHeld
      return new HttpResponse(null, { status: 204 })
    }),
    http.put(`/api/v1/users/${USER_ID}/roles`, async ({ request }) => {
      roleSaves.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
    // 첫 읽기는 USER, 역할 저장 뒤 다시 읽기는 USER+ADMIN, 활성 저장 뒤 다시 읽기(WP-3072)는 USER+ADMIN·꺼짐.
    http.get(`/api/v1/users/${USER_ID}`, () => {
      gets += 1
      if (gets === 1) return HttpResponse.json(INITIAL_USER)
      return HttpResponse.json({ ...INITIAL_USER, roles: ROLES_LIST, isActive: gets < 3 })
    }),
  ])

  await user.click(await screen.findByRole('switch', { name: '활성 상태' }))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '비활성화' }))
  await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))
  expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument()

  releaseActive()
  await waitFor(() => expect(screen.getByRole('switch', { name: '활성 상태' })).not.toBeChecked())

  // 방금 저장한 역할이 기준이라 그대로면 저장 단추가 꺼져 있다(WP-3072) — USER 를 빼 바꾼 뒤 저장한다.
  await user.click(screen.getByRole('checkbox', { name: /USER/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))
  await waitFor(() => expect(roleSaves).toHaveLength(2))
  expect(roleSaves[1]).toEqual({ roleIds: [2], expectedRoleIds: [1, 2] })
})

test('역할 저장이 됐는데 다시 읽기만 실패하면 저장 실패가 아니라 다시 읽지 못했다고 알린다 (WP-2919)', async () => {
  let gets = 0
  const { user, calls } = renderDetail(INITIAL_USER, ROLES_LIST, [
    // 첫 읽기(상세)는 성공, 저장 뒤 다시 읽기는 실패.
    http.get(`/api/v1/users/${USER_ID}`, () => {
      gets += 1
      return gets === 1 ? HttpResponse.json(INITIAL_USER) : HttpResponse.json({}, { status: 500 })
    }),
  ])
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))

  expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument()
  expect(await screen.findByText('역할은 저장했지만 최신 상태를 다시 읽지 못했어요. 새로 고침해 주세요.')).toBeInTheDocument()
  expect(screen.queryByText('역할 저장에 실패했습니다.')).not.toBeInTheDocument()
  // 다음 저장의 본 값은 방금 저장한 선택이다(서버 역할이 이제 그것이다). 그대로면 단추가 꺼져 있으니(WP-3072) USER 를 빼고 저장한다.
  expect(screen.getByRole('button', { name: '역할 저장' })).toBeDisabled()
  await user.click(screen.getByRole('checkbox', { name: /USER/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))
  await waitFor(() => expect(calls.roleSaves).toHaveLength(2))
  expect(calls.roleSaves[1]).toEqual({ roleIds: [2], expectedRoleIds: [1, 2] })
})

// WP-3072 — 바뀐 것 없는 역할 저장 막기, 활성 변경 뒤 서버 값 다시 읽기.
test('역할이 처음 그대로면 역할 저장 버튼이 꺼져 있고, 바꾸면 켜지고, 되돌리면 다시 꺼진다 (WP-3072)', async () => {
  const { user, calls } = renderDetail()
  const admin = await screen.findByRole('checkbox', { name: /ADMIN/ })
  expect(screen.getByRole('button', { name: '역할 저장' })).toBeDisabled()

  await user.click(admin)
  expect(screen.getByRole('button', { name: '역할 저장' })).toBeEnabled()

  await user.click(admin)
  expect(screen.getByRole('button', { name: '역할 저장' })).toBeDisabled()
  expect(calls.roleSaves).toEqual([])
})

test('역할 저장 뒤 다시 읽은 역할이 기준이 되어 버튼이 다시 꺼진다 (WP-3072)', async () => {
  let gets = 0
  const { user } = renderDetail(INITIAL_USER, ROLES_LIST, [
    // 첫 읽기는 USER, 저장 뒤 다시 읽기는 USER+ADMIN.
    http.get(`/api/v1/users/${USER_ID}`, () => {
      gets += 1
      return HttpResponse.json(gets === 1 ? INITIAL_USER : { ...INITIAL_USER, roles: ROLES_LIST })
    }),
  ])
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))

  expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument()
  await waitFor(() => expect(gets).toBeGreaterThanOrEqual(2))
  await waitFor(() => expect(screen.getByRole('button', { name: '역할 저장' })).toBeDisabled())
  expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked()
})

const ACTIVE_REVERTED_MESSAGE = '저장 직후 활성 상태가 다시 바뀌어 최신 상태로 맞췄습니다.'

test('활성 스위치 저장이 성공하면 다시 읽은 서버 값으로 스위치를 맞춘다 (WP-3072)', async () => {
  // 저장은 끄기였지만 그 사이 다른 관리자가 다시 켜 서버 값은 활성이다 — 화면은 보낸 값이 아니라 서버 값을 따른다.
  const { user, calls } = renderDetail(INITIAL_USER, ROLES_LIST, [
    http.get(`/api/v1/users/${USER_ID}`, () => HttpResponse.json(INITIAL_USER)),
  ])
  await user.click(await screen.findByRole('switch', { name: '활성 상태' }))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '비활성화' }))

  await waitFor(() => expect(calls.actives).toEqual([{ active: false, expectedActive: true }]))
  // 말없이 되돌아가지 않게 다른 관리자가 바꿨다고 알린다 — 알림이 뜬 뒤에는 다시 읽기가 끝나 스위치도 서버 값이다.
  expect(await screen.findByText(ACTIVE_REVERTED_MESSAGE)).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: '활성 상태' })).toBeChecked()
})

test('활성 저장은 됐는데 다시 읽기가 실패하면 보낸 값으로 두고 실패 문구를 띄우지 않는다 (WP-3072)', async () => {
  let gets = 0
  const { user, calls } = renderDetail(INITIAL_USER, ROLES_LIST, [
    // 첫 읽기(상세)는 성공, 저장 뒤 다시 읽기는 실패.
    http.get(`/api/v1/users/${USER_ID}`, () => {
      gets += 1
      return gets === 1 ? HttpResponse.json(INITIAL_USER) : HttpResponse.json({}, { status: 500 })
    }),
  ])
  await user.click(await screen.findByRole('switch', { name: '활성 상태' }))
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '비활성화' }))

  await waitFor(() => expect(calls.actives).toEqual([{ active: false, expectedActive: true }]))
  await waitFor(() => expect(gets).toBeGreaterThanOrEqual(2))
  await waitFor(() => expect(screen.getByRole('switch', { name: '활성 상태' })).not.toBeChecked())
  expect(screen.queryByText('상태 변경에 실패했습니다.')).not.toBeInTheDocument()
})

/**
 * 에이전트 상세처럼 user prop 이 쿼리 재조회로 바뀌는 부모 — 「재조회」 단추가 다른 관리자의 변경이 반영된 계정으로 prop 을 바꾼다.
 */
function RefetchingParent({ refetched }: { refetched: typeof INITIAL_USER }) {
  const [current, setCurrent] = useState(INITIAL_USER)
  return (
    <>
      <button type="button" onClick={() => setCurrent(refetched)}>
        재조회
      </button>
      <UserRolesSection user={current} allRoles={ROLES_LIST} onSaved={setCurrent} />
    </>
  )
}

test('AI 의 숨은 역할이 저장 결과로 체크되면 목록에 보이고, 풀어도 사라지지 않아 다시 체크할 수 있다 (WP-3086)', async () => {
  // 에이전트는 관리 권한 역할(HR)이 목록에 안 보인다. 부모가 prop 을 바꾸지 않아 HR 은 저장 뒤 다시 읽기로만 들어온다.
  const agent = createUserDetail({
    id: USER_ID,
    name: '테스트 에이전트',
    username: `agent${USER_ID}`,
    email: `agent${USER_ID}@example.com`,
    kind: 'AGENT',
    roles: [KIND_ROLES[0]],
  })
  const reread = { ...agent, roles: [KIND_ROLES[0], KIND_ROLES[3]] }
  const { user } = renderScreen(
    // onSaved 가 prop 을 바꾸지 않는 부모 — 숨은 역할은 컴포넌트 안의 서버 역할로만 알려진다.
    <UserRolesSection user={agent} allRoles={KIND_ROLES} onSaved={() => {}} />,
    {
      handlers: [
        http.put(`/api/v1/users/${USER_ID}/roles`, () => new HttpResponse(null, { status: 204 })),
        http.get(`/api/v1/users/${USER_ID}`, () => HttpResponse.json(reread)),
      ],
    },
  )
  await user.click(await screen.findByRole('checkbox', { name: /VIEWER/ }))
  // 처음엔 숨은 역할이 목록에 없다.
  expect(screen.queryByRole('checkbox', { name: /HR/ })).toBeNull()

  await user.click(screen.getByRole('button', { name: '역할 저장' }))

  // 저장 뒤 다시 읽힌 서버 역할(HR)이 목록에 보이고 체크돼 있다.
  expect(await screen.findByRole('checkbox', { name: /HR/ })).toBeChecked()
  // 풀어도 사라지지 않아 다시 체크할 수 있다.
  await user.click(screen.getByRole('checkbox', { name: /HR/ }))
  expect(screen.getByRole('checkbox', { name: /HR/ })).not.toBeChecked()
  await user.click(screen.getByRole('checkbox', { name: /HR/ }))
  expect(screen.getByRole('checkbox', { name: /HR/ })).toBeChecked()
})

test('편집 중 user prop 이 재조회로 바뀌어도 체크를 시드한 역할을 본 값으로 보내 409 를 받는다 (WP-2919)', async () => {
  const roleSaves: unknown[] = []
  // 다른 관리자가 USER 를 ADMIN 으로 바꾼 계정 — 재조회로 prop 이 이것이 된다. 관리자의 선택([USER, ADMIN])과 달라 고치던 선택은 그대로 둔다.
  const refetched = { ...INITIAL_USER, roles: [ROLES_LIST[1]] }
  const { user } = renderScreen(<RefetchingParent refetched={refetched} />, {
    handlers: [
      http.put(`/api/v1/users/${USER_ID}/roles`, async ({ request }) => {
        roleSaves.push(await request.json())
        return HttpResponse.json({ message: ROLE_CONFLICT_MESSAGE, errors: { code: 'MEMBER_CONFLICT' } }, { status: 409 })
      }),
      http.get(`/api/v1/users/${USER_ID}`, () => HttpResponse.json(refetched)),
    ],
  })
  // 체크는 처음 계정([USER])으로 시드됐다. 관리자가 ADMIN 을 체크하는 중에 prop 만 바뀐다 — 고치던 선택은 다시 채우지 않는다(WP-3072 리뷰 후속).
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '재조회' }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))

  // prop 의 [2] 가 아니라 체크를 시드한 [1] 이 본 값 — 그래서 서버가 충돌을 알아챈다.
  await waitFor(() => expect(roleSaves).toEqual([{ roleIds: [1, 2], expectedRoleIds: [1] }]))
  expect(await screen.findByText(ROLE_CONFLICT_MESSAGE)).toBeInTheDocument()
  // 충돌 뒤 최신 역할로 체크가 맞춰진다.
  await waitFor(() => expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked())
})

test('선택을 고치지 않은 채 user prop 이 다른 역할로 다시 읽히면 체크를 새 역할로 맞추고 저장 단추는 꺼진 채다 (WP-3072 리뷰 후속)', async () => {
  // 다른 관리자가 ADMIN 을 더한 계정 — 재조회로 prop 이 이것이 된다.
  const refetched = { ...INITIAL_USER, roles: [ROLES_LIST[0], ROLES_LIST[1]] }
  const { user } = renderScreen(<RefetchingParent refetched={refetched} />, { handlers: [] })
  expect(await screen.findByRole('checkbox', { name: /ADMIN/ })).not.toBeChecked()

  await user.click(screen.getByRole('button', { name: '재조회' }))

  // 체크가 서버 역할([USER, ADMIN])을 따른다 — 옛 역할로 남으면 같은 역할이라 저장이 꺼져 맞출 길이 없다.
  await waitFor(() => expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked())
  expect(screen.getByRole('checkbox', { name: /USER/ })).toBeChecked()
  expect(screen.getByRole('button', { name: '역할 저장' })).toBeDisabled()
})

test('고치던 선택을 되돌리면 그사이 다시 읽힌 서버 역할로 맞춘다 (WP-3072 리뷰 후속)', async () => {
  // 관리자가 ADMIN 을 체크한 사이 다른 관리자가 USER 를 ADMIN 으로 바꿨다.
  const refetched = { ...INITIAL_USER, roles: [ROLES_LIST[1]] }
  const { user } = renderScreen(<RefetchingParent refetched={refetched} />, { handlers: [] })
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '재조회' }))
  // 고치던 중이라 체크는 그대로다.
  expect(screen.getByRole('checkbox', { name: /USER/ })).toBeChecked()

  // ADMIN 을 다시 풀어 처음 선택으로 되돌리면 — 옛 역할([USER])에 머물지 않고 서버 역할([ADMIN])로 맞춘다.
  await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }))

  await waitFor(() => expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked())
  expect(screen.getByRole('checkbox', { name: /USER/ })).not.toBeChecked()
  expect(screen.getByRole('button', { name: '역할 저장' })).toBeDisabled()
})

test('고치던 선택과 같은 역할로 다시 읽히면 저장할 것이 없어 저장 단추가 꺼진다 — 헛 409 를 막는다 (WP-3072 리뷰 후속)', async () => {
  // 관리자와 다른 관리자가 똑같이 ADMIN 을 더했다.
  const refetched = { ...INITIAL_USER, roles: [ROLES_LIST[0], ROLES_LIST[1]] }
  const { user } = renderScreen(<RefetchingParent refetched={refetched} />, { handlers: [] })
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  expect(screen.getByRole('button', { name: '역할 저장' })).toBeEnabled()

  await user.click(screen.getByRole('button', { name: '재조회' }))

  await waitFor(() => expect(screen.getByRole('button', { name: '역할 저장' })).toBeDisabled())
  expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: /USER/ })).toBeChecked()
})

test('계정이 꺼진 구성원의 활성화가 거절되면 이유 토스트만 뜨고 스위치는 그대로다 (WP-2921)', async () => {
  const off = createUserDetail({
    id: USER_ID,
    name: '꺼진 계정',
    username: `user${USER_ID}`,
    email: `user${USER_ID}@example.com`,
    roles: [ROLES_LIST[0]],
    isActive: false,
  })
  const { user, calls } = renderDetail(off, ROLES_LIST, [], () =>
    HttpResponse.json({ message: '계정 자체가 비활성이라 워크스페이스 활성 상태를 켜 수 없습니다' }, { status: 409 }),
  )
  const toggle = await screen.findByRole('switch', { name: '활성 상태' })
  expect(toggle).not.toBeChecked()

  await user.click(toggle)

  expect(await screen.findByText('계정 자체가 비활성이라 워크스페이스 활성 상태를 켜 수 없습니다')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: '활성 상태' })).not.toBeChecked()
  // WP-2919 이후 화면이 지금 본 값(expectedActive)을 함께 보낸다.
  expect(calls.actives).toEqual([{ active: true, expectedActive: false }])
})

// WP-3109 — 쓰기 단추를 서버 API 권한대로 보인다. 권한 없는 단추는 비활성이 아니라 보이지 않는다.
test('user:read 만 있으면 기본 정보에 역할 줄만 읽기 전용으로 보이고, 활성·역할 할당은 없고 역할 목록을 부르지 않는다 (WP-3109)', async () => {
  const { calls } = renderDetail(INITIAL_USER, ROLES_LIST, [], undefined, ['user:read'])
  expect(await screen.findByText('기본 정보')).toBeInTheDocument()
  expect(screen.getByTestId('user-detail-roles')).toHaveTextContent('USER')
  // 권한 응답이 끝난 뒤에도 섹션이 없다.
  await waitFor(() => expect(calls.permGets).toBe(1))
  await settlePermissions()
  expect(screen.queryByRole('switch', { name: '활성 상태' })).not.toBeInTheDocument()
  expect(screen.queryByText('역할 할당')).not.toBeInTheDocument()
  expect(calls.roleGets).toBe(0)
})

test('역할이 없는 구성원의 역할 줄은 「없음」이다 (WP-3109)', async () => {
  renderDetail({ ...INITIAL_USER, roles: [] }, ROLES_LIST, [], undefined, ['user:read'])
  expect(await screen.findByTestId('user-detail-roles')).toHaveTextContent('없음')
})

test('user:write 가 있으면 활성 스위치가 보인다 (WP-3109)', async () => {
  const { calls } = renderDetail(INITIAL_USER, ROLES_LIST, [], undefined, ['user:read', 'user:write'])
  expect(await screen.findByRole('switch', { name: '활성 상태' })).toBeInTheDocument()
  expect(screen.queryByText('역할 할당')).not.toBeInTheDocument()
  expect(calls.roleGets).toBe(0)
})

test('role:assign 만 있고 role:read 가 없으면 역할 할당이 없고 역할 목록을 부르지 않는다 (WP-3109)', async () => {
  const { calls } = renderDetail(INITIAL_USER, ROLES_LIST, [], undefined, ['user:read', 'role:assign'])
  await screen.findByText('기본 정보')
  await waitFor(() => expect(calls.permGets).toBe(1))
  await settlePermissions()
  expect(screen.queryByText('역할 할당')).not.toBeInTheDocument()
  expect(calls.roleGets).toBe(0)
})

test('role:assign + role:read 가 있으면 역할 할당이 보이고 저장 payload 가 맞다 (WP-3109)', async () => {
  const { user, calls } = renderDetail(INITIAL_USER, ROLES_LIST, [], undefined, ['user:read', 'role:assign', 'role:read'])
  await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }))
  await user.click(screen.getByRole('button', { name: '역할 저장' }))
  await waitFor(() => expect(calls.roleSaves).toEqual([{ roleIds: [1, 2], expectedRoleIds: [1] }]))
  expect(screen.queryByRole('switch', { name: '활성 상태' })).not.toBeInTheDocument()
})

test('역할 목록이 500 이어도 목록으로 돌아가지 않고 역할 할당 자리에만 실패 안내와 다시 시도가 나오며, 성공하면 섹션이 보인다 (WP-3109)', async () => {
  let fail = true
  const { user, location } = renderDetail(
    INITIAL_USER,
    ROLES_LIST,
    [http.get('/api/v1/roles', () => (fail ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(ROLES_LIST)))],
    undefined,
    ['user:read', 'user:write', 'role:assign', 'role:read'],
  )
  expect(await screen.findByText('역할 목록을 불러오지 못했습니다')).toBeInTheDocument()
  expect(screen.getByText('기본 정보')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: '활성 상태' })).toBeInTheDocument()
  expect(location()).toBe(`/settings/users/${USER_ID}`)

  fail = false
  await user.click(screen.getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByRole('checkbox', { name: /USER/ })).toBeChecked()
  expect(screen.queryByText('역할 목록을 불러오지 못했습니다')).not.toBeInTheDocument()
})

test('권한 조회가 끝나기 전에는 활성·역할 할당 섹션을 그리지 않는다 (WP-3109)', async () => {
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  renderDetail(INITIAL_USER, ROLES_LIST, [
    http.get('/api/v1/auth/me/permissions', async () => {
      await held
      return HttpResponse.json(['user:read', 'user:write'])
    }),
  ], undefined, ['user:read'])
  await screen.findByText('기본 정보')
  expect(screen.queryByRole('switch', { name: '활성 상태' })).not.toBeInTheDocument()
  release()
  expect(await screen.findByRole('switch', { name: '활성 상태' })).toBeInTheDocument()
})
