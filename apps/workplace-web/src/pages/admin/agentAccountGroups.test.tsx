// 설정 › 에이전트 › 계정 탭의 그룹(WP-2905) — 머리줄·개수·빈 그룹 줄·그룹 없음, 머리 「+ 그룹」, 계정 ⋯ 메뉴의 그룹 옮기기·새 그룹,
// 그룹 안 위로/아래로 이동의 저장 본문, 그룹 머리줄 메뉴(이름 바꾸기·순서·삭제), 이름 중복 문구, 모르는 그룹 소속의 그룹 목록 다시 받기, 60초 다시 받기 때 줄 다시 그리기(WP-1693).
// 끌기 자체(포인터 좌표)는 jsdom 이 잴 수 없어 순수 함수(groupedRows.test.ts)와 E2E 가 지킨다. 모바일 머리는 뷰포트가 파일 하나뿐이라 agentAccountGroupsMobile.test.tsx 가 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

// WP-1693: 상태 배지가 다시 그려지는지 보려고 그 판정(배지 안에서만 부른다)을 그대로 통과시키며 지켜본다.
vi.mock('@/lib/agentAccountUsage', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/agentAccountUsage')>()
  return { ...real, accountStatusPill: vi.fn(real.accountStatusPill) }
})

import { agentAccountKeys } from '@/hooks/queries/useAgentAccounts'
import * as usageLib from '@/lib/agentAccountUsage'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { AgentAccountGroup, AgentAccountResponse } from '@/types/agentAccount'

import { createAccount, createUsage } from '../../test/kits/admin/agentAccounts'
import AgentManagementPage from './AgentManagementPage'

const API = '/api/v1/admin/agent-accounts'
const GROUP_API = '/api/v1/admin/agent-account-groups'

const acc = (id: number, label: string, groupId: number | null): AgentAccountResponse => createAccount({ id, label, groupId })

interface Setup {
  accounts?: AgentAccountResponse[]
  groups?: AgentAccountGroup[]
  orderStatus?: number
  /** 그룹 만들기·이름 바꾸기 응답 상태 — 409 면 이름 중복 코드를 싣는다. */
  createStatus?: number
  renameStatus?: number
  /** 그룹 목록 조회 — 'fail' 이면 500, 'pending' 이면 끝나지 않는다(로딩 중). */
  groupsGet?: 'fail' | 'pending'
  /** 지운 뒤 계정 목록 재조회를 붙잡는 약속 — 그룹 목록만 먼저 온다. */
  accountsRefetchHold?: Promise<void>
}

interface Call {
  method: string
  url: string
  body: unknown
}

