// 메일 크게 보기(WP-2277) 화면 테스트 — 단추·주소(view=full)·목록/트리 숨김·Esc·모바일/메일 없음 무시.
// 메일 모듈만 renderMail(testkit-b4)로 띄운다 — 트리(MailModuleLayout)·목록·상세가 한 화면이다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { openMailMore, renderMail } from '@/test/kits/mail/testkit-b4'

import { detail, summary } from '../../../e2e/factories/mail.factory'

const rows = () => [summary({ id: 100, subject: '월간 보고서', seen: true }), summary({ id: 101, subject: '점심 메뉴', seen: true })]
const handlers = () => [
  http.get('/api/v1/mail/messages/100', () => HttpResponse.json(detail({ id: 100, subject: '월간 보고서' }))),
  http.get('/api/v1/mail/messages/101', () => HttpResponse.json(detail({ id: 101, subject: '점심 메뉴' }))),
]
const OPEN = '/mail/1?messageId=100'
/** 목록 칸이 데스크톱에서도 숨었는지 — 메일이 열린 평소 상태는 'hidden lg:flex'(좁은 화면만 숨김)라 lg:flex 가 없어야 크게 보기 숨김이다. */
const listHidden = () => {
  const el = screen.getByTestId('mail-list')
  return el.classList.contains('hidden') && !el.classList.contains('lg:flex')
}
/** 트리를 숨기는 hidden 클래스의 주인(ResizableSidebar 칸)이 숨었는지. */
const treeHidden = () => screen.getByTestId('mail-folder-inbox').closest('.hidden') != null

test('크게 보기 단추를 누르면 view=full 이 되고 목록·트리·경로 헤더가 숨고 단추가 눌림 상태가 된다', async () => {
  const { user, location } = renderMail(OPEN, { messages: rows(), handlers: handlers() })
  const toggle = await screen.findByTestId('mail-full-view-toggle')
  expect(toggle).toHaveAccessibleName('크게 보기')
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  expect(listHidden()).toBe(false)
  await user.click(toggle)
  await waitFor(() => expect(location()).toMatch(/view=full/))
  expect(location()).toMatch(/messageId=100/)
  expect(listHidden()).toBe(true)
  // 헤더는 남긴다 — 떠 있는 AI·검색 단추 자리를 받치고 페이지 h1 을 지킨다.
  expect(screen.getByTestId('mail-breadcrumb').closest('header')).not.toHaveClass('hidden')
  expect(treeHidden()).toBe(true)
  expect(screen.getByTestId('mail-full-view-toggle')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTestId('mail-full-view-toggle')).toHaveAccessibleName('원래 크기로')
})

test('켠 단추를 다시 누르면 view 가 사라지고 목록·트리가 돌아온다', async () => {
  const { user, location } = renderMail(OPEN + '&view=full', { messages: rows(), handlers: handlers() })
  // 상세가 그려질 때까지 기다린다 — 로딩 분기에도 단추가 있어 먼저 잡으면 곧 교체될 요소다.
  await screen.findByTestId('mail-detail')
  const toggle = await screen.findByTestId('mail-full-view-toggle')
  expect(listHidden()).toBe(true)
  await user.click(toggle)
  await waitFor(() => expect(location()).not.toMatch(/view=/))
  expect(location()).toMatch(/messageId=100/)
  expect(listHidden()).toBe(false)
  expect(treeHidden()).toBe(false)
})

test('Esc 한 번은 크게 보기만 끈다 — 열린 메일은 그대로', async () => {
  const { location } = renderMail(OPEN + '&view=full', { messages: rows(), handlers: handlers() })
  await screen.findByTestId('mail-full-view-toggle')
  fireEvent.keyDown(document.body, { key: 'Escape' })
  await waitFor(() => expect(location()).not.toMatch(/view=/))
  expect(location()).toMatch(/messageId=100/)
  expect(listHidden()).toBe(false)
})

test('입력칸에서의 Esc 는 크게 보기를 끄지 않는다', async () => {
  const { location } = renderMail(OPEN + '&view=full', { messages: rows(), handlers: handlers() })
  await screen.findByTestId('mail-full-view-toggle')
  const input = document.createElement('input')
  document.body.appendChild(input)
  input.focus()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(location()).toMatch(/view=full/)
  expect(listHidden()).toBe(true)
  input.remove()
})

test('크게 보기 중 다른 메일 주소로 바뀌어도 view=full 이 유지된다', async () => {
  const { location } = renderMail(OPEN + '&view=full', { messages: rows(), handlers: handlers() })
  await screen.findByTestId('mail-full-view-toggle')
  window.history.pushState(null, '', '/mail/1?messageId=101&view=full')
  window.dispatchEvent(new PopStateEvent('popstate'))
  await waitFor(() => expect(location()).toMatch(/messageId=101/))
  expect(location()).toMatch(/view=full/)
  expect(listHidden()).toBe(true)
  expect(await screen.findByTestId('mail-full-view-toggle')).toHaveAttribute('aria-pressed', 'true')
})

test('메일 없이 ?view=full 이면 목록·트리가 그대로 보이고 단추는 없다', async () => {
  renderMail('/mail/1?view=full', { messages: rows(), handlers: handlers() })
  await screen.findByTestId('mail-list')
  expect(treeHidden()).toBe(false)
  expect(screen.queryByTestId('mail-full-view-toggle')).not.toBeInTheDocument()
})

test('크게 보기로 연 메일의 불러오기가 실패해도 「원래 크기로」 단추가 보이고 누르면 view 가 빠진다', async () => {
  const { user, location } = renderMail(OPEN + '&view=full', {
    messages: rows(),
    handlers: [http.get('/api/v1/mail/messages/100', () => HttpResponse.json({ message: '오류' }, { status: 500 }))],
  })
  const toggle = await screen.findByTestId('mail-full-view-toggle', undefined, { timeout: 15000 })
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  expect(toggle).toHaveAccessibleName('원래 크기로')
  await user.click(toggle)
  await waitFor(() => expect(location()).not.toMatch(/view=/))
  expect(location()).toMatch(/messageId=100/)
})

test('크게 보기 중 메일을 닫으면 messageId 와 함께 view 도 지워진다', async () => {
  const { user, location } = renderMail(OPEN + '&view=full', { messages: rows(), handlers: handlers() })
  await openMailMore(user)
  await user.click(await screen.findByTestId('mail-mark-unread'))
  await waitFor(() => expect(location()).not.toMatch(/messageId=/))
  expect(location()).not.toMatch(/view=/)
})
