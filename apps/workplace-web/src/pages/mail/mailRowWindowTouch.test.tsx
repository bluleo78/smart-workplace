// 받은편지함 창 렌더링(WP-3280) — 터치 셸(390px 휴대폰) 화면 테스트. 한 파일 한 뷰포트라 데스크톱 판정(mailRowWindow.test.tsx)과 나눴다.
import { fireEvent, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { scrollMailListFar } from '@/test/kits/mail/scrollMailList'
import { renderMail } from '@/test/kits/mail/testkit-b4'
import { mockViewport } from '@/test/viewport'

import { summary } from '../../../e2e/factories/mail.factory'

mockViewport()

test('작업 시트의 대상 메일은 범위 밖이어도 그린다', async () => {
  const rows = Array.from({ length: 150 }, (_, i) => summary({ id: i + 1, subject: `메일 ${i + 1}`, seen: true }))
  renderMail('/mail/1', {
    handlers: [
      // 휴대폰 메일 머리줄의 🔔 가 부르는 안 읽은 알림 수 — 이 파일의 관심사가 아니다.
      http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
      http.get('/api/v1/mail/accounts/1/messages', ({ request }) => HttpResponse.json(new URL(request.url).searchParams.has('beforeId') ? [] : rows)),
    ],
  })
  fireEvent.contextMenu(await screen.findByTestId('mail-row-5'))
  await screen.findByTestId('message-action-sheet')

  scrollMailListFar()

  await screen.findByTestId('mail-row-105')
  expect(screen.queryByTestId('mail-row-6')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-row-5')).toBeInTheDocument()
})
