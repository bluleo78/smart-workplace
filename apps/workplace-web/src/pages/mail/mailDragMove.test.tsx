// 메일 끌어 옮기기(WP-2542) — 목록 행을 끌어 사이드바 메일함에 놓아 옮긴다. 화면 판정은 이 한 파일에 모은다.
// jsdom 에서 dnd-kit 포인터 끌기가 돈다(test/kits/mail/mailDrag.ts). 터치 셸 제약은 mailBulkSelectTouch.test.tsx.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { setAccessToken } from '@/api/client'
import { UNDO_DELETE_DELAY_MS } from '@/lib/deleteWithUndo'
import { MAIL_DROP_EXPAND_DELAY_MS } from '@/lib/mailDnd'
import { resetMailMoveQueueForTest } from '@/lib/mailMoveQueue'
import { MAIL_BULK_LIMIT_MESSAGE } from '@/lib/mailSelection'
import { dropDrag, moveDragBy, moveDragTo, pressRow, startRowDrag, stubDragRects } from '@/test/kits/mail/mailDrag'
import { record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import type { MailMoveRequest, MailMoveResponse, MailServerFolder } from '@/types/mailFolder'
import type { EmailMessageSummary } from '@/types/mailMessage'
import type { MailListView } from '@/types/mailSettings'

import { conversationSummary, detail, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'
import { createMailSettings } from '../../../e2e/factories/mailSettings.factory'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setAccessToken(null)
  // 옮기기 대기열은 모듈 상태라 실패한 테스트의 숨김이 다음 테스트로 번지지 않게 비운다.
  resetMailMoveQueueForTest()
  vi.restoreAllMocks()
})

const LIST = '/api/v1/mail/accounts/1/messages'
const FOLDERS: MailServerFolder[] = [
  mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE', unreadCount: 0 }),
  mailServerFolder({ id: 5, displayName: '프로젝트', unreadCount: 0 }),
  mailServerFolder({ id: 6, displayName: '거래처', unreadCount: 0 }),
  mailServerFolder({ id: 7, displayName: '거래처 A', parentId: 6, unreadCount: 0 }),
  mailServerFolder({ id: 8, displayName: '묶음', selectable: false, unreadCount: 0 }),
  mailServerFolder({ id: 10, displayName: '묶음 하위', parentId: 8, unreadCount: 0 }),
  mailServerFolder({ id: 9, displayName: 'Deleted Items', role: 'TRASH', unreadCount: 0 }),
]
const ctrlClick = (id: number) => fireEvent.click(screen.getByTestId(`mail-row-${id}`), { ctrlKey: true, detail: 1 })

/** 메일 화면 — 10=안읽음, 11·12·13=읽음. 목록은 서버처럼 옮겨진 메일을 뺀다. */
function renderDrag(path = '/mail/1', opts: { rows?: EmailMessageSummary[]; listView?: MailListView } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  const rows =
    opts.rows ??
    [10, 11, 12, 13].map((id) => summary({ id, seen: id !== 10, subject: `제목${id}` }))
  const moved = new Set<number>()
  const moves = record<MailMoveRequest>('post', '/api/v1/mail/accounts/1/messages/move', ({ body }) => {
    body.messageIds.forEach((id) => moved.add(id))
    return HttpResponse.json({ results: body.messageIds.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse)
  })
  const lists = record('get', LIST, () => HttpResponse.json(rows.filter((m) => !moved.has(m.id))))
  const view = renderMail(path, {
    handlers: [
      moves.handler,
      lists.handler,
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: false }))),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json(FOLDERS)),
      // 내 메일함 보기를 열면 앱이 그 메일함 동기화를 요청한다.
      http.post('/api/v1/mail/accounts/1/folders/:id/sync', () => HttpResponse.json({})),
      // WP-2982 「목록 보기」 설정 — 주면 그 값, 안 주면 서버 기본 핸들러(한 통씩).
      ...(opts.listView ? [http.get('/api/v1/mail/settings', () => HttpResponse.json(createMailSettings({ listView: opts.listView })))] : []),
      http.get('/api/v1/mail/messages/10', () => HttpResponse.json({ ...detail({ id: 10 }), seen: true })),
    ],
  })
  return { ...view, moves, lists }
}

