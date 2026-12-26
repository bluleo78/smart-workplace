// 설정 › 에이전트 › 목록 탭의 그룹(WP-2916) — 머리줄·개수·빈 그룹 줄, 그룹 만들기·이름 바꾸기·순서·삭제, 에이전트 ⋯ 메뉴의 그룹 옮기기,
// 저장 실패 되돌리기, 개인 비서 구역. 끌기 자체(포인터 좌표)는 jsdom 이 잴 수 없어 순수 함수(groupedRows.test.ts)가 지킨다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, test } from 'vitest'

import { helpBundleHandlers } from '@/test/kits/help/helpBundleKit'
import { gate } from '@/test/loadErrorRetry'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { AgentGroup, AgentResponse } from '@/types/agent'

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

const agent = (id: number, name: string, groupId: number | null, type: AgentResponse['type'] = 'REGULAR'): AgentResponse => ({
  ...base,
  id,
  username: `agent-${id}`,
  name,
  type,
  groupId,
})

interface Setup {
  agents?: AgentResponse[]
  groups?: AgentGroup[]
  orderStatus?: number
  createStatus?: number
  /** 그룹 삭제 응답 상태 — 204 면 다음 목록 조회에서 그 그룹이 빠진다. */
  deleteStatus?: number
  /** 그룹 삭제 응답을 붙잡는 약속 — 풀기 전까지 DELETE 가 끝나지 않는다. */
  deleteHold?: Promise<void>
  /** 지운 뒤 그룹 목록 재조회를 붙잡는 약속 — 풀기 전까지 지운 머리줄이 남아 있다. */
  refetchHold?: Promise<void>
  /** 지운 뒤 에이전트 목록 재조회를 붙잡는 약속 — 그룹 목록만 먼저 온다. */
  agentsRefetchHold?: Promise<void>
}

