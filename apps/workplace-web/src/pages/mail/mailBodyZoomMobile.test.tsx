// 메일 본문 확대 — 휴대폰(WP-2276). ⋯ 메뉴 「본문 확대」가 본문 위 확대 막대를 열고, 막대 상태·비율이 메일별인지 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { goBack } from '@/test/history'
import { renderMail } from '@/test/kits/mail/testkit-b4'
import { mockViewport } from '@/test/viewport'

import { detail, summary } from '../../../e2e/factories/mail.factory'

mockViewport()

const handlers = [
  http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
  http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary({ id: 7, subject: 'HTML 메일' }), summary({ id: 8, subject: '다른 HTML 메일' }), summary({ id: 9, subject: '빈 메일' })])),
  http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, subject: 'HTML 메일', bodyText: null, bodyHtml: '<p>가</p>' }))),
  http.get('/api/v1/mail/messages/9', () => HttpResponse.json(detail({ id: 9, subject: '빈 메일', bodyText: null, bodyHtml: null }))),
  http.get('/api/v1/mail/messages/8', () => HttpResponse.json(detail({ id: 8, subject: '다른 HTML 메일', bodyText: null, bodyHtml: '<p>나</p>' }))),
]

async function openMenuZoom(user: ReturnType<typeof renderMail>['user']) {
  await user.click(await screen.findByRole('button', { name: '메일 메뉴' }))
  await user.click(screen.getByTestId('mail-zoom-menu'))
}

test('⋯ 「본문 확대」로 막대를 열어 120% 로 키우고, ×로 닫아도 비율은 유지된다', async () => {
  const { user } = renderMail('/mail/1', { handlers })
  await user.click(await screen.findByTestId('mail-row-7'))
  await screen.findByTestId('mail-body-html')
  expect(screen.queryByTestId('mail-zoom-reset')).not.toBeInTheDocument()
  await openMenuZoom(user)
  await user.click(await screen.findByTestId('mail-zoom-in'))
  await user.click(screen.getByTestId('mail-zoom-in'))
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('120%')
  await waitFor(() => expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('zoom:1.2'))
  await user.click(screen.getByTestId('mail-zoom-bar-close'))
  expect(screen.queryByTestId('mail-zoom-reset')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('zoom:1.2')
})

test('다른 메일을 열면 막대가 닫히고 100% 다', async () => {
  const { user } = renderMail('/mail/1', { handlers })
  await user.click(await screen.findByTestId('mail-row-7'))
  await screen.findByTestId('mail-body-html')
  await openMenuZoom(user)
  await user.click(await screen.findByTestId('mail-zoom-in'))
  await goBack()
  await user.click(await screen.findByTestId('mail-row-8'))
  await waitFor(() => expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('나'))
  expect(screen.queryByTestId('mail-zoom-reset')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).not.toContain('data-mail-zoom')
})

// 막대가 열린 동안 메뉴 항목은 눌러도 할 일이 없어 숨기고, 막대를 닫으면 다시 보인다(막대 기하·sticky 는 E2E @layout).
test('막대가 열린 동안 ⋯ 메뉴에 「본문 확대」가 없고, 닫으면 다시 있다', async () => {
  const { user } = renderMail('/mail/1', { handlers })
  await user.click(await screen.findByTestId('mail-row-7'))
  await screen.findByTestId('mail-body-html')
  await openMenuZoom(user)
  await screen.findByTestId('mail-zoom-bar')
  await user.click(screen.getByRole('button', { name: '메일 메뉴' }))
  await screen.findByTestId('mail-flag')
  expect(screen.queryByTestId('mail-zoom-menu')).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  await user.click(screen.getByTestId('mail-zoom-bar-close'))
  await user.click(screen.getByRole('button', { name: '메일 메뉴' }))
  expect(await screen.findByTestId('mail-zoom-menu')).toBeInTheDocument()
})

test('본문 없는 메일에서는 ⋯ 메뉴에 「본문 확대」가 없다', async () => {
  const { user } = renderMail('/mail/1', { handlers })
  await user.click(await screen.findByTestId('mail-row-9'))
  await user.click(await screen.findByRole('button', { name: '메일 메뉴' }))
  await screen.findByTestId('mail-flag')
  expect(screen.queryByTestId('mail-zoom-menu')).not.toBeInTheDocument()
})