test('선택 3통 중 하나를 끌기 시작하면 포인터 옆에 「「제목」 외 2개」 칩이 뜨고 세 행이 흐려진다', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  ctrlClick(11)
  ctrlClick(12)
  await startRowDrag(screen.getByTestId('mail-row-11'))
  const chip = await screen.findByTestId('mail-drag-overlay')
  expect(chip).toHaveTextContent('외 2개')
  // 잡은 행(11)의 실제 제목이 칩에 보인다.
  expect(chip).toHaveTextContent('제목11')
  for (const id of [10, 11, 12]) expect(screen.getByTestId(`mail-row-${id}`).className).toMatch(/opacity-40/)
  expect(screen.getByTestId('mail-row-13').className).not.toMatch(/opacity-40/)
  // 끌기를 끝낸다 — dnd-kit 이 끄는 동안 document 에 건 click 차단이 다음 테스트로 새지 않게.
  await dropDrag()
})

test('기밀 메일을 끌면 칩에 「[기밀]」 머리말 없이 표시 제목이 보인다', async () => {
  renderDrag('/mail/1', { rows: [summary({ id: 10, subject: '[기밀] 단가 협의', confidential: true }), summary({ id: 11, subject: '일반' })] })
  await startRowDrag(await screen.findByTestId('mail-row-10'))
  const chip = await screen.findByTestId('mail-drag-overlay')
  expect(chip).toHaveTextContent('단가 협의')
  expect(chip).not.toHaveTextContent('[기밀]')
  await dropDrag()
})

test('선택하지 않은 행을 끌면 칩은 그 한 통 제목만이고 그 행만 흐려진다', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  await startRowDrag(screen.getByTestId('mail-row-12'))
  const chip = await screen.findByTestId('mail-drag-overlay')
  expect(chip).not.toHaveTextContent('외')
  expect(screen.getByTestId('mail-row-12').className).toMatch(/opacity-40/)
  expect(screen.getByTestId('mail-row-10').className).not.toMatch(/opacity-40/)
  await dropDrag()
})

test('끌지 않은 클릭은 지금처럼 메일을 연다 — 4px 움직이고 놓아도 끌기가 시작되지 않는다', async () => {
  const { location } = renderDrag()
  await screen.findByTestId('mail-row-10')
  await pressRow(screen.getByTestId('mail-row-10'))
  await moveDragBy(3, 0)
  // 놓기 전에 이미 칩이 없어야 한다 — distance 5 가 지켜지는지(놓은 뒤엔 칩이 어차피 사라진다).
  expect(screen.queryByTestId('mail-drag-overlay')).not.toBeInTheDocument()
  await dropDrag()
  fireEvent.click(screen.getByTestId('mail-row-10'), { detail: 1 })
  await waitFor(() => expect(location()).toMatch(/messageId=10/))
})

test('터치로 눌러 움직여도 끌기가 시작되지 않는다 — 목록 스크롤·탭은 그대로', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  await startRowDrag(screen.getByTestId('mail-row-10'), undefined, { pointerType: 'touch' })
  expect(screen.queryByTestId('mail-drag-overlay')).not.toBeInTheDocument()
  await dropDrag()
})

test('펜으로는 끌기가 시작된다', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  await startRowDrag(screen.getByTestId('mail-row-10'), undefined, { pointerType: 'pen' })
  expect(await screen.findByTestId('mail-drag-overlay')).toBeInTheDocument()
  await dropDrag()
})

test('첫 줄의 열기 버튼(보낸 사람·제목) 위에서도 끌기가 시작된다', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  await startRowDrag(await screen.findByTestId('mail-row-open-10'))
  expect(await screen.findByTestId('mail-drag-overlay')).toBeInTheDocument()
  await dropDrag()
})

