// 메일 다중 선택(WP-2541) — 터치 셸에서는 행 체크박스·선택 막대가 없다. 한 파일 한 뷰포트라 데스크톱 판정(mailBulkSelect.test.tsx)과 나눴다.
import { fireEvent, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import { mockViewport } from '@/test/viewport'

import { detail, summary } from '../../../e2e/factories/mail.factory'

mockViewport()

const BELL = http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 }))
const OPEN = http.get('/api/v1/mail/messages/10', () => HttpResponse.json({ ...detail({ id: 10 }), seen: true }))
const COUNTS = http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts()))

test('터치 셸에는 행 체크박스가 없고 Ctrl 클릭으로도 막대가 뜨지 않는다', async () => {
  renderMail('/mail/1', { handlers: [BELL, COUNTS, OPEN], messages: [summary({ id: 10 }), summary({ id: 11 })] })
  const row = await screen.findByTestId('mail-row-10')
  expect(screen.queryByTestId('mail-row-select-10')).not.toBeInTheDocument()
  fireEvent.click(row, { ctrlKey: true })
  expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument()
})
