// 조직도 리더 표시·지정(WP-1327) — 페이지 테스트(WP-971).
// 조직을 열면 리더가 이름 옆 「리더」 배지로 구분되고(서버 정렬대로 맨 위), 관리자만 직속 구성원 행에서 리더를 지정·해제한다.
// 배지·조건부 버튼·요청 경로는 브라우저 없이 판정된다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, type HttpHandler, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { gate } from '@/test/loadErrorRetry'
import { MOCK_ADMIN_ROLE, MOCK_USER_ROLE } from '@/test/msw/baseHandlers'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import type { UserGroupDetail } from '@/types/userGroup'

import { page } from '../../../e2e/factories/contacts.factory'
import { personalNode, sharedDetail, sharedNode, tree } from '../../../e2e/factories/userGroups.factory'

const ADMIN = [MOCK_ADMIN_ROLE, MOCK_USER_ROLE]

/** 개발본부(10) — 리더 박리더(3)가 맨 위, 이개발(2)은 구성원, 외부 연락처(9)는 리더 대상이 아니다. */
function detail(over: Partial<UserGroupDetail> = {}): UserGroupDetail {
  return sharedDetail({
    members: [
      { targetType: 'MEMBER', targetId: 3, name: '박리더', email: 'park@example.com', title: null, organization: null, leader: true },
      { targetType: 'MEMBER', targetId: 2, name: '이개발', email: 'lee@example.com', title: null, organization: null, leader: false },
      { targetType: 'EXTERNAL', targetId: 9, name: '외부 협력', email: 'ext@example.com', title: null, organization: '협력사', leader: false },
    ],
    ...over,
  })
}

/** 이개발(2)의 리더 여부만 바꾼 상세. */
const withLeader = (leader: boolean) =>
  detail({ members: detail().members.map((m) => (m.targetId === 2 ? { ...m, leader } : m)) })

function handlers(extra: HttpHandler[] = []) {
  return [
    ...extra,
    http.get('/api/v1/user-groups', () =>
      HttpResponse.json(tree({ shared: [sharedNode()], personal: [personalNode()] })),
    ),
    http.get('/api/v1/user-groups/:id', () => HttpResponse.json(detail())),
    http.get('/api/v1/contacts', () => HttpResponse.json(page([]))),
  ]
}