function render({ agents, groups = [], orderStatus = 200, createStatus = 201, deleteStatus = 204, deleteHold, refetchHold, agentsRefetchHold }: Setup = {}) {
  const list = agents ?? [agent(1, '에이전트A', null), agent(2, '에이전트B', null), agent(3, '에이전트C', null)]
  const calls: { method: string; url: string; body: unknown }[] = []
  // 지운 그룹 — 서버처럼 다음 조회부터 그룹에서 빼고 소속 에이전트는 그룹 없음으로 돌려준다.
  const deleted = new Set<number>()
  const current = () => list.map((a) => (a.groupId != null && deleted.has(a.groupId) ? { ...a, groupId: null } : a))
  const rec = async (method: string, request: Request) => {
    const text = await request.clone().text()
    calls.push({ method, url: new URL(request.url).pathname.replace('/api/v1', ''), body: text ? JSON.parse(text) : undefined })
  }
  const view = renderScreen(<AgentManagementPage />, {
    path: '/settings/agents',
    handlers: [
      http.get('/api/v1/admin/agents', async ({ request }) => {
        // 붙잡았던 응답은 이름을 바꿔 준다 — 늦게 온 목록이 그려졌는지 알 수 있게.
        const late = deleted.size > 0 && agentsRefetchHold
        if (late) await late
        const all = late ? current().map((a) => ({ ...a, name: `${a.name} 다시` })) : current()
        return HttpResponse.json(new URL(request.url).searchParams.get('includePersonal') === 'true' ? all : all.filter((a) => a.type !== 'PERSONAL'))
      }),
      http.get('/api/v1/admin/agent-groups', async () => {
        if (deleted.size > 0) await refetchHold
        return HttpResponse.json(groups.filter((g) => !deleted.has(g.id)))
      }),
      http.put('/api/v1/admin/agents/order', async ({ request }) => {
        await rec('PUT', request)
        return orderStatus === 200 ? HttpResponse.json(list) : HttpResponse.json({ message: 'x' }, { status: orderStatus })
      }),
      http.put('/api/v1/admin/agents/:id/group', async ({ request }) => {
        await rec('PUT', request)
        return HttpResponse.json(list)
      }),
      http.post('/api/v1/admin/agent-groups', async ({ request }) => {
        await rec('POST', request)
        return createStatus === 201
          ? HttpResponse.json({ id: 99, name: 'n', sortOrder: 9 }, { status: 201 })
          : HttpResponse.json({ message: 'dup', errors: { code: 'AGENT_GROUP_NAME_TAKEN' } }, { status: createStatus })
      }),
      http.patch('/api/v1/admin/agent-groups/:id', async ({ request }) => {
        await rec('PATCH', request)
        return HttpResponse.json({ id: 1, name: 'x', sortOrder: 0 })
      }),
      http.put('/api/v1/admin/agent-groups/order', async ({ request }) => {
        await rec('PUT', request)
        return HttpResponse.json(groups)
      }),
      http.delete('/api/v1/admin/agent-groups/:id', async ({ request, params }) => {
        await rec('DELETE', request)
        await deleteHold
        if (deleteStatus !== 204) return HttpResponse.json({ message: '삭제 실패' }, { status: deleteStatus })
        deleted.add(Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
      http.get('/api/v1/admin/workspace-assistant', () =>
        HttpResponse.json({ agentUserId: 1, agentName: '에이전트A', hasActiveToken: true, model: null, thinkingDepth: null }),
      ),
      ...agentRuntimeApi().handlers,
    ],
  })
  return { ...view, calls }
}

/** 「그룹 옮기기」 하위 메뉴를 키보드로 연다 — jsdom 은 호버로 연 하위 메뉴가 곧 닫힌다. */
async function openGroupSubmenu(user: ReturnType<typeof render>['user'], agentId: number) {
  const trigger = await screen.findByTestId(`agent-move-group-${agentId}`)
  trigger.focus()
  await user.keyboard('{ArrowRight}')
}

const G = (id: number, name: string): AgentGroup => ({ id, name, sortOrder: id })
const twoGroups = [G(1, '개발'), G(2, '보안')]
const grouped = [agent(1, '에이전트A', 1), agent(2, '에이전트B', 1), agent(3, '에이전트C', null)]

test('noGroups_flatList_noHeaders', async () => {
  render()
  await screen.findByTestId('agent-row-1')
  expect(screen.queryByTestId(/^agent-group-header-/)).toBeNull()
})

test('groups_renderHeadersCountsAndEmptyRow', async () => {
  render({ agents: grouped, groups: twoGroups })
  const h1 = await screen.findByTestId('agent-group-header-1')
  expect(h1).toHaveTextContent('개발')
  expect(screen.getByTestId('agent-group-count-1')).toHaveTextContent('2')
  expect(screen.getByTestId('agent-group-header-2')).toHaveTextContent('보안')
  expect(screen.getByTestId('agent-group-count-2')).toHaveTextContent('0')
  expect(screen.getByTestId('agent-group-empty-2')).toHaveTextContent('비어 있음')
  expect(screen.getByTestId('agent-group-header-none')).toHaveTextContent('그룹 없음')
  expect(screen.getByTestId('agent-group-count-none')).toHaveTextContent('1')
  const order = screen.getAllByTestId(/^(agent-row|agent-group-header|agent-group-empty)-/).map((e) => e.getAttribute('data-testid'))
  expect(order).toEqual([
    'agent-group-header-1',
    'agent-row-1',
    'agent-row-2',
    'agent-group-header-2',
    'agent-group-empty-2',
    'agent-group-header-none',
    'agent-row-3',
  ])
})

// WP-2961: 머리줄 이름 단추로 그룹을 접고 편다 — 접힌 그룹의 에이전트 줄만 사라지고 다른 그룹은 그대로, 처음엔 모두 펼쳐져 있다.
test('groupHeader_toggle_collapsesAndExpandsItsAgents', async () => {
  const { user } = render({ agents: [agent(1, '에이전트A', 1), agent(2, '에이전트B', 2)], groups: twoGroups })
  const toggle = await screen.findByTestId('agent-group-toggle-1')
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('에이전트A')).toBeInTheDocument()
  expect(screen.getByText('에이전트B')).toBeInTheDocument()
  await user.click(toggle)
  expect(screen.queryByText('에이전트A')).toBeNull()
  expect(screen.getByText('에이전트B')).toBeInTheDocument()
  expect(screen.getByTestId('agent-group-toggle-1')).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByTestId('agent-group-toggle-1'))
  expect(await screen.findByText('에이전트A')).toBeInTheDocument()
  expect(screen.getByTestId('agent-group-toggle-1')).toHaveAttribute('aria-expanded', 'true')
})

// WP-2961 리뷰 후속: 접기 단추는 「<그룹 이름> 접기/펼치기」라는 이름을 가진다 — 상태에 따라 바뀐다.
test('groupHeader_toggle_hasAccessibleNameFollowingState', async () => {
  const { user } = render({ agents: [agent(1, '에이전트A', 1)], groups: twoGroups })
  await user.click(await screen.findByRole('button', { name: '개발 접기' }))
  expect(screen.getByRole('button', { name: '개발 펼치기' })).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('button', { name: '개발 접기' })).toBeNull()
})

