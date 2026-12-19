// 메일 목록 다중 선택·일괄 작업(WP-2541) — 화면 테스트. Ctrl/Cmd·Shift 클릭, 행 체크박스, 선택 막대(옮기기·보관·삭제·읽음),
// 100통 상한, Esc·× 해제, 메일함 이동 시 해제, 보낸편지함·별표 보기의 제약을 본다. 터치 셸은 mailBulkSelectTouch.test.tsx.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { setAccessToken } from '@/api/client'
import { UNDO_DELETE_DELAY_MS } from '@/lib/deleteWithUndo'
import { resetMailMoveQueueForTest } from '@/lib/mailMoveQueue'
import { record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import type { MailMoveRequest, MailMoveResponse, MailServerFolder } from '@/types/mailFolder'
import type { EmailMessageSummary } from '@/types/mailMessage'

import { detail, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setAccessToken(null)
  // 옮기기 대기열은 모듈 상태라 실패한 테스트의 숨김이 다음 테스트로 번지지 않게 비운다.
  resetMailMoveQueueForTest()
})

const LIST = '/api/v1/mail/accounts/1/messages'
const FOLDERS: MailServerFolder[] = [
  mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE', unreadCount: 0 }),
  mailServerFolder({ id: 5, displayName: '프로젝트', unreadCount: 0 }),
  mailServerFolder({ id: 9, displayName: 'Deleted Items', role: 'TRASH', unreadCount: 0 }),
]
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)))
const passUndoDelay = () => act(() => vi.advanceTimersByTimeAsync(UNDO_DELETE_DELAY_MS))
// 실제 포인터 클릭은 detail >= 1 이다(키보드 Enter 의 click 은 0) — 수정 키 클릭만 선택으로 본다(WP-2541 후속).
const ctrlClick = (id: number) => fireEvent.click(screen.getByTestId(`mail-row-${id}`), { ctrlKey: true, detail: 1 })
const shiftClick = (id: number) => fireEvent.click(screen.getByTestId(`mail-row-${id}`), { shiftKey: true, detail: 1 })

/** 옮기기 대기(5초)를 가상 시계로 넘기는 화면 — 목록은 서버처럼 옮겨진 메일을 뺀다. 10=안읽음, 11·12·13=읽음. */
function renderBulk(path = '/mail/1', opts: { rows?: EmailMessageSummary[]; extra?: Parameters<typeof renderMail>[1] } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  const rows = opts.rows ?? [summary({ id: 10, seen: false }), summary({ id: 11, seen: true }), summary({ id: 12, seen: true }), summary({ id: 13, seen: true })]
  const moved = new Set<number>()
  const moves = record<MailMoveRequest>('post', '/api/v1/mail/accounts/1/messages/move', ({ body }) => {
    body.messageIds.forEach((id) => moved.add(id))
    return HttpResponse.json({ results: body.messageIds.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse)
  })
  const lists = record('get', LIST, () => HttpResponse.json(rows.filter((m) => !moved.has(m.id))))
  const view = renderMail(path, {
    ...opts.extra,
    handlers: [
      moves.handler,
      lists.handler,
      ...(opts.extra?.handlers ?? []),
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: false }))),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json(FOLDERS)),
    ],
  })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  return { ...view, user, moves, lists }
}

test('Ctrl 클릭으로 고르고 다시 Ctrl 클릭하면 해제된다 — 메일은 열리지 않는다', async () => {
  const { location } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('1개 선택')
  expect(screen.getByTestId('mail-row-10').className).toMatch(/bg-selected/)
  expect(location()).not.toMatch(/messageId=/)
  ctrlClick(10)
  await waitFor(() => expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument())
})

test('열린 메일이 있을 때 다른 행을 Ctrl 클릭하면 열린 메일까지 「2개 선택」', async () => {
  const { user } = renderBulk('/mail/1', {
    extra: { handlers: [http.get('/api/v1/mail/messages/11', () => HttpResponse.json({ ...detail({ id: 11 }), seen: true }))] },
  })
  await user.click(await screen.findByTestId('mail-row-11'))
  await screen.findByTestId('mail-detail')
  ctrlClick(12)
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('2개 선택')
  expect(screen.getByTestId('mail-row-11').className).toMatch(/bg-selected/)
  expect(screen.getByTestId('mail-row-12').className).toMatch(/bg-selected/)
})