function render({ accounts, groups = [], orderStatus = 200, createStatus = 201, renameStatus = 200, groupsGet, accountsRefetchHold }: Setup = {}) {
  const list = accounts ?? [acc(1, '계정A', null), acc(2, '계정B', null), acc(3, '계정C', null)]
  const calls: Call[] = []
  // 지운 그룹 — 서버처럼 다음 조회부터 그룹에서 빼고 소속 계정은 그룹 없음으로 돌려준다.
  const deleted = new Set<number>()
  const current = () => list.map((a) => (a.groupId != null && deleted.has(a.groupId) ? { ...a, groupId: null } : a))
  let groupGets = 0
  const rec = async (method: string, request: Request) => {
    const text = await request.clone().text()
    calls.push({ method, url: new URL(request.url).pathname.replace('/api/v1', ''), body: text ? JSON.parse(text) : undefined })
  }
  const taken = () => HttpResponse.json({ message: 'dup', errors: { code: 'AGENT_ACCOUNT_GROUP_NAME_TAKEN' } }, { status: 409 })
  const view = renderScreen(<AgentManagementPage />, {
    path: '/settings/agents/accounts',
    handlers: [
      http.get(API, async () => {
        if (deleted.size === 0 || !accountsRefetchHold) return HttpResponse.json(current())
        // 붙잡았던 응답은 이름을 바꿔 준다 — 늦게 온 목록이 그려졌는지 알 수 있게.
        await accountsRefetchHold
        return HttpResponse.json(current().map((a) => ({ ...a, label: `${a.label} 다시` })))
      }),
      http.get(GROUP_API, async () => {
        groupGets += 1
        if (groupsGet === 'pending') await delay('infinite')
        if (groupsGet === 'fail') return HttpResponse.json({ message: 'x' }, { status: 500 })
        return HttpResponse.json(groups.filter((g) => !deleted.has(g.id)))
      }),
      http.put(`${API}/order`, async ({ request }) => {
        await rec('PUT', request)
        return orderStatus === 200 ? HttpResponse.json(list) : HttpResponse.json({ message: 'x' }, { status: orderStatus })
      }),
      http.put(`${API}/:id/group`, async ({ request }) => {
        await rec('PUT', request)
        return HttpResponse.json(list)
      }),
      http.post(GROUP_API, async ({ request }) => {
        await rec('POST', request)
        return createStatus === 201 ? HttpResponse.json({ id: 99, name: 'n', sortOrder: 9 }, { status: 201 }) : taken()
      }),
      http.patch(`${GROUP_API}/:id`, async ({ request }) => {
        await rec('PATCH', request)
        return renameStatus === 200 ? HttpResponse.json({ id: 1, name: 'x', sortOrder: 0 }) : taken()
      }),
      http.put(`${GROUP_API}/order`, async ({ request }) => {
        await rec('PUT', request)
        return HttpResponse.json(groups)
      }),
      http.delete(`${GROUP_API}/:id`, async ({ request, params }) => {
        await rec('DELETE', request)
        deleted.add(Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  return { ...view, calls, groupGets: () => groupGets }
}

/** 「그룹 옮기기」 하위 메뉴를 키보드로 연다 — jsdom 은 호버로 연 하위 메뉴가 곧 닫힌다. */
async function openGroupSubmenu(user: ReturnType<typeof render>['user'], accountId: number) {
  const trigger = await screen.findByTestId(`agent-account-move-group-${accountId}`)
  trigger.focus()
  await user.keyboard('{ArrowRight}')
}

const G = (id: number, name: string): AgentAccountGroup => ({ id, name, sortOrder: id })
const twoGroups = [G(1, '개발'), G(2, '보안')]
const grouped = [acc(1, '계정A', 1), acc(2, '계정B', 1), acc(3, '계정C', null)]
const ROW_IDS = /^(agent-account-row|agent-account-group-header|agent-account-group-empty)-/
const order = () => screen.getAllByTestId(ROW_IDS).map((e) => e.getAttribute('data-testid'))

test('noGroups_rendersFlatList_withoutHeaders', async () => {
  render()
  await screen.findByTestId('agent-account-row-1')
  expect(screen.queryByTestId(/^agent-account-group-header-/)).toBeNull()
  expect(screen.queryByTestId(/^agent-account-group-empty-/)).toBeNull()
})

test('groups_renderHeadersWithCounts_andUngroupedLast', async () => {
  render({ accounts: grouped, groups: twoGroups })
  const h1 = await screen.findByTestId('agent-account-group-header-1')
  expect(h1).toHaveTextContent('개발')
  expect(screen.getByTestId('agent-account-group-count-1')).toHaveTextContent('2')
  expect(screen.getByTestId('agent-account-group-header-2')).toHaveTextContent('보안')
  expect(screen.getByTestId('agent-account-group-count-2')).toHaveTextContent('0')
  expect(screen.getByTestId('agent-account-group-header-none')).toHaveTextContent('그룹 없음')
  expect(screen.getByTestId('agent-account-group-count-none')).toHaveTextContent('1')
  expect(order()).toEqual([
    'agent-account-group-header-1',
    'agent-account-row-1',
    'agent-account-row-2',
    'agent-account-group-header-2',
    'agent-account-group-empty-2',
    'agent-account-group-header-none',
    'agent-account-row-3',
  ])
})

// WP-2961: 머리줄 이름 단추로 그룹을 접고 편다 — 접힌 그룹의 계정 줄만 사라지고 다른 그룹은 그대로, 처음엔 모두 펼쳐져 있다.
test('groupHeader_toggle_collapsesAndExpandsItsAccounts', async () => {
  const { user } = render({ accounts: [acc(1, '계정A', 1), acc(2, '계정B', 2)], groups: twoGroups })
  const toggle = await screen.findByTestId('agent-account-group-toggle-1')
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('계정A')).toBeInTheDocument()
  expect(screen.getByText('계정B')).toBeInTheDocument()
  await user.click(toggle)
  expect(screen.queryByText('계정A')).toBeNull()
  expect(screen.getByText('계정B')).toBeInTheDocument()
  expect(screen.getByTestId('agent-account-group-toggle-1')).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByTestId('agent-account-group-toggle-1'))
  expect(await screen.findByText('계정A')).toBeInTheDocument()
  expect(screen.getByTestId('agent-account-group-toggle-1')).toHaveAttribute('aria-expanded', 'true')
})

// WP-2961 리뷰 후속: 접기 단추는 「<그룹 이름> 접기/펼치기」라는 이름을 가진다 — 상태에 따라 바뀐다.
test('groupHeader_toggle_hasAccessibleNameFollowingState', async () => {
  const { user } = render({ accounts: [acc(1, '계정A', 1)], groups: twoGroups })
  await user.click(await screen.findByRole('button', { name: '개발 접기' }))
  expect(screen.getByRole('button', { name: '개발 펼치기' })).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('button', { name: '개발 접기' })).toBeNull()
})

// WP-2961 리뷰 후속: 접힌 그룹으로 옮기면 그 그룹이 펴져 줄이 사라지지 않는다(키보드 포커스를 잃지 않게).
describe('movingIntoCollapsedGroup_expandsIt', () => {
  const accounts = [acc(1, '계정A', 1), acc(3, '계정C', null), acc(4, '계정D', 2)]

  test('rowMenuMoveUp', async () => {
    const { user, calls } = render({ accounts, groups: twoGroups })
    await user.click(await screen.findByTestId('agent-account-group-toggle-2'))
    expect(screen.queryByTestId('agent-account-row-4')).toBeNull()
    // 계정C 는 그룹 없음 맨 위 — 위로 가면 접힌 보안 그룹 맨 끝으로 들어간다
    await user.click(screen.getByTestId('agent-account-menu-3'))
    await user.click(await screen.findByTestId('agent-account-move-up-3'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(screen.getByTestId('agent-account-group-toggle-2')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('agent-account-row-3')).toBeInTheDocument()
    expect(screen.getByTestId('agent-account-row-4')).toBeInTheDocument()
  })

  test('rowMenuMoveToGroup', async () => {
    const { user, calls } = render({ accounts, groups: twoGroups })
    await user.click(await screen.findByTestId('agent-account-group-toggle-2'))
    await user.click(screen.getByTestId('agent-account-menu-3'))
    await openGroupSubmenu(user, 3)
    await user.click(await screen.findByTestId('agent-account-move-group-3-2'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(screen.getByTestId('agent-account-group-toggle-2')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('agent-account-row-3')).toBeInTheDocument()
  })
})

// WP-3673 리뷰 후속: 새 그룹 이름을 끝낸 Enter 를 누르고 있으면 반복 입력이 ⋯ 로 넘어온다 — 메뉴를 다시 열지 않는다.
test('rowMenu_heldEnterDoesNotOpen', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups })
  const menu = await screen.findByTestId('agent-account-menu-3')
  menu.focus()
  fireEvent.keyDown(menu, { key: 'Enter', repeat: true })
  expect(menu).toHaveAttribute('aria-expanded', 'false')
  // 뗐다가 다시 누른 Enter 는 그대로 연다.
  await user.keyboard('{Enter}')
  expect(menu).toHaveAttribute('aria-expanded', 'true')
})

test('allGrouped_hidesUngroupedHeader', async () => {
  render({ accounts: [acc(1, '계정A', 1), acc(2, '계정B', 2)], groups: twoGroups })
  await screen.findByTestId('agent-account-group-header-1')
  expect(screen.queryByTestId('agent-account-group-header-none')).toBeNull()
})

test('emptyGroup_showsEmptyRow', async () => {
  render({ accounts: grouped, groups: twoGroups })
  expect(await screen.findByTestId('agent-account-group-empty-2')).toHaveTextContent('비어 있음')
})

// 계정이 하나도 없어도 만든 그룹은 머리줄·「비어 있음」으로 보여야 한다 — 「계정 없음」 한 줄로 덮으면 방금 만든 그룹이 사라진 것처럼 보인다.
test('noAccounts_withGroup_showsHeaderAndEmptyRow_notNoAccounts', async () => {
  render({ accounts: [], groups: [G(1, '개발')] })
  expect(await screen.findByTestId('agent-account-group-header-1')).toHaveTextContent('개발')
  expect(screen.getByTestId('agent-account-group-count-1')).toHaveTextContent('0')
  expect(screen.getByTestId('agent-account-group-empty-1')).toHaveTextContent('비어 있음')
  expect(screen.queryByText('계정 없음')).toBeNull()
})

test('noAccounts_noGroups_showsNoAccounts', async () => {
  render({ accounts: [] })
  expect(await screen.findByText('계정 없음')).toBeInTheDocument()
  expect(screen.queryByTestId(/^agent-account-group-header-/)).toBeNull()
})

// 리뷰 후속: 계정 0개면 그룹 조회가 끝나야 「계정 없음」과 그룹 머리줄을 가를 수 있다 — 그 전엔 스켈레톤, 「계정 없음」이 번쩍이지 않는다.
test('noAccounts_groupsLoading_showsSkeleton_notNoAccounts', async () => {
  render({ accounts: [], groupsGet: 'pending' })
  await waitFor(() => expect(document.querySelectorAll('table [data-slot="skeleton"]').length).toBeGreaterThan(0))
  await act(() => new Promise((r) => setTimeout(r, 50)))
  expect(screen.queryByText('계정 없음')).toBeNull()
})

// 리뷰 후속: 계정 0개에 그룹 조회가 실패하면 「계정 없음」으로 덮지 않고 오류와 다시 시도를 보인다.
test('noAccounts_groupsFail_showsGroupError_notNoAccounts', async () => {
  render({ accounts: [], groupsGet: 'fail' })
  const err = await screen.findByTestId('agent-account-group-error')
  expect(err).toHaveTextContent('계정 그룹을 불러오지 못했습니다')
  expect(within(err).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  expect(screen.queryByText('계정 없음')).toBeNull()
})

test('ungroupedHeader_hasNoMenu_groupHeaderHas', async () => {
  render({ accounts: grouped, groups: twoGroups })
  const none = await screen.findByTestId('agent-account-group-header-none')
  // WP-2961: 이름은 접기 단추라 단추가 하나 있다 — 메뉴(⋯)만 없는지 본다.
  expect(within(none).queryByRole('button', { name: /그룹 메뉴/ })).toBeNull()
  expect(within(screen.getByTestId('agent-account-group-header-1')).getByRole('button', { name: '개발 그룹 메뉴' })).toBeInTheDocument()
})

test('headerCells_matchDataRowCellClasses', async () => {
  render({ accounts: grouped, groups: twoGroups })
  const row = await screen.findByTestId('agent-account-row-1')
  // 칸마다의 반응형 숨김 클래스 — 머리줄·빈 줄이 데이터 줄과 같아야 ⋯ 가 같은 세로선에 선다.
  const cls = (tr: HTMLElement) => Array.from(tr.children).map((c) => (c.className.match(/(md|xl|2xl):table-cell/) ?? ['', ''])[1])
  const data = cls(row)
  expect(data).toHaveLength(9)
  for (const id of ['agent-account-group-header-1', 'agent-account-group-header-none', 'agent-account-group-empty-2']) {
    expect(cls(screen.getByTestId(id))).toEqual(data)
  }
})

test('moveToGroupMenu_putsGroupPayload', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-3')
  await user.click(screen.getByTestId('agent-account-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-account-move-group-3-2'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agent-accounts/3/group', body: { groupId: 2 } }]))
})

test('moveToNewGroup_postsNameWithAccountId', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-3')
  await user.click(screen.getByTestId('agent-account-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-account-move-group-3-new'))
  await user.type(await screen.findByTestId('agent-account-group-name-input'), '운영{Enter}')
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/admin/agent-account-groups', body: { name: '운영', accountId: 3 } }]))
})

test('accountMenu_order_isMoveUp_moveDown_moveGroup_separator_delete', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-1')
  await user.click(screen.getByTestId('agent-account-menu-1'))
  const menu = await screen.findByRole('menu')
  const items = within(menu).getAllByRole('menuitem').map((e) => e.textContent)
  expect(items).toEqual(['수정', '위로 이동', '아래로 이동', '그룹 옮기기', '삭제'])
  expect(within(menu).getAllByRole('separator')).toHaveLength(1)
})

test('rowMoveDown_withinGroup_sendsAccountIdsAndGroupIds', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-1')
  await user.click(screen.getByTestId('agent-account-menu-1'))
  await user.click(await screen.findByTestId('agent-account-move-down-1'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agent-accounts/order', body: { accountIds: [2, 1, 3], groupIds: [1, 1, null] } }]))
})

test('rowMoveDown_acrossGroupBoundary_changesGroup', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-2')
  // 계정B 는 개발 그룹 맨 끝 — 아래로 가면 보안 그룹(비어 있음) 맨 앞으로 들어간다.
  await user.click(screen.getByTestId('agent-account-menu-2'))
  await user.click(await screen.findByTestId('agent-account-move-down-2'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agent-accounts/order', body: { accountIds: [1, 2, 3], groupIds: [1, 2, null] } }]))
})

test('flatList_rowMove_sendsAccountIdsOnly_andEdgesAreDisabled', async () => {
  const { user, calls } = render()
  await screen.findByTestId('agent-account-row-1')
  await user.click(screen.getByTestId('agent-account-menu-1'))
  expect(await screen.findByTestId('agent-account-move-up-1')).toHaveAttribute('aria-disabled', 'true')
  await user.click(screen.getByTestId('agent-account-move-down-1'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agent-accounts/order', body: { accountIds: [2, 1, 3] } }]))
})

test('firstAndLastItems_withGroups_edgeMovesAreDisabled', async () => {
  const { user } = render({ accounts: [acc(1, '계정A', 1), acc(2, '계정B', 2)], groups: twoGroups })
  await screen.findByTestId('agent-account-row-1')
  await user.click(screen.getByTestId('agent-account-menu-1'))
  expect(await screen.findByTestId('agent-account-move-up-1')).toHaveAttribute('aria-disabled', 'true')
  await user.keyboard('{Escape}')
  await user.click(screen.getByTestId('agent-account-menu-2'))
  expect(await screen.findByTestId('agent-account-move-down-2')).toHaveAttribute('aria-disabled', 'true')
})

test('headerMenu_rename_patch', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-group-header-1')
  await user.click(screen.getByTestId('agent-account-group-menu-1'))
  await user.click(await screen.findByTestId('agent-account-group-rename-1'))
  const input = await screen.findByTestId('agent-account-group-name-input')
  expect(input).toHaveValue('개발')
  await user.clear(input)
  await user.type(input, '플랫폼{Enter}')
  await waitFor(() => expect(calls).toEqual([{ method: 'PATCH', url: '/admin/agent-account-groups/1', body: { name: '플랫폼' } }]))
})

test('headerMenu_moveDown_putsOrder', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-group-header-1')
  await user.click(screen.getByTestId('agent-account-group-menu-1'))
  expect(await screen.findByTestId('agent-account-group-move-up-1')).toHaveAttribute('aria-disabled', 'true')
  await user.click(screen.getByTestId('agent-account-group-move-down-1'))
  await waitFor(() => expect(calls).toEqual([{ method: 'PUT', url: '/admin/agent-account-groups/order', body: { groupIds: [2, 1] } }]))
})

test('headerMenu_delete_confirmsThenDeletes', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-group-header-1')
  await user.click(screen.getByTestId('agent-account-group-menu-1'))
  await user.click(await screen.findByTestId('agent-account-group-delete-1'))
  const dialog = await screen.findByRole('alertdialog')
  expect(within(dialog).getByText('계정 2개는 그룹 없음으로 옮겨집니다')).toBeInTheDocument()
  expect(calls).toEqual([])
  await user.click(within(dialog).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(calls).toEqual([{ method: 'DELETE', url: '/admin/agent-account-groups/1', body: undefined }]))
})

/** 머리줄 ⋯ → 「그룹 삭제…」 → 확인까지 키보드로만 하고, 확인 창과 머리줄이 사라질 때까지 기다린다. */
async function deleteGroupByKeyboard(user: ReturnType<typeof render>['user'], groupId: number) {
  const menu = await screen.findByTestId(`agent-account-group-menu-${groupId}`)
  menu.focus()
  await user.keyboard('{Enter}')
  const item = await screen.findByTestId(`agent-account-group-delete-${groupId}`)
  item.focus()
  await user.keyboard('{Enter}')
  const dialog = await screen.findByRole('alertdialog')
  within(dialog).getByRole('button', { name: '삭제' }).focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  await waitFor(() => expect(screen.queryByTestId(`agent-account-group-header-${groupId}`)).toBeNull())
}

// WP-3674: 그룹을 지운 뒤 초점은 이웃 그룹의 ⋯, 남은 그룹이 없으면 머리 「+ 그룹」.
test('headerMenu_delete_movesFocusToNextGroupMenu', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups })
  await deleteGroupByKeyboard(user, 1)
  await waitFor(() => expect(screen.getByTestId('agent-account-group-menu-2')).toHaveFocus())
})

test('headerMenu_deleteLastInOrder_movesFocusToPreviousGroupMenu', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups })
  await deleteGroupByKeyboard(user, 2)
  await waitFor(() => expect(screen.getByTestId('agent-account-group-menu-1')).toHaveFocus())
})

