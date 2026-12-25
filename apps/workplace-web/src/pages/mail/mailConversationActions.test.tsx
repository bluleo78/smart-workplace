// 메일 대화 묶음 단위 작업(WP-2982) — 데스크톱 화면 테스트.
// 「대화로 묶기」에서 묶음 행을 고르거나 우클릭해 읽음·별표·보관·옮기기·삭제하면 펼치지 않아도 지금 메일함의 그 대화 메일 전부
// (conversation.folderMessageIds)에 적용되고, 보통 행은 지금처럼 한 통에만 적용되는지 본다. 100통 상한은 푼 개수로,
// 서버가 id 를 잘라 준 묶음(folderMessageTruncated)은 실행 뒤 「일부만 처리됩니다」로 알린다.
// 터치 셸의 길게 누르기 시트는 한 파일 한 뷰포트라 mailConversationActionsTouch.test.tsx 가 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { UNDO_DELETE_DELAY_MS } from '@/lib/deleteWithUndo'
import { resetMailMoveQueueForTest } from '@/lib/mailMoveQueue'
import { record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import type { MailMoveRequest, MailMoveResponse, MailServerFolder } from '@/types/mailFolder'
import type { EmailMessageSummary, MailConversationInfo } from '@/types/mailMessage'
import type { MailListView } from '@/types/mailSettings'

import { conversationSummary, detail, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'
import { createMailSettings } from '../../../e2e/factories/mailSettings.factory'

afterEach(() => {
  vi.useRealTimers()
  // 옮기기 대기열은 모듈 상태 — 남은 숨김이 다음 테스트로 번지지 않게 비운다.
  resetMailMoveQueueForTest()
})

const LIST = '/api/v1/mail/accounts/1/messages'
const FOLDERS: MailServerFolder[] = [
  mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE', unreadCount: 0 }),
  mailServerFolder({ id: 5, displayName: '프로젝트', unreadCount: 0 }),
  mailServerFolder({ id: 9, displayName: 'Trash', role: 'TRASH', unreadCount: 0 }),
]
const passUndoDelay = () => act(() => vi.advanceTimersByTimeAsync(UNDO_DELETE_DELAY_MS))
// 실제 포인터 클릭은 detail >= 1 — 수정 키 클릭만 선택으로 본다(mailBulkSelect.test.tsx 와 같다).
const ctrlClick = (id: number) => fireEvent.click(screen.getByTestId(`mail-row-${id}`), { ctrlKey: true, detail: 1 })
const shiftClick = (id: number) => fireEvent.click(screen.getByTestId(`mail-row-${id}`), { shiftKey: true, detail: 1 })

/** 받은편지함 묶음 대표(3) — 4통 대화 중 이 메일함 메일은 3·2·1(보낸편지함 회신 4 는 빠진다). */
const rep = (conv: Partial<MailConversationInfo> = {}) =>
  conversationSummary({
    id: 3,
    subject: '견적 요청',
    fromName: '김철수',
    seen: false,
    flagged: false,
    receivedAt: '2026-06-03T03:00:00Z',
    conversation: { messageCount: 4, unread: true, folderMessageIds: [3, 2, 1], ...conv },
  })
/** 묶음 대표 앞뒤의 보통 행 — 10(안 읽음)·11(읽음). */
const ROWS = (group: EmailMessageSummary = rep()) => [
  summary({ id: 10, seen: false, subject: '분기 보고서', receivedAt: '2026-06-03T05:00:00Z' }),
  group,
  summary({ id: 11, seen: true, subject: '회의록', receivedAt: '2026-06-03T01:00:00Z' }),
]

/**
 * 대화로 묶기 메일 화면 — 옮기기·읽음·안 읽음·별표 요청을 기록하고, 목록은 서버처럼 옮겨진 메일을 빼고
 * 읽음·안 읽음 요청을 메일의 seen·대화의 안 읽음(대화 메일 중 안 읽은 것이 있는가)에 반영한다. 토스트 대기(5초)는 가상 시계로 넘긴다.
 */
function renderConv(opts: { rows?: EmailMessageSummary[]; listView?: MailListView; path?: string; failUnread?: boolean; thread?: EmailMessageSummary[] } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  const rows = opts.rows ?? ROWS()
  const moved = new Set<number>()
  const moves = record<MailMoveRequest>('post', '/api/v1/mail/accounts/1/messages/move', ({ body }) => {
    body.messageIds.forEach((id) => moved.add(id))
    return HttpResponse.json({ results: body.messageIds.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse)
  })
  // 메일별 읽음 — 처음엔 대화의 안 읽음을 그 대화 메일 모두에 둔다(목록 행이 아닌 메일의 읽음은 대화 값으로 안다).
  const seen = new Map<number, boolean>()
  for (const m of rows) {
    seen.set(m.id, m.seen)
    for (const id of m.conversation?.folderMessageIds ?? []) if (id !== m.id) seen.set(id, !m.conversation?.unread)
  }
  const idOf = (url: URL) => Number(url.pathname.split('/').at(-2))
  const reads = record('post', '/api/v1/mail/messages/:id/read', ({ url }) => {
    seen.set(idOf(url), true)
    return new HttpResponse(null, { status: 204 })
  })
  const unreads = record('post', '/api/v1/mail/messages/:id/unread', ({ url }) => {
    if (opts.failUnread) return new HttpResponse(null, { status: 500 })
    seen.set(idOf(url), false)
    return new HttpResponse(null, { status: 204 })
  })
  const flags = record<{ flagged: boolean }>('put', '/api/v1/mail/messages/:id/flag', () => new HttpResponse(null, { status: 200 }))
  const lists = record('get', LIST, ({ url }) =>
    HttpResponse.json(
      rows
        .filter((m) => !moved.has(m.id))
        .map((m) => ({
          ...m,
          seen: seen.get(m.id) ?? m.seen,
          conversation: m.conversation && { ...m.conversation, unread: m.conversation.folderMessageIds.some((id) => seen.get(id) === false) },
        }))
        // 「안 읽은 메일만」(?unread=true)이면 서버처럼 읽은 행·읽은 대화를 뺀다.
        .filter((m) => url.searchParams.get('unread') !== 'true' || (m.conversation ? m.conversation.unread : !m.seen)),
    ),
  )
  const view = renderMail(opts.path ?? '/mail/1', {
    handlers: [
      moves.handler,
      reads.handler,
      unreads.handler,
      flags.handler,
      lists.handler,
      // 펼친 대화·연 메일 — 펼치거나 열 때만 부른다.
      http.get('/api/v1/mail/messages/:id/conversation', () => HttpResponse.json(opts.thread ?? [])),
      http.get('/api/v1/mail/messages/:id', ({ params }) => HttpResponse.json({ ...detail({ id: Number(params.id) }), seen: true })),
      http.get('/api/v1/mail/settings', () => HttpResponse.json(createMailSettings({ listView: opts.listView ?? 'CONVERSATION' }))),
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: false }))),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json(FOLDERS)),
    ],
  })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  return { ...view, user, moves, reads, unreads, flags, lists }
}
/** 요청 경로의 메일 id(…/messages/{id}/read). */
const pathIds = (calls: { url: URL }[]) => calls.map((c) => Number(c.url.pathname.split('/').at(-2)))

