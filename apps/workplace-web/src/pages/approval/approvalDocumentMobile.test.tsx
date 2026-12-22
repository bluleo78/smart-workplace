// @vitest-environment jsdom
// 결재 문서 화면 모바일(WP-3194) — 단추 줄이 아래에 보이고 승인이 동작한다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, test } from 'vitest'

import { ApprovalDocumentPage } from '@/pages/approval/ApprovalDocumentPage'
import { withAppProviders } from '@/test/kits/appProviders'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createApprovalDocument } from '../../test/kits/approval/factories'

mockViewport()

test('모바일은 단추 줄이 화면 아래에 붙고 승인이 요청된다', async () => {
  const bodies: unknown[] = []
  const doc = createApprovalDocument({ id: 3, version: 3, myActions: ['REJECT', 'APPROVE'] })
  const { user } = renderScreen(
    withAppProviders(
      <Routes>
        <Route path="/approval/documents/:id" element={<ApprovalDocumentPage />} />
      </Routes>,
    ),
    {
      path: '/approval/documents/3',
      handlers: [
        http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
        http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 100, totalElements: 0, totalPages: 0 })),
        http.get('/api/v1/approval/documents/3', () => HttpResponse.json(doc)),
        http.post('/api/v1/approval/documents/3/approve', async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json(doc)
        }),
      ],
    },
  )
  const approve = await screen.findByRole('button', { name: '승인' })
  expect(approve.parentElement?.parentElement).toHaveClass('sticky', 'bottom-0')
  expect(approve).toHaveClass('pointer-coarse:h-11')
  await user.click(approve)
  await screen.findByText('승인했습니다')
  expect(bodies).toEqual([{ version: 3 }])
})
