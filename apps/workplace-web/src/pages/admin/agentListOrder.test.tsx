// 설정 › 에이전트 › 목록 탭 순서 바꾸기(WP-2915) — ⋯ 메뉴 「위로/아래로 이동」→ PUT /admin/agents/order 본문, 첫·끝 줄 비활성,
// 개인 비서 줄(손잡이·⋯ 없음·요청에서 제외), ⋯ 누름이 상세 이동을 일으키지 않음.
// 끌기 자체(포인터 좌표)는 jsdom 이 잴 수 없어 E2E(@input, agent-list-order.spec.ts)가 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test } from 'vitest'

import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { AgentResponse } from '@/types/agent'

import { agentRuntimeApi } from '../../test/kits/admin/agentRuntime'
import AgentManagementPage from './AgentManagementPage'

beforeEach(() => {
  server.use(...helpBundleHandlers(), ...shellHandlers)
})

const base = {
  email: null,
  isActive: true,
  createdAt: '2026-05-20T09:00:00Z',
  ownerName: null,
  lastKeyUsedAt: null,
  description: null,
  instructions: null,
  runtime: 'INTERNAL',
  runMode: 'SERVER',
} as const

/** 일반 에이전트 a,b,c(id 1,2,3) + 개인 비서(id 9, 개인 비서 표시를 켰을 때만 목록에 온다). */
function renderOrderable() {
  const regular: AgentResponse[] = [
    { ...base, id: 1, username: 'agent-a', name: '에이전트A', type: 'REGULAR' },
    { ...base, id: 2, username: 'agent-b', name: '에이전트B', type: 'REGULAR' },
    { ...base, id: 3, username: 'agent-c', name: '에이전트C', type: 'REGULAR' },
  ]
  const personal: AgentResponse = { ...base, id: 9, username: '__assistant_u9', name: '개인비서', type: 'PERSONAL', ownerName: '김민수' }
  let list = regular
  const puts: unknown[] = []
  const view = renderScreen(<AgentManagementPage />, {
    path: '/settings/agents',
    handlers: [
      http.get('/api/v1/admin/agents', ({ request }) =>
        HttpResponse.json(new URL(request.url).searchParams.get('includePersonal') === 'true' ? [...list, personal] : list),
      ),
      http.put('/api/v1/admin/agents/order', async ({ request }) => {
        const body = (await request.json()) as { agentIds: number[] }
        puts.push(body)
        list = body.agentIds.map((id) => list.find((a) => a.id === id)!)
        return HttpResponse.json(list)
      }),
      http.get('/api/v1/admin/workspace-assistant', () =>
        HttpResponse.json({ agentUserId: 1, agentName: '에이전트A', hasActiveToken: true, model: null, thinkingDepth: null }),
      ),
      ...agentRuntimeApi().handlers,
    ],
  })
  return { ...view, puts }
}

test('순서 — 비개인 줄마다 ⋯ 메뉴가 있고 첫 줄 「위로 이동」·끝 줄 「아래로 이동」은 비활성이다', async () => {
  const { user, puts } = renderOrderable()
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-menu-1'))
  expect(await screen.findByTestId('agent-move-up-1')).toHaveAttribute('aria-disabled', 'true')
  expect(screen.getByTestId('agent-move-down-1')).not.toHaveAttribute('aria-disabled', 'true')
  await user.keyboard('{Escape}')
  await user.click(screen.getByTestId('agent-menu-3'))
  expect(await screen.findByTestId('agent-move-down-3')).toHaveAttribute('aria-disabled', 'true')
  expect(puts).toEqual([])
})

test('순서 — 「아래로 이동」은 PUT 에 새 순서를 보내고, 메뉴·항목 누름은 상세로 이동하지 않는다', async () => {
  const { user, puts, location } = renderOrderable()
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-menu-1'))
  expect(location()).toBe('/settings/agents')
  await user.click(await screen.findByTestId('agent-move-down-1'))
  await waitFor(() => expect(puts).toEqual([{ agentIds: [2, 1, 3] }]))
  expect(location()).toBe('/settings/agents')
  await waitFor(() =>
    expect(screen.getAllByTestId(/^agent-row-\d+$/).map((r) => r.getAttribute('data-testid'))).toEqual(['agent-row-2', 'agent-row-1', 'agent-row-3']),
  )
})

test('순서 — 손잡이를 눌러도 상세로 이동하지 않는다', async () => {
  const { user, location } = renderOrderable()
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-drag-2'))
  expect(location()).toBe('/settings/agents')
})

test('순서 — 개인 비서 줄은 손잡이·⋯ 가 없고 요청 순서에도 섞이지 않는다', async () => {
  const { user, puts } = renderOrderable()
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('include-personal-toggle'))
  await screen.findByTestId('agent-row-9')
  expect(screen.queryByTestId('agent-drag-9')).toBeNull()
  expect(screen.queryByTestId('agent-menu-9')).toBeNull()
  await user.click(screen.getByTestId('agent-menu-3'))
  await user.click(await screen.findByTestId('agent-move-up-3'))
  await waitFor(() => expect(puts).toEqual([{ agentIds: [1, 3, 2] }]))
})
