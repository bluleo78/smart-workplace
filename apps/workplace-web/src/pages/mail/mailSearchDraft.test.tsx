// 메일 목록 검색 draft(WP-1003) — 페이지 테스트(WP-971).
// debounce 로 URL ?q 를 쓴 순간과 다시 렌더되는 사이에 더 친 글자가, 되돌아온 옛 q 로 덮여 지워지지 않는다(연락처 WP-999 와 같은 경합).
// URL 상태·입력값이라 브라우저 없이 판정된다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { MAIL_PAGE_SIZE } from '@/lib/mailListPages'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { mailAccount, summary } from '../../../e2e/factories/mail.factory'

afterEach(() => {
  vi.useRealTimers()
})

const handlers = [
  http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount()])),
  http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary()])),
  http.get('/api/v1/mail/accounts/1/unread-counts', () =>
    HttpResponse.json({ classificationActive: false, inbox: 0, byCategory: {}, needsReply: 0 }),
  ),
]

test('debounce 로 q 를 쓰는 사이에 더 친 글자가 남는다', async () => {
  const { location } = renderPage('/mail/1', { handlers })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  // 페이지가 뜬 뒤에만 setTimeout 을 가짜로 바꿔 debounce 가 끝나는 순간을 정확히 잡는다.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  fireEvent.change(input, { target: { value: '점' } })
  // 300ms 가 지나 URL 에 「점」을 쓰는 바로 그 사이에 「심」을 더 친다 — 한 act 로 묶어 그 순서를 재현한다.
  act(() => {
    vi.advanceTimersByTime(300)
    fireEvent.change(input, { target: { value: '점심' } })
  })
  expect(location()).toBe('/mail/1?q=%EC%A0%90')
  expect(input).toHaveValue('점심')

  // 다음 debounce 가 끝나면 마지막 입력이 URL 에 들어간다.
  act(() => {
    vi.advanceTimersByTime(300)
  })
  expect(location()).toBe('/mail/1?q=%EC%A0%90%EC%8B%AC')
  expect(input).toHaveValue('점심')
})

// WP-2769 검색 필터로 결과가 바뀌면 스크린리더에 건수를 알린다 — 첫 진입·조회 실패에는 알리지 않는다.
function listHandlers(respond: (q: string | null) => Response) {
  return [
    http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount()])),
    http.get('/api/v1/mail/accounts/1/messages', ({ request }) => respond(new URL(request.url).searchParams.get('query'))),
    http.get('/api/v1/mail/accounts/1/unread-counts', () =>
      HttpResponse.json({ classificationActive: false, inbox: 0, byCategory: {}, needsReply: 0 }),
    ),
  ]
}

test('첫 진입에는 목록 결과 안내가 비어 있다 (WP-2769)', async () => {
  renderPage('/mail/1', { handlers })
  await screen.findByText('프로젝트 회의 안내', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.getByTestId('mail-list-result-status')).toBeEmptyDOMElement()
})

test('검색으로 결과가 2건이 되면 「메일 2건」을 안내한다 (WP-2769)', async () => {
  renderPage('/mail/1', {
    handlers: listHandlers((q) =>
      HttpResponse.json(q ? [summary({ id: 11 }), summary({ id: 12, subject: '두번째' })] : [summary()]),
    ),
  })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(input, { target: { value: '회의' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일 2건'))
})

test('검색 결과가 0건이면 「검색 결과가 없습니다.」를 안내한다 (WP-2769)', async () => {
  renderPage('/mail/1', { handlers: listHandlers((q) => HttpResponse.json(q ? [] : [summary()])) })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(input, { target: { value: '없는말' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('검색 결과가 없습니다.'))
})

test('검색 조회가 실패하면 안내는 비어 있다 (WP-2769)', async () => {
  renderPage('/mail/1', {
    handlers: listHandlers((q) => (q ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json([summary()]))),
  })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(input, { target: { value: '실패' } })
  await screen.findByTestId('mail-list-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.getByTestId('mail-list-result-status')).toBeEmptyDOMElement()
})

test('다음 페이지가 더 있으면 「메일 N건 이상」을 안내한다 (WP-2769)', async () => {
  const full = Array.from({ length: MAIL_PAGE_SIZE }, (_, i) => summary({ id: 100 + i, subject: `메일 ${i}` }))
  renderPage('/mail/1', { handlers: listHandlers((q) => HttpResponse.json(q ? full : [summary()])) })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(input, { target: { value: '메일' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent(`메일 ${MAIL_PAGE_SIZE}건 이상`))
})

test('검색어 없이 0건이면 「메일이 없습니다.」를 안내한다 (WP-2769)', async () => {
  renderPage('/mail/1', { handlers: listHandlers((q) => HttpResponse.json(q ? [summary()] : [])) })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  // 검색어를 넣었다 지워 조건이 바뀐 뒤(첫 진입은 안내 안 함) 빈 메일함 문구를 확인한다.
  fireEvent.change(input, { target: { value: '가' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일 1건'))
  fireEvent.change(input, { target: { value: '' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일이 없습니다.'))
})

test('안 읽은 메일만 보기의 0건은 「읽지 않은 메일이 없습니다.」를 안내한다 (WP-2769)', async () => {
  renderPage('/mail/1', {
    handlers: listHandlers((q) => HttpResponse.json(q ? [summary()] : [])),
  })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  // 조건이 바뀐 뒤에만 안내하므로 검색어로 한 번 바꾼 뒤 안 읽은 메일만을 켠다(검색어 없음·서버는 빈 목록).
  fireEvent.change(input, { target: { value: '가' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일 1건'))
  fireEvent.change(input, { target: { value: '' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일이 없습니다.'))
  fireEvent.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('읽지 않은 메일이 없습니다.'))
})
