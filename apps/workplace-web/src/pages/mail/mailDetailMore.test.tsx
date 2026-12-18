// 메일 상세 동작 줄 「더보기」(WP-2278) 화면 테스트 — 밖 5개 + ⋯ 더보기, 더보기 항목·순서, 보관 요청, 본문 확대 막대, 휴지통 보기.
// 어떤 동작이 밖/더보기에 갈지의 판정은 lib/mailDetailActions.test.ts 가, 폭·한 줄은 E2E(@layout)가 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { UNDO_DELETE_DELAY_MS } from '@/lib/deleteWithUndo'
import { resetMailMoveQueueForTest } from '@/lib/mailMoveQueue'
import { openMailMore, record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import type { MailMoveRequest, MailMoveResponse } from '@/types/mailFolder'

import { detail, mailAccount, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'

afterEach(() => {
  vi.useRealTimers()
  resetMailMoveQueueForTest()
})

const LIST = '/api/v1/mail/accounts/1/messages'
const FOLDERS = [
  mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE' }),
  mailServerFolder({ id: 5, displayName: '프로젝트' }),
  mailServerFolder({ id: 9, displayName: 'Deleted Items', role: 'TRASH' }),
]
const SYNC = http.post('/api/v1/mail/accounts/1/folders/9/sync', () =>
  HttpResponse.json({ running: false, fetched: 0, saved: 0, seenChanged: 0, removed: 0, syncedSince: null, folderSyncedAt: null }),
)

/** 받은편지함의 7번 메일 — AI 켜진 계정·분류 켜짐·옮길 메일함 있음(더보기 항목이 모두 보이는 조건). */
function renderInbox(path = '/mail/1?messageId=7', extra: Parameters<typeof renderMail>[1] = {}) {
  return renderMail(path, {
    accounts: [mailAccount({ aiEnabled: true })],
    ...extra,
    handlers: [
      ...(extra.handlers ?? []),
      http.get(LIST, () => HttpResponse.json([summary({ id: 7, subject: '정산 자료', seen: true })])),
      http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, subject: '정산 자료', seen: true, bodyText: null, bodyHtml: '<p>본문</p>' }))),
      http.get('/api/v1/mail/messages/7/summary', () => HttpResponse.json({ summary: '요약' })),
      http.get('/api/v1/mail/messages/7/linked-issue', () => HttpResponse.json({ issueKey: null })),
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: true }))),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json(FOLDERS)),
    ],
  })
}

test('밖에는 답장·전체답장·전달·별표·삭제·더보기만 있고 나머지 동작은 밖에 없다', async () => {
  renderInbox()
  const more = await screen.findByTestId('mail-more')
  expect(more).toHaveAccessibleName('더보기')
  expect(more).toHaveAttribute('title', '더보기')
  for (const id of ['mail-reply', 'mail-reply-all', 'mail-forward', 'mail-flag', 'mail-trash']) expect(screen.getByTestId(id)).toBeInTheDocument()
  // 밖 묶음 순서 — 답장·전체답장·전달·별표·삭제, 그다음 ⋯ 더보기.
  const row = more.parentElement!
  const order = ['mail-reply', 'mail-reply-all', 'mail-forward', 'mail-flag', 'mail-trash', 'mail-more'].map((id) => screen.getByTestId(id))
  expect(order.map((el) => el.parentElement)).toEqual(order.map(() => row))
  expect(Array.from(row.children).filter((c) => order.includes(c as HTMLElement))).toEqual(order)
  for (const id of ['mail-mark-unread', 'mail-archive', 'mail-move', 'mail-category', 'mail-ai-reply-draft', 'mail-ai-issue', 'mail-zoom-menu']) {
    expect(screen.queryByTestId(id)).not.toBeInTheDocument()
  }
})