/** 묶음 행이 그려질 때까지 기다린다(설정을 받아 view=conversation 목록이 온 뒤). */
const groupRow = () => screen.findByTestId('mail-conv-count-3')

/** 행을 우클릭해 메뉴를 연다. */
async function openMenu(id: number) {
  fireEvent.contextMenu(await screen.findByTestId(`mail-row-${id}`), { clientX: 0, clientY: 0 })
  return screen.findByTestId(`mail-row-menu-${id}`)
}
const itemNames = (menu: HTMLElement) => within(menu).getAllByRole('menuitem').map((m) => m.textContent?.trim())

test('묶음 행 체크 뒤 「읽음으로 표시」는 받은편지함 3통 id 를 모두 읽음으로 보낸다(펼치지 않은 채)', async () => {
  const { user, reads } = renderConv()
  await groupRow()
  expect(screen.getByTestId('mail-unread-bar-3')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-row-select-3'))
  await user.click(await screen.findByTestId('mail-bulk-read'))
  await waitFor(() => expect(reads.calls).toHaveLength(3))
  expect(new Set(pathIds(reads.calls))).toEqual(new Set([3, 2, 1]))
  // 보낸편지함 회신(4)·고르지 않은 보통 행(10)은 보내지 않는다.
  expect(pathIds(reads.calls)).not.toContain(4)
  expect(pathIds(reads.calls)).not.toContain(10)
  // 묶음 행의 안 읽음 표시(대화 기준)도 바로 내려간다.
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument())
  expect(screen.queryByTestId('mail-conv-children-3')).not.toBeInTheDocument()
})