test.each([
  ['체크박스', 'mail-row-select-10'],
  ['별표 버튼', 'mail-row-star-10'],
])('%s 에서 누르고 10px 움직여도 끌기가 시작되지 않는다(행 본문에서는 시작된다)', async (_name, testId) => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  await startRowDrag(await screen.findByTestId(testId))
  expect(screen.queryByTestId('mail-drag-overlay')).not.toBeInTheDocument()
  await dropDrag()
  // 같은 행의 본문(열기 단추 바깥 영역)을 누르면 끌린다.
  await startRowDrag(screen.getByTestId('mail-row-10'))
  expect(await screen.findByTestId('mail-drag-overlay')).toBeInTheDocument()
  await dropDrag()
})

test('보낸편지함 보기에서는 행을 끌 수 있고 휴지통에만 놓인다(WP-2625)', async () => {
  const { location, moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  fireEvent.click(await screen.findByTestId('mail-folder-sent'))
  await waitFor(() => expect(location()).toMatch(/folder=sent/))
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  // 보관엔 놓아도 옮겨지지 않는다.
  await startRowDrag(screen.getByTestId('mail-row-10'))
  expect(await screen.findByTestId('mail-drag-overlay')).toBeInTheDocument()
  await moveDragTo('mail-folder-archive')
  await dropDrag()
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
  // 휴지통에 놓으면 삭제와 같다.
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-folder-trash')
  await dropDrag()
  expect(await screen.findByText(/삭제했습니다/)).toBeInTheDocument()
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body.target).toEqual({ kind: 'TRASH' })
})

test('별표 보기에서는 행을 끌 수 없다', async () => {
  renderDrag('/mail/1?flagged=true', { rows: [summary({ id: 10, flagged: true, folderName: '받은편지함', folderRole: 'INBOX' })] })
  await startRowDrag(await screen.findByTestId('mail-row-10'))
  expect(screen.queryByTestId('mail-drag-overlay')).not.toBeInTheDocument()
})

// 사이드바 드롭 대상마다 겹치지 않는 사각형을 준다 — 행(300,100 부근)과도 겹치지 않는다.
const SIDEBAR_IDS = ['mail-folder-inbox', 'mail-folder-archive', 'mail-folder-trash', 'mail-box-row-5', 'mail-box-row-6', 'mail-box-row-7', 'mail-box-row-8']
function stubSidebarRects(): void {
  const boxes: Record<string, { top: number; left: number; width: number; height: number }> = {}
  SIDEBAR_IDS.forEach((id, i) => {
    boxes[id] = { top: 400 + i * 40, left: 0, width: 200, height: 30 }
  })
  stubDragRects(boxes)
}
const dropState = (testId: string) => screen.getByTestId(testId).getAttribute('data-drop-state')

test('받은편지함에서 끄는 동안 보관·휴지통·내 메일함은 점선, 지금 메일함(받은편지함)·묶음 메일함·보낸편지함 등은 흐림', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  await screen.findByTestId('mail-box-row-8')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await screen.findByTestId('mail-drag-overlay')
  for (const id of ['mail-folder-archive', 'mail-folder-trash', 'mail-box-row-5', 'mail-box-row-6']) {
    expect(dropState(id)).toBe('allowed')
    expect(screen.getByTestId(id).className).toMatch(/outline-dashed/)
  }
  for (const id of ['mail-folder-inbox', 'mail-box-row-8']) {
    expect(dropState(id)).toBe('blocked')
    expect(screen.getByTestId(id).className).toMatch(/opacity-50/)
  }
  for (const id of ['mail-folder-sent', 'mail-folder-drafts', 'mail-folder-scheduled', 'mail-folder-flagged', 'mail-folder-todos']) {
    expect(screen.getByTestId(id).className).toMatch(/opacity-50/)
  }
  await dropDrag()
})

test('포인터 아래 허용 메일함은 진한 테두리, 막힌 곳 위에서는 흐림 그대로', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  await screen.findByTestId('mail-box-row-6')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-box-row-6')
  await waitFor(() => expect(dropState('mail-box-row-6')).toBe('over'))
  expect(screen.getByTestId('mail-box-row-6').className).toMatch(/outline-2/)
  await moveDragTo('mail-folder-inbox')
  await waitFor(() => expect(dropState('mail-folder-inbox')).toBe('blocked'))
  await dropDrag()
})