test('Shift 클릭은 기준 행부터 범위를 더한다', async () => {
  renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  shiftClick(12)
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('3개 선택')
  expect(screen.getByTestId('mail-row-13').className).not.toMatch(/bg-selected/)
})

test('행 체크박스 클릭은 메일을 열지 않고 선택하며, 키보드 Space 로도 된다 — 막대는 「n개 선택」을 낭독한다', async () => {
  const { user, location } = renderBulk()
  await user.click(await screen.findByTestId('mail-row-select-10'))
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('1개 선택')
  expect(location()).not.toMatch(/messageId=/)
  await waitFor(() => expect(screen.getByTestId('mail-bulk-status')).toHaveTextContent('선택 1개, 일괄 작업 사용 가능'))
  screen.getByTestId('mail-row-select-11').focus()
  await user.keyboard(' ')
  expect(await screen.findByText('2개 선택')).toBeInTheDocument()
  expect(screen.getByTestId('mail-row-select-11')).toBeChecked()
  expect(screen.getByTestId('mail-row-select-10')).toHaveAccessibleName(/ .+ 메일 선택$/)
})

test('막대 옮기기 → 대상 선택 → 행이 바로 빠지고 토스트, 서버 요청은 토스트가 닫힐 때 한 번만 나간다', async () => {
  const { user, moves } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  ctrlClick(11)
  await user.click(await screen.findByTestId('mail-bulk-move'))
  await user.click(await screen.findByTestId('mail-bulk-move-target-folder-5'))
  await waitFor(() => expect(screen.queryByTestId('mail-row-10')).not.toBeInTheDocument())
  expect(screen.queryByTestId('mail-row-11')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-row-12')).toBeInTheDocument()
  expect(await screen.findByText("2통을 '프로젝트' 메일함으로 옮겼습니다")).toBeInTheDocument()
  expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument()
  expect(moves.calls).toHaveLength(0)
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [10, 11], target: { kind: 'FOLDER', folderId: 5 } })
})

test('실행 취소하면 행이 돌아오고 서버는 부르지 않는다', async () => {
  const { user, moves } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  ctrlClick(11)
  await user.click(await screen.findByTestId('mail-bulk-archive'))
  expect(await screen.findByText('2통을 보관했습니다')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '실행 취소' }))
  expect(await screen.findByTestId('mail-row-10')).toBeInTheDocument()
  await passUndoDelay()
  await wait(50)
  expect(moves.calls).toHaveLength(0)
})

test('일괄 보관은 ARCHIVE 로 보내고, 키보드로 눌러도 초점이 목록 영역으로 간다', async () => {
  const { user, moves } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  ctrlClick(11)
  screen.getByTestId('mail-bulk-archive').focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('mail-list-scroll')))
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [10, 11], target: { kind: 'ARCHIVE' } })
})

test('휴지통 보기 막대에는 되살리기만 있고 보관·삭제·옮기기는 없다', async () => {
  const { user, moves } = renderBulk('/mail/1?box=9', {
    extra: { handlers: [http.post('/api/v1/mail/accounts/1/folders/9/sync', () => new HttpResponse(null, { status: 200 }))] },
  })
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  await screen.findByTestId('mail-selection-count')
  expect(screen.queryByTestId('mail-bulk-archive')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-bulk-trash')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-bulk-move')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('mail-bulk-restore'))
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [10], target: { kind: 'RESTORE' } })
})

test('일괄 삭제는 TRASH 로 보낸다', async () => {
  const { user, moves } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(12)
  ctrlClick(13)
  await user.click(await screen.findByTestId('mail-bulk-trash'))
  await passUndoDelay()
  await waitFor(() => expect(moves.calls).toHaveLength(1))
  expect(moves.last().body).toEqual({ messageIds: [12, 13], target: { kind: 'TRASH' } })
})

test('일괄 읽음 — 안 읽은 행만 읽음 요청을 보내고 선택은 풀린다', async () => {
  const r10 = record('post', '/api/v1/mail/messages/10/read')
  const r11 = record('post', '/api/v1/mail/messages/11/read')
  const { user } = renderBulk('/mail/1', { extra: { handlers: [r10.handler, r11.handler] } })
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  ctrlClick(11)
  await user.click(await screen.findByTestId('mail-bulk-read'))
  await waitFor(() => expect(r10.calls).toHaveLength(1))
  expect(r11.calls).toHaveLength(0)
  await waitFor(() => expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument())
})