test('묶음 행 체크 뒤 「삭제」는 3통만 휴지통으로 옮긴다', async () => {
  const { user, moves } = renderConv()
  await groupRow()
  await user.click(screen.getByTestId('mail-row-select-3'))
  await user.click(await screen.findByTestId('mail-bulk-trash'))
  await waitFor(() => expect(screen.queryByTestId('mail-row-3')).not.toBeInTheDocument())
  expect(await screen.findByText('3통을 삭제했습니다')).toBeInTheDocument()
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [3, 2, 1], target: { kind: 'TRASH' } })
})

test('보통 행과 묶음 행을 Shift 로 범위 선택해 보관하면 보통 행 id + 묶음 id 들이 중복 없이 간다', async () => {
  const { user, moves } = renderConv()
  await groupRow()
  ctrlClick(10)
  shiftClick(11)
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('3개 선택')
  await user.click(screen.getByTestId('mail-bulk-archive'))
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [10, 3, 2, 1, 11], target: { kind: 'ARCHIVE' } })
})

test('전체 선택 뒤 읽음으로 표시 — 안 읽은 보통 행과 묶음의 메일 전부, 읽은 보통 행은 빼고 중복 없이 보낸다', async () => {
  const { user, reads } = renderConv()
  await groupRow()
  await user.click(screen.getByTestId('mail-row-select-10'))
  await user.click(await screen.findByTestId('mail-select-all'))
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('3개 선택')
  await user.click(screen.getByTestId('mail-bulk-read'))
  await waitFor(() => expect(reads.calls).toHaveLength(4))
  expect(pathIds(reads.calls).sort((a, b) => a - b)).toEqual([1, 2, 3, 10])
})

test('우클릭 메뉴는 묶음 행이면 다섯 동작만 보이고 「별표」는 대표 메일 한 통에 단다', async () => {
  const { user, flags } = renderConv()
  await groupRow()
  const menu = await openMenu(3)
  expect(itemNames(menu)).toEqual(['읽음으로 표시', '별표', '보관', '옮기기', '삭제'])
  // 링크 항목·답장류·분류는 없다.
  expect(within(menu).queryByTestId('menu-copy-link')).not.toBeInTheDocument()
  await user.click(within(menu).getByTestId('mail-row-menu-star'))
  await waitFor(() => expect(flags.calls).toHaveLength(1))
  expect(flags.last().url.pathname).toBe('/api/v1/mail/messages/3/flag')
  expect(flags.last().body).toEqual({ flagged: true })
})

test('우클릭 「읽음으로 표시」는 대화 메일 전부를 읽음으로 — 읽은 대화면 「안 읽음으로 표시」로 전부 안 읽음', async () => {
  const { user, reads } = renderConv()
  await groupRow()
  await user.click(within(await openMenu(3)).getByTestId('mail-row-menu-toggle-read'))
  await waitFor(() => expect(reads.calls).toHaveLength(3))
  expect(new Set(pathIds(reads.calls))).toEqual(new Set([3, 2, 1]))
})