// WP-2961 리뷰 후속: 접힌 그룹으로 옮기면 그 그룹이 펴져 줄이 사라지지 않는다(키보드 포커스를 잃지 않게).
describe('movingIntoCollapsedGroup_expandsIt', () => {
  const agents = [agent(1, '에이전트A', 1), agent(3, '에이전트C', null), agent(4, '에이전트D', 2)]

  test('rowMenuMoveUp', async () => {
    const { user, calls } = render({ agents, groups: twoGroups })
    await user.click(await screen.findByTestId('agent-group-toggle-2'))
    expect(screen.queryByTestId('agent-row-4')).toBeNull()
    // 에이전트C 는 그룹 없음 맨 위 — 위로 가면 접힌 보안 그룹 맨 끝으로 들어간다
    await user.click(screen.getByTestId('agent-menu-3'))
    await user.click(await screen.findByTestId('agent-move-up-3'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(screen.getByTestId('agent-group-toggle-2')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('agent-row-3')).toBeInTheDocument()
    expect(screen.getByTestId('agent-row-4')).toBeInTheDocument()
  })

  test('rowMenuMoveToGroup', async () => {
    const { user, calls } = render({ agents, groups: twoGroups })
    await user.click(await screen.findByTestId('agent-group-toggle-2'))
    await user.click(screen.getByTestId('agent-menu-3'))
    await openGroupSubmenu(user, 3)
    await user.click(await screen.findByTestId('agent-move-group-3-2'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(screen.getByTestId('agent-group-toggle-2')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('agent-row-3')).toBeInTheDocument()
  })
})

// WP-3673 리뷰 후속: 새 그룹 이름을 끝낸 Enter 를 누르고 있으면 반복 입력이 ⋯ 로 넘어온다 — 메뉴를 다시 열지 않는다.
test('rowMenu_heldEnterDoesNotOpen', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups })
  const menu = await screen.findByTestId('agent-menu-3')
  menu.focus()
  fireEvent.keyDown(menu, { key: 'Enter', repeat: true })
  expect(menu).toHaveAttribute('aria-expanded', 'false')
  // 뗐다가 다시 누른 Enter 는 그대로 연다.
  await user.keyboard('{Enter}')
  expect(menu).toHaveAttribute('aria-expanded', 'true')
})

test('allGrouped_hidesUngroupedHeader', async () => {
  render({ agents: [agent(1, '에이전트A', 1), agent(2, '에이전트B', 2)], groups: twoGroups })
  await screen.findByTestId('agent-group-header-1')
  expect(screen.queryByTestId('agent-group-header-none')).toBeNull()
})

test('addGroup_enterCreates_escCancels', async () => {
  const { user, calls } = render()
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-group-add'))
  await user.type(await screen.findByTestId('agent-group-name-input'), '취소할이름{Escape}')
  expect(screen.queryByTestId('agent-group-name-input')).toBeNull()
  expect(calls).toEqual([])
  await user.click(screen.getByTestId('agent-group-add'))
  await user.type(await screen.findByTestId('agent-group-name-input'), '보안{Enter}')
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/admin/agent-groups', body: { name: '보안' } }]))
  await waitFor(() => expect(screen.queryByTestId('agent-group-name-input')).toBeNull())
})

test('listGroupAdd_inPageHeader_opensCreateRowBeforeUngrouped', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-3')
  await user.click(screen.getByTestId('agent-group-add'))
  const row = await screen.findByTestId('agent-group-create-row')
  expect(row.nextElementSibling).toBe(screen.getByTestId('agent-group-header-none'))
  expect(screen.getByTestId('agent-group-name-input')).toHaveFocus()
})

test('listGroupAdd_escape_returnsFocusToHeaderButton', async () => {
  const { user } = render()
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-group-add'))
  await user.type(await screen.findByTestId('agent-group-name-input'), '{Escape}')
  expect(screen.queryByTestId('agent-group-name-input')).toBeNull()
  expect(screen.getByTestId('agent-group-add')).toHaveFocus()
})