test('모두 선택은 보이는 행 전부를 고르고, 다시 누르면 해제된다 — 일부 선택일 땐 indeterminate', async () => {
  const { user } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  const all = (await screen.findByTestId('mail-select-all')) as HTMLInputElement
  expect(all.indeterminate).toBe(true)
  await user.click(all)
  expect(await screen.findByText('4개 선택')).toBeInTheDocument()
  expect((screen.getByTestId('mail-select-all') as HTMLInputElement).indeterminate).toBe(false)
  expect(screen.getByTestId('mail-select-all')).toBeChecked()
  await user.click(screen.getByTestId('mail-select-all'))
  await waitFor(() => expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument())
})

test('101통을 골라 일괄 작업하면 상한 오류 토스트가 뜨고 서버는 부르지 않으며 선택은 그대로다', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => summary({ id: 100 + i }))
  const { user, moves } = renderBulk('/mail/1', { rows })
  await screen.findByTestId('mail-row-100')
  ctrlClick(100)
  await user.click(await screen.findByTestId('mail-select-all'))
  expect(await screen.findByText('101개 선택')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-bulk-archive'))
  expect(await screen.findByText('한 번에 100통까지 옮길 수 있습니다')).toBeInTheDocument()
  await passUndoDelay()
  await wait(50)
  expect(moves.calls).toHaveLength(0)
  expect(screen.getByTestId('mail-selection-count')).toHaveTextContent('101개 선택')
})

test('Esc 와 × 단추가 선택을 해제한다 — 입력란에서 누른 Esc 는 무시한다', async () => {
  const { user } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  await screen.findByTestId('mail-selection-count')
  const input = document.createElement('input')
  document.body.appendChild(input)
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.getByTestId('mail-selection-count')).toBeInTheDocument()
  input.remove()
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument())
  ctrlClick(11)
  await user.click(await screen.findByTestId('mail-bulk-clear'))
  await waitFor(() => expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument())
})

test('다른 메일함으로 옮겨 가면 선택이 풀리고, 보낸편지함 막대에는 삭제만 있고 옮기기·보관이 없다(WP-2625)', async () => {
  const { user } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  expect(await screen.findByTestId('mail-bulk-archive')).toBeInTheDocument()
  expect(screen.getByTestId('mail-bulk-move')).toBeInTheDocument()
  await user.click(await screen.findByTestId('mail-folder-sent'))
  await waitFor(() => expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument())
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  await screen.findByTestId('mail-selection-count')
  expect(screen.queryByTestId('mail-bulk-archive')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-bulk-move')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-bulk-trash')).toBeInTheDocument()
  expect(screen.getByTestId('mail-bulk-read')).toBeInTheDocument()
})

test('별표 보기에는 체크박스가 없고 Ctrl 클릭도 선택하지 않는다', async () => {
  renderBulk('/mail/1?flagged=true', {
    rows: [summary({ id: 10, flagged: true, folderName: '받은편지함', folderRole: 'INBOX' })],
    extra: { handlers: [http.get('/api/v1/mail/messages/10', () => HttpResponse.json({ ...detail({ id: 10 }), seen: true }))] },
  })
  await screen.findByTestId('mail-row-10')
  expect(screen.queryByTestId('mail-row-select-10')).not.toBeInTheDocument()
  ctrlClick(10)
  await wait(50)
  expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument()
})

// ===== 리뷰 후속(WP-2541 #2399) =====

test('확인 창·목록 상자가 열려 있거나 한글 조합 중이거나 select 에서 누른 Esc 는 선택을 풀지 않는다', async () => {
  renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  await screen.findByTestId('mail-selection-count')
  // 확인 창(alertdialog) 안의 Esc — 창을 닫는 데 쓰인다.
  const alert = document.createElement('div')
  alert.setAttribute('role', 'alertdialog')
  document.body.appendChild(alert)
  fireEvent.keyDown(alert, { key: 'Escape' })
  expect(screen.getByTestId('mail-selection-count')).toBeInTheDocument()
  alert.remove()
  // 드롭다운(listbox)이 열린 채 포커스가 바깥에 남은 Esc.
  const box = document.createElement('div')
  box.setAttribute('role', 'listbox')
  document.body.appendChild(box)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.getByTestId('mail-selection-count')).toBeInTheDocument()
  box.remove()
  // 한글 조합 중 Esc.
  fireEvent.keyDown(window, { key: 'Escape', isComposing: true })
  expect(screen.getByTestId('mail-selection-count')).toBeInTheDocument()
  // 네이티브 select.
  const select = document.createElement('select')
  document.body.appendChild(select)
  fireEvent.keyDown(select, { key: 'Escape' })
  expect(screen.getByTestId('mail-selection-count')).toBeInTheDocument()
  select.remove()
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument())
})

