// 메일 목록 대화 묶음(WP-2982) — 화면 테스트.
// 「목록 보기」 설정이 「대화로 묶기」면 목록을 view=conversation 으로 받아 대화 한 줄(참여자·통 수)로 보이고, 화살표·행 클릭으로 펼쳐
// 그 대화의 모든 메일(다른 메일함 메일은 메일함 꼬리표)을 들여 써 보인다. 「한 통씩」·별표 모아 보기·휴지통·검색은 지금처럼 view 없이 받는다.
// 요청 파라미터·행 표시·펼침 상태는 브라우저 없이 판정되므로 vitest 로 둔다(apps/workplace-web/CLAUDE.md 「테스트 종류 판정」).
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test, vi } from 'vitest'

import { resetMailMoveQueueForTest } from '@/lib/mailMoveQueue'
import { record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import type { EmailMessageSummary } from '@/types/mailMessage'
import type { MailListView } from '@/types/mailSettings'

import { conversationSummary, detail, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'
import { createMailSettings } from '../../../e2e/factories/mailSettings.factory'

// 페이지가 AI 화면 컨텍스트에 싣는 열린 메일 행(selectedSummary)을 엿본다 — 원래 훅은 그대로 부르고 마지막 selected 만 기록한다.
const screenCtx = vi.hoisted(() => ({ selected: undefined as unknown }))
vi.mock('@/pages/mail/useMailScreenContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/pages/mail/useMailScreenContext')>()
  return {
    ...actual,
    useMailScreenContext: (args: Parameters<typeof actual.useMailScreenContext>[0]) => {
      screenCtx.selected = args.selected
      return actual.useMailScreenContext(args)
    },
  }
})

const LIST = '/api/v1/mail/accounts/1/messages'
const INBOX_FOLDER = 100
const SENT_FOLDER = 200

/** 「목록 보기」 설정 응답 — 부른 횟수를 세어 설정을 받은 뒤에 요청을 본다. */
const settings = (listView: MailListView) => record('get', '/api/v1/mail/settings', () => HttpResponse.json(createMailSettings({ listView })))
/** 메일 상세 — 어느 id 든 그 id 의 본문을 준다(행을 눌러 여는 것만 본다). */
const anyDetail = http.get('/api/v1/mail/messages/:id', ({ params }) => HttpResponse.json(detail({ id: Number(params.id) })))
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)))

/** 받은편지함 대표(3) — 4통 대화(김철수·이영희·나), 이 메일함 안 메일은 3·2·1. */
const rep = (over: Partial<EmailMessageSummary> = {}, unread = true) =>
  conversationSummary({
    id: 3,
    subject: '견적 요청',
    fromName: '김철수',
    seen: false,
    // 서버의 대화 묶음 목록 행은 메일함 값(folderId 등)을 채우지 않는다 — 꼬리표 판정은 펼침 결과 속 대표 메일의 메일함으로 한다.
    receivedAt: '2026-06-03T03:00:00Z',
    ...over,
    conversation: {
      messageCount: 4,
      participants: [
        { address: 'kim@example.com', name: '김철수', me: false },
        { address: 'lee@example.com', name: '이영희', me: false },
        { address: 'me@example.com', name: '내 계정', me: true },
      ],
      unread,
      folderMessageIds: [3, 2, 1],
    },
  })

/** 펼침 응답 — 최신순 4통. 4 는 보낸편지함의 내 회신(대표보다 최신). */
const thread = (): EmailMessageSummary[] => [
  summary({ id: 4, fromName: '내 계정', subject: 'RE: 견적 요청', seen: true, receivedAt: '2026-06-03T04:00:00Z', folderId: SENT_FOLDER, folderName: '보낸편지함', folderRole: 'SENT' }),
  summary({ id: 3, fromName: '김철수', subject: '견적 요청', seen: false, receivedAt: '2026-06-03T03:00:00Z', folderId: INBOX_FOLDER, folderName: '받은편지함', folderRole: 'INBOX' }),
  summary({ id: 2, fromName: '이영희', subject: 'RE: 견적 요청', seen: true, receivedAt: '2026-06-03T02:00:00Z', folderId: INBOX_FOLDER, folderName: '받은편지함', folderRole: 'INBOX' }),
  summary({ id: 1, fromName: '김철수', subject: '견적 요청', seen: true, receivedAt: '2026-06-03T01:00:00Z', folderId: INBOX_FOLDER, folderName: '받은편지함', folderRole: 'INBOX' }),
]
const conversationApi = () => record('get', '/api/v1/mail/messages/:id/conversation', () => HttpResponse.json(thread()))