test('groupsWithoutAgents_showsGroupHeaders_notEmptyMessage', async () => {
  render({ agents: [], groups: twoGroups })
  expect(await screen.findByTestId('agent-group-header-1')).toBeInTheDocument()
  expect(screen.queryByText('에이전트 없음')).toBeNull()
})

test('listGroupAdd_noGroups_createRowFirst', async () => {
  const { user } = render()
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-group-add'))
  const row = await screen.findByTestId('agent-group-create-row')
  expect(row.parentElement?.firstElementChild).toBe(row)
})

test('listGroupAdd_twice_keepsInput', async () => {
  const { user } = render()
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-group-add'))
  const input = await screen.findByTestId('agent-group-name-input')
  await user.type(input, '보')
  await user.click(screen.getByTestId('agent-group-add'))
  expect(screen.getByTestId('agent-group-name-input')).toBe(input)
  expect(input).toHaveValue('보')
})

test('rowMenuNewGroup_createsWithAgent_andHighlights', async () => {
  const { user, calls } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-3')
  await user.click(screen.getByTestId('agent-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-move-group-3-new'))
  await user.type(await screen.findByTestId('agent-group-name-input'), '보안2')
  // 만든 뒤 다시 받는 그룹 목록에 응답 id(99)의 그룹이 실린다 — 그 머리줄이 강조된다.
  server.use(http.get('/api/v1/admin/agent-groups', () => HttpResponse.json([...twoGroups, G(99, '보안2')])))
  await user.click(screen.getByTestId('agent-group-create-submit'))
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/admin/agent-groups', body: { name: '보안2', agentId: 3 } }]))
  await waitFor(() => expect(screen.getByTestId('agent-group-header-99')).toHaveAttribute('data-highlighted', 'true'))
})

test('rowMenuNewGroup_inputFocusedAndTyping', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-3')
  await user.click(screen.getByTestId('agent-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-move-group-3-new'))
  const input = await screen.findByTestId('agent-group-name-input')
  await waitFor(() => expect(input).toHaveFocus())
  // 행 메뉴로 연 직후 입력에 포커스가 있고 타이핑이 입력에 들어가는 흐름을 본다 — 포커스 복귀 막기 자체는 useMenuPickFocus.test.tsx 가 지킨다(jsdom 은 Radix 포커스 뺏김을 재현하지 못한다).
  await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
  expect(input).toHaveFocus()
  await user.keyboard('보안')
  expect(input).toHaveValue('보안')
})

test('rowMenuOtherItem_returnsFocusToTrigger', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-menu-1'))
  await user.click(await screen.findByTestId('agent-move-down-1'))
  await waitFor(() => expect(screen.getByTestId('agent-menu-1')).toHaveFocus())
})

test('rowMenuNewGroup_escape_returnsFocusToRowMenu', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-3')
  await user.click(screen.getByTestId('agent-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-move-group-3-new'))
  await screen.findByTestId('agent-group-name-input')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByTestId('agent-menu-3')).toHaveFocus())
})

test('runModeCell_isPlainText', async () => {
  render()
  const cell = await screen.findByTestId('agent-runtime-cell-1')
  expect(cell).toHaveTextContent('기본')
  expect(cell.querySelector('[data-slot="badge"]')).toBeNull()
})

test('addGroup_duplicate_showsErrorKeepsInput', async () => {
  const { user } = render({ createStatus: 409 })
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('agent-group-add'))
  await user.type(await screen.findByTestId('agent-group-name-input'), '개발{Enter}')
  expect(await screen.findByText('같은 이름의 그룹이 있어요.')).toBeInTheDocument()
  expect(screen.getByTestId('agent-group-name-input')).toHaveValue('개발')
})

