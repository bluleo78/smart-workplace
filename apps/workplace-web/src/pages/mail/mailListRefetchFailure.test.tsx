// 임시보관함·예약됨의 재조회 실패(WP-3491) — 받아 둔 목록(행·빈 상태)은 그대로 두고 위에 배너로만 알리는지 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { mailDraftKeys } from '@/hooks/queries/mailDraftKeys'
import { mailMessageQuery } from '@/hooks/queries/useMailMessages'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { record, renderMail } from '@/test/kits/mail/testkit-b4'
import { gate } from '@/test/loadErrorRetry'
import { controlOnline, pausedStatuses } from '@/test/offline'
import type { MailTodoSuggestion } from '@/types/mailTodo'

import { detail, draftDetail, summary } from '../../../e2e/factories/mail.factory'

const { goOffline, goOnline } = controlOnline()

const DRAFT = {
  id: 31,
  accountId: 1,
  mode: 'new',
  to: ['김지은 <jieun@test.local>'],
  subject: '분기 보고',
  preview: '안녕하세요',
  attachmentCount: 0,
  updatedAt: '2030-01-01T00:00:00Z',
}

const CASES = [
  {
    name: '임시보관함',
    folder: 'drafts',
    path: '/api/v1/mail/drafts',
    queryKey: mailDraftKeys.list(1),
    row: DRAFT,
    rowId: 'mail-draft-row-31',
    errorId: 'mail-drafts-error',
    emptyId: 'mail-drafts-empty',
    title: '임시보관함을 다시 불러오지 못했습니다',
  },
  {
    name: '예약됨',
    folder: 'scheduled',
    path: '/api/v1/mail/drafts/scheduled',
    queryKey: mailDraftKeys.scheduled(1),
    row: { ...DRAFT, sendAt: '2031-03-02T00:00:00Z' },
    rowId: 'mail-scheduled-row',
    errorId: 'mail-scheduled-error',
    emptyId: 'mail-scheduled-empty',
    title: '예약한 메일을 다시 불러오지 못했습니다',
  },
]

/** n 번째 응답만 500, 나머지는 rows. */
const failsSecond = (path: string, rows: unknown[]) =>
  record('get', path, (_call, count) => (count === 2 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(rows)))

test.each(CASES)('$name — 재조회가 실패해도 행은 그대로 두고 배너로 알리며, 다시 시도에 성공하면 배너만 사라진다(WP-3491)', async (c) => {
  const list = failsSecond(c.path, [c.row])
  const { user, queryClient } = renderMail(`/mail/1?folder=${c.folder}`, { handlers: [list.handler] })
  const row = await screen.findByTestId(c.rowId)

  await act(() => queryClient.refetchQueries({ queryKey: c.queryKey }))
  const banner = await screen.findByTestId(c.errorId)
  expect(banner).toHaveTextContent(c.title)
  expect(screen.getByTestId(c.rowId)).toBe(row)

  await user.click(within(banner).getByRole('button', { name: '다시 시도' }))
  await waitFor(() => expect(screen.queryByTestId(c.errorId)).toBeNull())
  expect(screen.getByTestId(c.rowId)).toBe(row)
})

test.each(CASES)('$name — 빈 목록의 재조회 실패는 빈 상태와 배너를 함께 보인다(WP-3491)', async (c) => {
  const list = failsSecond(c.path, [])
  const { queryClient } = renderMail(`/mail/1?folder=${c.folder}`, { handlers: [list.handler] })
  const empty = await screen.findByTestId(c.emptyId)

  await act(() => queryClient.refetchQueries({ queryKey: c.queryKey }))
  expect(await screen.findByTestId(c.errorId)).toHaveTextContent(c.title)
  expect(screen.getByTestId(c.emptyId)).toBe(empty)
})

