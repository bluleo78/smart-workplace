// 메일 대화 묶음 단위 작업(WP-2982) — 터치 셸(390px 휴대폰) 화면 테스트. 한 파일 한 뷰포트라 데스크톱 판정(mailConversationActions.test.tsx)과 나눴다.
// 묶음 행을 길게 누르면(contextmenu 로 같은 시트를 연다 — mailTrashMobile.test.tsx 와 같다) 시트에 대화 작업 다섯 개만 보이고,
// 고른 작업이 지금 메일함의 그 대화 메일 전부(folderMessageIds)에 적용되는지 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { UNDO_DELETE_DELAY_MS } from '@/lib/deleteWithUndo'
import { resetMailMoveQueueForTest } from '@/lib/mailMoveQueue'
import { record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import { mockViewport } from '@/test/viewport'
import type { MailMoveRequest, MailMoveResponse } from '@/types/mailFolder'
import type { EmailMessageSummary } from '@/types/mailMessage'

import { conversationSummary, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'
import { createMailSettings } from '../../../e2e/factories/mailSettings.factory'

mockViewport()

afterEach(() => {
  vi.useRealTimers()
  resetMailMoveQueueForTest()
})

const LIST = '/api/v1/mail/accounts/1/messages'
// 휴대폰 메일 머리줄의 🔔 가 부르는 안 읽은 알림 수 — 이 파일의 관심사가 아니다.
const BELL = http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 }))
const passUndoDelay = () => act(() => vi.advanceTimersByTimeAsync(UNDO_DELETE_DELAY_MS))

/** 받은편지함 묶음 대표(3, 대화 4통 중 이 메일함 메일 3·2·1) + 보통 행 10. */
const ROWS: EmailMessageSummary[] = [
  summary({ id: 10, seen: false, subject: '분기 보고서', receivedAt: '2026-06-03T05:00:00Z' }),
  conversationSummary({
    id: 3,
    subject: '견적 요청',
    seen: false,
    flagged: false,
    receivedAt: '2026-06-03T03:00:00Z',
    conversation: { messageCount: 4, unread: true, folderMessageIds: [3, 2, 1] },
  }),
]

function renderTouch(rows: EmailMessageSummary[] = ROWS) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  const moved = new Set<number>()
  const moves = record<MailMoveRequest>('post', '/api/v1/mail/accounts/1/messages/move', ({ body }) => {
    body.messageIds.forEach((id) => moved.add(id))
    return HttpResponse.json({ results: body.messageIds.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse)
  })
  const reads = record('post', '/api/v1/mail/messages/:id/read')
  const flags = record<{ flagged: boolean }>('put', '/api/v1/mail/messages/:id/flag', () => new HttpResponse(null, { status: 200 }))
  const view = renderMail('/mail/1', {
    handlers: [
      BELL,
      moves.handler,
      reads.handler,
      flags.handler,
      http.get(LIST, () => HttpResponse.json(rows.filter((m) => !moved.has(m.id)))),
      // 펼침 — 대표(3)와 같은 대화의 두 통(2·1).
      http.get('/api/v1/mail/messages/:id/conversation', () =>
        HttpResponse.json([3, 2, 1].map((id) => summary({ id, subject: '견적 요청', receivedAt: `2026-06-03T0${id}:00:00Z` }))),
      ),
      http.get('/api/v1/mail/settings', () => HttpResponse.json(createMailSettings({ listView: 'CONVERSATION' }))),
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: false }))),
      http.get('/api/v1/mail/accounts/1/folders', () =>
        HttpResponse.json([mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE' }), mailServerFolder({ id: 5, displayName: '프로젝트' })]),
      ),
    ],
  })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  return { ...view, user, moves, reads, flags }
}
const actionKeys = (sheet: HTMLElement) =>
  within(sheet)
    .getAllByTestId(/^message-action-(?!sheet|preview|react)/)
    .map((el) => el.dataset.testid?.replace('message-action-', ''))

test('390px 터치에서 묶음 행 길게 누르기 시트에 대화 작업 다섯 개가 보이고 「삭제」가 3통에 적용된다', async () => {
  const { user, moves } = renderTouch()
  await screen.findByTestId('mail-conv-count-3')
  fireEvent.contextMenu(screen.getByTestId('mail-row-3'))
  const sheet = await screen.findByTestId('message-action-sheet')
  expect(actionKeys(sheet)).toEqual(['toggle-read', 'star', 'archive', 'move', 'trash'])
  expect(within(sheet).getByTestId('message-action-toggle-read')).toHaveTextContent(/^읽음으로 표시$/)
  expect(within(sheet).getByTestId('message-action-star')).toHaveTextContent(/^별표$/)
  await user.click(within(sheet).getByTestId('message-action-trash'))
  await waitFor(() => expect(screen.queryByTestId('mail-row-3')).not.toBeInTheDocument())
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [3, 2, 1], target: { kind: 'TRASH' } })
})

