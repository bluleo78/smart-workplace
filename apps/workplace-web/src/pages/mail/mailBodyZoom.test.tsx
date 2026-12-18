// 메일 본문 확대·축소(WP-2276) — 더보기(WP-2278) 「본문 확대」로 여는 − 비율 + 막대와 메일별 상태. 메일 모듈만 renderMail 로 띄운다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { openMailMore, renderMail } from '@/test/kits/mail/testkit-b4'

import { detail, mailAccount, summary } from '../../../e2e/factories/mail.factory'

/** 7번(HTML)·8번(HTML)·9번(텍스트) 메일 목록과 상세. */
const handlers = [
  http.get('/api/v1/mail/accounts/1/messages', () =>
    HttpResponse.json([summary({ id: 7, subject: 'HTML 메일' }), summary({ id: 8, subject: '다른 HTML 메일' }), summary({ id: 9, subject: '텍스트 메일' })]),
  ),
  http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, subject: 'HTML 메일', bodyText: null, bodyHtml: '<p>가</p>' }))),
  http.get('/api/v1/mail/messages/8', () => HttpResponse.json(detail({ id: 8, subject: '다른 HTML 메일', bodyText: null, bodyHtml: '<p>나</p>' }))),
  http.get('/api/v1/mail/messages/9', () => HttpResponse.json(detail({ id: 9, subject: '텍스트 메일', bodyText: '본문', bodyHtml: null }))),
]

/** 더보기 → 본문 확대로 확대 막대를 연다(메일을 바꾸면 막대는 닫히므로 바꿀 때마다 다시 연다). */
async function openZoomBar(user: Parameters<typeof openMailMore>[0]) {
  await openMailMore(user)
  await user.click(screen.getByTestId('mail-zoom-menu'))
  await screen.findByTestId('mail-zoom-reset')
}

async function open(id: number) {
  const view = renderMail('/mail/1', { accounts: [mailAccount()], handlers })
  await view.user.click(await screen.findByTestId('mail-row-' + id))
  await openZoomBar(view.user)
  return view
}

test('+ 두 번 → 120% 이고 srcdoc 에 zoom:1.2, 비율 단추는 100% 로 되돌린다', async () => {
  const { user } = await open(7)
  await user.click(screen.getByTestId('mail-zoom-in'))
  await user.click(screen.getByTestId('mail-zoom-in'))
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('120%')
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('zoom:1.2')
  await user.click(screen.getByTestId('mail-zoom-reset'))
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('100%')
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).not.toContain('data-mail-zoom')
})

test('양 끝에서 해당 단추가 disabled 다', async () => {
  const { user } = await open(7)
  await user.click(screen.getByTestId('mail-zoom-out'))
  await user.click(screen.getByTestId('mail-zoom-out'))
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('80%')
  expect(screen.getByTestId('mail-zoom-out')).toBeDisabled()
  for (let i = 0; i < 12; i++) await user.click(screen.getByTestId('mail-zoom-in'))
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('200%')
  expect(screen.getByTestId('mail-zoom-in')).toBeDisabled()
})

test('130% 에서 다른 메일을 열면 100% 이고, 돌아와도 100% 다', async () => {
  const { user } = await open(7)
  for (let i = 0; i < 3; i++) await user.click(screen.getByTestId('mail-zoom-in'))
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('130%')
  await user.click(screen.getByTestId('mail-row-8'))
  await waitFor(() => expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('나'))
  await openZoomBar(user)
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('100%')
  await user.click(screen.getByTestId('mail-row-7'))
  // 메일 7 상세가 다시 그려진 뒤에 본다 — 바로 읽으면 아직 메일 8 의 단추(100%)를 읽어 되살아난 비율을 놓친다.
  await waitFor(() => expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('<p>가</p>'))
  await openZoomBar(user)
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('100%')
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).not.toContain('data-mail-zoom')
})

test('텍스트 본문도 + 로 style zoom 이 1.1 이 된다', async () => {
  const { user } = await open(9)
  await user.click(screen.getByTestId('mail-zoom-in'))
  expect(await screen.findByTestId('mail-body-text')).toHaveStyle({ zoom: '1.1' })
})