test('읽은 대화의 우클릭·hover 읽음 전환은 「안 읽음으로 표시」이고 대화 메일 전부를 안 읽음으로 보낸다', async () => {
  const { user, unreads, reads } = renderConv({ rows: ROWS({ ...rep({ unread: false }), seen: true }) })
  await groupRow()
  expect(screen.getByTestId('mail-row-toggle-read-3')).toHaveAccessibleName(/^안 읽음으로 표시: /)
  const menu = await openMenu(3)
  expect(itemNames(menu)[0]).toBe('안 읽음으로 표시')
  await user.click(within(menu).getByTestId('mail-row-menu-toggle-read'))
  await waitFor(() => expect(unreads.calls).toHaveLength(3))
  expect(new Set(pathIds(unreads.calls))).toEqual(new Set([3, 2, 1]))
  expect(reads.calls).toHaveLength(0)
  await waitFor(() => expect(screen.getByTestId('mail-unread-bar-3')).toBeInTheDocument())
})

test('대표 메일은 읽었어도 대화에 안 읽은 메일이 있으면 hover·우클릭 글자는 「읽음으로 표시」(대화 기준)', async () => {
  const { user, reads } = renderConv({ rows: ROWS({ ...rep(), seen: true }) })
  await groupRow()
  expect(screen.getByTestId('mail-unread-bar-3')).toBeInTheDocument()
  expect(screen.getByTestId('mail-row-toggle-read-3')).toHaveAccessibleName(/^읽음으로 표시: /)
  const menu = await openMenu(3)
  expect(itemNames(menu)[0]).toBe('읽음으로 표시')
  await user.click(within(menu).getByTestId('mail-row-menu-toggle-read'))
  await waitFor(() => expect(reads.calls).toHaveLength(3))
})

test('묶음 행 hover 읽음 전환은 대화 메일 전부에 적용된다', async () => {
  const { user, reads } = renderConv()
  await groupRow()
  expect(screen.getByTestId('mail-row-toggle-read-3')).toHaveAccessibleName(/^읽음으로 표시: /)
  await user.click(screen.getByTestId('mail-row-toggle-read-3'))
  await waitFor(() => expect(reads.calls).toHaveLength(3))
  expect(new Set(pathIds(reads.calls))).toEqual(new Set([3, 2, 1]))
})

test('우클릭 「보관」은 지금 메일함 메일 모두에 적용된다', async () => {
  const { user, moves } = renderConv()
  await groupRow()
  await user.click(within(await openMenu(3)).getByTestId('mail-row-menu-archive'))
  await waitFor(() => expect(screen.queryByTestId('mail-row-3')).not.toBeInTheDocument())
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [3, 2, 1], target: { kind: 'ARCHIVE' } })
})

test('우클릭 「옮기기」는 지금 메일함 메일 모두에 적용된다', async () => {
  const { user, moves } = renderConv()
  await groupRow()
  await openMenu(3)
  act(() => screen.getByTestId('mail-row-menu-move').focus())
  await user.keyboard('{ArrowRight}')
  await screen.findByTestId('mail-row-menu-move-sub')
  await user.click(screen.getByTestId('mail-row-menu-move-target-folder-5'))
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [3, 2, 1], target: { kind: 'FOLDER', folderId: 5 } })
})

test('묶음 행 hover 「삭제」도 대화 메일 모두를 휴지통으로', async () => {
  const { user, moves } = renderConv()
  await groupRow()
  await user.click(within(screen.getByTestId('mail-row-move-actions-3')).getByTestId('mail-row-trash-3'))
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [3, 2, 1], target: { kind: 'TRASH' } })
})