test('내 메일함 보기에서 끌면 그 메일함은 막히고 받은편지함은 허용', async () => {
  renderDrag('/mail/1?box=6')
  await screen.findByTestId('mail-row-10')
  await screen.findByTestId('mail-box-row-6')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await screen.findByTestId('mail-drag-overlay')
  expect(dropState('mail-box-row-6')).toBe('blocked')
  expect(dropState('mail-folder-inbox')).toBe('allowed')
  await dropDrag()
})

test('끌기가 끝나면 강조·흐림이 모두 사라진다', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await screen.findByTestId('mail-drag-overlay')
  await dropDrag()
  await waitFor(() => expect(screen.queryByTestId('mail-drag-overlay')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-folder-archive')).not.toHaveAttribute('data-drop-state')
  expect(screen.getByTestId('mail-folder-sent').className).not.toMatch(/opacity-50/)
})

test('접힌 내 메일함 위에 600ms 머물면 펼쳐지고, 그 전에 떠나면 펼치지 않는다', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  fireEvent.click(await screen.findByTestId('mail-box-toggle-6'))
  await waitFor(() => expect(screen.queryByTestId('mail-box-row-7')).not.toBeInTheDocument())
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-box-row-6')
  await act(() => vi.advanceTimersByTimeAsync(MAIL_DROP_EXPAND_DELAY_MS - 100))
  expect(screen.queryByTestId('mail-box-row-7')).not.toBeInTheDocument()
  // 떠났다가 다시 오면 시간을 처음부터 센다.
  await moveDragTo('mail-box-row-5')
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(screen.queryByTestId('mail-box-row-7')).not.toBeInTheDocument()
  await moveDragTo('mail-box-row-6')
  await act(() => vi.advanceTimersByTimeAsync(MAIL_DROP_EXPAND_DELAY_MS))
  expect(await screen.findByTestId('mail-box-row-7')).toBeInTheDocument()
  expect(screen.getByTestId('mail-box-toggle-6')).toHaveAttribute('aria-expanded', 'true')
  await dropDrag()
})

/** 접힌 「거래처」를 클릭으로 접어 저장한 뒤 끌어 올려 hover 펼침까지 진행한다. */
async function hoverExpandFolder6() {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  fireEvent.click(await screen.findByTestId('mail-box-toggle-6'))
  await waitFor(() => expect(screen.queryByTestId('mail-box-row-7')).not.toBeInTheDocument())
  const saved = JSON.stringify(Object.entries(localStorage))
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-box-row-6')
  await act(() => vi.advanceTimersByTimeAsync(MAIL_DROP_EXPAND_DELAY_MS))
  return saved
}

test('hover 로 펼쳐도 접힘 저장값은 그대로다', async () => {
  const saved = await hoverExpandFolder6()
  expect(await screen.findByTestId('mail-box-row-7')).toBeInTheDocument()
  expect(JSON.stringify(Object.entries(localStorage))).toBe(saved)
  await dropDrag()
})

