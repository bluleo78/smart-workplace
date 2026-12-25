// 데스크톱 메일 상세의 받는 사람 한 줄 요약(WP-3537) — 수십 명의 주소가 답장 단추·본문을 밀지 않게 접고, 누르면 펼친다.
// 모바일과 같은 공용 컴포넌트(MailRecipientSummary)라 모바일 쪽 판정은 mailDetailMobile.test.tsx 가 지킨다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { renderMail } from '@/test/kits/mail/testkit-b4'
import type { EmailMessageDetail } from '@/types/mailMessage'

import { detail, summary } from '../../../e2e/factories/mail.factory'

// 받는 이 15명 — 첫 사람은 이름에 쉼표가 있다(한 사람으로 세어야 한다).
const TO = ['"김, 철수" <kim@example.com>', ...Array.from({ length: 14 }, (_, i) => `받는이${i + 2} <to${i + 2}@example.com>`)].join(', ')
const CC = Array.from({ length: 15 }, (_, i) => `cc${i + 1}@example.com`).join(', ')

type Recipients = Pick<EmailMessageDetail, 'toAddresses' | 'ccAddresses' | 'bccAddresses'>

/** 메일 7·8 을 목록·상세로 주고 7 을 연다. */
async function openSeven(seven: Recipients, eight: Recipients) {
  const ids = [7, 8]
  const view = renderMail('/mail/1', {
    messages: ids.map((id) => summary({ id, subject: `메일 ${id}` })),
    handlers: ids.map((id) =>
      http.get(`/api/v1/mail/messages/${id}`, () =>
        HttpResponse.json(detail({ id, subject: `메일 ${id}`, ...(id === 7 ? seven : eight) })),
      ),
    ),
  })
  await view.user.click(await screen.findByTestId('mail-row-7'))
  await screen.findByTestId('mail-reply')
  return view
}

test('데스크톱 상세 — 받는 사람 30명이 한 줄로 접혀 있고, 누르면 모두 보이고 다시 누르면 접힌다', async () => {
  const { user } = await openSeven(
    { toAddresses: TO, ccAddresses: CC, bccAddresses: null },
    { toAddresses: null, ccAddresses: null, bccAddresses: null },
  )
  const toggle = await screen.findByTestId('mail-recipients-toggle')
  expect(toggle).toHaveTextContent('받는사람 김, 철수 외 14명 · 참조 15명')
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByTestId('mail-detail')).not.toHaveTextContent('to15@example.com')
  await user.click(toggle)
  const full = screen.getByTestId('mail-recipients-full')
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(toggle).toHaveAttribute('aria-controls', full.id)
  expect(within(full).getAllByRole('listitem')).toHaveLength(30)
  expect(within(full).getByText('김, 철수 <kim@example.com>')).toBeInTheDocument()
  await user.click(toggle)
  expect(screen.queryByTestId('mail-recipients-full')).not.toBeInTheDocument()
})

test('펼친 채 다른 메일을 열면 그 메일은 접혀 있다', async () => {
  const { user } = await openSeven(
    { toAddresses: TO, ccAddresses: CC, bccAddresses: null },
    // IMAP 메일처럼 이름이 인코딩된 원문 — 화면에서는 풀어 보인다.
    { toAddresses: '=?UTF-8?B?7J207JiB7Z2s?= <lee@example.com>', ccAddresses: null, bccAddresses: null },
  )
  await user.click(await screen.findByTestId('mail-recipients-toggle'))
  expect(screen.getByTestId('mail-recipients-full')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-row-8'))
  await waitFor(() => expect(screen.getByTestId('mail-recipients-toggle')).toHaveTextContent('받는사람 이영희'))
  expect(screen.getByTestId('mail-recipients-toggle')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('mail-recipients-full')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('mail-recipients-toggle'))
  expect(within(screen.getByTestId('mail-recipients-full')).getByText('이영희 <lee@example.com>')).toBeInTheDocument()
})

test('받는 사람 정보가 없으면 줄이 없고, 숨은참조만 있으면 그것만 센다', async () => {
  const { user } = await openSeven(
    { toAddresses: null, ccAddresses: null, bccAddresses: null },
    { toAddresses: null, ccAddresses: null, bccAddresses: 'hidden@example.com' },
  )
  expect(screen.queryByTestId('mail-recipients-toggle')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('mail-row-8'))
  expect(await screen.findByTestId('mail-recipients-toggle')).toHaveTextContent(/^숨은참조 1명$/)
})
