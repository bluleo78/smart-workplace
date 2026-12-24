// 임시보관함·예약됨의 재조회 실패(WP-3491) — 받아 둔 목록(행·빈 상태)은 그대로 두고 위에 배너로만 알리는지 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { mailDraftKeys } from '@/hooks/queries/mailDraftKeys'
import { record, renderMail } from '@/test/kits/mail/testkit-b4'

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