test('agentMenu_moveToGroup_sendsPut', async () => {
  const { user, calls } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-3')
  await user.click(screen.getByTestId('agent-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-move-group-3-2'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agents/3/group', body: { groupId: 2 } }]))
})

test('agentMenu_newGroup_postsWithAgentId', async () => {
  const { user, calls } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-3')
  await user.click(screen.getByTestId('agent-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-move-group-3-new'))
  await user.type(await screen.findByTestId('agent-group-name-input'), '운영{Enter}')
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/admin/agent-groups', body: { name: '운영', agentId: 3 } }]))
})

test('agentMenu_moveUpAcrossGroup_sendsGroupIds', async () => {
  const { user, calls } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-3')
  // 에이전트C 는 그룹 없음 맨 위 — 위로 가면 보안 그룹(비어 있음) 맨 끝으로 들어간다.
  await user.click(screen.getByTestId('agent-menu-3'))
  await user.click(await screen.findByTestId('agent-move-up-3'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agents/order', body: { agentIds: [1, 2, 3], groupIds: [1, 1, 2] } }]))
})

test('staleGroup_agentKeepsSavedGroupId_andRefetchesGroups', async () => {
  // 에이전트 4 는 캐시에 없는 그룹 77 소속 — 화면은 그룹 없음에 두지만 순서 저장에는 77 을 그대로 보낸다.
  const list = [...grouped, agent(4, '에이전트D', 77)]
  const { user, calls } = render({ agents: list, groups: twoGroups })
  await screen.findByTestId('agent-row-4')
  await user.click(screen.getByTestId('agent-menu-3'))
  await user.click(await screen.findByTestId('agent-move-up-3'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agents/order', body: { agentIds: [1, 2, 3, 4], groupIds: [1, 1, 2, 77] } }]))
})

test('staleGroup_menuLetsRemoveToUngrouped — 캐시에 없는 그룹 소속이어도 「그룹 없음」을 골라 뺄 수 있다(리뷰 후속)', async () => {
  // 에이전트 4 는 캐시에 없는 그룹 77 소속 — 화면은 그룹 없음 구역에 두지만 메뉴의 현재 소속은 저장된 77 이라 「그룹 없음」이 열려 있다.
  const list = [...grouped, agent(4, '에이전트D', 77)]
  const { user, calls } = render({ agents: list, groups: twoGroups })
  await user.click(await screen.findByTestId('agent-menu-4'))
  await openGroupSubmenu(user, 4)
  const none = await screen.findByTestId('agent-move-group-4-none')
  expect(none).not.toHaveAttribute('data-disabled')
  await user.click(none)
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agents/4/group', body: { groupId: null } }]))
})

test('headerMenu_rename_patch', async () => {
  const { user, calls } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-group-header-1')
  await user.click(screen.getByTestId('agent-group-menu-1'))
  await user.click(await screen.findByTestId('agent-group-rename-1'))
  const input = await screen.findByTestId('agent-group-name-input')
  expect(input).toHaveValue('개발')
  await user.clear(input)
  await user.type(input, '플랫폼{Enter}')
  await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/admin/agent-groups/1', body: { name: '플랫폼' } }]))
})

test('headerMenu_moveDown_putsOrder', async () => {
  const { user, calls } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-group-header-1')
  await user.click(screen.getByTestId('agent-group-menu-1'))
  expect(await screen.findByTestId('agent-group-move-up-1')).toHaveAttribute('aria-disabled', 'true')
  await user.click(screen.getByTestId('agent-group-move-down-1'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agent-groups/order', body: { groupIds: [2, 1] } }]))
})

test('headerMenu_delete_confirmsThenDeletes', async () => {
  const { user, calls } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-group-header-1')
  await user.click(screen.getByTestId('agent-group-menu-1'))
  await user.click(await screen.findByTestId('agent-group-delete-1'))
  const dialog = await screen.findByRole('alertdialog')
  expect(within(dialog).getByText('에이전트 2개는 그룹 없음으로 옮겨집니다')).toBeInTheDocument()
  expect(calls).toEqual([])
  await user.click(within(dialog).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(calls).toEqual([{ method: 'DELETE', url: '/admin/agent-groups/1', body: undefined }]))
})

/** 머리줄 ⋯ → 「그룹 삭제…」 → 확인까지 키보드로만 한다. 확인 창이 사라질 때까지 기다린다. */
async function deleteGroupByKeyboard(user: ReturnType<typeof render>['user'], groupId: number) {
  const menu = await screen.findByTestId(`agent-group-menu-${groupId}`)
  menu.focus()
  await user.keyboard('{Enter}')
  const item = await screen.findByTestId(`agent-group-delete-${groupId}`)
  item.focus()
  await user.keyboard('{Enter}')
  const dialog = await screen.findByRole('alertdialog')
  within(dialog).getByRole('button', { name: '삭제' }).focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
}

/** 그룹 머리줄이 사라질 때까지 — 삭제 뒤 목록을 다시 받아 그린 것을 확인한다. */
const headerGone = (groupId: number) => waitFor(() => expect(screen.queryByTestId(`agent-group-header-${groupId}`)).toBeNull())

// WP-3674: 그룹을 지우면 확인 창을 연 ⋯ 가 머리줄과 함께 사라진다 — 초점이 body 로 빠지지 않아야 한다.
test('headerMenu_delete_movesFocusToNextGroupMenu', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups })
  await deleteGroupByKeyboard(user, 1)
  await headerGone(1)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-2')).toHaveFocus())
})

test('headerMenu_deleteLastInOrder_movesFocusToPreviousGroupMenu', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups })
  await deleteGroupByKeyboard(user, 2)
  await headerGone(2)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-1')).toHaveFocus())
})

test('headerMenu_deleteOnlyGroup_movesFocusToGroupAdd', async () => {
  const { user } = render({ agents: grouped, groups: [G(1, '개발')] })
  await deleteGroupByKeyboard(user, 1)
  await headerGone(1)
  await waitFor(() => expect(screen.getByTestId('agent-group-add')).toHaveFocus())
})

// 머리줄은 그룹 목록만 와도 사라진다 — 에이전트 목록이 늦어도 그때 바로 옮기고, 늦게 온 목록이 그 초점을 흔들지 않는다.
test('headerMenu_delete_slowAgentList_movesFocusWhenHeaderGoes', async () => {
  const { promise: agentsRefetchHold, release } = gate()
  const { user } = render({ agents: grouped, groups: twoGroups, agentsRefetchHold })
  await deleteGroupByKeyboard(user, 1)
  await headerGone(1)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-2')).toHaveFocus())
  release()
  await waitFor(() => expect(screen.getByTestId('agent-row-1')).toHaveTextContent('에이전트A 다시'))
  expect(screen.getByTestId('agent-group-menu-2')).toHaveFocus()
})

test('headerMenu_delete_failure_keepsFocusOnItsMenu', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups, deleteStatus: 500 })
  await deleteGroupByKeyboard(user, 1)
  expect(await screen.findByText('삭제 실패')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-1')).toHaveFocus())
})

