// @vitest-environment jsdom
// 결재 함 목록 모바일(WP-3194) — 표 대신 두 줄 목록, 누르면 같은 이동.
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, test } from 'vitest'

import { formatDateMonthDayPadded } from '@/lib/formatters'
import { ApprovalBoxPage } from '@/pages/approval/ApprovalBoxPage'
import { withAppProviders } from '@/test/kits/appProviders'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createApprovalPage, createApprovalSummary } from '../../test/kits/approval/factories'

mockViewport()

test('모바일은 두 줄 목록 — 제목·번호·진행, 누르면 문서로 간다', async () => {
  const { user, location } = renderScreen(
    withAppProviders(
      <Routes>
        <Route path="/approval/:box" element={<ApprovalBoxPage />} />
        <Route path="*" element={<p>문서 화면</p>} />
      </Routes>,
    ),
    {
      path: '/approval/pending',
      handlers: [
        // 모바일 머리말의 알림 종이 읽지 않은 수를 부른다.
        http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
        http.get('/api/v1/approval/documents', () =>
          HttpResponse.json(createApprovalPage([createApprovalSummary({ id: 7, docNumber: 'IAC-2026-1204', urgent: true })])),
        ),
      ],
    },
  )
  const list = await screen.findByRole('list', { name: '결재 문서 목록' })
  const link = within(list).getByRole('link')
  expect(link).toHaveTextContent('장비 구매 기안')
  expect(link).toHaveTextContent('긴급')
  expect(link).toHaveTextContent('IAC-2026-1204')
  expect(link).toHaveTextContent('김기안')
  expect(link).toHaveTextContent(formatDateMonthDayPadded('2026-12-22T03:00:00Z'))
  expect(link).toHaveTextContent('진행 중 1/2')
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  await user.click(link)
  await screen.findByText('문서 화면')
  expect(location()).toBe('/approval/documents/7?box=pending')
})

test('모바일도 제목 없이 임시 저장한 문서를 「제목 없음」 줄로 보이고 열 수 있다', async () => {
  const { user, location } = renderScreen(
    withAppProviders(
      <Routes>
        <Route path="/approval/:box" element={<ApprovalBoxPage />} />
        <Route path="*" element={<p>문서 화면</p>} />
      </Routes>,
    ),
    {
      path: '/approval/my-drafts',
      handlers: [
        http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
        http.get('/api/v1/approval/documents', () =>
          HttpResponse.json(createApprovalPage([createApprovalSummary({ id: 7, status: 'DRAFT', docNumber: null, title: '' })])),
        ),
      ],
    },
  )
  const link = within(await screen.findByRole('list', { name: '결재 문서 목록' })).getByRole('link')
  expect(link).toHaveTextContent('제목 없음')
  await user.click(link)
  await screen.findByText('문서 화면')
  expect(location()).toBe('/approval/documents/7?box=my-drafts')
})