test('headerMenu_deleteOnlyGroup_movesFocusToGroupAdd', async () => {
  const { user } = render({ accounts: grouped, groups: [G(1, '개발')] })
  await deleteGroupByKeyboard(user, 1)
  await waitFor(() => expect(screen.getByTestId('agent-account-group-add')).toHaveFocus())
})

// 머리줄은 그룹 목록만 와도 사라진다 — 계정 목록이 늦어도 그때 바로 옮기고, 늦게 온 목록이 그 초점을 흔들지 않는다.
test('headerMenu_delete_slowAccountList_movesFocusWhenHeaderGoes', async () => {
  const { promise: accountsRefetchHold, release } = gate()
  const { user } = render({ accounts: grouped, groups: twoGroups, accountsRefetchHold })
  await deleteGroupByKeyboard(user, 1)
  await waitFor(() => expect(screen.getByTestId('agent-account-group-menu-2')).toHaveFocus())
  release()
  await waitFor(() => expect(screen.getByTestId('agent-account-row-1')).toHaveTextContent('계정A 다시'))
  expect(screen.getByTestId('agent-account-group-menu-2')).toHaveFocus()
})

test('headerGroupButton_opensNameInput_enterCreates_escCancels', async () => {
  const { user, calls } = render()
  await screen.findByTestId('agent-account-row-1')
  // 머리 「+ 그룹」 — 「+ 계정 추가」 왼쪽의 테두리 단추.
  const add = screen.getByTestId('agent-account-group-add')
  expect(add).toHaveTextContent('+ 그룹')
  expect(add.compareDocumentPosition(screen.getByTestId('agent-account-new')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByTestId('agent-account-group-name-input')).toBeNull()
  await user.click(add)
  await user.type(await screen.findByTestId('agent-account-group-name-input'), '취소할이름{Escape}')
  expect(screen.queryByTestId('agent-account-group-name-input')).toBeNull()
  expect(calls).toEqual([])
  await user.click(add)
  await user.type(await screen.findByTestId('agent-account-group-name-input'), '보안{Enter}')
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/admin/agent-account-groups', body: { name: '보안' } }]))
  await waitFor(() => expect(screen.queryByTestId('agent-account-group-name-input')).toBeNull())
})

test('headerGroupButton_whileRowNewGroupInputOpen_keepsInputAndAccountId', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-3')
  await user.click(screen.getByTestId('agent-account-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-account-move-group-3-new'))
  const input = await screen.findByTestId('agent-account-group-name-input')
  // 계정 3 에서 연 입력이 떠 있을 때 머리 「+ 그룹」 — 입력이 새로 열려 계정 3 이 빠지면 안 된다.
  await user.click(screen.getByTestId('agent-account-group-add'))
  expect(screen.getByTestId('agent-account-group-name-input')).toBe(input)
  await user.type(input, '운영{Enter}')
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/admin/agent-account-groups', body: { name: '운영', accountId: 3 } }]))
})

