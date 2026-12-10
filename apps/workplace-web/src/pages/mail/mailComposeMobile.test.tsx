// 메일 작성창 모바일 화면 테스트(한 파일 한 뷰포트) — 기밀 토글(WP-2029)·임시보관함 행 휴지통 단추 없음(WP-2624). 데스크톱 판정은 mailCompose.test.tsx.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderMail } from '@/test/kits/mail/testkit-b4'
import { mockViewport } from '@/test/viewport'

import { detail, draftDetail, summary } from '../../../e2e/factories/mail.factory'

mockViewport()

/** 모바일 메일 헤더의 종 — 안 읽은 알림 수(기본 0). */
const BELL = http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 }))

test('모바일 작성 화면에도 「기밀」 토글이 있고 누르면 켜진다(WP-2029)', async () => {
  const view = renderMail('/mail/1', {
    handlers: [
      BELL,
      http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary({ id: 5, fromAddress: 'alice@example.com', subject: '원문' })])),
      http.get('/api/v1/mail/messages/5', () =>
        HttpResponse.json(detail({ id: 5, threadId: 't1', messageId: 'orig@x', fromAddress: 'alice@example.com', subject: '원문', bodyText: '원문 본문', bodyHtml: null, attachments: [] })),
      ),
    ],
  })
  await view.user.click(await screen.findByTestId('mail-row-5'))
  await view.user.click(await screen.findByTestId('mail-reply'))
  await screen.findByTestId('mail-composer-body')
  const toggle = screen.getByRole('button', { name: '기밀' })
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await view.user.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
})

// WP-2624 — 휴대폰에는 hover 가 없어 행 휴지통 단추를 그리지 않는다. 지우기는 ⋯ 「삭제」로 한다(데스크톱 판정은 mailDrafts.test.tsx).
test('휴대폰 임시보관함 행에는 휴지통 단추가 없고 ⋯ 「삭제」로 지운다 (WP-2624)', async () => {
  const d = draftDetail({ id: 7, subject: '지울 메일' })
  const deletes: string[] = []
  let deleted = false // 지운 뒤 목록 재조회가 빈 목록을 돌려주게 한다
  const view = renderMail('/mail/1?folder=drafts', {
    handlers: [
      BELL,
      http.get('/api/v1/mail/drafts/count', () => HttpResponse.json({ count: 1 })),
      http.get('/api/v1/mail/drafts', () =>
        HttpResponse.json(deleted ? [] : [{ id: 7, accountId: 1, mode: d.mode, to: d.to, subject: d.subject, preview: '', attachmentCount: 0, updatedAt: d.updatedAt }]),
      ),
      http.get('/api/v1/mail/drafts/:id', () => HttpResponse.json(d)),
      http.delete('/api/v1/mail/drafts/:id', ({ request }) => {
        deleted = true
        deletes.push(new URL(request.url).pathname)
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  expect(await screen.findByTestId('mail-draft-row-7')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-draft-trash-7')).not.toBeInTheDocument()
  await view.user.click(screen.getByTestId('mail-draft-menu-7'))
  await view.user.click(await screen.findByTestId('mail-draft-delete-7'))
  await waitFor(() => expect(deletes).toEqual(['/api/v1/mail/drafts/7']))
  await waitFor(() => expect(screen.queryByTestId('mail-draft-row-7')).not.toBeInTheDocument())
})