test('folderMessageTruncated 묶음이면 「일부만 처리됩니다」 토스트', async () => {
  const { user, moves } = renderConv({ rows: ROWS(rep({ folderMessageTruncated: true })) })
  await groupRow()
  await user.click(screen.getByTestId('mail-row-select-3'))
  await user.click(await screen.findByTestId('mail-bulk-trash'))
  expect(await screen.findByText('일부만 처리됩니다')).toBeInTheDocument()
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [3, 2, 1], target: { kind: 'TRASH' } })
})

test('잘린 묶음을 우클릭으로 보관해도 「일부만 처리됩니다」', async () => {
  const { user } = renderConv({ rows: ROWS(rep({ folderMessageTruncated: true })) })
  await groupRow()
  await user.click(within(await openMenu(3)).getByTestId('mail-row-menu-archive'))
  expect(await screen.findByText('일부만 처리됩니다')).toBeInTheDocument()
})

test('100통 상한은 푼 개수로 판정한다 — 101통 묶음 한 줄이면 막고 요청하지 않는다', async () => {
  const many = Array.from({ length: 101 }, (_, i) => 1000 + i)
  const { user, moves } = renderConv({ rows: ROWS(rep({ folderMessageIds: [3, ...many.slice(1)] })) })
  await groupRow()
  await user.click(screen.getByTestId('mail-row-select-3'))
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('1개 선택')
  await user.click(screen.getByTestId('mail-bulk-archive'))
  expect(await screen.findByText('한 번에 100통까지 옮길 수 있습니다')).toBeInTheDocument()
  // 선택은 그대로, 행도 그대로.
  expect(screen.getByTestId('mail-selection-count')).toHaveTextContent('1개 선택')
  expect(screen.getByTestId('mail-row-3')).toBeInTheDocument()
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
})

test('묶음 읽음 전환도 100통 상한을 푼 개수로 판정한다 — 101통 묶음이면 hover·우클릭 모두 막고 요청하지 않는다', async () => {
  const many = Array.from({ length: 100 }, (_, i) => 1000 + i)
  const { user, reads } = renderConv({ rows: ROWS(rep({ folderMessageIds: [3, ...many] })) })
  await groupRow()
  await user.click(screen.getByTestId('mail-row-toggle-read-3'))
  expect(await screen.findByText('한 번에 100통까지 옮길 수 있습니다')).toBeInTheDocument()
  await user.click(within(await openMenu(3)).getByTestId('mail-row-menu-toggle-read'))
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(reads.calls).toHaveLength(0)
  // 막았으니 안 읽음 표시도 그대로다(낙관 갱신 없음).
  expect(screen.getByTestId('mail-unread-bar-3')).toBeInTheDocument()
})

test('한 통씩이면 우클릭 메뉴 항목이 지금과 같다', async () => {
  renderConv({ listView: 'MESSAGE', rows: ROWS(summary({ id: 3, seen: false, subject: '견적 요청' })) })
  const menu = await openMenu(10)
  expect(itemNames(menu)).toEqual(['답장', '전체답장', '전달', '읽음으로 표시', '보관', '옮기기', '삭제', '링크 복사', '채팅·이슈로 보내기…'])
  expect(within(menu).queryByTestId('mail-row-menu-star')).not.toBeInTheDocument()
})

test('대화로 묶기에서도 보통 행(1통 대화)의 우클릭 메뉴는 지금과 같다', async () => {
  renderConv()
  await groupRow()
  const menu = await openMenu(10)
  expect(itemNames(menu)).toContain('답장')
  expect(itemNames(menu)).toContain('링크 복사')
  expect(within(menu).queryByTestId('mail-row-menu-star')).not.toBeInTheDocument()
})