// 성공 뒤 다시 받기 실패(WP-3491 리뷰 후속) — 없어진 행이 배너 아래 남지 않아야 한다.
const REMOVALS = [
  {
    name: '예약 취소',
    folder: 'scheduled',
    path: '/api/v1/mail/drafts/scheduled',
    row: { ...DRAFT, sendAt: '2031-03-02T00:00:00Z' },
    rowId: 'mail-scheduled-row',
    errorId: 'mail-scheduled-error',
    emptyId: 'mail-scheduled-empty',
    badgeId: 'mail-count-scheduled',
    menuId: 'mail-scheduled-more',
    actionId: 'mail-scheduled-cancel',
    request: () => record('post', '/api/v1/mail/drafts/31/cancel-send', () => HttpResponse.json(draftDetail({ id: 31 }))),
  },
  {
    name: '임시저장 삭제',
    folder: 'drafts',
    path: '/api/v1/mail/drafts',
    row: DRAFT,
    rowId: 'mail-draft-row-31',
    errorId: 'mail-drafts-error',
    emptyId: 'mail-drafts-empty',
    badgeId: 'mail-count-drafts',
    menuId: 'mail-draft-menu-31',
    actionId: 'mail-draft-delete-31',
    request: () => record('delete', '/api/v1/mail/drafts/31', () => new HttpResponse(null, { status: 204 })),
  },
  {
    // 이미 지워진 임시저장(404) — 지운 것과 같이 행을 뺀다(WP-3517 리뷰 후속).
    name: '이미 지워진 임시저장 삭제(404)',
    folder: 'drafts',
    path: '/api/v1/mail/drafts',
    row: DRAFT,
    rowId: 'mail-draft-row-31',
    errorId: 'mail-drafts-error',
    emptyId: 'mail-drafts-empty',
    badgeId: 'mail-count-drafts',
    menuId: 'mail-draft-menu-31',
    actionId: 'mail-draft-delete-31',
    request: () =>
      record('delete', '/api/v1/mail/drafts/31', () =>
        HttpResponse.json({ message: '임시저장을 찾을 수 없습니다', errors: { code: 'DRAFT_NOT_FOUND' } }, { status: 404 }),
      ),
  },
]

test.each(REMOVALS)('$name 뒤 다시 받기가 실패해도 그 행은 빠지고 개수 배지도 준다(WP-3491)', async (c) => {
  const list = failsSecond(c.path, [c.row])
  // 개수도 두 번째부터 실패 — 배지가 캐시에서 고친 값인지 본다.
  const count = record('get', '/api/v1/mail/drafts/count', (_call, n) =>
    n === 1 ? HttpResponse.json({ count: 1, queued: 0, scheduled: 1 }) : new HttpResponse(null, { status: 500 }),
  )
  const saved = record('get', '/api/v1/mail/drafts/31', () => HttpResponse.json(draftDetail({ id: 31 })))
  const request = c.request()
  const { user } = renderMail(`/mail/1?folder=${c.folder}`, { handlers: [list.handler, count.handler, saved.handler, request.handler] })
  await screen.findByTestId(c.rowId)
  expect(await screen.findByTestId(c.badgeId)).toHaveTextContent('1')

  await user.click(await screen.findByTestId(c.menuId))
  await user.click(await screen.findByTestId(c.actionId))

  // 배너가 뜬 뒤(다시 받기 결과가 온 뒤)에 행을 본다.
  expect(await screen.findByTestId(c.errorId)).toBeInTheDocument()
  expect(request.calls).toHaveLength(1)
  expect(screen.queryByTestId(c.rowId)).toBeNull()
  expect(screen.getByTestId(c.emptyId)).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId(c.badgeId)).toBeNull())
})

// 배너의 다시 시도가 끊겨 멈춤(WP-3491 리뷰 후속).
const PAUSED_BANNERS = [
  {
    name: '받은편지함 목록',
    url: '/mail/1',
    path: '/api/v1/mail/accounts/1/messages',
    body: [summary({ id: 100, subject: '월간 보고서' })],
    errorBody: null,
    queryKey: ['mail-messages', 1],
    contentId: 'mail-row-100',
    errorId: 'mail-list-error',
  },
  {
    name: '임시보관함',
    url: '/mail/1?folder=drafts',
    path: '/api/v1/mail/drafts',
    body: [DRAFT],
    errorBody: null,
    queryKey: mailDraftKeys.list(1),
    contentId: 'mail-draft-row-31',
    errorId: 'mail-drafts-error',
  },
  {
    name: '메일 상세',
    url: '/mail/1?messageId=100',
    path: '/api/v1/mail/messages/100',
    body: detail({ id: 100, subject: '월간 보고서' }),
    errorBody: null,
    queryKey: mailMessageQuery(100).queryKey,
    contentId: 'mail-detail-pane',
    errorId: 'mail-detail-error',
  },
  {
    // 해결 단추가 있는 배너 — 끊김으로 바뀌어도 단추 묶음의 모양이 같아 다시 시도가 다시 마운트되지 않는다.
    name: '메일 계정 설정 단추가 있는 임시보관함',
    url: '/mail/1?folder=drafts',
    path: '/api/v1/mail/drafts',
    body: [DRAFT],
    errorBody: { message: '비밀번호를 읽지 못했습니다', errors: { code: 'MAIL_CREDENTIAL_UNREADABLE' } },
    queryKey: mailDraftKeys.list(1),
    contentId: 'mail-draft-row-31',
    errorId: 'mail-drafts-error',
  },
]

