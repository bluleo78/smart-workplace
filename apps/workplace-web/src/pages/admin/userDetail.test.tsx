// 설정 › 구성원 상세(/settings/users/:id) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 역할 0개 저장 가드(#150), 활성 상태 끄기 문구·payload(WP-417), 내 계정 스위치 잠금(WP-909), 사람 대상 역할 숨김(WP-728), AI 옛 주소 이동(WP-1075)은
// 응답 → 화면, 입력 → payload 라 브라우저 없이 판정되므로 e2e/pages/admin/user-detail-roles.spec.ts 에서 옮겼다.
// 역할 저장 → PUT → 성공 토스트 배선 1건(@wiring)은 E2E 에 남는다.
// useParams 가 id 를 읽으므로 UserDetailPage 를 라우트 패턴으로 감싸 renderScreen 으로 띄운다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { RoleResponse } from '@/types/role'

import { createRole, createUserDetail } from '../../../e2e/factories/auth.factory'
import UserDetailPage from './UserDetailPage'

const USER_ID = 4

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
 */
function renderDetail(user = INITIAL_USER, roles: RoleResponse[] = ROLES_LIST) {
  const calls = { roleSaves: [] as unknown[], actives: [] as unknown[] }
  const view = renderScreen(
    <Routes>
      <Route path="/settings/users/:id" element={<UserDetailPage />} />
    </Routes>,
    {
      path: `/settings/users/${user.id}`,
      handlers: [
        http.get(`/api/v1/users/${user.id}`, () => HttpResponse.json(user)),
        http.get('/api/v1/roles', () => HttpResponse.json(roles)),
        http.put(`/api/v1/users/${user.id}/roles`, async ({ request }) => {
          calls.roleSaves.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
        http.put(`/api/v1/users/${user.id}/active`, async ({ request }) => {
          calls.actives.push(await request.json())
          return new HttpResponse(null, { status: 204 })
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
  const { user, calls } = renderDetail()
  expect(
    await screen.findByText('비활성 구성원은 이 워크스페이스에 들어올 수 없어요. 다른 워크스페이스에는 영향이 없어요.'),
  ).toBeInTheDocument()

  await user.click(screen.getByRole('switch', { name: '활성 상태' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent(
    '비활성화하면 이 사용자는 이 워크스페이스에 들어올 수 없어요. 다른 워크스페이스와 계정은 그대로예요. 계속할까요?',
  )
  await user.click(within(dialog).getByRole('button', { name: '비활성화' }))

  await waitFor(() => expect(calls.actives).toEqual([{ active: false }]))
  await waitFor(() => expect(screen.getByRole('switch', { name: '활성 상태' })).not.toBeChecked())
})

test('내 계정 상세에서는 활성 상태 스위치가 처음부터 막혀 있고 이유가 보인다 (WP-909)', async () => {
  const me = createUserDetail({ id: 1, name: '나', username: 'me', email: 'me@example.com', roles: ROLES_LIST })
  const { calls } = renderDetail(me)
  const toggle = await screen.findByRole('switch', { name: '활성 상태' })
  expect(toggle).toBeChecked()
  expect(toggle).toBeDisabled()
  expect(screen.getByText('내 계정은 비활성화할 수 없어요.')).toBeInTheDocument()
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  expect(calls.actives).toEqual([])
})

// AI 대상의 역할 거르기(WP-728)는 에이전트 상세로 옮겨 agentManagement.test.tsx 가 본다(WP-1075).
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

// WP-2696 — 가입일은 브라우저 로컬 타임존이 아니라 KST 날짜로 표시한다(UTC 화면에서 하루 어긋남 방지).
test('가입일이 KST 날짜로 표시된다 (WP-2696)', async () => {
  // 러너 타임존을 UTC 로 고정 — KST 러너에서는 로컬 타임존 구현도 같은 날짜를 내어 회귀를 못 잡기 때문(vitest 전역 TZ=Asia/Seoul).
  const prevTz = process.env.TZ
  process.env.TZ = 'UTC'
  try {
    // 전제: TZ=UTC 가 실제로 발효돼야 로컬 구현 회귀 커버리지가 산다(DateDivider.test.tsx 와 같게).
    expect(new Date('2026-12-10T23:27:29Z').getDate()).toBe(10)
    renderDetail(createUserDetail({
      id: 7,
      createdAt: '2026-12-10T23:27:29Z', // KST 2026-12-11 08:27
      roles: ROLES_LIST,
    }))
    expect(await screen.findByText('가입일')).toBeInTheDocument()
    expect(screen.getByText('2026-12-11')).toBeInTheDocument()
    // 옛 로컬 표기는 이슈 증상 문자열(「2026. 12. 10.」)로, 로컬 ISO 표기는 2026-12-10 으로 나온다 — 둘 다 화면에 없어야 한다.
    expect(screen.queryByText('2026-12-10')).not.toBeInTheDocument()
    expect(screen.queryByText('2026. 12. 10.')).not.toBeInTheDocument()
  } finally {
    // prevTz 가 undefined 면 문자열 "undefined" 가 남지 않게 제거한다(DateDivider.test.tsx 와 같게).
    if (prevTz === undefined) delete process.env.TZ
    else process.env.TZ = prevTz
  }
})