/** 관리자로 그룹 화면을 열고 이개발(2)의 왕관 단추를 돌려준다. */
async function openCrown(extra: HttpHandler[], path = '/contacts?group=10') {
  renderPage(path, { handlers: handlers(extra), roles: ADMIN })
  return screen.findByTestId('group-member-leader-toggle-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
}

test('조직을 열면 리더가 맨 위에 「리더」 배지로 구분되고, 일반 사용자에게는 지정 버튼이 없다', async () => {
  renderPage('/contacts?group=10', { handlers: handlers() })
  const leaderRow = await screen.findByTestId('group-member-MEMBER-3', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(within(leaderRow).getByTestId('group-member-leader-MEMBER-3')).toHaveTextContent('리더')
  expect(screen.queryByTestId('group-member-leader-MEMBER-2')).not.toBeInTheDocument()
  // 리더가 목록 맨 위(서버 정렬 그대로).
  const rows = within(screen.getByTestId('group-contact-view')).getAllByTestId(/^group-member-(MEMBER|EXTERNAL)-\d+$/)
  expect(rows[0]).toBe(leaderRow)
  expect(screen.queryByTestId('group-member-leader-toggle-2')).not.toBeInTheDocument()
})

test('관리자는 구성원 행에서 리더로 지정(PUT)·해제(DELETE)하고, 외부 연락처 행에는 버튼이 없다', async () => {
  const calls: string[] = []
  const extra = [
    http.put('/api/v1/user-groups/:id/leaders/:userId', ({ params }) => {
      calls.push(`PUT ${params.id}/${params.userId}`)
      return HttpResponse.json(detail())
    }),
    http.delete('/api/v1/user-groups/:id/leaders/:userId', ({ params }) => {
      calls.push(`DELETE ${params.id}/${params.userId}`)
      return HttpResponse.json(detail())
    }),
  ]
  renderPage('/contacts?group=10', { handlers: handlers(extra), roles: ADMIN })
  const make = await screen.findByTestId('group-member-leader-toggle-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(make).toHaveAccessibleName('이개발 리더')
  expect(make).toHaveAttribute('aria-pressed', 'false')
  const unset = screen.getByTestId('group-member-leader-toggle-3')
  expect(unset).toHaveAccessibleName('박리더 리더')
  expect(unset).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByTestId('group-member-leader-toggle-9')).not.toBeInTheDocument()

  fireEvent.click(make)
  await waitFor(() => expect(calls).toContain('PUT 10/2'))
  await waitFor(() => expect(screen.getByTestId('group-member-leader-toggle-3')).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(screen.getByTestId('group-member-leader-toggle-3'))
  await waitFor(() => expect(calls).toContain('DELETE 10/3'))
})

test('처리 중에는 다른 행의 왕관을 눌러도 요청이 더 나가지 않는다', async () => {
  const calls: string[] = []
  const held = gate()
  const extra = [
    http.put('/api/v1/user-groups/:id/leaders/:userId', async ({ params }) => {
      calls.push(`PUT ${params.id}/${params.userId}`)
      await held.promise
      return HttpResponse.json(detail())
    }),
    http.delete('/api/v1/user-groups/:id/leaders/:userId', ({ params }) => {
      calls.push(`DELETE ${params.id}/${params.userId}`)
      return HttpResponse.json(detail())
    }),
  ]
  renderPage('/contacts?group=10', { handlers: handlers(extra), roles: ADMIN })
  const make = await screen.findByTestId('group-member-leader-toggle-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
  const other = screen.getByTestId('group-member-leader-toggle-3')
  fireEvent.click(make)
  // 누른 단추만 처리 중(aria-busy)이고 다른 행의 단추는 잠기기만 한다.
  await waitFor(() => expect(other).toHaveAttribute('aria-disabled', 'true'))
  expect(other).not.toHaveAttribute('aria-busy')
  expect(make).toHaveAttribute('aria-busy', 'true')
  fireEvent.click(other)
  fireEvent.click(make)
  held.release()
  await waitFor(() => expect(other).not.toHaveAttribute('aria-disabled'))
  expect(calls).toEqual(['PUT 10/2'])
})

test('지정하면 응답대로 바로 바뀌고, 그룹을 다시 읽을 때까지 잠겼다가 이어 누르면 해제가 나간다', async () => {
  const calls: string[] = []
  let leader = false
  let reads = 0
  const held = gate()
  const extra = [
    http.get('/api/v1/user-groups/:id', async () => {
      // 처음 읽기는 바로, 지정한 뒤의 다시 읽기는 붙잡는다.
      if (++reads > 1) await held.promise
      return HttpResponse.json(withLeader(leader))
    }),
    http.put('/api/v1/user-groups/:id/leaders/:userId', () => {
      calls.push('PUT')
      leader = true
      return HttpResponse.json(withLeader(true))
    }),
    http.delete('/api/v1/user-groups/:id/leaders/:userId', () => {
      calls.push('DELETE')
      return HttpResponse.json(detail())
    }),
  ]
  const crown = await openCrown(extra)
  fireEvent.click(crown)
  // 응답으로 눌림은 바로 바뀌지만 다시 읽는 중이다 — 이때 누른 것은 무시한다.
  await screen.findByText('리더로 지정했습니다')
  await waitFor(() => expect(crown).toHaveAttribute('aria-pressed', 'true'))
  await waitFor(() => expect(reads).toBe(2))
  expect(crown).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(crown)

  held.release()
  await waitFor(() => expect(crown).not.toHaveAttribute('aria-disabled'))
  expect(crown).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(crown)
  await waitFor(() => expect(calls).toEqual(['PUT', 'DELETE']))
})

test('조직 트리를 다시 받는 것이 늦어도 왕관은 풀린다', async () => {
  let treeReads = 0
  const held = gate()
  const calls: string[] = []
  const extra = [
    http.get('/api/v1/user-groups', async () => {
      if (++treeReads > 1) await held.promise
      return HttpResponse.json(tree({ shared: [sharedNode()], personal: [personalNode()] }))
    }),
    http.get('/api/v1/user-groups/:id', () => HttpResponse.json(withLeader(calls.length > 0))),
    http.put('/api/v1/user-groups/:id/leaders/:userId', () => {
      calls.push('PUT')
      return HttpResponse.json(withLeader(true))
    }),
  ]
  const crown = await openCrown(extra)
  fireEvent.click(crown)
  await waitFor(() => expect(treeReads).toBe(2))
  await waitFor(() => expect(crown).not.toHaveAttribute('aria-disabled'))
  expect(crown).toHaveAttribute('aria-pressed', 'true')
  held.release()
})

test('지정한 뒤 그룹을 다시 받지 못해도 바뀐 상태로 풀려, 이어 누르면 해제가 나간다', async () => {
  const calls: string[] = []
  const extra = [
    http.get('/api/v1/user-groups/:id', () =>
      calls.length > 0 ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(detail()),
    ),
    http.put('/api/v1/user-groups/:id/leaders/:userId', () => {
      calls.push('PUT')
      return HttpResponse.json(withLeader(true))
    }),
    http.delete('/api/v1/user-groups/:id/leaders/:userId', () => {
      calls.push('DELETE')
      return HttpResponse.json(detail())
    }),
  ]
  const crown = await openCrown(extra)
  fireEvent.click(crown)
  await waitFor(() => expect(calls).toEqual(['PUT']))
  await waitFor(() => expect(crown).not.toHaveAttribute('aria-disabled'))
  expect(crown).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(crown)
  await waitFor(() => expect(calls).toEqual(['PUT', 'DELETE']))
})

test('검색 중에 지정하고 검색을 다시 받지 못해도 바뀐 상태로 풀린다', async () => {
  let assigned = false
  let failed = 0
  const extra = [
    http.get('/api/v1/user-groups/:id/members/search', () => {
      if (assigned) {
        failed++
        return HttpResponse.json({ message: 'x' }, { status: 500 })
      }
      return HttpResponse.json([{ ...detail().members[1], groupId: 10, groupPath: [] }])
    }),
    http.put('/api/v1/user-groups/:id/leaders/:userId', () => {
      assigned = true
      return HttpResponse.json(withLeader(true))
    }),
  ]
  const crown = await openCrown(extra, '/contacts?group=10&q=이개발')
  expect(screen.queryByTestId('group-member-leader-toggle-3')).not.toBeInTheDocument()
  fireEvent.click(crown)
  await waitFor(() => expect(failed).toBe(1))
  await waitFor(() => expect(crown).not.toHaveAttribute('aria-disabled'))
  expect(crown).toHaveAttribute('aria-pressed', 'true')
})

test('처리 중에 다른 그룹으로 옮기면 그 그룹의 왕관은 잠기지 않는다', async () => {
  const held = gate()
  const extra = [
    http.get('/api/v1/user-groups', () =>
      HttpResponse.json(tree({ shared: [sharedNode(), sharedNode({ id: 11, name: '영업본부' })], personal: [] })),
    ),
    http.get('/api/v1/user-groups/:id', ({ params }) => HttpResponse.json(detail({ id: Number(params.id) }))),
    http.put('/api/v1/user-groups/:id/leaders/:userId', async () => {
      await held.promise
      return HttpResponse.json(withLeader(true))
    }),
  ]
  const crown = await openCrown(extra)
  fireEvent.click(crown)
  await waitFor(() => expect(crown).toHaveAttribute('aria-disabled', 'true'))
  fireEvent.click(screen.getByText('영업본부'))
  await waitFor(() => expect(screen.getByTestId('group-member-leader-toggle-2')).not.toHaveAttribute('aria-disabled'))
  held.release()
})

test('개인 그룹(내 분류)에는 관리자여도 리더 지정 버튼이 없다', async () => {
  renderPage('/contacts?group=20', {
    handlers: [
      http.get('/api/v1/user-groups/:id', () =>
        HttpResponse.json(detail({ id: 20, name: '내 분류', visibility: 'PERSONAL', ownerId: 1 })),
      ),
      ...handlers(),
    ],
    roles: ADMIN,
  })
  await screen.findByTestId('group-member-MEMBER-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.queryByTestId('group-member-leader-toggle-2')).not.toBeInTheDocument()
})
