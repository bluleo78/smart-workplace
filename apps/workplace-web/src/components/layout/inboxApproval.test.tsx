// 결재 알림 인박스 행(WP-3196) — 문구·[번호] 제목, 내 차례 행의 바로 처리 단추(행 버튼의 형제).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { notif, renderInbox } from '@/test/kits/notifications/inboxTestKit'
import { server } from '@/test/msw/server'
import type { NotificationResponse } from '@/types/notification'

import { createApprovalDocument } from '../../test/kits/approval/factories'

/** 서버가 보내는 모양 — 이슈 필드는 null. */
function approval(over: Partial<NotificationResponse> = {}): NotificationResponse {
  return {
    ...notif({ type: 'APPROVAL_TURN', actorId: null, actorName: null, actorKind: null, commentId: null, read: false }),
    issueId: null,
    projectKey: null,
    issueNumber: null,
    issueTitle: null,
    approvalDocumentId: 12,
    approvalTitle: '휴가 신청',
    approvalDocNumber: 'HR-2026-0007',
    approvalTurnKind: 'APPROVAL',
    ...over,
  } as unknown as NotificationResponse
}

test('turn row shows text, [번호] 제목 and quick actions', async () => {
  renderInbox({ inbox: [approval()] })
  const row = await screen.findByTestId('inbox-item')
  expect(row).toHaveTextContent('결재 차례입니다')
  expect(within(row).getByText('[HR-2026-0007] 휴가 신청')).toBeInTheDocument()
  expect(row).not.toHaveTextContent('시스템')
  const approve = screen.getByRole('button', { name: '승인: 휴가 신청' })
  expect(screen.getByRole('button', { name: '반려: 휴가 신청' })).toBeInTheDocument()
  // 버튼 안 버튼 금지 — 처리 단추는 행 버튼 안이 아닌 형제다.
  expect(approve.closest('button')).toBe(approve)
  expect(row).not.toContainElement(approve)
  // 행 아래 선은 단추 아래에만 — 글과 단추 사이에 선이 있으면 어느 문서의 단추인지 헷갈린다.
  expect(row).not.toHaveClass('row-divider')
  expect(screen.getByTestId('inbox-approval-actions')).toHaveClass('row-divider')
})

test('no quick actions when turn kind null', async () => {
  renderInbox({ inbox: [approval({ approvalTurnKind: null })] })
  await screen.findByTestId('inbox-item')
  expect(screen.queryByRole('button', { name: /승인|반려/ })).not.toBeInTheDocument()
})

test('agreement turn shows 동의·반대', async () => {
  renderInbox({ inbox: [approval({ approvalTurnKind: 'AGREEMENT' })] })
  await screen.findByTestId('inbox-item')
  expect(screen.getByRole('button', { name: '동의: 휴가 신청' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '반대: 휴가 신청' })).toBeInTheDocument()
})

test('non-turn approval rows have no quick actions even with a stale kind', async () => {
  renderInbox({ inbox: [approval({ type: 'APPROVAL_APPROVED' })] })
  const row = await screen.findByTestId('inbox-item')
  expect(row).toHaveTextContent('결재가 완료됐습니다')
  expect(screen.queryByRole('button', { name: /승인|반려/ })).not.toBeInTheDocument()
})

test('quick approve sends once and marks the row read without navigating', async () => {
  const acts: { path: string; body: unknown }[] = []
  const marked: number[] = []
  server.use(
    http.get('/api/v1/approval/documents/12', () => HttpResponse.json(createApprovalDocument({ id: 12, version: 4, myActions: ['APPROVE', 'REJECT'] }))),
    http.post('/api/v1/approval/documents/12/:action', async ({ request, params }) => {
      acts.push({ path: String(params.action), body: await request.json() })
      return HttpResponse.json(createApprovalDocument({ id: 12 }))
    }),
  )
  let navigated = 0
  const { user } = renderInbox({ inbox: [approval()], onMarkRead: (id) => marked.push(id), onNavigate: () => { navigated += 1 } })
  await screen.findByTestId('inbox-item')
  await user.click(screen.getByRole('button', { name: '승인: 휴가 신청' }))
  expect(await screen.findByText('승인했습니다')).toBeInTheDocument()
  expect(acts).toEqual([{ path: 'approve', body: { version: 4 } }])
  // 처리한 차례 알림은 할 일이 끝났으니 읽음으로 — 이동은 하지 않는다.
  await waitFor(() => expect(marked).toEqual([1]))
  expect(navigated).toBe(0)
  // 누른 단추가 사라져도 초점은 그 알림 행에 남는다.
  await waitFor(() => expect(screen.getByTestId('inbox-item')).toHaveFocus())
})

test('comment being written survives the turn passing elsewhere', async () => {
  // 문서 13 을 승인하는 사이 문서 12 의 차례도 다른 곳에서 지나가 서버가 종류를 비운다.
  let passed = false
  server.use(
    http.get('/api/v1/approval/documents/13', () => HttpResponse.json(createApprovalDocument({ id: 13, version: 1, myActions: ['APPROVE', 'REJECT'] }))),
    http.post('/api/v1/approval/documents/13/approve', () => {
      passed = true
      return HttpResponse.json(createApprovalDocument({ id: 13 }))
    }),
  )
  const { user } = renderInbox({
    inbox: () => [
      approval({ approvalTurnKind: passed ? null : 'APPROVAL' }),
      approval({ id: 2, approvalDocumentId: 13, approvalTitle: '출장 신청', approvalTurnKind: passed ? null : 'APPROVAL' }),
    ],
  })
  await user.click(await screen.findByRole('button', { name: '반려: 휴가 신청' }))
  await user.type(screen.getByRole('textbox', { name: '의견: 휴가 신청' }), '일정 확인')
  await user.click(screen.getByRole('button', { name: '승인: 출장 신청' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '승인: 출장 신청' })).not.toBeInTheDocument())
  expect(screen.getByRole('textbox', { name: '의견: 휴가 신청' })).toHaveValue('일정 확인')
  await user.click(screen.getByRole('button', { name: '취소: 휴가 신청' }))
  // 이미 지나간 차례라 단추는 다시 나오지 않는다.
  expect(screen.queryByRole('button', { name: /^(승인|반려).*: 휴가 신청/ })).not.toBeInTheDocument()
})

test('already handled elsewhere: nothing is sent', async () => {
  const acts: string[] = []
  server.use(
    http.get('/api/v1/approval/documents/12', () => HttpResponse.json(createApprovalDocument({ id: 12, version: 5, myActions: [] }))),
    http.post('/api/v1/approval/documents/12/:action', ({ params }) => {
      acts.push(String(params.action))
      return HttpResponse.json(createApprovalDocument({ id: 12 }))
    }),
  )
  const { user } = renderInbox({ inbox: [approval()] })
  await screen.findByTestId('inbox-item')
  await user.click(screen.getByRole('button', { name: '승인: 휴가 신청' }))
  expect(await screen.findByText('이미 처리된 문서입니다')).toBeInTheDocument()
  expect(acts).toEqual([])
})