test('accountGroupAdd_opensCreateRowInTable', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-3')
  await user.click(screen.getByTestId('agent-account-group-add'))
  const row = await screen.findByTestId('agent-account-group-create-row')
  // 새 그룹 줄은 표 안 「그룹 없음」 머리줄 바로 앞에 선다.
  expect(row.nextElementSibling).toBe(screen.getByTestId('agent-account-group-header-none'))
  expect(screen.getByTestId('agent-account-group-name-input')).toHaveFocus()
})

test('accountGroupAdd_noGroups_createRowFirst', async () => {
  const { user } = render()
  await screen.findByTestId('agent-account-row-1')
  await user.click(screen.getByTestId('agent-account-group-add'))
  const row = await screen.findByTestId('agent-account-group-create-row')
  expect(row.parentElement?.firstElementChild).toBe(row)
})

test('accountRowMenuNewGroup_inputFocusedAndTyping', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-3')
  await user.click(screen.getByTestId('agent-account-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-account-move-group-3-new'))
  const input = await screen.findByTestId('agent-account-group-name-input')
  await waitFor(() => expect(input).toHaveFocus())
  // 행 메뉴로 연 직후 입력에 포커스가 있고 타이핑이 입력에 들어가는 흐름을 본다 — 포커스 복귀 막기 자체는 useMenuPickFocus.test.tsx 가 지킨다(jsdom 은 Radix 포커스 뺏김을 재현하지 못한다).
  await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
  expect(input).toHaveFocus()
  await user.keyboard('보안')
  expect(input).toHaveValue('보안')
})