test('headerMenu_delete_doesNotStealFocusMovedElsewhere', async () => {
  const { promise: deleteHold, release } = gate()
  const { user } = render({ agents: grouped, groups: twoGroups, deleteHold })
  await deleteGroupByKeyboard(user, 1)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-1')).toHaveFocus())
  const other = screen.getByTestId('new-agent-trigger')
  other.focus()
  release()
  await headerGone(1)
  expect(other).toHaveFocus()
})

// 응답 전에 둘을 잇달아 지우면 곧 사라질 그룹이 아니라 남는 그룹으로 간다.
test('headerMenu_deleteTwoInARow_skipsLeavingGroup', async () => {
  const { promise: deleteHold, release } = gate()
  const { user } = render({ agents: grouped, groups: [...twoGroups, G(3, '운영')], deleteHold })
  await deleteGroupByKeyboard(user, 1)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-1')).toHaveFocus())
  await deleteGroupByKeyboard(user, 2)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-2')).toHaveFocus())
  release()
  await headerGone(1)
  await headerGone(2)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-3')).toHaveFocus())
})

// 응답 전에는 머리줄이 남아 있어 또 지울 수 있다 — 요청은 한 번만 보낸다.
test('headerMenu_deleteSameGroupTwice_sendsOnce', async () => {
  const { promise: deleteHold, release } = gate()
  const { user, calls } = render({ agents: grouped, groups: twoGroups, deleteHold })
  await deleteGroupByKeyboard(user, 1)
  await deleteGroupByKeyboard(user, 1)
  release()
  await headerGone(1)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-2')).toHaveFocus())
  expect(calls).toHaveLength(1)
})

