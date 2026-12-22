// 메일 목록 대화 묶음(WP-2982) — 화면 테스트.
// 「목록 보기」 설정이 「대화로 묶기」면 목록을 view=conversation 으로 받아 대화 한 줄(참여자·통 수)로 보이고, 화살표·행 클릭으로 펼쳐
// 그 대화의 모든 메일(다른 메일함 메일은 메일함 꼬리표)을 들여 써 보인다. 「한 통씩」·별표 모아 보기·휴지통·검색은 지금처럼 view 없이 받는다.
// 요청 파라미터·행 표시·펼침 상태는 브라우저 없이 판정되므로 vitest 로 둔다(apps/workplace-web/CLAUDE.md 「테스트 종류 판정」).
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test, vi } from 'vitest'

import { resetMailMoveQueueForTest } from '@/lib/mailMoveQueue'
import { openMailMore, record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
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
  await waitFor(() => expect(within(children).getAllByTestId(/^mail-row-(conv-)?\d+$/)).toHaveLength(4))
  expect(within(children).getAllByTestId(/^mail-row-(conv-)?\d+$/).map((el) => el.dataset.testid)).toEqual(['mail-row-4', 'mail-row-conv-3', 'mail-row-2', 'mail-row-1'])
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
  const message = await within(children).findByText('대화를 불러오지 못했습니다', undefined, { timeout: 10_000 })
  // WP-3162 오류 줄은 가짜 목록 항목이 아니라 상태 알림 — 메일을 못 받았으니 「대화 메일」 목록 역할도 없다.
  expect(message).toHaveAttribute('role', 'status')
  expect(screen.queryByRole('list', { name: '대화 메일' })).not.toBeInTheDocument()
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
  // 펼친 목록의 대표 사본은 test id 가 따로(conv-3)라 묶음 행 하나만 잡힌다.
  expect(within(screen.getByTestId('mail-row-open-3')).getByText('김철수, 이영희, 나')).not.toHaveClass('font-semibold')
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
const boldSender = (children: HTMLElement, id: number | string, name: string) =>
  within(within(children).getByTestId(`mail-row-open-${id}`)).getByText(name)

test('펼친 목록의 안 읽은 메일을 열어 읽음이 되면 펼침 목록을 다시 받아 굵게가 풀린다', async () => {
  const { reads, conv, unreads } = seenAwareConversation()
  const list = record('get', LIST, () => HttpResponse.json([rep()]))
  const { user } = renderMail('/mail/1', { handlers: [list.handler, conv.handler, reads.handler, unreads.handler, settings('CONVERSATION').handler, anyDetail] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await waitFor(() => expect(within(children).getAllByTestId(/^mail-row-(conv-)?\d+$/)).toHaveLength(4))
  // 열기 전: 안 읽은 3 은 굵게.
  expect(boldSender(children, 'conv-3', '김철수')).toHaveClass('font-semibold')
  const before = conv.calls.length
  await user.click(within(children).getByTestId('mail-row-open-conv-3'))
  // 열면 읽음 요청이 가고, 펼침 목록을 다시 받아(두 번째 GET) 3 의 굵게가 풀린다.
  await waitFor(() => expect(reads.calls.length).toBeGreaterThan(0))
  await waitFor(() => expect(conv.calls.length).toBeGreaterThan(before))
  await waitFor(() => expect(boldSender(screen.getByTestId('mail-conv-children-3'), 'conv-3', '김철수')).not.toHaveClass('font-semibold'))
})

test('펼친 메일의 읽음 전환 단추는 그 한 통만 안 읽음으로 바꾸고 펼침·목록을 다시 받는다', async () => {
  const { reads, conv, unreads } = seenAwareConversation()
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? [rep()] : []))
  const { user } = renderMail('/mail/1', { handlers: [list.handler, conv.handler, reads.handler, unreads.handler, settings('CONVERSATION').handler, anyDetail] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await waitFor(() => expect(within(children).getAllByTestId(/^mail-row-(conv-)?\d+$/)).toHaveLength(4))
  // 2 는 읽은 메일 — 단추는 「안 읽음으로 표시」.
  const toggle = within(children).getByTestId('mail-row-toggle-read-2')
  expect(toggle).toHaveAccessibleName(/^안 읽음으로 표시: /)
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

test('펼친 메일 영역은 이름 있는 목록이다', async () => {
  const { user } = renderGrouped()
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  expect(await screen.findByRole('list', { name: '대화 메일' })).toBe(screen.getByTestId('mail-conv-children-3'))
})

test('WP-3162 묶음 행은 바깥 목록의 항목 하나이고, 펼친 대화 메일은 안쪽 목록의 항목이다', async () => {
  const other = rep({ id: 9, subject: '다른 대화', fromName: '박민수' })
  const { user } = renderGrouped('/mail/1', [rep(), other])
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const inner = await screen.findByRole('list', { name: '대화 메일' })
  await waitFor(() => expect(within(inner).getAllByRole('listitem')).toHaveLength(4))
  const outer = screen.getByRole('list', { name: '메일 목록' })
  // 묶음 수(2)만큼만 바깥 목록의 직계 항목 — 펼친 메일이 바깥 항목으로 새지 않는다.
  expect(outer.querySelectorAll(':scope > [role=listitem]')).toHaveLength(2)
  expect(inner.querySelectorAll(':scope > [role=listitem]')).toHaveLength(4)
  // 목록의 직계 자식은 항목뿐이다(로딩·오류 줄은 목록 역할 밖의 상태 알림 — 오류 경우는 위 「펼침을 불러오지 못하면」 테스트).
  expect(inner.querySelectorAll(':scope > :not([role=listitem])')).toHaveLength(0)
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
  // 펼친 목록의 대표 사본은 test id 가 따로(conv-3)라 묶음 행 하나만 잡힌다.
  expect(within(screen.getByTestId('mail-row-open-3')).getByText('김철수, 이영희, 나')).not.toHaveClass('font-semibold')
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
  await user.click(await within(children).findByTestId('mail-row-open-conv-3'))
  await waitFor(() => expect(location()).toMatch(/messageId=3(&|$)/))
  // 받은편지함 메일 — 지금 보기의 작업이 모두 있다.
  await screen.findByTestId('mail-more')
  let more = await openMailMore(user)
  expect(await within(more).findByTestId('mail-archive')).toBeInTheDocument()
  expect(within(more).getByTestId('mail-move')).toBeInTheDocument()
  expect(within(more).getByTestId('mail-category')).toBeInTheDocument()
  await user.keyboard('{Escape}')
  // 보낸편지함 회신 — 보낸편지함 메일처럼 삭제만(서버가 보관·옮기기를 거절한다), 받은편지함 분류도 없다.
  await user.click(within(screen.getByTestId('mail-conv-children-3')).getByTestId('mail-row-open-4'))
  await waitFor(() => expect(location()).toMatch(/messageId=4(&|$)/))
  // 메일이 바뀐 뒤의 더보기 — 항목이 바뀌므로 다시 열어 본다.
  await waitFor(async () => {
    if (!screen.queryByTestId('mail-more-menu')) await openMailMore(user)
    expect(screen.queryByTestId('mail-archive')).not.toBeInTheDocument()
  })
  more = screen.getByTestId('mail-more-menu')
  expect(within(more).getByTestId('mail-mark-unread')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-move')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-category')).not.toBeInTheDocument()
  await user.keyboard('{Escape}')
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

// ===== 검토 후속(WP-2982) — 대표 한 통 읽음·안 읽은 메일만 사본·첫 진입 목록 보기·펼친 대표 접근성 =====

/**
 * 서버처럼 도는 대화 — 메일별 읽음을 기억해 목록(대표 = 조건에 맞는 받은편지함 최신 메일, conversation.unread = 대화에 안 읽은 메일이 있는가)과
 * 펼침에 반영한다. 안 읽은 메일만(unread=true)이면 받은편지함 안 읽은 메일이 없는 대화를 뺀다. failRead 의 메일은 읽음 요청이 실패한다.
 */
function liveServer(opts: { seen?: Record<number, boolean>; failRead?: number[] } = {}) {
  const seen = new Map(thread().map((m) => [m.id, m.seen]))
  for (const [id, v] of Object.entries(opts.seen ?? {})) seen.set(Number(id), v)
  const now = () => thread().map((m) => ({ ...m, seen: seen.get(m.id) ?? m.seen }))
  const idOf = (url: URL) => Number(url.pathname.split('/').at(-2))
  const reads = record('post', '/api/v1/mail/messages/:id/read', ({ url }) => {
    if (opts.failRead?.includes(idOf(url))) return HttpResponse.json({ message: 'x' }, { status: 500 })
    seen.set(idOf(url), true)
    return new HttpResponse(null, { status: 204 })
  })
  const unreads = record('post', '/api/v1/mail/messages/:id/unread', ({ url }) => {
    seen.set(idOf(url), false)
    return new HttpResponse(null, { status: 204 })
  })
  const conv = record('get', '/api/v1/mail/messages/:id/conversation', () => HttpResponse.json(now()))
  const list = record('get', LIST, ({ url }) => {
    if (url.searchParams.get('view') !== 'conversation') return HttpResponse.json([])
    const t = now()
    const inbox = t.filter((m) => m.folderId === INBOX_FOLDER && (url.searchParams.get('unread') !== 'true' || !m.seen))
    if (inbox.length === 0) return HttpResponse.json([])
    const top = inbox[0]
    return HttpResponse.json([rep({ id: top.id, seen: top.seen, receivedAt: top.receivedAt }, t.some((m) => !m.seen))])
  })
  const handlers = [list.handler, conv.handler, reads.handler, unreads.handler, settings('CONVERSATION').handler, anyDetail]
  /** 묶음 목록(view=conversation) 요청 수. */
  const listCalls = () => list.calls.filter((c) => c.url.searchParams.get('view') === 'conversation').length
  return { reads, unreads, conv, list, handlers, listCalls }
}

test('묶음 대표(마지막 안 읽은 메일)를 열어 읽으면 목록을 한 번 다시 받아 굵게·막대가 풀린다', async () => {
  const srv = liveServer()
  const { user } = renderMail('/mail/1', { handlers: srv.handlers })
  expect(await screen.findByTestId('mail-unread-bar-3')).toBeInTheDocument()
  await wait(50)
  const before = srv.listCalls()
  await user.click(screen.getByTestId('mail-row-open-3'))
  await waitFor(() => expect(srv.reads.calls).toHaveLength(1))
  // 다음 목록 갱신(60초 폴링·변경 알림)을 기다리지 않고 바로 다시 받아 대화 기준 안 읽음이 풀린다.
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument())
  expect(within(screen.getByTestId('mail-row-open-3')).getByText('김철수, 이영희, 나')).not.toHaveClass('font-semibold')
  // 한 번만 — 같은 전환에 목록 요청이 겹치지 않는다.
  await wait(100)
  expect(srv.listCalls() - before).toBe(1)
})

test('펼친 목록의 대표 사본을 읽음 전환해도 목록 요청은 한 번이다', async () => {
  const srv = liveServer()
  const { user } = renderMail('/mail/1', { handlers: srv.handlers })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  const toggle = await within(children).findByTestId('mail-row-toggle-read-conv-3')
  expect(toggle).toHaveAccessibleName(/^읽음으로 표시: /)
  await wait(50)
  const before = srv.listCalls()
  await user.click(toggle)
  await waitFor(() => expect(srv.reads.calls).toHaveLength(1))
  expect(srv.reads.last().url.pathname).toBe('/api/v1/mail/messages/3/read')
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument())
  await wait(100)
  expect(srv.listCalls() - before).toBe(1)
})

test('읽은 대화의 대표를 읽기 창에서 안 읽음으로 표시하면 묶음 행이 바로 안 읽음이 된다', async () => {
  // 대화 전부 읽음 — 대표를 열어도 읽음 요청이 없다.
  const srv = liveServer({ seen: { 3: true } })
  const { user } = renderMail('/mail/1', { handlers: srv.handlers })
  await user.click(await screen.findByTestId('mail-row-open-3'))
  expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument()
  await openMailMore(user)
  await user.click(await screen.findByTestId('mail-mark-unread'))
  await waitFor(() => expect(srv.unreads.calls).toHaveLength(1))
  expect(await screen.findByTestId('mail-unread-bar-3')).toBeInTheDocument()
})

test('안 읽은 메일만 — 대표를 읽어도 다른 메일함에 안 읽은 메일이 남은 대화는 남은 묶음 행이 안 읽음 그대로다', async () => {
  // 받은편지함의 안 읽은 메일은 대표 3 뿐, 보낸편지함 4 는 안 읽음 — 3 을 읽으면 서버는 이 대화를 「안 읽은 메일만」 목록에서 빼지만
  // 대화(모든 메일함 기준)에는 안 읽은 메일이 남는다. 한 통 읽음으로 대화 전체를 읽음으로 보이면 안 된다.
  const srv = liveServer({ seen: { 4: false } })
  const { user, queryClient } = renderMail('/mail/1?unread=true', { handlers: srv.handlers })
  expect(await screen.findByTestId('mail-unread-bar-3')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-row-open-3'))
  await waitFor(() => expect(srv.reads.calls).toHaveLength(1))
  const before = srv.list.calls.length
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(srv.list.calls.length).toBeGreaterThan(before))
  await wait(100)
  // 연 묶음 행은 유지 사본으로 남고, 대화에 안 읽은 메일(4)이 있으니 안 읽음 막대도 남는다.
  expect(screen.getByTestId('mail-conv-count-3')).toBeInTheDocument()
  expect(screen.getByTestId('mail-unread-bar-3')).toBeInTheDocument()
})

test('안 읽은 메일만 — 묶음 읽음 전환이 일부만 실패하면 대화 전체 읽음 사본을 되돌린다', async () => {
  // 2·3 이 안 읽음이고 2 의 읽음만 실패 — 서버의 그 대화는 여전히 안 읽음이고 대표가 2 로 바뀐다.
  const srv = liveServer({ seen: { 2: false }, failRead: [2] })
  const { user } = renderMail('/mail/1?unread=true', { handlers: srv.handlers })
  expect(await screen.findByTestId('mail-unread-bar-3')).toBeInTheDocument()
  await user.click(screen.getByTestId('mail-row-toggle-read-3'))
  expect(await screen.findByText('1통의 읽음 상태를 바꾸지 못했습니다')).toBeInTheDocument()
  // 대표 2 의 묶음 행이 서버 값(안 읽음)으로 보이고, 「대화 전부 읽음」이라는 대표 3 사본은 남지 않는다.
  expect(await screen.findByTestId('mail-conv-count-2')).toBeInTheDocument()
  expect(screen.getByTestId('mail-unread-bar-2')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-row-3')).not.toBeInTheDocument())
})

test('대화로 묶기 사용자는 첫 진입에 설정을 받은 뒤 묶음 목록 한 번만 받는다(한 통씩 요청 없음)', async () => {
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? [rep()] : thread()))
  // 설정 응답이 늦게 온다 — 그동안 「한 통씩」으로 먼저 받으면 안 된다.
  const set = record('get', '/api/v1/mail/settings', async () => {
    await new Promise((r) => setTimeout(r, 150))
    return HttpResponse.json(createMailSettings({ listView: 'CONVERSATION' }))
  })
  renderMail('/mail/1', { handlers: [list.handler, set.handler, conversationApi().handler] })
  expect(await screen.findByTestId('mail-conv-count-3')).toBeInTheDocument()
  await wait(100)
  expect(list.calls.map((c) => c.url.searchParams.get('view'))).toEqual(['conversation'])
  // 기다리는 동안 빈 목록 안내가 비치지 않았다 — 한 통씩 행(2·1)도 그린 적이 없다.
  expect(screen.queryByTestId('mail-row-2')).not.toBeInTheDocument()
})

test('설정을 불러오지 못하면 목록은 한 통씩으로 받는다', async () => {
  const list = record('get', LIST, () => HttpResponse.json(thread().filter((m) => m.folderId === INBOX_FOLDER)))
  const set = record('get', '/api/v1/mail/settings', () => HttpResponse.json({ message: 'x' }, { status: 500 }))
  renderMail('/mail/1', { handlers: [list.handler, set.handler] })
  expect(await screen.findByTestId('mail-row-3')).toBeInTheDocument()
  expect(list.calls.length).toBeGreaterThan(0)
  for (const c of list.calls) expect(c.url.searchParams.has('view')).toBe(false)
})

test('옛 서버(listView 없음) 설정이면 한 통씩으로 받는다', async () => {
  const list = record('get', LIST, () => HttpResponse.json(thread().filter((m) => m.folderId === INBOX_FOLDER)))
  const legacy = { ...createMailSettings(), listView: undefined }
  const set = record('get', '/api/v1/mail/settings', () => HttpResponse.json(legacy))
  renderMail('/mail/1', { handlers: [list.handler, set.handler] })
  expect(await screen.findByTestId('mail-row-3')).toBeInTheDocument()
  await waitFor(() => expect(set.calls.length).toBeGreaterThan(0))
  for (const c of list.calls) expect(c.url.searchParams.has('view')).toBe(false)
})

test('묶음 행을 열고 펼치면 열린 메일 표시(aria-current)는 묶음 행 하나이고 펼친 대표 사본은 test id 가 따로다', async () => {
  const { user, location } = renderGrouped()
  await user.click(await screen.findByTestId('mail-row-open-3'))
  await waitFor(() => expect(location()).toMatch(/messageId=3(&|$)/))
  const children = await screen.findByTestId('mail-conv-children-3')
  const copy = await within(children).findByTestId('mail-row-open-conv-3')
  // 같은 test id 가 둘 생기지 않는다.
  expect(screen.getAllByTestId('mail-row-3')).toHaveLength(1)
  expect(screen.getAllByTestId('mail-row-open-3')).toHaveLength(1)
  expect(within(children).queryByTestId('mail-row-3')).not.toBeInTheDocument()
  // aria-current 는 묶음 행에만.
  expect(screen.getByTestId('mail-row-open-3')).toHaveAttribute('aria-current', 'true')
  expect(copy).not.toHaveAttribute('aria-current')
  expect(document.querySelectorAll('[aria-current="true"]')).toHaveLength(1)
})

test('안 읽은 메일만 — 남긴 대화 행의 마지막 안 읽은 메일을 펼쳐 읽으면 그 행의 안 읽음이 풀린다', async () => {
  // 대표 3 과 보낸편지함 4 가 안 읽음 — 3 을 열어 읽으면 서버는 대화를 빼고(받은편지함에 안 읽은 메일 없음) 행은 유지 사본으로 남는다(4 때문에 안 읽음).
  const srv = liveServer({ seen: { 4: false } })
  const { user, queryClient } = renderMail('/mail/1?unread=true', { handlers: srv.handlers })
  await user.click(await screen.findByTestId('mail-row-open-3'))
  await waitFor(() => expect(srv.reads.calls).toHaveLength(1))
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(screen.getByTestId('mail-unread-bar-3')).toBeInTheDocument())
  // 펼친 목록에서 4 를 열어 읽는다 — 대화에 안 읽은 메일이 더는 없다.
  const children = await screen.findByTestId('mail-conv-children-3')
  await user.click(await within(children).findByTestId('mail-row-open-4'))
  await waitFor(() => expect(srv.reads.calls).toHaveLength(2))
  expect(srv.reads.last().url.pathname).toBe('/api/v1/mail/messages/4/read')
  // 남은 묶음 행은 굵게·막대가 풀리고 읽음 전환은 「안 읽음으로 표시」다.
  await waitFor(() => expect(screen.queryByTestId('mail-unread-bar-3')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-conv-count-3')).toBeInTheDocument()
  expect(within(screen.getByTestId('mail-row-open-3')).getByText('김철수, 이영희, 나')).not.toHaveClass('font-semibold')
  expect(screen.getByTestId('mail-row-toggle-read-3')).toHaveAccessibleName(/^안 읽음으로 표시: /)
})

test('안 읽은 메일만 — 대표를 읽어 서버가 같은 대화의 다른 메일을 새 대표로 주면 대화는 한 줄이다', async () => {
  // 받은편지함의 3·2 가 안 읽음 — 3 을 읽으면 서버는 2 를 대표로 같은 대화를 다시 준다. 옛 대표 3 사본까지 되살리면 두 줄이 된다.
  const srv = liveServer({ seen: { 2: false } })
  const { user, queryClient, location } = renderMail('/mail/1?unread=true', { handlers: srv.handlers })
  await user.click(await screen.findByTestId('mail-row-open-3'))
  await waitFor(() => expect(srv.reads.calls).toHaveLength(1))
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  // 새 대표 2 의 묶음 행(안 읽음)만 남는다.
  expect(await screen.findByTestId('mail-conv-count-2')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-conv-count-3')).not.toBeInTheDocument())
  expect(screen.getAllByTestId(/^mail-conv-count-/)).toHaveLength(1)
  expect(screen.getByTestId('mail-unread-bar-2')).toBeInTheDocument()
  // 같은 test id·aria-current 가 둘 생기지 않는다.
  const ids = [...document.querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid'))
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
  expect(document.querySelectorAll('[aria-current="true"]').length).toBeLessThanOrEqual(1)
  // 읽기 창은 3 을 그대로 연다(열린 메일 행 정보도 남는다).
  expect(location()).toMatch(/messageId=3(&|$)/)
  expect(screenCtx.selected).toMatchObject({ id: 3 })
})

test('안 읽은 메일만 — C 를 연 뒤 펼친 대화에서 B 를 열어 대화를 다 읽어도 대화는 한 줄이다', async () => {
  // 받은편지함의 3(C)·2(B) 가 안 읽음 — C 를 열면 새 대표 B 의 묶음 행이 남고, 펼쳐 B 를 읽으면 서버는 대화를 뺀다.
  // C 를 열 때 남긴 사본(3)과 B 를 읽을 때 남긴 사본(2)이 함께 되살아나면 같은 대화가 두 줄(같은 test id)이 된다.
  const srv = liveServer({ seen: { 2: false } })
  const { user, queryClient, location } = renderMail('/mail/1?unread=true', { handlers: srv.handlers })
  await user.click(await screen.findByTestId('mail-row-open-3'))
  await waitFor(() => expect(srv.reads.calls).toHaveLength(1))
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  expect(await screen.findByTestId('mail-conv-count-2')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-conv-count-3')).not.toBeInTheDocument())
  // 새 대표 B 의 묶음 행을 펼쳐 B 를 연다.
  await user.click(screen.getByTestId('mail-conv-toggle-2'))
  const children = await screen.findByTestId('mail-conv-children-2')
  await user.click(await within(children).findByTestId('mail-row-open-conv-2'))
  await waitFor(() => expect(srv.reads.calls).toHaveLength(2))
  expect(srv.reads.last().url.pathname).toBe('/api/v1/mail/messages/2/read')
  await waitFor(() => expect(location()).toMatch(/messageId=2(&|$)/))
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  await wait(100)
  // 대화는 묶음 행 한 줄(현재 사본 2)뿐이다.
  expect(screen.getAllByTestId(/^mail-conv-count-/)).toHaveLength(1)
  expect(screen.getByTestId('mail-conv-count-2')).toBeInTheDocument()
  const ids = [...document.querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid'))
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
  expect(document.querySelectorAll('[aria-current="true"]').length).toBeLessThanOrEqual(1)
  // 읽기 창은 B 를 그대로 연다.
  expect(screenCtx.selected).toMatchObject({ id: 2 })
})

// WP-3019 펼친 대화의 하위 메일을 상세에서 보관해 닫으면, 목록에 없는 그 메일 대신 대화 대표 행이 초점을 받는다.
test('펼친 대화의 하위 메일을 상세 ⋯ 로 보관하면 대표 행 열기 단추가 초점을 받는다', async () => {
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? [rep()] : []))
  const move = http.post('/api/v1/mail/accounts/1/messages/move', () => HttpResponse.json({ results: [] }))
  const { user } = renderMail('/mail/1', { handlers: [list.handler, conversationApi().handler, settings('CONVERSATION').handler, anyDetail, move, ...archiveAndCounts] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await user.click(await within(children).findByTestId('mail-row-open-2'))
  await screen.findByTestId('mail-more')
  await user.click(within(await openMailMore(user)).getByTestId('mail-archive'))
  // 하위 메일 2 는 목록 행이 아니므로 대표 행(펼친 하위 목록 밖의 열기 단추)으로 간다.
  await waitFor(() => {
    const open = screen.getAllByTestId('mail-row-open-3').find((el) => !screen.getByTestId('mail-conv-children-3').contains(el))
    expect(open).toBeDefined()
    expect(document.activeElement).toBe(open)
  })
})

// WP-3019 리뷰 후속 — 대화 대표 한 통만 보관하면 같은 대화의 다른 메일이 남아 묶음 행이 새 대표로 다시 나타난다.
// 다음 행으로 건너뛰면 묶음 자리를 지나치므로 목록 영역으로 보낸다(새 대표 id 는 다시 받기 전에는 모른다).
test('펼친 대화에서 연 대표 메일을 상세 ⋯ 로 보관하면 다음 행이 아니라 목록 영역이 초점을 받는다', async () => {
  // 앞 테스트가 실행 취소 대기열에 남긴 옮기기가 이 목록의 행을 숨기지 않게 비운다.
  resetMailMoveQueueForTest()
  const next = summary({ id: 9, subject: '다음 메일', folderId: INBOX_FOLDER })
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? [rep(), next] : []))
  const move = http.post('/api/v1/mail/accounts/1/messages/move', () => HttpResponse.json({ results: [] }))
  const { user } = renderMail('/mail/1', { handlers: [list.handler, conversationApi().handler, settings('CONVERSATION').handler, anyDetail, move, ...archiveAndCounts] })
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  // 펼친 목록 속 대표 메일 사본(mail-row-conv-3)을 눌러 연다.
  await user.click(await within(children).findByTestId('mail-row-conv-3'))
  await waitFor(() => expect(screen.getByTestId('mail-more')).toBeInTheDocument())
  await user.click(within(await openMailMore(user)).getByTestId('mail-archive'))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('mail-list-scroll')))
  expect(document.activeElement).not.toBe(screen.queryByTestId('mail-row-open-9'))
})

// 리뷰 후속(/code-review): 이 메일함에 대표 한 통뿐인 대화(다른 메일은 보낸편지함 회신)는 보관하면 묶음 행도 사라진다 — 지금처럼 다음 행으로.
test('이 메일함 메일이 대표 하나뿐인 대화의 대표를 보관하면 다음 행이 초점을 받는다', async () => {
  // 앞 테스트가 실행 취소 대기열에 남긴 옮기기(같은 id 3)가 이 목록의 행을 숨기지 않게 비운다.
  resetMailMoveQueueForTest()
  const solo = conversationSummary({ id: 3, subject: '견적 요청', receivedAt: '2026-06-03T03:00:00Z', conversation: { messageCount: 2, participants: [], unread: false, folderMessageIds: [3] } })
  const next = summary({ id: 9, subject: '다음 메일', folderId: INBOX_FOLDER })
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('view') === 'conversation' ? [solo, next] : []))
  const move = http.post('/api/v1/mail/accounts/1/messages/move', () => HttpResponse.json({ results: [] }))
  const { user } = renderMail('/mail/1?messageId=3', { handlers: [list.handler, conversationApi().handler, settings('CONVERSATION').handler, anyDetail, move, ...archiveAndCounts] })
  await screen.findByTestId('mail-more')
  await user.click(within(await openMailMore(user)).getByTestId('mail-archive'))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('mail-row-open-9')))
})

test('펼친 대화의 하위 메일에서 뒤로 가면 대표 행으로 초점이 돌아온다', async () => {
  // 앞 테스트가 실행 취소 대기열에 남긴 옮기기(같은 id 3)가 이 목록의 행을 숨기지 않게 비운다.
  resetMailMoveQueueForTest()
  const { user, location } = renderGrouped('/mail/1')
  await user.click(await screen.findByTestId('mail-conv-toggle-3'))
  const children = await screen.findByTestId('mail-conv-children-3')
  await user.click(await within(children).findByTestId('mail-row-open-2'))
  await waitFor(() => expect(location()).toMatch(/messageId=2(&|$)/))
  act(() => window.history.back())
  await waitFor(() => expect(location()).not.toMatch(/messageId=/))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('mail-row-open-3')))
})