test('accountRowMenuNewGroup_escape_returnsFocus', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-3')
  await user.click(screen.getByTestId('agent-account-menu-3'))
  await openGroupSubmenu(user, 3)
  await user.click(await screen.findByTestId('agent-account-move-group-3-new'))
  await screen.findByTestId('agent-account-group-name-input')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByTestId('agent-account-menu-3')).toHaveFocus())
})

test('accountGroupCreate_highlightsNewHeader', async () => {
  const { user, calls } = render({ accounts: grouped, groups: twoGroups })
  await screen.findByTestId('agent-account-row-3')
  await user.click(screen.getByTestId('agent-account-group-add'))
  await user.type(await screen.findByTestId('agent-account-group-name-input'), '운영')
  // 만든 뒤 다시 받는 그룹 목록에 응답 id(99)의 그룹이 실린다 — 그 머리줄이 강조된다.
  server.use(http.get(GROUP_API, () => HttpResponse.json([...twoGroups, G(99, '운영')])))
  await user.click(screen.getByTestId('agent-account-group-create-submit'))
  await waitFor(() => expect(calls).toEqual([{ method: 'POST', url: '/admin/agent-account-groups', body: { name: '운영' } }]))
  await waitFor(() => expect(screen.getByTestId('agent-account-group-header-99')).toHaveAttribute('data-highlighted', 'true'))
})