test.each(PAUSED_BANNERS)('$name — 배너의 다시 시도가 끊겨 멈추면 배너가 끊김을 말하고 한 번 읽으며, 다시 연결돼 받는 동안에도 남는다(WP-3491)', async (c) => {
  const { promise, release } = gate()
  const data = record('get', c.path, async (_call, n) => {
    if (n === 2) return HttpResponse.json(c.errorBody ?? {}, { status: 500 })
    if (n > 2) await promise
    return HttpResponse.json(c.body as object)
  })
  const { user, queryClient } = renderMail(c.url, { messages: [summary({ id: 100, subject: '월간 보고서' })], handlers: [data.handler] })
  await screen.findByTestId(c.contentId)
  await waitFor(() => expect(data.calls).toHaveLength(1))
  await act(() => queryClient.refetchQueries({ queryKey: c.queryKey }))
  const banner = await screen.findByTestId(c.errorId)
  expect(banner).toHaveAttribute('role', 'alert')
  const retry = within(banner).getByRole('button', { name: '다시 시도' })

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(banner).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(banner).not.toHaveAttribute('role')
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
  expect(data.calls).toHaveLength(2)
  expect(within(screen.getByTestId(c.errorId)).getByRole('button', { name: '다시 시도' })).toBe(retry)

  goOnline()
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  expect(screen.getByTestId(c.errorId)).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(screen.queryByRole('alert')).toBeNull()

  release()
  await waitFor(() => expect(screen.queryByTestId(c.errorId)).toBeNull())
  expect(screen.getByTestId(c.contentId)).toBeInTheDocument()
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

test('할 일 제안 — 받아 둔 목록의 재조회 실패는 카드를 두고 배너로 알리며, 다시 시도에 성공하면 배너만 사라진다(WP-3491)', async () => {
  const item: MailTodoSuggestion = {
    id: 1, kind: 'MY_TASK', status: 'SUGGESTED', title: '견적서 보내기', dueDate: null, evidence: null,
    messageId: 11, accountId: 1, subject: '견적 요청', fromName: '김지은', fromAddress: 'jieun@test.local',
    receivedAt: '2026-12-01T00:00:00Z', mailUrl: '/mail/1?messageId=11', issueKey: null, createdAt: '2026-12-01T00:00:00Z',
    delayed: false, autoCompletedAt: null, replyExcerpt: null, replyMailUrl: null, undoable: false,
    likelyDoneKind: null, likelyDoneAt: null, likelyDoneExcerpt: null, likelyDoneMailUrl: null, decidedAt: null,
  }
  let failing = false
  const todos = record('get', '/api/v1/mail/todo-suggestions', () =>
    failing
      ? new HttpResponse(null, { status: 500 })
      : HttpResponse.json({ items: [item], suggestedCount: 1, acceptedCount: 0, doneCount: 0, defaultProjectKey: 'WP' }),
  )
  const { user, queryClient } = renderMail('/mail/1?folder=todos', { handlers: [todos.handler] })
  const card = await screen.findByTestId('mail-todo-card-1')

  failing = true
  await act(() => queryClient.refetchQueries({ type: 'active' }))
  const banner = await screen.findByTestId('mail-todo-error')
  expect(banner).toHaveTextContent('할 일 제안을 다시 불러오지 못했습니다')
  expect(screen.getByTestId('mail-todo-card-1')).toBe(card)

  failing = false
  await user.click(within(banner).getByRole('button', { name: '다시 시도' }))
  await waitFor(() => expect(screen.queryByTestId('mail-todo-error')).toBeNull())
  expect(screen.getByTestId('mail-todo-card-1')).toBe(card)
})
