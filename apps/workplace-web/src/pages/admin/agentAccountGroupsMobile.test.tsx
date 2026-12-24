// 설정 › 에이전트 › 계정 탭 모바일 머리(WP-2905) — 주 액션은 「+ 계정 추가」(머리에 인라인), 「+ 그룹」은 머리 ⋯ 메뉴 쪽이다.
// 뷰포트는 파일마다 하나만 쓸 수 있어(mockViewport) 데스크톱 판정인 agentAccountGroups.test.tsx 와 파일을 나눴다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createAccount } from '../../test/kits/admin/agentAccounts'
import AgentManagementPage from './AgentManagementPage'

mockViewport()

function renderMobile(groupCalls: unknown[] = []) {
  return renderScreen(<AgentManagementPage />, {
    path: '/settings/agents/accounts',
    handlers: [
      http.get('/api/v1/admin/agent-accounts', () => HttpResponse.json([createAccount({ id: 1, label: '계정A' })])),
      http.get('/api/v1/admin/agent-account-groups', () => HttpResponse.json([])),
      http.post('/api/v1/admin/agent-account-groups', async ({ request }) => {
        groupCalls.push(await request.json())
        return HttpResponse.json({ id: 9, name: 'n', sortOrder: 0 }, { status: 201 })
      }),
    ],
  })
}

test('mobile_headerMenuHasGroupAction_andPrimaryIsAddAccount', async () => {
  const groupCalls: unknown[] = []
  const { user } = renderMobile(groupCalls)
  const header = await screen.findByTestId('page-header')
  await screen.findByTestId('agent-account-row-1')
  // 주 액션 「계정 추가」 — 머리에 인라인(데스크톱의 글자 단추가 아니라 아이콘 단추), 한 번만 그려진다.
  const primary = within(header).getByTestId('agent-account-new')
  expect(primary).toHaveAccessibleName('계정 추가')
  expect(screen.getAllByTestId('agent-account-new')).toHaveLength(1)
  // 「+ 그룹」 — 머리 안(⋯ 메뉴 쪽)에 한 번만 있고, 주 액션과 다른 단추다.
  const group = within(header).getByTestId('agent-account-group-add')
  expect(screen.getAllByTestId('agent-account-group-add')).toHaveLength(1)
  expect(group).toHaveTextContent('+ 그룹')
  expect(group).not.toBe(primary)
  expect(within(header).getByTestId('mobile-header-inline-action')).toContainElement(group)
  // 누르면 새 그룹 이름 입력이 열리고 Enter 로 만든다.
  await user.click(group)
  await user.type(await screen.findByTestId('agent-account-group-name-input'), '보안{Enter}')
  await waitFor(() => expect(groupCalls).toEqual([{ name: '보안' }]))
})

test('mobile_primaryAddAccount_opensDialog', async () => {
  const { user } = renderMobile()
  await screen.findByTestId('agent-account-row-1')
  await user.click(screen.getByTestId('agent-account-new'))
  expect(await screen.findByTestId('agent-account-dialog')).toBeInTheDocument()
})

test('mobile_otherTabs_keepHeaderActionsFolded', async () => {
  renderScreen(<AgentManagementPage />, {
    path: '/settings/agents/locations',
    handlers: [
      http.get('/api/v1/admin/agent-locations', () => HttpResponse.json([])),
      http.get('/api/v1/admin/agent-runtime-summaries', () => HttpResponse.json([])),
    ],
  })
  await screen.findByTestId('agent-location-new')
  expect(screen.queryByTestId('agent-account-group-add')).toBeNull()
  expect(screen.queryByTestId('agent-account-new')).toBeNull()
})

test('mobile_settingsTab_hasNoHeaderActions', async () => {
  renderScreen(<AgentManagementPage />, {
    path: '/settings/agents/settings',
    handlers: [http.get('/api/v1/admin/workspace-ai-settings', () => HttpResponse.json({ webSearchAllowed: true }))],
    auth: { isAdmin: true },
  })
  await screen.findByRole('switch', { name: '웹 검색 허용' })
  for (const id of ['agent-account-new', 'new-agent-trigger', 'agent-account-group-add', 'agent-group-add']) {
    expect(screen.queryByTestId(id)).toBeNull()
  }
  // 머리에 ⋯(더보기)도, 항목이 하나일 때 인라인으로 그려지는 자리도 없다 — 머리 액션이 아예 없다.
  const header = within(screen.getByTestId('page-header'))
  expect(header.queryByRole('button', { name: '더보기' })).toBeNull()
  expect(header.queryByTestId('mobile-header-inline-action')).toBeNull()
})