test('headerGroupButton_doesNotOpenAddAccountDialog', async () => {
  const { user } = render()
  await screen.findByTestId('agent-account-row-1')
  await user.click(screen.getByTestId('agent-account-group-add'))
  expect(screen.queryByTestId('agent-account-dialog')).toBeNull()
})

test('createGroup_duplicate_showsErrorUnderInput_keepsInput', async () => {
  const { user } = render({ createStatus: 409 })
  await screen.findByTestId('agent-account-row-1')
  await user.click(screen.getByTestId('agent-account-group-add'))
  await user.type(await screen.findByTestId('agent-account-group-name-input'), '개발{Enter}')
  expect(await screen.findByText('같은 이름의 그룹이 있어요.')).toBeInTheDocument()
  expect(screen.getByTestId('agent-account-group-name-input')).toHaveValue('개발')
})

test('renameGroup_duplicate_showsErrorUnderInput_keepsInput', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups, renameStatus: 409 })
  await screen.findByTestId('agent-account-group-header-1')
  await user.click(screen.getByTestId('agent-account-group-menu-1'))
  await user.click(await screen.findByTestId('agent-account-group-rename-1'))
  const input = await screen.findByTestId('agent-account-group-name-input')
  await user.clear(input)
  await user.type(input, '보안{Enter}')
  expect(await screen.findByText('같은 이름의 그룹이 있어요.')).toBeInTheDocument()
  expect(screen.getByTestId('agent-account-group-name-input')).toHaveValue('보안')
})