// 지운 뒤 목록을 다시 받는 동안에도 머리줄이 남아 있다 — 또 확인해도 요청은 한 번이고, 머리줄이 사라지면 초점은 이웃으로 간다.
test('headerMenu_deleteAgainBeforeRefetch_sendsOnceAndMovesFocus', async () => {
  const { promise: refetchHold, release } = gate()
  const { user, calls } = render({ agents: grouped, groups: twoGroups, refetchHold })
  await deleteGroupByKeyboard(user, 1)
  expect(await screen.findByText('그룹을 지웠습니다')).toBeInTheDocument()
  await deleteGroupByKeyboard(user, 1)
  release()
  await headerGone(1)
  await waitFor(() => expect(screen.getByTestId('agent-group-menu-2')).toHaveFocus())
  expect(calls).toHaveLength(1)
})

test('ungroupedHeader_hasNoMenu', async () => {
  render({ agents: grouped, groups: twoGroups })
  const h = await screen.findByTestId('agent-group-header-none')
  // WP-2961: 이름은 접기 단추라 단추가 하나 있다 — 메뉴(⋯)만 없는지 본다.
  expect(within(h).queryByRole('button', { name: /그룹 메뉴/ })).toBeNull()
})

test('groupMove_failure_rollsBackAndToasts', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups, orderStatus: 500 })
  await screen.findByTestId('agent-row-3')
  await user.click(screen.getByTestId('agent-menu-3'))
  await user.click(await screen.findByTestId('agent-move-up-3'))
  expect(await screen.findByText('순서를 저장하지 못했습니다')).toBeInTheDocument()
  await waitFor(() => {
    const order = screen.getAllByTestId(/^(agent-row|agent-group-header|agent-group-empty)-/).map((e) => e.getAttribute('data-testid'))
    expect(order.slice(-3)).toEqual(['agent-group-empty-2', 'agent-group-header-none', 'agent-row-3'])
  })
})

test('personal_shownUnderPersonalHeader_noHandleNoMenu', async () => {
  const { user } = render({ agents: [...grouped, agent(9, '개인비서', null, 'PERSONAL')], groups: twoGroups })
  await screen.findByTestId('agent-row-1')
  await user.click(screen.getByTestId('include-personal-toggle'))
  const header = await screen.findByTestId('agent-group-header-personal')
  expect(header).toHaveTextContent('개인 비서')
  expect(screen.getByTestId('agent-group-count-personal')).toHaveTextContent('1')
  expect(within(header).queryByRole('button', { name: /그룹 메뉴/ })).toBeNull()
  const order = screen.getAllByTestId(/^(agent-row|agent-group-header)-/).map((e) => e.getAttribute('data-testid'))
  expect(order.slice(-2)).toEqual(['agent-group-header-personal', 'agent-row-9'])
  expect(screen.queryByTestId('agent-drag-9')).toBeNull()
  expect(screen.queryByTestId('agent-menu-9')).toBeNull()
})

test('headerCells_matchDataRowCellCount', async () => {
  render({ agents: grouped, groups: twoGroups })
  const row = await screen.findByTestId('agent-row-1')
  const cls = (tr: HTMLElement) => Array.from(tr.children).map((c) => (c.className.match(/(md|xl|2xl):table-cell/) ?? ['', ''])[1])
  const data = cls(row)
  expect(data).toHaveLength(8)
  for (const id of ['agent-group-header-1', 'agent-group-header-none', 'agent-group-empty-2']) {
    expect(cls(screen.getByTestId(id))).toEqual(data)
  }
})

test('groupsWithoutVisibleAgents_hiddenPersonal_showsHintRow', async () => {
  render({ agents: [agent(9, '개인 비서', null, 'PERSONAL')], groups: twoGroups })
  expect(await screen.findByTestId('agent-group-header-1')).toBeInTheDocument()
  expect(await screen.findByTestId('agent-personal-hint')).toHaveTextContent('개인 비서는 「개인 비서 표시」를 켜면 보입니다.')
  expect(screen.queryByText('에이전트 없음')).toBeNull()
})

test('rowMenuNewGroup_whileHeaderRowOpen_refocusesInputKeepingText', async () => {
  const { user } = render({ agents: grouped, groups: twoGroups })
  await screen.findByTestId('agent-row-3')
  await user.click(screen.getByTestId('agent-group-add'))
  const input = await screen.findByTestId('agent-group-name-input')
  await user.type(input, '보')
  await user.click(screen.getByTestId('agent-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-move-group-3-new'))
  await waitFor(() => expect(screen.getByTestId('agent-group-name-input')).toHaveFocus())
  expect(screen.getByTestId('agent-group-name-input')).toHaveValue('보')
})