/** 대화로 묶기 화면 — 목록은 view=conversation 이면 대표 행, 아니면 한 통씩 행을 준다. */
function renderGrouped(path = '/mail/1', rows: EmailMessageSummary[] = [rep()]) {
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? rows : thread().filter((m) => m.folderId === INBOX_FOLDER)))
  const conv = conversationApi()
  const set = settings('CONVERSATION')
  const r = renderMail(path, { handlers: [list.handler, conv.handler, set.handler, anyDetail] })
  return { ...r, list, conv, set }
}

test('한 통씩이면 view 없이 요청하고 화살표가 없다', async () => {
  const list = record('get', LIST, () => HttpResponse.json(thread().filter((m) => m.folderId === INBOX_FOLDER)))
  const set = settings('MESSAGE')
  renderMail('/mail/1', { handlers: [list.handler, set.handler] })
  expect(await screen.findByTestId('mail-row-3')).toBeInTheDocument()
  await waitFor(() => expect(set.calls.length).toBeGreaterThan(0))
  await wait(50)
  expect(list.calls.length).toBeGreaterThan(0)
  for (const c of list.calls) expect(c.url.searchParams.has('view')).toBe(false)
  expect(screen.queryByTestId(/^mail-conv-toggle-/)).not.toBeInTheDocument()
  expect(screen.queryByTestId(/^mail-conv-count-/)).not.toBeInTheDocument()
})