test('안 읽은 메일만 — 일괄 읽음으로 읽은 묶음 행도 보통 행처럼 재조회 뒤 남고 안 읽음 막대만 사라진다', async () => {
  const { user, reads, queryClient, lists } = renderConv({ path: '/mail/1?unread=true' })
  await groupRow()
  await user.click(screen.getByTestId('mail-row-select-3'))
  await user.click(screen.getByTestId('mail-row-select-10'))
  await user.click(await screen.findByTestId('mail-bulk-read'))
  await waitFor(() => expect(reads.calls).toHaveLength(4))
  // 서버는 이제 읽은 행·읽은 대화를 목록에서 뺀다 — 재조회 뒤에도 고른 두 행이 남아야 한다(보통 행 10 은 이미 그렇다).
  const before = lists.calls.length
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(lists.calls.length).toBeGreaterThan(before))
  expect(await screen.findByTestId('mail-row-10')).toBeInTheDocument()
  expect(screen.getByTestId('mail-conv-count-3')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument()
})

test('일괄 읽음의 100통 상한은 실제로 보낼 id 로 판정한다 — 이미 다 읽은 큰 대화를 같이 골라도 안 읽은 3통은 간다', async () => {
  const many = Array.from({ length: 99 }, (_, i) => 2000 + i)
  const readBig = conversationSummary({
    id: 20,
    subject: '긴 대화',
    seen: true,
    receivedAt: '2026-06-03T02:00:00Z',
    conversation: { messageCount: 99, unread: false, folderMessageIds: [20, ...many.slice(1)] },
  })
  const { user, reads } = renderConv({ rows: [rep(), readBig] })
  await groupRow()
  await user.click(screen.getByTestId('mail-row-select-3'))
  await user.click(screen.getByTestId('mail-row-select-20'))
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('2개 선택')
  await user.click(screen.getByTestId('mail-bulk-read'))
  await waitFor(() => expect(reads.calls).toHaveLength(3))
  expect(new Set(pathIds(reads.calls))).toEqual(new Set([3, 2, 1]))
  expect(screen.queryByText('한 번에 100통까지 옮길 수 있습니다')).not.toBeInTheDocument()
})

test('안 읽은 메일만 — 묶음 읽음 전환이 실패하면 낙관적으로 바꾼 유지 스냅샷을 이전 값(읽음)으로 되돌린다', async () => {
  const { user, reads } = renderConv({ path: '/mail/1?unread=true', failUnread: true })
  await groupRow()
  // 1) 읽음 처리 성공 — 서버는 읽은 대화를 목록에서 빼지만 유지 스냅샷으로 행이 남는다(안 읽음 막대 없음).
  await user.click(screen.getByTestId('mail-row-toggle-read-3'))
  await waitFor(() => expect(reads.calls).toHaveLength(3))
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-conv-count-3')).toBeInTheDocument()
  // 2) 「안 읽음으로 표시」가 서버에서 실패 — 스냅샷이 안 읽음으로 남으면 서버가 안 읽음이 아니라는데도 막대가 남는다.
  await user.click(screen.getByTestId('mail-row-toggle-read-3'))
  expect(await screen.findByText('3통의 읽음 상태를 바꾸지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-conv-count-3')).toBeInTheDocument()
})

test('WP-3560 묶음 행 보관 → 초점은 다음 행', async () => {
  const { user } = renderConv()
  await groupRow()
  const button = screen.getByTestId('mail-row-archive-3')
  act(() => button.focus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByTestId('mail-row-open-11')).toHaveFocus())
})

test('WP-3560 대표가 아닌 펼친 메일을 연 채 묶음 행 보관 → 상세가 닫히고 초점은 다음 행', async () => {
  const thread = [3, 2, 1].map((id) => summary({ id, seen: true, subject: '견적 요청' }))
  const { user, location } = renderConv({ thread })
  await groupRow()
  await user.click(screen.getByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await user.click(await within(children).findByTestId('mail-row-open-2'))
  await screen.findByTestId('mail-detail')
  const button = screen.getByTestId('mail-row-archive-3')
  act(() => button.focus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.queryByTestId('mail-detail')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('mail-row-open-11')).toHaveFocus())
  expect(location()).not.toContain('messageId=')
})