test('더보기를 열면 안 읽음·보관·옮기기·분류·본문 확대·AI 두 개가 정해진 순서로 있다', async () => {
  const { user } = renderInbox()
  await screen.findByTestId('mail-more')
  const menu = await openMailMore(user)
  const items = within(menu).getAllByRole('menuitem')
  expect(items.map((i) => i.textContent?.trim())).toEqual(['안 읽음으로 표시', '보관', '옮기기', '분류 바꾸기', '본문 확대', 'AI 답장 초안', 'AI 이슈 생성'])
  expect(items.map((i) => i.getAttribute('data-testid'))).toEqual([
    'mail-mark-unread',
    'mail-archive',
    'mail-move',
    'mail-category',
    'mail-zoom-menu',
    'mail-ai-reply-draft',
    'mail-ai-issue',
  ])
  // AI 항목은 ✨ 표식(AiLabel)을 단다.
  expect(within(menu).getByTestId('mail-ai-reply-draft').querySelector('svg.lucide-sparkles')).not.toBeNull()
  expect(within(menu).getByTestId('mail-ai-issue').querySelector('svg.lucide-sparkles')).not.toBeNull()
})

test('더보기 → 보관 → 메뉴가 닫히고 5초 뒤 ARCHIVE 이동 요청이 간다', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  const moves = record<MailMoveRequest>('post', '/api/v1/mail/accounts/1/messages/move', ({ body }) =>
    HttpResponse.json({ results: body.messageIds.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse),
  )
  renderInbox('/mail/1?messageId=7', { handlers: [moves.handler] })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  await screen.findByTestId('mail-more')
  await openMailMore(user)
  await user.click(screen.getByTestId('mail-archive'))
  expect(await screen.findByText('보관했습니다')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-more-menu')).not.toBeInTheDocument()
  expect(moves.calls).toHaveLength(0)
  await act(() => vi.advanceTimersByTimeAsync(UNDO_DELETE_DELAY_MS))
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [7], target: { kind: 'ARCHIVE' } })
})

test('더보기 → 옮기기 ▸ 에서 메일함을 고르면 FOLDER 이동 요청이 간다', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  const moves = record<MailMoveRequest>('post', '/api/v1/mail/accounts/1/messages/move', ({ body }) =>
    HttpResponse.json({ results: body.messageIds.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse),
  )
  renderInbox('/mail/1?messageId=7', { handlers: [moves.handler] })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  await screen.findByTestId('mail-more')
  await openMailMore(user, 'mail-move')
  const sub = await screen.findByTestId('mail-move-menu')
  await user.click(within(sub).getByTestId('mail-move-target-folder-5'))
  await act(() => vi.advanceTimersByTimeAsync(UNDO_DELETE_DELAY_MS))
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [7], target: { kind: 'FOLDER', folderId: 5 } })
})

test('더보기 → 본문 확대 → 막대가 열리고 항목은 숨는다, + 로 비율이 바뀌고 ×로 닫아도 비율은 유지된다', async () => {
  const { user } = renderInbox()
  await screen.findByTestId('mail-more')
  expect(screen.queryByTestId('mail-zoom-bar')).not.toBeInTheDocument()
  await openMailMore(user)
  await user.click(screen.getByTestId('mail-zoom-menu'))
  const bar = await screen.findByTestId('mail-zoom-bar')
  expect(bar).toHaveClass('sticky')
  // 막대는 본문 칸 안에 있고, 동작 줄에는 확대 단추가 더는 없다.
  expect(within(bar).getByTestId('mail-zoom-reset')).toHaveTextContent('100%')
  await user.click(within(bar).getByTestId('mail-zoom-in'))
  await user.click(within(bar).getByTestId('mail-zoom-in'))
  expect(within(bar).getByTestId('mail-zoom-reset')).toHaveTextContent('120%')
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('zoom:1.2')
  // 막대가 열린 동안은 눌러도 바뀌는 것이 없으므로 항목이 숨는다.
  await openMailMore(user)
  expect(screen.queryByTestId('mail-zoom-menu')).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
  await user.click(screen.getByTestId('mail-zoom-bar-close'))
  expect(screen.queryByTestId('mail-zoom-bar')).not.toBeInTheDocument()
  // 닫아도 비율은 그대로 — 본문이 120% 로 남고 다시 열면 120% 다.
  expect(screen.getByTestId('mail-body-html').getAttribute('srcdoc')).toContain('zoom:1.2')
  await openMailMore(user)
  await user.click(screen.getByTestId('mail-zoom-menu'))
  expect(await screen.findByTestId('mail-zoom-reset')).toHaveTextContent('120%')
})

