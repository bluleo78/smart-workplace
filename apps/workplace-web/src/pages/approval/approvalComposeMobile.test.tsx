// @vitest-environment jsdom
// 새 기안 모바일(WP-3193) — 탭바 없는 상세 화면, 결재선 카드가 첨부 아래, 아래에 붙은 단추로 상신.
import '@/components/approval-app/ApprovalModuleLayout'
import '@/pages/approval/ApprovalComposePage'
import '@/pages/approval/ApprovalDocumentPage'

import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import { mockViewport } from '@/test/viewport'

import { createApprovalDocument, createApprovalForm, createApprovalPage, createDefaultLine } from '../../test/kits/approval/factories'

mockViewport()

test('모바일 새 기안 — 탭바 대신 뒤로가기, 결재선은 첨부 아래, 상신된다', async () => {
  const sent: string[] = []
  const doc = createApprovalDocument({ id: 50, version: 0 })
  const { user, location } = renderPage('/approval/new', {
    handlers: [
      http.get('/api/v1/approval/forms', () => HttpResponse.json([createApprovalForm()])),
      http.get('/api/v1/approval/forms/1/default-line', () => HttpResponse.json(createDefaultLine())),
      http.get('/api/v1/approval/documents', () => HttpResponse.json(createApprovalPage([]))),
      http.get('/api/v1/approval/documents/50', () => HttpResponse.json(doc)),
      http.post('/api/v1/approval/documents', () => {
        sent.push('create')
        return HttpResponse.json(doc)
      }),
      http.post('/api/v1/approval/documents/50/submit', () => {
        sent.push('submit')
        return HttpResponse.json(doc)
      }),
    ],
  })
  const title = await screen.findByRole('textbox', { name: '제목' }, { timeout: PAGE_LOAD_TIMEOUT })
  await screen.findByText('박결재')
  expect(screen.getByRole('button', { name: '뒤로' })).toBeInTheDocument()
  expect(screen.queryByTestId('mobile-tabbar')).not.toBeInTheDocument()
  const attachments = screen.getByRole('region', { name: '첨부' })
  const line = screen.getByRole('region', { name: '결재선' })
  expect(attachments.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const submit = screen.getByRole('button', { name: '상신' })
  expect(submit).toHaveClass('pointer-coarse:h-11')
  expect(submit.closest('.sticky')).toHaveClass('bottom-0')
  fireEvent.change(title, { target: { value: '휴대폰 기안' } })
  await user.click(submit)
  await waitFor(() => expect(location()).toBe('/approval/documents/50?box=my-in-progress'))
  expect(sent).toEqual(['create', 'submit'])
})
