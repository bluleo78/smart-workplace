// 받은편지함 창 렌더링 화면 테스트(WP-3280) — 100통을 넘으면 화면 근처 행만 그리고, 그리지 않은 행도 선택·초점 복귀에 빠지지 않는다.
// 행 수·aria·선택·초점은 jsdom 으로 판정된다. 실제 높이·스크롤 위치는 e2e/pages/mail/mail-row-window.spec.ts 가 본다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { dropDrag, startRowDrag } from '@/test/kits/mail/mailDrag'
import { scrollMailListFar } from '@/test/kits/mail/scrollMailList'
import { renderMail } from '@/test/kits/mail/testkit-b4'

import { conversationSummary, detail, summary } from '../../../e2e/factories/mail.factory'
import { createMailSettings } from '../../../e2e/factories/mailSettings.factory'

const LIST = '/api/v1/mail/accounts/1/messages'

/** 목록 한 번에 count 통(id 1..count, 1 이 맨 위) — 커서가 붙은 다음 페이지는 비운다. */
function renderList(count: number, path = '/mail/1') {
  const rows = Array.from({ length: count }, (_, i) => summary({ id: i + 1, subject: `메일 ${i + 1}`, seen: true }))
  return renderMail(path, {
    handlers: [
      http.get(LIST, ({ request }) => HttpResponse.json(new URL(request.url).searchParams.has('beforeId') ? [] : rows)),
      http.get('/api/v1/mail/messages/:id', ({ params }) => HttpResponse.json(detail({ id: Number(params.id) }))),
    ],
  })
}

const list = () => screen.getByTestId('mail-list-items')

test('100통을 넘으면 화면 근처 행만 그리고 전체 수는 aria-setsize 로 알린다', async () => {
  renderList(150)
  const first = await screen.findByTestId('mail-row-1')
  await waitFor(() => expect(screen.getAllByTestId(/^mail-row-\d+$/).length).toBeLessThan(60))
  expect(first).toHaveAttribute('data-index', '0')
  expect(first).toHaveAttribute('aria-posinset', '1')
  expect(first).toHaveAttribute('aria-setsize', '150')
  expect(screen.queryByTestId('mail-row-150')).not.toBeInTheDocument()
  const spacer = screen.getByTestId('mail-list-spacer')
  expect(spacer).toHaveAttribute('aria-hidden', 'true')
  expect(parseFloat(spacer.style.height)).toBeGreaterThan(0)
})

test('100통 이하면 전부 그리고 aria-setsize·spacer 가 없다', async () => {
  renderList(100)
  await screen.findByTestId('mail-row-100')
  expect(screen.getAllByTestId(/^mail-row-\d+$/)).toHaveLength(100)
  expect(list().querySelector('[aria-setsize], [aria-posinset], [data-index]')).toBeNull()
  expect(screen.queryByTestId('mail-list-spacer')).not.toBeInTheDocument()
})

test('전체 선택은 그리지 않은 행까지 고른다', async () => {
  const { user } = renderList(150)
  await user.click(await screen.findByTestId('mail-row-select-1'))
  await user.click(screen.getByTestId('mail-select-all'))
  expect(screen.getByTestId('mail-selection-count')).toHaveTextContent('150')
})

test('범위 밖 메일의 상세를 닫으면 그 행의 열기 단추로 초점이 간다', async () => {
  renderList(150, '/mail/1?messageId=140')
  // 열린 메일은 범위 밖이어도 그린다.
  await screen.findByTestId('mail-row-140')
  await screen.findByTestId('mail-detail')
  fireEvent.keyDown(document.body, { key: 'Escape' })
  await waitFor(() => expect(screen.getByTestId('mail-row-open-140')).toHaveFocus())
  expect(screen.getAllByTestId(/^mail-row-\d+$/).length).toBeLessThan(60)
})

test('우클릭 메뉴가 열린 행은 초점이 메뉴로 옮겨 가도 그대로 그린다', async () => {
  const { user } = renderList(150)
  await screen.findByTestId('mail-row-5')
  fireEvent.contextMenu(screen.getByTestId('mail-row-5'))
  await screen.findByTestId('mail-row-menu-5')
  await user.keyboard('{ArrowDown}')
  // 창을 옮긴다 — 메뉴를 연 행이 빠지면 메뉴(행의 상태)도 함께 사라진다.
  scrollMailListFar()
  await screen.findByTestId('mail-row-105')
  expect(screen.getByTestId('mail-row-5')).toBeInTheDocument()
  expect(screen.getByTestId('mail-row-menu-5')).toBeInTheDocument()
})

test('펼친 대화는 범위 밖이어도 그린다', async () => {
  const rows = [
    conversationSummary({ id: 1, subject: '견적 요청', conversation: { messageCount: 2, unread: false, folderMessageIds: [1, 1001] } }),
    ...Array.from({ length: 149 }, (_, i) => summary({ id: i + 2, subject: `메일 ${i + 2}`, seen: true })),
  ]
  renderMail('/mail/1', {
    handlers: [
      http.get(LIST, ({ request }) => HttpResponse.json(new URL(request.url).searchParams.has('beforeId') ? [] : rows)),
      http.get('/api/v1/mail/messages/:id/conversation', () => HttpResponse.json([summary({ id: 1001 }), summary({ id: 1 })])),
      http.get('/api/v1/mail/settings', () => HttpResponse.json(createMailSettings({ listView: 'CONVERSATION' }))),
    ],
  })
  // fireEvent.click 은 초점을 옮기지 않는다 — 초점 고정이 아니라 펼침 고정만 본다.
  fireEvent.click(await screen.findByTestId('mail-conv-toggle-1'))
  await screen.findByTestId('mail-row-1001')
  scrollMailListFar()
  await screen.findByTestId('mail-row-105')
  expect(screen.queryByTestId('mail-row-5')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-conv-item-1')).toBeInTheDocument()
  expect(screen.getByTestId('mail-row-1001')).toBeInTheDocument()
})

test('끄는 메일은 범위 밖이어도 그린다', async () => {
  renderList(150)
  await startRowDrag(await screen.findByTestId('mail-row-5'))
  await screen.findByTestId('mail-drag-overlay')
  scrollMailListFar()
  await screen.findByTestId('mail-row-105')
  expect(screen.queryByTestId('mail-row-6')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-row-5')).toBeInTheDocument()
  await dropDrag()
})