test('휴지통 보기 — 밖에 되살리기, 더보기에 완전히 삭제가 있고 삭제·보관·옮기기는 없다', async () => {
  const { user } = renderMail('/mail/1?box=9&messageId=7', {
    handlers: [
      SYNC,
      http.get(LIST, () => HttpResponse.json([summary({ id: 7, subject: '지운 메일', seen: true })])),
      http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, subject: '지운 메일', seen: true }))),
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: false }))),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json(FOLDERS)),
      http.get('/api/v1/mail/accounts/1/trash/empty', () =>
        HttpResponse.json({ state: 'IDLE', total: null, deleted: 0, failed: 0, startedAt: null, finishedAt: null, errorCode: null, error: null }),
      ),
    ],
  })
  await screen.findByTestId('mail-restore')
  expect(screen.getByTestId('mail-restore').nextElementSibling).toBe(screen.getByTestId('mail-more'))
  expect(screen.queryByTestId('mail-trash')).not.toBeInTheDocument()
  const menu = await openMailMore(user)
  const ids = within(menu).getAllByRole('menuitem').map((i) => i.getAttribute('data-testid'))
  expect(ids[0]).toBe('mail-mark-unread')
  expect(ids.at(-1)).toBe('mail-permanent-delete')
  for (const id of ['mail-archive', 'mail-move', 'mail-trash']) expect(within(menu).queryByTestId(id)).not.toBeInTheDocument()
})

// ── 첨부 칩(WP-2278) ─────────────────────────────────────────────

const ATT = [
  { id: 51, filename: '견적서.xlsx', contentType: 'application/vnd.ms-excel', sizeBytes: 2048, contentId: null },
  { id: 52, filename: '안건.pdf', contentType: 'application/pdf', sizeBytes: 4096, contentId: null },
]

test('첨부 2개 메일은 「첨부 2개」 칩만 접힌 채 보이고, 누르면 목록이 펼쳐진다; 다른 메일로 가면 다시 접힌다', async () => {
  const { user } = renderMail('/mail/1?messageId=7', {
    handlers: [
      http.get(LIST, () => HttpResponse.json([summary({ id: 7, subject: 'A', seen: true }), summary({ id: 8, subject: 'B', seen: true })])),
      http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, subject: 'A', seen: true, attachments: ATT }))),
      http.get('/api/v1/mail/messages/8', () => HttpResponse.json(detail({ id: 8, subject: 'B', seen: true, attachments: [ATT[0]] }))),
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({}))),
    ],
  })
  const chip = await screen.findByTestId('mail-attachments-toggle')
  expect(chip).toHaveTextContent('첨부 2개')
  expect(chip).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('mail-attachments')).not.toBeInTheDocument()
  await user.click(chip)
  expect(chip).toHaveAttribute('aria-expanded', 'true')
  expect(chip).toHaveAttribute('aria-controls', screen.getByTestId('mail-attachments').parentElement!.id)
  expect(screen.getByTestId('mail-attachment-open-51')).toBeInTheDocument()
  expect(screen.getByTestId('mail-attachment-open-52')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-row-8'))
  await waitFor(() => expect(screen.getByTestId('mail-attachments-toggle')).toHaveTextContent('첨부 1개'))
  expect(screen.getByTestId('mail-attachments-toggle')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('mail-attachments')).not.toBeInTheDocument()
})

