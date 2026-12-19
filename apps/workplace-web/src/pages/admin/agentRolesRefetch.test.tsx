// AI 상세 역할 저장과 늦은 재조회(WP-3086) — 저장 전에 시작된 배경 재조회가 저장 뒤 늦게 끝나도 체크가 저장 전 역할로 되돌지 않는지 본다.
// 역할 칸(UserRolesSection)은 user prop 이 바뀌면 서버 역할이 바뀐 것으로 받는다(WP-3072) — 낡은 재조회 응답이 캐시를 덮으면 그 prop 이
// 저장 전 역할로 돌아와 방금 한 저장이 취소된 것처럼 보인다. 상세 페이지 전체(agentManagement.test.tsx)와 같은 방식으로 띄우되, 이 테스트에 필요한 API 만 깐다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, expect, test } from 'vitest'

import { withAppProviders } from '@/test/kits/appProviders'
import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { gate } from '@/test/loadErrorRetry'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { AgentResponse } from '@/types/agent'
import type { RoleResponse } from '@/types/role'

import { createRole, createUserDetail } from '../../../e2e/factories/auth.factory'
import { agentRuntimeApi } from '../../test/kits/admin/agentRuntime'
import AgentDetailPage from './AgentDetailPage'

beforeEach(() => {
  server.use(...helpBundleHandlers(), ...shellHandlers)
})

const AGENT: AgentResponse = {
  id: 100,
  username: 'ai-dev',
  name: '내부봇',
  email: null,
  isActive: true,
  createdAt: '2026-05-20T09:00:00Z',
  ownerName: null,
  lastKeyUsedAt: null,
  description: null,
  instructions: null,
  type: 'REGULAR',
  runtime: 'INTERNAL',
  runMode: 'SERVER',
}

// USER(1) · AGENT(3) · VIEWER(5) 는 AI 에게 보이는 역할이다.
const ROLES: RoleResponse[] = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  createRole({ id: 3, name: 'AGENT', description: 'AI 에이전트', isSystem: true }),
  createRole({ id: 5, name: 'VIEWER', description: '보기 전용', isSystem: false }),
]

/**
 * AI 상세 화면 — 계정 상세(GET /users/:id)가 돌려줄 역할은 api.roleIds 를 바꿔 정한다.
 * api.hold 에 문(gate)을 걸면 그다음 GET 하나가 그때의 역할로 응답을 만들어 두고 문이 열릴 때까지 붙잡힌다 — 「저장 전에 시작해 늦게 끝나는 재조회」.
 */
async function renderRoles() {
  const api = { roleIds: [1], hold: null as ReturnType<typeof gate> | null, held: false }
  const view = renderScreen(
    withAppProviders(
      <Routes>
        <Route path="/settings/agents/:id" element={<AgentDetailPage />} />
      </Routes>,
    ),
    {
      path: '/settings/agents/100',
      auth: { isAdmin: true },
      handlers: [
        http.get('/api/v1/admin/agents/:id', () => HttpResponse.json(AGENT)),
        http.get('/api/v1/users/:id', async () => {
          const body = createUserDetail({
            id: 100,
            username: AGENT.username,
            name: AGENT.name,
            kind: 'AGENT',
            roles: ROLES.filter((r) => api.roleIds.includes(r.id)),
          })
          if (api.hold && !api.held) {
            api.held = true
            await api.hold.promise
          }
          return HttpResponse.json(body)
        }),
        http.get('/api/v1/roles', () => HttpResponse.json(ROLES)),
        http.put('/api/v1/users/:id/roles', async ({ request }) => {
          const body = (await request.json()) as { roleIds: number[] }
          api.roleIds = body.roleIds
          return new HttpResponse(null, { status: 204 })
        }),
        http.get('/api/v1/admin/agents/:id/keys', () => HttpResponse.json([])),
        http.get('/api/v1/admin/agents/:id/provider-credential', () => HttpResponse.json({ message: '없음' }, { status: 404 })),
        http.get('/api/v1/admin/agents/:id/models', () => HttpResponse.json({ models: [] })),
        // 공통 비서 지정 조회 — 상세의 사용 스위치 문구가 읽는다.
        http.get('/api/v1/admin/workspace-assistant', () =>
          HttpResponse.json({ agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null }),
        ),
        ...agentRuntimeApi().handlers,
      ],
    },
  )
  await screen.findByTestId('agent-detail-page')
  const access = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-help="agent.roles"]')
    expect(el).not.toBeNull()
    expect(el!.querySelector('#role-1')).not.toBeNull()
    return el!
  })
  return { ...view, access, api }
}

/** 역할 칸이 쓰는 계정 쿼리를 다시 받게 한다 — 창 포커스·다른 화면의 무효화 같은 배경 재조회를 대신한다. */
function refetchAccount(queryClient: { invalidateQueries: (filters: { queryKey: readonly unknown[] }) => Promise<void> }) {
  // AgentProfileSections 의 roleKeys.user(100) 과 같은 키(모듈 안 상수라 글자로 적는다).
  return queryClient.invalidateQueries({ queryKey: ['agents', 'access', 100] })
}

test('저장 전에 시작된 재조회가 저장 뒤 늦게 끝나도 체크를 저장 전 역할로 되돌리지 않는다 (WP-3086)', async () => {
  const { user, access, api, queryClient } = await renderRoles()
  const viewer = within(access).getByRole('checkbox', { name: /VIEWER/ })
  expect(viewer).not.toBeChecked()

  // 저장 전에 재조회를 시작하고 응답(저장 전 역할 [USER])을 붙잡아 둔다.
  api.hold = gate()
  void refetchAccount(queryClient)
  await waitFor(() => expect(api.held).toBe(true))

  await user.click(viewer)
  await user.click(within(access).getByRole('button', { name: '역할 저장' }))
  expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument()
  // 저장 뒤 다시 읽기가 끝나 onSaved 까지 돌았는지 — 저장 단추가 다시 꺼진다. 그 전에 풀면 낡은 응답이 취소 전에 와 고치기 없이도 통과할 수 있다.
  await waitFor(() => expect(within(access).getByRole('button', { name: '역할 저장' })).toBeDisabled())

  // 저장이 끝난 뒤에야 낡은 재조회가 끝난다.
  api.hold.release()
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))

  expect(within(access).getByRole('checkbox', { name: /VIEWER/ })).toBeChecked()
  expect(within(access).getByRole('button', { name: '역할 저장' })).toBeDisabled()
})

test('저장 뒤 시작된 재조회의 새 역할은 그대로 받는다 (WP-3086)', async () => {
  const { user, access, api, queryClient } = await renderRoles()

  await user.click(within(access).getByRole('checkbox', { name: /VIEWER/ }))
  await user.click(within(access).getByRole('button', { name: '역할 저장' }))
  expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument()
  await waitFor(() => expect(within(access).getByRole('button', { name: '역할 저장' })).toBeDisabled())

  // 저장 뒤 다른 관리자가 역할을 [AGENT] 로 바꿨다 — 저장 뒤 시작된 재조회는 막지 않는다.
  api.roleIds = [3]
  await refetchAccount(queryClient)

  await waitFor(() => expect(within(access).getByRole('checkbox', { name: /AGENT/ })).toBeChecked())
  expect(within(access).getByRole('checkbox', { name: /USER/ })).not.toBeChecked()
  expect(within(access).getByRole('checkbox', { name: /VIEWER/ })).not.toBeChecked()
  expect(within(access).getByRole('button', { name: '역할 저장' })).toBeDisabled()
})