test('moveFailure_rollsBackAndToasts', async () => {
  const { user } = render({ accounts: grouped, groups: twoGroups, orderStatus: 500 })
  await screen.findByTestId('agent-account-row-3')
  await user.click(screen.getByTestId('agent-account-menu-3'))
  await user.click(await screen.findByTestId('agent-account-move-up-3'))
  expect(await screen.findByText('순서를 바꾸지 못했어요')).toBeInTheDocument()
  await waitFor(() => expect(order().slice(-3)).toEqual(['agent-account-group-empty-2', 'agent-account-group-header-none', 'agent-account-row-3']))
})

test('refetchesGroupsWhenAccountPointsUnknownGroup', async () => {
  // 계정 4 는 캐시에 없는 그룹 77 소속(다른 관리자가 만든 그룹) — 그룹 목록을 다시 받고, 화면은 그룹 없음에 두며 저장에는 77 을 그대로 보낸다.
  const { user, calls, groupGets } = render({ accounts: [...grouped, acc(4, '계정D', 77)], groups: twoGroups })
  await screen.findByTestId('agent-account-row-4')
  await waitFor(() => expect(groupGets()).toBeGreaterThanOrEqual(2))
  const settled = groupGets()
  // 받아도 없으면 같은 묶음은 반복하지 않는다.
  await new Promise((r) => setTimeout(r, 50))
  expect(groupGets()).toBe(settled)
  await user.click(screen.getByTestId('agent-account-menu-3'))
  await user.click(await screen.findByTestId('agent-account-move-up-3'))
  await waitFor(() =>
    expect(calls).toEqual([{ method: 'PUT', url: '/admin/agent-accounts/order', body: { accountIds: [1, 2, 3, 4], groupIds: [1, 1, 2, 77] } }]),
  )
})