test('첨부 없는 메일에는 첨부 칩이 없다', async () => {
  renderInbox('/mail/1?messageId=7', {
    handlers: [http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, subject: '정산 자료', seen: true, attachments: [] })))],
  })
  await screen.findByTestId('mail-more')
  expect(screen.queryByTestId('mail-attachments-toggle')).not.toBeInTheDocument()
})

// ── 보낸편지함(WP-2278 리뷰) ─────────────────────────────────────────────

test('보낸편지함 메일 — 밖에 삭제가 있고 더보기에는 보관·옮기기가 없다', async () => {
  const { user } = renderMail('/mail/1?folder=sent&messageId=7', {
    handlers: [
      http.get(LIST, () => HttpResponse.json([summary({ id: 7, subject: '정산 자료', seen: true })])),
      http.get('/api/v1/mail/messages/7', () => HttpResponse.json(detail({ id: 7, subject: '정산 자료', seen: true }))),
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({}))),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json(FOLDERS)),
    ],
  })
  await screen.findByTestId('mail-more')
  expect(screen.getByTestId('mail-trash')).toBeInTheDocument()
  const menu = await openMailMore(user)
  expect(within(menu).queryByTestId('mail-archive')).not.toBeInTheDocument()
  expect(within(menu).queryByTestId('mail-move')).not.toBeInTheDocument()
})

// ── 리뷰 반영(WP-2278 /code-review) ─────────────────────────────────────────────

test('더보기 「분류 바꾸기」 옆에 지금 분류가 보인다', async () => {
  const { user } = renderInbox('/mail/1?messageId=7', {
    handlers: [
      http.get('/api/v1/mail/messages/7', () =>
        HttpResponse.json(detail({ id: 7, subject: '정산 자료', seen: true, bodyText: null, bodyHtml: '<p>본문</p>', aiCategory: '업무' })),
      ),
    ],
  })
  await screen.findByTestId('mail-more')
  const menu = await openMailMore(user)
  expect(within(menu).getByTestId('mail-category-current')).toHaveTextContent('업무')
})

test('AI 답장 초안이 진행 중이면 메뉴가 닫혀도 ⋯ 자리가 스피너로 바뀌고 aria-busy 다', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const { user } = renderInbox('/mail/1?messageId=7', {
    handlers: [
      http.post('/api/v1/mail/messages/7/reply-draft', async () => {
        await gate
        return HttpResponse.json({ draftBody: 'AI 답장' })
      }),
    ],
  })
  const more = await screen.findByTestId('mail-more')
  expect(more).not.toHaveAttribute('aria-busy')
  const menu = await openMailMore(user)
  await user.click(within(menu).getByTestId('mail-ai-reply-draft'))
  await waitFor(() => expect(screen.getByTestId('mail-more')).toHaveAttribute('aria-busy', 'true'))
  expect(screen.getByTestId('mail-more').querySelector('svg.animate-spin')).not.toBeNull()
  await act(async () => release())
  await waitFor(() => expect(screen.getByTestId('mail-more')).not.toHaveAttribute('aria-busy'))
})

test('더보기 「본문 확대」를 고르면 초점이 ⋯ 가 아니라 막대의 확대 단추로 간다', async () => {
  const { user } = renderInbox()
  await screen.findByTestId('mail-more')
  const menu = await openMailMore(user)
  await user.click(within(menu).getByTestId('mail-zoom-menu'))
  await waitFor(() => expect(screen.getByTestId('mail-zoom-in')).toHaveFocus())
})

test('비율 200% 에서 본문 확대를 열면 초점이 − 로 간다(+ 는 꺼져 있다)', async () => {
  const { user } = renderInbox()
  await screen.findByTestId('mail-more')
  await user.click(within(await openMailMore(user)).getByTestId('mail-zoom-menu'))
  const zoomIn = await screen.findByTestId('mail-zoom-in')
  while (!zoomIn.hasAttribute('disabled')) await user.click(zoomIn)
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('200%')
  await user.click(screen.getByTestId('mail-zoom-bar-close'))
  await user.click(within(await openMailMore(user)).getByTestId('mail-zoom-menu'))
  await waitFor(() => expect(screen.getByTestId('mail-zoom-out')).toHaveFocus())
})