test('놓지 않고 끌기를 끝내면 임시로 펼친 메일함이 다시 접힌다', async () => {
  await hoverExpandFolder6()
  expect(await screen.findByTestId('mail-box-row-7')).toBeInTheDocument()
  await dropDrag()
  await waitFor(() => expect(screen.queryByTestId('mail-box-row-7')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-box-toggle-6')).toHaveAttribute('aria-expanded', 'false')
})

test('hover 로 펼친 부모의 하위 메일함에 놓으면 끌기가 끝난 뒤에도 그 메일함이 사이드바에 남는다', async () => {
  await hoverExpandFolder6()
  await screen.findByTestId('mail-box-row-7')
  await moveDragTo('mail-box-row-7')
  await dropDrag()
  await waitFor(() => expect(screen.queryByTestId('mail-drag-overlay')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-box-row-7')).toBeInTheDocument()
  expect(screen.getByTestId('mail-box-toggle-6')).toHaveAttribute('aria-expanded', 'true')
})

test('하위에 놓아 임시로 펼친 채 남은 부모도 접기 단추로 접힌다(반대로 펼침이 저장되지 않는다)', async () => {
  await hoverExpandFolder6()
  await screen.findByTestId('mail-box-row-7')
  await moveDragTo('mail-box-row-7')
  await dropDrag()
  await waitFor(() => expect(screen.queryByTestId('mail-drag-overlay')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-box-toggle-6')).toHaveAttribute('aria-expanded', 'true')
  const saved = JSON.stringify(Object.entries(localStorage))
  fireEvent.click(screen.getByTestId('mail-box-toggle-6'))
  await waitFor(() => expect(screen.queryByTestId('mail-box-row-7')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-box-toggle-6')).toHaveAttribute('aria-expanded', 'false')
  expect(JSON.stringify(Object.entries(localStorage))).toBe(saved)
})

test('hover 펼침 뒤 새로고침(재마운트)해도 접힌 채다', async () => {
  await hoverExpandFolder6()
  expect(await screen.findByTestId('mail-box-row-7')).toBeInTheDocument()
  await dropDrag()
  cleanup()
  renderDrag()
  await screen.findByTestId('mail-box-row-6')
  expect(screen.queryByTestId('mail-box-row-7')).not.toBeInTheDocument()
})

// ===== 놓기 처리 — 선택 막대 「옮기기」·「삭제」와 같은 결과(startMove 재사용) =====
const passUndoDelay = () => act(() => vi.advanceTimersByTimeAsync(UNDO_DELETE_DELAY_MS))
const DONE_TOAST = /옮겼습니다|삭제했습니다|보관했습니다/

test('선택 3통을 「거래처」에 놓으면 행이 바로 빠지고 실행 취소 토스트, 서버 요청은 토스트가 닫힐 때 한 번', async () => {
  const { moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  ctrlClick(10)
  ctrlClick(11)
  ctrlClick(12)
  await startRowDrag(screen.getByTestId('mail-row-11'))
  await moveDragTo('mail-box-row-6')
  await dropDrag()
  await waitFor(() => {
    for (const id of [10, 11, 12]) expect(screen.queryByTestId(`mail-row-${id}`)).not.toBeInTheDocument()
  })
  expect(screen.getByTestId('mail-row-13')).toBeInTheDocument()
  expect(await screen.findByText("3통을 '거래처' 메일함으로 옮겼습니다")).toBeInTheDocument()
  expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument()
  expect(moves.calls).toHaveLength(0)
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [11, 10, 12], target: { kind: 'FOLDER', folderId: 6 } })
})

test('대화 묶음 행이 낀 선택을 끌어 놓으면 그 대화의 지금 메일함 메일 전부로 풀어 한 번에 옮긴다(보낸편지함 회신 4 는 빠진다)', async () => {
  const group = conversationSummary({
    id: 3,
    subject: '견적 요청',
    seen: true,
    receivedAt: '2026-06-03T03:00:00Z',
    // 대화는 4통이지만 이 메일함(받은편지함) 메일은 3·2·1 — 보낸편지함 회신(4)은 folderMessageIds 에 없다.
    conversation: { messageCount: 4, unread: false, folderMessageIds: [3, 2, 1] },
  })
  const { moves } = renderDrag('/mail/1', { listView: 'CONVERSATION', rows: [summary({ id: 10, seen: false, subject: '제목10', receivedAt: '2026-06-03T05:00:00Z' }), group] })
  await screen.findByTestId('mail-conv-count-3')
  stubSidebarRects()
  // 보통 행 10 과 묶음 행 3 을 함께 선택하고 보통 행(묶음 행은 끌기 대상이 아니다)을 잡아 끈다.
  ctrlClick(10)
  ctrlClick(3)
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-box-row-6')
  await dropDrag()
  await waitFor(() => expect(screen.queryByTestId('mail-row-3')).not.toBeInTheDocument())
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  // 묶음 id(3)가 대화 메일 3·2·1 로 풀려 중복 없이 한 요청에 실린다 — 보낸편지함 메일(4)은 없다.
  expect(moves.last().body.target).toEqual({ kind: 'FOLDER', folderId: 6 })
  expect([...moves.last().body.messageIds].sort((a, b) => a - b)).toEqual([1, 2, 3, 10])
})

test('실행 취소를 누르면 세 통이 돌아오고 서버는 부르지 않는다', async () => {
  const { moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  ctrlClick(10)
  ctrlClick(11)
  ctrlClick(12)
  await startRowDrag(screen.getByTestId('mail-row-11'))
  await moveDragTo('mail-box-row-6')
  await dropDrag()
  await screen.findByText("3통을 '거래처' 메일함으로 옮겼습니다")
  fireEvent.click(await screen.findByText('실행 취소'))
  for (const id of [10, 11, 12]) expect(await screen.findByTestId(`mail-row-${id}`)).toBeInTheDocument()
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
})

test('휴지통에 놓으면 「삭제」와 같다 — TRASH 로 보낸다', async () => {
  const { moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-folder-trash')
  await dropDrag()
  expect(await screen.findByText(/삭제했습니다/)).toBeInTheDocument()
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body.target).toEqual({ kind: 'TRASH' })
})

test('보관에 놓으면 ARCHIVE 로 보낸다', async () => {
  const { moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-folder-archive')
  await dropDrag()
  expect(await screen.findByText(/보관했습니다/)).toBeInTheDocument()
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body.target).toEqual({ kind: 'ARCHIVE' })
})

// 스크린리더 안내(aria-live) — dnd-kit 이 안내를 그리는 role=status 영역의 글자.
const announced = () => [...document.querySelectorAll('[aria-live]')].map((e) => e.textContent).join(' ')

test.each([
  ['지금 메일함(받은편지함)', 'mail-folder-inbox'],
  ['묶음 메일함', 'mail-box-row-8'],
  // 보낸편지함은 드롭 대상이 아니다(사이드바가 흐림만 입히고 useMailDropTarget 을 쓰지 않음) — 위에서 놓아도 over 가 없어 옮기지 않는다.
  ['보낸편지함(드롭 대상이 아님 — 흐림만 표시)', 'mail-folder-sent'],
])('%s 에 놓으면 아무 일도 없다 — 안내도 「옮기지 않았습니다」', async (_name, testId) => {
  const { moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  await screen.findByTestId('mail-box-row-8')
  stubDragRects({
    'mail-folder-inbox': { top: 400 },
    'mail-box-row-8': { top: 440 },
    'mail-folder-sent': { top: 480 },
  })
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo(testId)
  await dropDrag()
  expect(announced()).toContain('옮기지 않았습니다')
  expect(announced()).not.toContain('놓았습니다')
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  expect(screen.queryByText(DONE_TOAST)).not.toBeInTheDocument()
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
})

// 주의: 이 테스트는 handleDragStart 의 초기화(새 묶음으로 덮어쓰기)까지 포함해 지킨다 — 끝·취소에서 비우는 clearBundleAfterAnnounce 만 따로 가려내지는 못한다(끝 정리는 안전망).
test('다음 끌기의 시작 안내는 지난 끌기의 묶음이 아니라 새로 잡은 행 제목을 읽는다', async () => {
  renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await screen.findByTestId('mail-drag-overlay')
  expect(announced()).toContain('제목10')
  await moveDragTo('mail-folder-inbox')
  await dropDrag()
  await waitFor(() => expect(screen.queryByTestId('mail-drag-overlay')).not.toBeInTheDocument())
  await startRowDrag(screen.getByTestId('mail-row-12'))
  await screen.findByTestId('mail-drag-overlay')
  expect(announced()).toContain('제목12')
  expect(announced()).not.toContain('제목10')
  await dropDrag()
})

test('내 메일함 보기에서 그 메일함에 놓아도 아무 일도 없다', async () => {
  const { moves } = renderDrag('/mail/1?box=6')
  await screen.findByTestId('mail-row-10')
  await screen.findByTestId('mail-box-row-6')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-box-row-6')
  await dropDrag()
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  expect(screen.queryByText(DONE_TOAST)).not.toBeInTheDocument()
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
})

test('빈 곳에 놓으면 아무 일도 없다', async () => {
  const { moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragBy(-305, 1900)
  await dropDrag()
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  expect(screen.queryByText(DONE_TOAST)).not.toBeInTheDocument()
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
})

test('선택하지 않은 행을 끌어 놓으면 그 한 통만 옮기고 기존 선택은 그대로', async () => {
  const { moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  ctrlClick(10)
  ctrlClick(11)
  await startRowDrag(screen.getByTestId('mail-row-13'))
  await moveDragTo('mail-box-row-5')
  await dropDrag()
  await waitFor(() => expect(screen.queryByTestId('mail-row-13')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  expect(screen.getByTestId('mail-row-11')).toBeInTheDocument()
  expect(screen.getByTestId('mail-selection-count')).toHaveTextContent('2개 선택')
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [13], target: { kind: 'FOLDER', folderId: 5 } })
})

test('접힌 메일함을 머물러 펼친 뒤 하위 메일함에 놓으면 그 하위로 옮긴다', async () => {
  const { moves } = renderDrag()
  await screen.findByTestId('mail-row-10')
  fireEvent.click(await screen.findByTestId('mail-box-toggle-6'))
  await waitFor(() => expect(screen.queryByTestId('mail-box-row-7')).not.toBeInTheDocument())
  stubSidebarRects()
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-box-row-6')
  await act(() => vi.advanceTimersByTimeAsync(MAIL_DROP_EXPAND_DELAY_MS))
  await screen.findByTestId('mail-box-row-7')
  await moveDragTo('mail-box-row-7')
  await dropDrag()
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body.target).toEqual({ kind: 'FOLDER', folderId: 7 })
})

test('열린 메일을 끌어 옮기면 읽기 창이 닫힌다', async () => {
  const { location } = renderDrag()
  await screen.findByTestId('mail-row-10')
  stubSidebarRects()
  fireEvent.click(screen.getByTestId('mail-row-10'), { detail: 1 })
  await waitFor(() => expect(location()).toMatch(/messageId=10/))
  await startRowDrag(screen.getByTestId('mail-row-10'))
  await moveDragTo('mail-box-row-5')
  await dropDrag()
  await waitFor(() => expect(location()).not.toMatch(/messageId=/))
})

test('101통을 골라 끌어 놓으면 상한 오류 토스트만 뜨고 행·선택은 그대로', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => summary({ id: 100 + i }))
  const { moves } = renderDrag('/mail/1', { rows })
  await screen.findByTestId('mail-row-100')
  stubSidebarRects()
  ctrlClick(100)
  fireEvent.click(await screen.findByTestId('mail-select-all'))
  expect(await screen.findByText('101개 선택')).toBeInTheDocument()
  await startRowDrag(screen.getByTestId('mail-row-100'))
  await moveDragTo('mail-box-row-6')
  await dropDrag()
  expect(await screen.findByText(MAIL_BULK_LIMIT_MESSAGE)).toBeInTheDocument()
  expect(screen.getByTestId('mail-row-100')).toBeInTheDocument()
  expect(screen.getByTestId('mail-selection-count')).toHaveTextContent('101개 선택')
  // 낭독도 실제 결과(아무것도 안 옮김)와 같다 — 「놓았습니다」가 아니다.
  expect(announced()).toContain('옮기지 않았습니다')
  expect(announced()).not.toContain('놓았습니다')
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
})

test('101통을 골라 보관에 놓아도 낭독은 「옮기지 않았습니다」이고 이동 없이 상한 토스트만 뜬다', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => summary({ id: 100 + i }))
  const { moves } = renderDrag('/mail/1', { rows })
  await screen.findByTestId('mail-row-100')
  stubSidebarRects()
  ctrlClick(100)
  fireEvent.click(await screen.findByTestId('mail-select-all'))
  expect(await screen.findByText('101개 선택')).toBeInTheDocument()
  await startRowDrag(screen.getByTestId('mail-row-100'))
  await moveDragTo('mail-folder-archive')
  await dropDrag()
  expect(await screen.findByText(MAIL_BULK_LIMIT_MESSAGE)).toBeInTheDocument()
  expect(announced()).toContain('옮기지 않았습니다')
  expect(announced()).not.toContain('놓았습니다')
  await passUndoDelay()
  expect(moves.calls).toHaveLength(0)
})