test('일괄 읽음 — 하나가 실패해도 성공한 메일은 읽음으로 남고 실패 토스트는 한 번만 뜬다', async () => {
  const rows = [summary({ id: 20, seen: false }), summary({ id: 21, seen: false }), summary({ id: 22, seen: false })]
  const { user } = renderBulk('/mail/1', {
    rows,
    extra: {
      handlers: [
        http.post('/api/v1/mail/messages/20/read', () => new HttpResponse(null, { status: 204 })),
        http.post('/api/v1/mail/messages/21/read', () => HttpResponse.json({ message: 'fail' }, { status: 500 })),
        http.post('/api/v1/mail/messages/22/read', () => new HttpResponse(null, { status: 204 })),
      ],
    },
  })
  await screen.findByTestId('mail-row-20')
  ctrlClick(20)
  await user.click(await screen.findByTestId('mail-select-all'))
  await user.click(await screen.findByTestId('mail-bulk-read'))
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-20')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('mail-unread-bar-21')).toBeInTheDocument())
  expect(screen.queryByTestId('mail-unread-bar-22')).not.toBeInTheDocument()
  expect(await screen.findAllByText('1통의 읽음 상태를 바꾸지 못했습니다')).toHaveLength(1)
})

test('「열기」 단추에서 Ctrl·Shift 를 누른 채 Enter(키보드 click, detail 0)는 선택이 아니라 열기다', async () => {
  const { location } = renderBulk('/mail/1', {
    extra: { handlers: [http.get('/api/v1/mail/messages/11', () => HttpResponse.json({ ...detail({ id: 11 }), seen: true }))] },
  })
  const open = (await screen.findByTestId('mail-row-11')).querySelector('[data-row-open]') as HTMLElement
  fireEvent.click(open, { ctrlKey: true, detail: 0 })
  fireEvent.click(open, { shiftKey: true, detail: 0 })
  expect(screen.queryByTestId('mail-selection-count')).not.toBeInTheDocument()
  await waitFor(() => expect(location()).toMatch(/messageId=11/))
})

test('보이는 메일을 모두 옮겨 빈 상태가 되어도 초점이 body 로 떨어지지 않는다', async () => {
  const { user } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  await user.click(await screen.findByTestId('mail-select-all'))
  const archive = await screen.findByTestId('mail-bulk-archive')
  archive.focus()
  fireEvent.click(archive)
  await screen.findByTestId('mail-list-empty')
  await waitFor(() => expect(document.activeElement).not.toBe(document.body))
  expect(screen.getByTestId('mail-list-empty').contains(document.activeElement) || document.activeElement === screen.getByTestId('mail-list-empty')).toBe(true)
})

test('한 통 옮기기로 숨은 메일은 선택에서 빠져, 실행 취소로 돌아와도 체크되어 있지 않다', async () => {
  const { user } = renderBulk()
  await screen.findByTestId('mail-row-10')
  ctrlClick(10)
  ctrlClick(11)
  expect(await screen.findByText('2개 선택')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-row-archive-10'))
  await waitFor(() => expect(screen.queryByTestId('mail-row-10')).not.toBeInTheDocument())
  expect(await screen.findByText('1개 선택')).toBeInTheDocument()
  await user.click(await screen.findByRole('button', { name: '실행 취소' }))
  await screen.findByTestId('mail-row-10')
  expect(screen.getByTestId('mail-row-select-10')).not.toBeChecked()
  expect(screen.getByTestId('mail-row-select-11')).toBeChecked()
})

test('열린 상세가 있고 선택이 걸린 상태에서 Esc 는 상세만 닫는다', async () => {
  const { user } = renderBulk('/mail/1', { extra: { handlers: [http.get('/api/v1/mail/messages/11', () => HttpResponse.json({ ...detail({ id: 11 }), seen: true }))] } })
  await user.click(await screen.findByTestId('mail-row-11'))
  await screen.findByTestId('mail-detail')
  ctrlClick(12)
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('2개 선택')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('mail-detail')).not.toBeInTheDocument())
  expect(await screen.findByTestId('mail-selection-count')).toHaveTextContent('2개 선택')
})