test('막대가 열린 채 더보기에서 다른 항목을 고르면 초점은 더보기에 남는다', async () => {
  // 안 읽음은 상세를 닫아 ⋯ 가 사라지므로, 상세가 남는 AI 답장 초안(응답을 붙잡아 둔다)을 고른다.
  const { user } = renderInbox('/mail/1?messageId=7', {
    handlers: [http.post('/api/v1/mail/messages/7/reply-draft', () => new Promise<never>(() => {}))],
  })
  await screen.findByTestId('mail-more')
  await user.click(within(await openMailMore(user)).getByTestId('mail-zoom-menu'))
  await screen.findByTestId('mail-zoom-bar')
  await user.click(within(await openMailMore(user)).getByTestId('mail-ai-reply-draft'))
  await waitFor(() => expect(screen.getByTestId('mail-more')).toHaveFocus())
})

test('확대 막대 × 를 키보드로 누르면 초점이 더보기로 돌아온다', async () => {
  // × 로 막대가 사라져도 키보드 초점이 body 로 떨어지지 않고 막대를 열었던 ⋯ 로 돌아와야 한다.
  const { user } = renderInbox()
  await screen.findByTestId('mail-more')
  await user.click(within(await openMailMore(user)).getByTestId('mail-zoom-menu'))
  const close = await screen.findByTestId('mail-zoom-bar-close')
  act(() => close.focus())
  await user.keyboard('{Enter}')
  expect(screen.queryByTestId('mail-zoom-bar')).toBeNull()
  expect(screen.getByTestId('mail-more')).toHaveFocus()
})

test('키보드로 + 를 눌러 200% 에 닿아 꺼져도 초점이 − 로 이어진다', async () => {
  // 초점이 있던 + 가 disabled 가 되면 브라우저가 초점을 body 로 떨어뜨리므로 반대 단추로 넘겨야 한다.
  const { user } = renderInbox()
  await screen.findByTestId('mail-more')
  await user.click(within(await openMailMore(user)).getByTestId('mail-zoom-menu'))
  await waitFor(() => expect(screen.getByTestId('mail-zoom-in')).toHaveFocus())
  for (let i = 0; i < 10; i++) await user.keyboard('{Enter}')
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('200%')
  expect(screen.getByTestId('mail-zoom-in')).toBeDisabled()
  expect(screen.getByTestId('mail-zoom-out')).toHaveFocus()
})

test('마우스로 + 를 눌러 200% 에 닿으면 초점을 − 로 옮기지 않는다(이어 Space 로 줄어들지 않게)', async () => {
  // 반대 단추로 초점을 넘기는 것은 키보드로 눌렀을 때만 — 마우스 클릭 뒤 − 에 초점이 가 있으면 Space 가 의도치 않게 줄인다.
  const { user } = renderInbox()
  await screen.findByTestId('mail-more')
  await user.click(within(await openMailMore(user)).getByTestId('mail-zoom-menu'))
  for (let i = 0; i < 10; i++) await user.click(screen.getByTestId('mail-zoom-in'))
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('200%')
  expect(screen.getByTestId('mail-zoom-out')).not.toHaveFocus()
})

test('키보드로 − 를 눌러 80% 에 닿아 꺼져도 초점이 + 로 이어진다', async () => {
  const { user } = renderInbox()
  await screen.findByTestId('mail-more')
  await user.click(within(await openMailMore(user)).getByTestId('mail-zoom-menu'))
  const out = await screen.findByTestId('mail-zoom-out')
  act(() => out.focus())
  for (let i = 0; i < 2; i++) await user.keyboard('{Enter}')
  expect(screen.getByTestId('mail-zoom-reset')).toHaveTextContent('80%')
  expect(screen.getByTestId('mail-zoom-out')).toBeDisabled()
  expect(screen.getByTestId('mail-zoom-in')).toHaveFocus()
})