test('터치 시트 「읽음으로 표시」는 대화 메일 전부, 「별표」는 대표 한 통', async () => {
  const { user, reads, flags } = renderTouch()
  await screen.findByTestId('mail-conv-count-3')
  fireEvent.contextMenu(screen.getByTestId('mail-row-3'))
  await user.click(within(await screen.findByTestId('message-action-sheet')).getByTestId('message-action-toggle-read'))
  await waitFor(() => expect(reads.calls).toHaveLength(3))
  expect(new Set(reads.calls.map((c) => Number(c.url.pathname.split('/').at(-2))))).toEqual(new Set([3, 2, 1]))
  fireEvent.contextMenu(screen.getByTestId('mail-row-3'))
  await user.click(within(await screen.findByTestId('message-action-sheet')).getByTestId('message-action-star'))
  await waitFor(() => expect(flags.calls).toHaveLength(1))
  expect(flags.last().url.pathname).toBe('/api/v1/mail/messages/3/flag')
})

test('터치 시트 「옮기기」 → 메일함 고르기 → 대화 메일 전부를 옮긴다', async () => {
  const { user, moves } = renderTouch()
  await screen.findByTestId('mail-conv-count-3')
  fireEvent.contextMenu(screen.getByTestId('mail-row-3'))
  await user.click(within(await screen.findByTestId('message-action-sheet')).getByTestId('message-action-move'))
  await user.click(await screen.findByTestId('mail-move-sheet-target-folder-5'))
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [3, 2, 1], target: { kind: 'FOLDER', folderId: 5 } })
})

test('터치 시트 — 보통 행은 지금처럼 답장·전달·링크가 있다', async () => {
  renderTouch()
  await screen.findByTestId('mail-conv-count-3')
  fireEvent.contextMenu(screen.getByTestId('mail-row-10'))
  const sheet = await screen.findByTestId('message-action-sheet')
  expect(within(sheet).getByTestId('message-action-reply')).toBeInTheDocument()
  expect(within(sheet).queryByTestId('message-action-star')).not.toBeInTheDocument()
})

test('터치 시트도 100통 상한을 푼 개수로 판정한다 — 101통 묶음의 옮기기·읽음은 막고 요청하지 않는다', async () => {
  const many = Array.from({ length: 100 }, (_, i) => 1000 + i)
  const big = conversationSummary({
    id: 3,
    subject: '견적 요청',
    seen: false,
    receivedAt: '2026-06-03T03:00:00Z',
    conversation: { messageCount: 101, unread: true, folderMessageIds: [3, ...many] },
  })
  const { user, moves, reads } = renderTouch([ROWS[0], big])
  await screen.findByTestId('mail-conv-count-3')
  fireEvent.contextMenu(screen.getByTestId('mail-row-3'))
  await user.click(within(await screen.findByTestId('message-action-sheet')).getByTestId('message-action-move'))
  expect(await screen.findByText('한 번에 100통까지 옮길 수 있습니다')).toBeInTheDocument()
  // 메일함 고르기 시트를 열지 않는다.
  expect(screen.queryByTestId('mail-move-sheet')).not.toBeInTheDocument()
  fireEvent.contextMenu(screen.getByTestId('mail-row-3'))
  await user.click(within(await screen.findByTestId('message-action-sheet')).getByTestId('message-action-toggle-read'))
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
  expect(reads.calls).toHaveLength(0)
})

test('터치에서 펼친 목록의 대표 메일 사본을 길게 눌러도 대화 작업 시트가 열리지 않는다(묶음 행은 연다)', async () => {
  const { user } = renderTouch()
  await screen.findByTestId('mail-conv-count-3')
  await user.click(screen.getByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  // 대표(3)는 묶음 행과 펼친 목록에 두 번 있다 — 펼친 쪽은 길게 누르기 대상이 아니다.
  const copy = await within(children).findByTestId('mail-row-3')
  fireEvent.contextMenu(copy)
  await act(() => vi.advanceTimersByTimeAsync(600))
  expect(screen.queryByTestId('message-action-sheet')).not.toBeInTheDocument()
  // 묶음 행 자신은 그대로 시트를 연다.
  const rows = screen.getAllByTestId('mail-row-3')
  fireEvent.contextMenu(rows.find((el) => !children.contains(el)) as HTMLElement)
  expect(await screen.findByTestId('message-action-sheet')).toBeInTheDocument()
})