test('refetchUsageOnly_doesNotRerenderOtherRows', async () => {
  // 두 번째 응답부터 1번 계정의 사용률만 바뀐다 — 그룹이 있어도 2번은 구조 공유로 같은 참조라 다시 그리지 않는다(WP-1693).
  let round = 0
  const list = () => [
    createAccount({
      id: 1,
      label: '계정A',
      groupId: 1,
      usage: createUsage({ status: 'OK', fiveHour: { usedPercent: round === 0 ? 10 : 20, resetsAt: '2026-11-09T01:40:00Z', observedAt: null } }),
    }),
    createAccount({ id: 2, label: '계정B', groupId: 1, provider: 'opencode', agents: [], usage: createUsage({ status: 'UNLIMITED' }) }),
    createAccount({ id: 3, label: '계정C', groupId: null, provider: 'opencode', agents: [], usage: createUsage({ status: 'UNLIMITED' }) }),
  ]
  const { queryClient } = renderScreen(<AgentManagementPage />, {
    path: '/settings/agents/accounts',
    handlers: [http.get(API, () => HttpResponse.json(list())), http.get(GROUP_API, () => HttpResponse.json(twoGroups))],
  })
  await screen.findByTestId('agent-account-row-3')
  const pill = vi.mocked(usageLib.accountStatusPill)
  const callsBefore = pill.mock.calls.length
  round = 1
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: agentAccountKeys.list() })
  })
  await waitFor(() => expect(pill.mock.calls.length).toBeGreaterThan(callsBefore))
  // 바뀐 1번 줄의 배지 두 벌(표·좁은 폭 카드)만 다시 계산했다 — 2·3번 줄까지 했다면 더 늘었을 것이다.
  expect(pill.mock.calls.length - callsBefore).toBe(2)
})
