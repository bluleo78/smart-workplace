// @vitest-environment jsdom
// 결재 바로 처리 단추(WP-3196) — 종류별 단추·반려 의견·이미 처리됨·409·두 번 누름.
import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { ApprovalQuickActions } from '@/components/approval-app/ApprovalQuickActions'
import { approvalKeys } from '@/hooks/queries/approvalKeys'
import { notificationKeys } from '@/hooks/queries/notificationKeys'
import { renderScreen } from '@/test/renderScreen'
import type { ApprovalAction } from '@/types/approval'

import { createApprovalDocument } from '../../test/kits/approval/factories'

/** act 요청 본문·get 횟수를 모은다. */
function recorder(myActions: ApprovalAction[], actStatus = 200) {
  const acts: { path: string; body: unknown }[] = []
  const gets = { n: 0 }
  const handlers = [
    http.get('/api/v1/approval/documents/3', () => {
      gets.n += 1
      return HttpResponse.json(createApprovalDocument({ id: 3, version: 7, myActions }))
    }),
    http.post('/api/v1/approval/documents/3/:action', async ({ request, params }) => {
      acts.push({ path: String(params.action), body: await request.json() })
      if (actStatus !== 200) return HttpResponse.json({ message: '충돌' }, { status: actStatus })
      return HttpResponse.json(createApprovalDocument({ id: 3 }))
    }),
  ]
  return { acts, gets, handlers }
}

describe('ApprovalQuickActions', () => {
  test('approve with version sends act', async () => {
    const rec = recorder([])
    const { user } = renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" version={5} />, { handlers: rec.handlers })
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(await screen.findByText('승인했습니다')).toBeInTheDocument()
    expect(rec.acts).toEqual([{ path: 'approve', body: { version: 5 } }])
    expect(rec.gets.n).toBe(0)
  })

  test('agreement shows agree/disagree', async () => {
    const rec = recorder([])
    const { user } = renderScreen(<ApprovalQuickActions documentId={3} kind="AGREEMENT" version={5} />, { handlers: rec.handlers })
    expect(screen.queryByRole('button', { name: '승인' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '반대' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '동의' }))
    expect(await screen.findByText('동의했습니다')).toBeInTheDocument()
    expect(rec.acts[0].path).toBe('agree')
  })

  test('reject requires comment', async () => {
    const rec = recorder([])
    const { user } = renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" version={5} />, { handlers: rec.handlers })
    await user.click(screen.getByRole('button', { name: '반려' }))
    expect(screen.getByRole('button', { name: '반려 보내기' })).toBeDisabled()
    expect(screen.getByLabelText('의견')).toHaveFocus()
    await user.type(screen.getByLabelText('의견'), '금액 오류')
    await user.click(screen.getByRole('button', { name: '반려 보내기' }))
    expect(await screen.findByText('반려했습니다')).toBeInTheDocument()
    expect(rec.acts).toEqual([{ path: 'reject', body: { version: 5, comment: '금액 오류' } }])
  })

  test('blank comment', async () => {
    const rec = recorder([])
    const { user } = renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" version={5} />, { handlers: rec.handlers })
    await user.click(screen.getByRole('button', { name: '반려' }))
    await user.type(screen.getByLabelText('의견'), '   ')
    expect(screen.getByRole('button', { name: '반려 보내기' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '반려 보내기' }))
    expect(rec.acts).toHaveLength(0)
    // 취소하면 단추로 돌아가고, 초점은 눌렀던 반려 단추에 남는다.
    await user.click(screen.getByRole('button', { name: '취소' }))
    expect(screen.getByRole('button', { name: '승인' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '반려' })).toHaveFocus()
  })

  test('already handled', async () => {
    const rec = recorder(['HOLD'])
    const { user, queryClient } = renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" />, { handlers: rec.handlers })
    const spy = vi.spyOn(queryClient, 'invalidateQueries')
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(await screen.findByText('이미 처리된 문서입니다')).toBeInTheDocument()
    // 낡은 목록·알림을 다시 읽게 무효화한다.
    expect(spy).toHaveBeenCalledWith({ queryKey: approvalKeys.all })
    expect(spy).toHaveBeenCalledWith({ queryKey: notificationKeys.all })
    expect(rec.gets.n).toBe(1)
    expect(rec.acts).toHaveLength(0)
  })

  test('without version reads latest version and sends it', async () => {
    const rec = recorder(['APPROVE'])
    const { user } = renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" />, { handlers: rec.handlers })
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(await screen.findByText('승인했습니다')).toBeInTheDocument()
    expect(rec.acts).toEqual([{ path: 'approve', body: { version: 7 } }])
  })

  test('conflict 409 toast', async () => {
    const rec = recorder(['APPROVE', 'REJECT'], 409)
    const { user, queryClient } = renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" version={5} />, { handlers: rec.handlers })
    const spy = vi.spyOn(queryClient, 'invalidateQueries')
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(await screen.findByText('문서가 방금 바뀌었습니다 — 새로 불러옵니다')).toBeInTheDocument()
    // 알림 행의 단추는 알림 조회가 근거라 함께 다시 읽어야 낡은 단추가 사라진다.
    expect(spy).toHaveBeenCalledWith({ queryKey: approvalKeys.all })
    expect(spy).toHaveBeenCalledWith({ queryKey: notificationKeys.all })
  })

  test('409 on a finished document says already handled', async () => {
    const rec = recorder([], 409)
    const onStale = vi.fn()
    const { user } = renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" version={5} onStale={onStale} />, { handlers: rec.handlers })
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(await screen.findByText('이미 처리된 문서입니다')).toBeInTheDocument()
    expect(onStale).toHaveBeenCalledOnce()
  })

  test('403 (no longer my turn) says already handled', async () => {
    const rec = recorder([], 403)
    const { user } = renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" version={5} />, { handlers: rec.handlers })
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(await screen.findByText('이미 처리된 문서입니다')).toBeInTheDocument()
  })

  test('double click sends once', async () => {
    const rec = recorder([])
    renderScreen(<ApprovalQuickActions documentId={3} kind="APPROVAL" version={5} />, { handlers: rec.handlers })
    const btn = screen.getByRole('button', { name: '승인' })
    act(() => {
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(await screen.findByText('승인했습니다')).toBeInTheDocument()
    expect(rec.acts).toHaveLength(1)
  })
})