test('대화로 묶기면 view=conversation 으로 요청하고 한 줄에 참여자·수 4 가 보인다', async () => {
  const { list } = renderGrouped()
  expect(await screen.findByTestId('mail-conv-count-3')).toHaveTextContent('4')
  expect(list.last().url.searchParams.get('view')).toBe('conversation')
  const open = screen.getByTestId('mail-row-open-3')
  expect(open).toHaveTextContent('김철수, 이영희, 나')
  // 묶음 행 하나만 — 같은 대화의 나머지 메일은 접힌 동안 보이지 않는다.
  expect(screen.queryByTestId('mail-row-2')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-conv-toggle-3')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByTestId('mail-conv-toggle-3')).toHaveAccessibleName('대화 펼치기')
})

test('화살표를 누르면 4통이 최신 위로 펼쳐지고 보낸편지함 메일에 꼬리표가 보인다; 다시 누르면 접힌다', async () => {
  const { user, conv, location } = renderGrouped()
  const toggle = await screen.findByTestId('mail-conv-toggle-3')
  await user.click(toggle)
  const children = await screen.findByTestId('mail-conv-children-3')
  await waitFor(() => expect(within(children).getAllByTestId(/^mail-row-\d+$/)).toHaveLength(4))
  expect(within(children).getAllByTestId(/^mail-row-\d+$/).map((el) => el.dataset.testid)).toEqual(['mail-row-4', 'mail-row-3', 'mail-row-2', 'mail-row-1'])
  expect(conv.last().url.pathname).toBe('/api/v1/mail/messages/3/conversation')
  // 이 메일함(받은편지함) 밖 메일만 메일함 꼬리표.
  expect(within(children).getByTestId('mail-row-folder-4')).toHaveTextContent('보낸편지함')
  expect(within(children).queryByTestId('mail-row-folder-2')).not.toBeInTheDocument()
  // 펼친 메일은 선택·우클릭 대상이 아니다(체크박스 없음).
  expect(within(children).queryByTestId(/^mail-row-select-/)).not.toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(toggle).toHaveAccessibleName('대화 접기')
  // 화살표는 펼침만 — 메일을 열지 않는다.
  expect(location()).not.toMatch(/messageId=/)

  await user.click(toggle)
  expect(screen.queryByTestId('mail-conv-children-3')).not.toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
})

test('묶음 행을 누르면 펼쳐지고 대표 메일(받은편지함 최신)이 열린다 — 보낸편지함 회신이 더 최신이어도', async () => {
  const { user, location } = renderGrouped()
  await user.click(await screen.findByTestId('mail-row-open-3'))
  await waitFor(() => expect(location()).toMatch(/messageId=3(&|$)/))
  expect(await screen.findByTestId('mail-conv-children-3')).toBeInTheDocument()
  expect(screen.getByTestId('mail-conv-toggle-3')).toHaveAttribute('aria-expanded', 'true')
})

test('펼친 메일을 누르면 그 메일이 열린다', async () => {
  const { user, location } = renderGrouped()
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await user.click(await within(children).findByTestId('mail-row-open-2'))
  await waitFor(() => expect(location()).toMatch(/messageId=2(&|$)/))
  // 펼침은 그대로 남는다.
  expect(screen.getByTestId('mail-conv-children-3')).toBeInTheDocument()
})

test('목록에 없는 펼친 메일(보낸편지함 회신)을 열어도 열린 메일 행 정보가 채워진다', async () => {
  const { user, location } = renderGrouped()
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  // 4 는 목록(받은편지함 대표 3 하나) 밖 메일이다.
  expect(screen.getAllByTestId('mail-row-4')).toHaveLength(1)
  await user.click(await within(children).findByTestId('mail-row-open-4'))
  await waitFor(() => expect(location()).toMatch(/messageId=4(&|$)/))
  // AI 화면 컨텍스트에 실리는 열린 메일 행 — 목록 행을 열 때처럼 그 메일의 요약이다.
  await waitFor(() => expect(screenCtx.selected).toMatchObject({ id: 4, subject: 'RE: 견적 요청', folderRole: 'SENT' }))
  // 펼친 목록에서 열린 메일로 표시된다.
  expect(within(children).getByTestId('mail-row-open-4')).toHaveAttribute('aria-current', 'true')
})

test('펼침을 불러오지 못하면 안내 문구가 보인다', async () => {
  const fail = http.get('/api/v1/mail/messages/:id/conversation', () => HttpResponse.json({ message: 'x' }, { status: 500 }))
  const list = record('get', LIST, () => HttpResponse.json([rep()]))
  const { user } = renderMail('/mail/1', { handlers: [fail, list.handler, settings('CONVERSATION').handler] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  expect(await within(children).findByText('대화를 불러오지 못했어요', undefined, { timeout: 10_000 })).toBeInTheDocument()
})

test('안 읽은 메일이 있으면 굵게·막대, 모두 읽으면 없다', async () => {
  // 대표 메일 자체는 읽었어도 대화에 안 읽은 메일이 있으면 안 읽음으로 보인다.
  const first = renderGrouped('/mail/1', [rep({ seen: true }, true)])
  expect(await screen.findByTestId('mail-unread-bar-3')).toBeInTheDocument()
  expect(within(screen.getByTestId('mail-row-open-3')).getByText('김철수, 이영희, 나')).toHaveClass('font-semibold')
  first.unmount()

  // 대표 메일이 안 읽음으로 와도 대화 전체가 읽힘이면 표시하지 않는다.
  renderGrouped('/mail/1', [rep({ seen: false }, false)])
  expect(await screen.findByTestId('mail-conv-count-3')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument())
  // 같은 id 가 묶음 행과 펼친 목록에 두 번 있다 — 묶음 행이 먼저다.
  expect(within(screen.getAllByTestId('mail-row-open-3')[0]).getByText('김철수, 이영희, 나')).not.toHaveClass('font-semibold')
})

test('별표 모아 보기·휴지통·검색에서는 대화로 묶기여도 view 를 보내지 않는다', async () => {
  const folders = http.get('/api/v1/mail/accounts/1/folders', () =>
    HttpResponse.json([mailServerFolder({ id: 9, displayName: 'Trash', role: 'TRASH' })]),
  )
  for (const path of ['/mail/1?flagged=true', '/mail/1?box=9', '/mail/1?q=견적']) {
    const list = record('get', LIST, () => HttpResponse.json([]))
    const set = settings('CONVERSATION')
    // 휴지통 보기는 열 때 그 메일함을 동기화한다 — 바로 끝난 것으로 답한다.
    const sync = http.post('/api/v1/mail/accounts/1/folders/9/sync', () =>
      HttpResponse.json({ running: false, fetched: 0, saved: 0, seenChanged: 0, removed: 0, syncedSince: null, folderSyncedAt: null }),
    )
    const r = renderMail(path, { handlers: [list.handler, set.handler, folders, sync] })
    await waitFor(() => expect(set.calls.length).toBeGreaterThan(0))
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(0))
    await wait(100)
    for (const c of list.calls) expect({ path, view: c.url.searchParams.get('view') }).toEqual({ path, view: null })
    r.unmount()
  }
})

test('목록이 새로 고쳐져 대표 id 가 사라지면 펼침 상태도 정리된다', async () => {
  // 1차: 대표 3 · 2차: 새 메일로 대표가 8 로 바뀜 · 3차: 다시 3(예: 8 을 옮김) — 3 은 접힌 채로 돌아와야 한다.
  const other = rep({ id: 8, subject: '다른 대화' })
  const replies = [[rep()], [other], [rep()]]
  // 설정을 받기 전 첫 요청(한 통씩)이 차례를 쓰지 않게 view 있는 요청만 센다.
  let n = 0
  const list = record('get', LIST, ({ url }) =>
    url.searchParams.get('view') === 'conversation' ? HttpResponse.json(replies[Math.min(++n, replies.length) - 1]) : HttpResponse.json([]),
  )
  const { user, queryClient } = renderMail('/mail/1', { handlers: [list.handler, conversationApi().handler, settings('CONVERSATION').handler] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  expect(await screen.findByTestId('mail-conv-children-3')).toBeInTheDocument()

  await act(() => queryClient.invalidateQueries({ queryKey: ['mail-messages'] }))
  expect(await screen.findByTestId('mail-conv-toggle-8')).toHaveAttribute('aria-expanded', 'false')
  await waitFor(() => expect(screen.queryByTestId('mail-row-3')).not.toBeInTheDocument())

  await act(() => queryClient.invalidateQueries({ queryKey: ['mail-messages'] }))
  expect(await screen.findByTestId('mail-conv-toggle-3')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('mail-conv-children-3')).not.toBeInTheDocument()
})

// ===== 최종 검토 반영(WP-2982) — 펼친 메일의 읽음 갱신·펼침 영역 이름·안 읽은 메일만 보기 =====

/** 읽음·안 읽음 요청을 메일별로 기억하는 펼침 응답 — 바뀐 메일은 다음 조회부터 그 값으로 온다. */
function seenAwareConversation() {
  const seen = new Map<number, boolean>()
  const reads = record('post', '/api/v1/mail/messages/:id/read', ({ url }) => {
    seen.set(Number(url.pathname.split('/').at(-2)), true)
    return new HttpResponse(null, { status: 204 })
  })
  const unreads = record('post', '/api/v1/mail/messages/:id/unread', ({ url }) => {
    seen.set(Number(url.pathname.split('/').at(-2)), false)
    return new HttpResponse(null, { status: 204 })
  })
  const conv = record('get', '/api/v1/mail/messages/:id/conversation', () =>
    HttpResponse.json(thread().map((m) => ({ ...m, seen: seen.get(m.id) ?? m.seen }))),
  )
  return { reads, unreads, conv }
}
const boldSender = (children: HTMLElement, id: number, name: string) =>
  within(within(children).getByTestId(`mail-row-open-${id}`)).getByText(name)

test('펼친 목록의 안 읽은 메일을 열어 읽음이 되면 펼침 목록을 다시 받아 굵게가 풀린다', async () => {
  const { reads, conv, unreads } = seenAwareConversation()
  const list = record('get', LIST, () => HttpResponse.json([rep()]))
  const { user } = renderMail('/mail/1', { handlers: [list.handler, conv.handler, reads.handler, unreads.handler, settings('CONVERSATION').handler, anyDetail] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await waitFor(() => expect(within(children).getAllByTestId(/^mail-row-\d+$/)).toHaveLength(4))
  // 열기 전: 안 읽은 3 은 굵게.
  expect(boldSender(children, 3, '김철수')).toHaveClass('font-semibold')
  const before = conv.calls.length
  await user.click(within(children).getByTestId('mail-row-open-3'))
  // 열면 읽음 요청이 가고, 펼침 목록을 다시 받아(두 번째 GET) 3 의 굵게가 풀린다.
  await waitFor(() => expect(reads.calls.length).toBeGreaterThan(0))
  await waitFor(() => expect(conv.calls.length).toBeGreaterThan(before))
  await waitFor(() => expect(boldSender(screen.getByTestId('mail-conv-children-3'), 3, '김철수')).not.toHaveClass('font-semibold'))
})

test('펼친 메일의 읽음 전환 단추는 그 한 통만 안 읽음으로 바꾸고 펼침·목록을 다시 받는다', async () => {
  const { reads, conv, unreads } = seenAwareConversation()
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? [rep()] : []))
  const { user } = renderMail('/mail/1', { handlers: [list.handler, conv.handler, reads.handler, unreads.handler, settings('CONVERSATION').handler, anyDetail] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await waitFor(() => expect(within(children).getAllByTestId(/^mail-row-\d+$/)).toHaveLength(4))
  // 2 는 읽은 메일 — 단추는 「안 읽음으로 표시」.
  const toggle = within(children).getByTestId('mail-row-toggle-read-2')
  expect(toggle).toHaveAccessibleName('안 읽음으로 표시')
  const convBefore = conv.calls.length
  const listBefore = list.calls.length
  await user.click(toggle)
  await waitFor(() => expect(unreads.calls).toHaveLength(1))
  // 그 한 통(2)만 — 대화의 다른 메일·묶음 전체로 번지지 않는다.
  expect(unreads.last().url.pathname).toBe('/api/v1/mail/messages/2/unread')
  expect(reads.calls).toHaveLength(0)
  // 열기도 하지 않는다(단추 클릭은 행 열기로 올라가지 않는다).
  await waitFor(() => expect(conv.calls.length).toBeGreaterThan(convBefore))
  await waitFor(() => expect(list.calls.length).toBeGreaterThan(listBefore))
  await waitFor(() => expect(boldSender(screen.getByTestId('mail-conv-children-3'), 2, '이영희')).toHaveClass('font-semibold'))
})

test('펼친 메일 영역은 이름 있는 그룹이다', async () => {
  const { user } = renderGrouped()
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  expect(await screen.findByRole('group', { name: '대화 메일' })).toBe(screen.getByTestId('mail-conv-children-3'))
})

test('안 읽은 메일만 — 대화의 마지막 안 읽은 메일을 열면 서버가 묶음을 빼도 남은 묶음 행에 안 읽음 막대가 없다', async () => {
  // 대표를 열면 펼침도 열리므로 펼친 메일의 읽음도 서버처럼 따라가게 한다(묶음 행의 막대만 가려 보려는 것).
  const { reads, conv, unreads } = seenAwareConversation()
  const list = record('get', LIST, ({ url }) =>
    HttpResponse.json(url.searchParams.get('view') === 'conversation' && reads.calls.length === 0 ? [rep()] : []),
  )
  const read = reads
  const { user, queryClient } = renderMail('/mail/1?unread=true', { handlers: [list.handler, reads.handler, unreads.handler, conv.handler, settings('CONVERSATION').handler, anyDetail] })
  expect(await screen.findByTestId('mail-unread-bar-3')).toBeInTheDocument()
  await user.click(await screen.findByTestId('mail-row-open-3'))
  await waitFor(() => expect(read.calls.length).toBeGreaterThan(0))
  // 60초 주기 재조회와 같은 재조회 — 서버는 이제 읽은 대화를 목록에서 뺀다.
  const before = list.calls.length
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(list.calls.length).toBeGreaterThan(before))
  // 연 묶음 행은 유지되지만 안 읽음(굵게·막대)은 아니다.
  expect(await screen.findByTestId('mail-conv-count-3')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument())
  // 같은 id 가 묶음 행과 펼친 목록에 두 번 있다 — 묶음 행이 먼저다.
  expect(within(screen.getAllByTestId('mail-row-open-3')[0]).getByText('김철수, 이영희, 나')).not.toHaveClass('font-semibold')
})

/** 보관 메일함·분류가 켜진 계정 — 읽기 창의 보관·옮기기·분류 단추가 보일 조건. */
const archiveAndCounts = [
  http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json([mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE', unreadCount: 0 })])),
  http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: true }))),
]

test('펼침에서 연 다른 메일함 메일(보낸편지함 회신)은 읽기 창에 보관·옮기기·분류가 없고 삭제만 있다; 받은편지함 메일은 그대로', async () => {
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? [rep()] : []))
  const { user, location } = renderMail('/mail/1', { handlers: [list.handler, conversationApi().handler, settings('CONVERSATION').handler, anyDetail, ...archiveAndCounts] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await user.click(await within(children).findByTestId('mail-row-open-3'))
  await waitFor(() => expect(location()).toMatch(/messageId=3(&|$)/))
  // 받은편지함 메일 — 지금 보기의 작업이 모두 있다.
  expect(await screen.findByTestId('mail-archive')).toBeInTheDocument()
  expect(screen.getByTestId('mail-move')).toBeInTheDocument()
  expect(screen.getByTestId('mail-category')).toBeInTheDocument()
  // 보낸편지함 회신 — 보낸편지함 메일처럼 삭제만(서버가 보관·옮기기를 거절한다), 받은편지함 분류도 없다.
  await user.click(within(screen.getByTestId('mail-conv-children-3')).getByTestId('mail-row-open-4'))
  await waitFor(() => expect(location()).toMatch(/messageId=4(&|$)/))
  await waitFor(() => expect(screen.queryByTestId('mail-archive')).not.toBeInTheDocument())
  expect(screen.queryByTestId('mail-move')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-category')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-trash')).toBeInTheDocument()
})

test('읽기 창에서 펼친 대화의 메일을 삭제하면 이동이 끝난 뒤 펼친 목록을 다시 받아 그 메일이 빠진다', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  try {
    let moved = false
    const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? [rep()] : []))
    const conv = record('get', '/api/v1/mail/messages/:id/conversation', () => HttpResponse.json(thread().filter((m) => !(moved && m.id === 2))))
    const move = record('post', '/api/v1/mail/accounts/1/messages/move', () => {
      moved = true
      return HttpResponse.json({ results: [{ messageId: 2, ok: true, error: null }] })
    })
    const { user, location } = renderMail('/mail/1', { handlers: [list.handler, conv.handler, move.handler, settings('CONVERSATION').handler, anyDetail, ...archiveAndCounts] })
    await user.click(await screen.findByTestId('mail-conv-toggle-3'))
    const children = await screen.findByTestId('mail-conv-children-3')
    await user.click(await within(children).findByTestId('mail-row-open-2'))
    await waitFor(() => expect(location()).toMatch(/messageId=2(&|$)/))
    await user.click(await screen.findByTestId('mail-trash'))
    await act(() => vi.advanceTimersByTimeAsync(6000))
    await waitFor(() => expect(move.calls).toHaveLength(1))
    // 목록 캐시뿐 아니라 펼친 대화도 다시 받아 옮긴 메일이 사라진다.
    await waitFor(() => expect(within(screen.getByTestId('mail-conv-children-3')).queryByTestId('mail-row-2')).not.toBeInTheDocument())
  } finally {
    resetMailMoveQueueForTest()
    vi.useRealTimers()
  }
})
