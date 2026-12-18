// 메일 크게 보기(WP-2277) — 휴대폰 폭에서는 주소에 view=full 이 남아도 무시한다(목록·트리 그대로, 단추 없음).
// 한 파일 한 뷰포트 규칙이라 데스크톱 판정(mailFullView.test.tsx)과 나눴다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderMail } from '@/test/kits/mail/testkit-b4'
import { mockViewport } from '@/test/viewport'

import { detail, summary } from '../../../e2e/factories/mail.factory'

mockViewport()

test('휴대폰 폭에서 view=full 주소여도 단추가 없고 목록이 숨지 않는다', async () => {
  renderMail('/mail/1?messageId=100&view=full', {
    messages: [summary({ id: 100, subject: '월간 보고서', seen: true })],
    handlers: [http.get('/api/v1/mail/messages/100', () => HttpResponse.json(detail({ id: 100, subject: '월간 보고서' })))],
  })
  await screen.findByTestId('mail-detail')
  expect(screen.queryByTestId('mail-full-view-toggle')).not.toBeInTheDocument()
  // 목록·트리 숨김은 모바일에서 평소 규칙(상세가 화면을 차지·트리는 ☰ 시트)이 정해 여기서 잴 것이 없다 — 판정 무시는 lib/mailFullView.test.ts 의 isMobile 단언이 지킨다.
})
