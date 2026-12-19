// 메일 휴지통 「완전히 삭제」(WP-1682) — 데스크톱 화면 테스트.
// 휴지통 보기 상세의 「완전히 삭제」 → 확인 창(제목·본문·사본 안내) → 「삭제」 → POST, 결과별 토스트·상세 닫힘·목록 다시 받기,
// UIDPLUS 없음으로 기록된 서버의 비활성 + 이유 툴팁, 처리 중 연타 막기, 받은편지함 보기엔 없음을 본다.
// 데스크톱 상세에서는 ⋯ 더보기(WP-2278) 맨 끝(구분선 아래)의 메뉴 항목이다 — 누르면 메뉴가 닫히고 확인 창이 열린다.
// 휴대폰 화면(⋯ 메뉴)은 mailTrashMobile.test.tsx 가 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { PERMANENT_DELETE_UNSUPPORTED_REASON, PERMANENT_DELETE_UNSUPPORTED_SHORT, TRASH_COPY_NOTE } from '@/lib/mailTrashActions'
import { openMailMore, record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import type { MailMoveResponse, MailServerFolder, MailTrashEmptyStatus } from '@/types/mailFolder'

import { detail, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'

const LIST = '/api/v1/mail/accounts/1/messages'
const DELETE = '/api/v1/mail/accounts/1/messages/permanent-delete'
const IDLE: MailTrashEmptyStatus = { state: 'IDLE', total: null, deleted: 0, failed: 0, startedAt: null, finishedAt: null, errorCode: null, error: null }
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)))

const trashFolder = (over: Partial<MailServerFolder> = {}) => mailServerFolder({ id: 9, displayName: 'Trash', role: 'TRASH', totalCount: 132, ...over })

/**
 * 휴지통(id 9) 보기 — 메일함 목록·목록·상세·완전 삭제 요청을 기록한다. 완전히 지운 메일은 목록에서 뺀다.
 * deleteReply 로 완전 삭제 응답을 바꾼다(기본: 모두 ok). folders 는 부를 때마다 새로 계산해 「다시 받으면 바뀐다」를 흉내 낸다.
 */
function renderTrash(
  path = '/mail/1?box=9',
  opts: { deleteReply?: (ids: number[]) => Response | Promise<Response>; folders?: () => MailServerFolder[] } = {},
) {
  const deleted = new Set<number>()
  const deletes = record<{ messageIds: number[] }>('post', DELETE, ({ body }) => {
    if (opts.deleteReply) return opts.deleteReply(body.messageIds)
    body.messageIds.forEach((id) => deleted.add(id))
    return HttpResponse.json({ results: body.messageIds.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse)
  })
  const rows = [summary({ id: 10, seen: true, subject: '지운 메일' }), summary({ id: 11, seen: true, subject: '다른 메일' })]
  const lists = record('get', LIST, () => HttpResponse.json(rows.filter((m) => !deleted.has(m.id))))
  const details = record('get', '/api/v1/mail/messages/10', () =>
    deleted.has(10) ? HttpResponse.json({ message: '메일을 찾을 수 없습니다' }, { status: 404 }) : HttpResponse.json(detail({ id: 10, seen: true, subject: '지운 메일' })),
  )
  const folders = record('get', '/api/v1/mail/accounts/1/folders', () =>
    HttpResponse.json(opts.folders ? opts.folders() : [mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE' }), trashFolder()]),
  )
  const view = renderMail(path, {
    handlers: [
      deletes.handler,
      lists.handler,
      details.handler,
      http.get('/api/v1/mail/messages/11', () => HttpResponse.json(detail({ id: 11, seen: true, subject: '다른 메일' }))),
      folders.handler,
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: false }))),
      http.get('/api/v1/mail/accounts/1/trash/empty', () => HttpResponse.json(IDLE)),
      http.post('/api/v1/mail/accounts/1/folders/9/sync', () =>
        HttpResponse.json({ running: false, fetched: 0, saved: 0, seenChanged: 0, removed: 0, syncedSince: null, folderSyncedAt: null }),
      ),
    ],
  })
  return { ...view, deletes, lists, details, folders }
}

type TrashUser = ReturnType<typeof renderTrash>['user']

/** 휴지통 목록에서 메일 10 을 연다(상세의 더보기가 그려질 때까지). */
async function openDetail(user: TrashUser) {
  await user.click(await screen.findByTestId('mail-row-10'))
  await screen.findByTestId('mail-detail')
  await screen.findByTestId('mail-more')
}

/** 더보기를 열어 「완전히 삭제」 항목을 돌려준다. */
async function openItem(user: TrashUser) {
  const more = await openMailMore(user)
  return within(more).getByTestId('mail-permanent-delete')
}

/** 더보기 → 「완전히 삭제」를 눌러 확인 창을 연다. */
async function requestDelete(user: TrashUser) {
  await user.click(await openItem(user))
  return screen.findByTestId('mail-permanent-delete-confirm')
}

test('열린 메일을 완전히 삭제해 상세가 닫히면 초점이 다음 행의 열기 단추로 간다 (WP-3019)', async () => {
  const { user, deletes } = renderTrash()
  await openDetail(user)
  await user.click(await requestDelete(user).then((d) => within(d).getByTestId('mail-permanent-delete-confirm-ok')))
  await waitFor(() => expect(deletes.calls).toHaveLength(1))
  await waitFor(() => expect(screen.queryByTestId('mail-detail')).not.toBeInTheDocument())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('mail-row-open-11')))
})

test('상세 「완전히 삭제」 → 확인 창 제목·본문·사본 안내 → 「삭제」 → POST {messageIds:[10]} → 상세 닫힘·목록 다시 받음·토스트 「완전히 삭제했습니다」', async () => {
  const { user, deletes, lists, details } = renderTrash()
  await openDetail(user)
  // 되살리기는 밖에, 완전히 삭제는 더보기 맨 끝에 있다.
  expect(screen.getByTestId('mail-restore')).toBeInTheDocument()
  const button = await openItem(user)
  expect(button).toHaveTextContent('완전히 삭제')
  expect(within(screen.getByTestId('mail-more-menu')).getAllByRole('menuitem').at(-1)).toBe(button)
  await user.click(button)
  const dialog = await screen.findByTestId('mail-permanent-delete-confirm')
  expect(within(dialog).getByRole('heading')).toHaveTextContent('메일을 완전히 삭제하시겠습니까?')
  expect(dialog).toHaveTextContent('"지운 메일" 메일을 메일 서버에서도 지웁니다. 되돌릴 수 없습니다.')
  expect(within(dialog).getByTestId('delete-impact')).toHaveTextContent(TRASH_COPY_NOTE)
  const ok = within(dialog).getByTestId('mail-permanent-delete-confirm-ok')
  expect(ok).toHaveTextContent(/^삭제$/)
  expect(deletes.calls).toHaveLength(0)
  const listsBefore = lists.calls.length
  const detailsBefore = details.calls.length
  await user.click(ok)
  await waitFor(() => expect(deletes.calls).toHaveLength(1))
  expect(deletes.last().body).toEqual({ messageIds: [10] })
  expect(await screen.findByText('완전히 삭제했습니다')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-detail')).not.toBeInTheDocument())
  expect(screen.queryByTestId('mail-permanent-delete-confirm')).not.toBeInTheDocument()
  await waitFor(() => expect(lists.calls.length).toBeGreaterThan(listsBefore))
  await waitFor(() => expect(screen.queryByTestId('mail-row-10')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-row-11')).toBeInTheDocument()
  // 지운 메일의 상세를 다시 받지 않는다 — 다시 받으면 404 로 「메일을 불러오지 못했습니다」가 잠깐 보인다.
  await wait(100)
  expect(details.calls).toHaveLength(detailsBefore)
  expect(screen.queryByText('메일을 불러오지 못했습니다')).not.toBeInTheDocument()
})

test('ok=false 면 상세 그대로 + 「완전히 삭제하지 못했습니다 — 메일 서버에서 지우지 못했습니다」, 502 면 서버 message 를 붙인 토스트', async () => {
  let mode: 'perMail' | 'gateway' = 'perMail'
  const { user, deletes } = renderTrash('/mail/1?box=9', {
    deleteReply: (ids) =>
      mode === 'perMail'
        ? HttpResponse.json({ results: ids.map((id) => ({ messageId: id, ok: false, error: '메일 서버에서 지우지 못했습니다' })) } satisfies MailMoveResponse)
        : HttpResponse.json({ message: '메일 서버에 연결하지 못했습니다' }, { status: 502 }),
  })
  await openDetail(user)
  await user.click(within(await requestDelete(user)).getByTestId('mail-permanent-delete-confirm-ok'))
  expect(await screen.findByText('완전히 삭제하지 못했습니다 — 메일 서버에서 지우지 못했습니다')).toBeInTheDocument()
  expect(screen.getByTestId('mail-detail')).toBeInTheDocument()
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  // 끝나면 확인 창이 닫히고 단추가 다시 켜진다.
  await waitFor(() => expect(screen.queryByTestId('mail-permanent-delete-confirm')).not.toBeInTheDocument())
  expect(await openItem(user)).not.toHaveAttribute('aria-disabled', 'true')
  await user.keyboard('{Escape}')

  mode = 'gateway'
  await user.click(within(await requestDelete(user)).getByTestId('mail-permanent-delete-confirm-ok'))
  expect(await screen.findByText('완전히 삭제하지 못했습니다 — 메일 서버에 연결하지 못했습니다')).toBeInTheDocument()
  expect(deletes.calls).toHaveLength(2)
  expect(screen.getByTestId('mail-detail')).toBeInTheDocument()
})

test('permanentDeleteUnsupported 면 「완전히 삭제」·「휴지통 비우기」 둘 다 disabled, 포커스하면 이유 툴팁 글자 그대로', async () => {
  const { user, deletes } = renderTrash('/mail/1?box=9', {
    folders: () => [trashFolder({ permanentDeleteUnsupported: true })],
  })
  const empty = await screen.findByTestId('mail-trash-empty')
  await waitFor(() => expect(empty).toBeDisabled())
  expect(screen.getByTestId('mail-trash-empty-text')).toHaveTextContent('이 메일 서버는 완전히 삭제를 지원하지 않습니다')
  await openDetail(user)
  // 더보기 항목은 꺼지고, 꺼진 메뉴 항목에는 툴팁이 없어 항목 안에 짧은 이유 글을 둔다.
  const item = await openItem(user)
  expect(item).toHaveAttribute('aria-disabled', 'true')
  expect(within(item).getByTestId('mail-permanent-delete-unsupported')).toHaveTextContent(PERMANENT_DELETE_UNSUPPORTED_SHORT)
  await user.keyboard('{Escape}')
  fireEvent.focus(screen.getByTestId('mail-trash-empty-reason'))
  expect(await screen.findByRole('tooltip')).toHaveTextContent(PERMANENT_DELETE_UNSUPPORTED_REASON)
  expect(deletes.calls).toHaveLength(0)
})

test('모름 상태에서 400 PERMANENT_DELETE_UNSUPPORTED → 메일함 목록을 다시 받고 단추가 비활성으로 바뀐다', async () => {
  // 서버가 막은 뒤에는 메일함 목록이 미지원으로 기록된다.
  let blocked = false
  const { user, folders } = renderTrash('/mail/1?box=9', {
    deleteReply: () => {
      blocked = true
      return HttpResponse.json(
        { message: '이 메일 서버는 완전히 삭제를 지원하지 않습니다', errors: { code: 'PERMANENT_DELETE_UNSUPPORTED' } },
        { status: 400 },
      )
    },
    folders: () => [trashFolder({ permanentDeleteUnsupported: blocked })],
  })
  await openDetail(user)
  const button = await openItem(user)
  expect(button).not.toHaveAttribute('aria-disabled', 'true')
  const foldersBefore = folders.calls.length
  await user.click(button)
  await user.click(within(await screen.findByTestId('mail-permanent-delete-confirm')).getByTestId('mail-permanent-delete-confirm-ok'))
  expect(await screen.findByText('완전히 삭제하지 못했습니다 — 이 메일 서버는 완전히 삭제를 지원하지 않습니다')).toBeInTheDocument()
  await waitFor(() => expect(folders.calls.length).toBeGreaterThan(foldersBefore))
  await waitFor(() => expect(screen.getByTestId('mail-trash-empty')).toBeDisabled())
  // 메뉴를 열어 본 뒤 그 메뉴를 Esc 로 닫는다 — 메뉴가 없을 때의 Esc 는 상세를 닫으므로(WP-3022) 열기 전에 누르지 않는다.
  await waitFor(async () => {
    const disabled = (await openItem(user)).getAttribute('aria-disabled')
    await user.keyboard('{Escape}')
    expect(disabled).toBe('true')
  })
})

test('처리 중에는 「완전히 삭제」가 비활성이고 확인을 두 번 눌러도 요청은 1회', async () => {
  // 응답을 붙잡아 처리 중 상태를 본다.
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  const { user, deletes } = renderTrash('/mail/1?box=9', {
    deleteReply: async (ids) => {
      await held
      return HttpResponse.json({ results: ids.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse)
    },
  })
  await openDetail(user)
  const dialog = await requestDelete(user)
  const ok = within(dialog).getByTestId('mail-permanent-delete-confirm-ok')
  // 같은 틱에 두 번 — 다시 그리기 전이라 disabled 가 아직 없다. 처리기의 막기가 없으면 요청이 두 번 나간다.
  act(() => {
    ok.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    ok.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  // 처리 중 — 확인 창은 열린 채 확인 단추가 꺼지고, 상세 단추도 꺼진다.
  await waitFor(() => expect(ok).toBeDisabled())
  expect(screen.getByTestId('mail-permanent-delete-confirm')).toBeInTheDocument()
  await waitFor(() => expect(deletes.calls).toHaveLength(1))
  await wait(50)
  expect(deletes.calls).toHaveLength(1)
  release()
  expect(await screen.findByText('완전히 삭제했습니다')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('mail-permanent-delete-confirm')).not.toBeInTheDocument())
  expect(deletes.calls).toHaveLength(1)
})

test('처리 중 더보기의 「완전히 삭제」는 스피너 + 비활성이고, 끝나면(실패) 다시 켜진다', async () => {
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  // 실패(ok=false)로 끝나 상세가 남게 한다 — 처리가 끝난 뒤 항목이 다시 켜지는지 보려는 것.
  const { user, deletes } = renderTrash('/mail/1?box=9', {
    deleteReply: async (ids) => {
      await held
      return HttpResponse.json({ results: ids.map((id) => ({ messageId: id, ok: false, error: '실패' })) } satisfies MailMoveResponse)
    },
  })
  await openDetail(user)
  await user.click(within(await requestDelete(user)).getByTestId('mail-permanent-delete-confirm-ok'))
  await waitFor(() => expect(deletes.calls).toHaveLength(1))
  // 확인 창이 열린 채로는 메뉴를 못 누르니 창을 닫고(처리는 계속) 더보기를 다시 연다.
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('mail-permanent-delete-confirm')).not.toBeInTheDocument())
  const pending = await openItem(user)
  expect(pending).toHaveAttribute('aria-disabled', 'true')
  expect(pending.querySelector('svg.lucide-loader-circle')).not.toBeNull()
  await user.keyboard('{Escape}')
  release()
  await waitFor(async () => {
    const item = await openItem(user)
    expect(item).not.toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Escape}')
  })
})

test('처리 중 확인 창을 닫고 다른 메일을 열었으면, 지워진 뒤에도 지금 연 메일의 상세는 닫지 않는다', async () => {
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  const { user } = renderTrash('/mail/1?box=9', {
    deleteReply: async (ids) => {
      await held
      return HttpResponse.json({ results: ids.map((id) => ({ messageId: id, ok: true, error: null })) } satisfies MailMoveResponse)
    },
  })
  await openDetail(user)
  await user.click(within(await requestDelete(user)).getByTestId('mail-permanent-delete-confirm-ok'))
  await waitFor(() => expect(screen.getByTestId('mail-permanent-delete-confirm-ok')).toBeDisabled())
  // 응답을 기다리는 동안 확인 창을 닫고 다른 메일(11)을 연다.
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('mail-permanent-delete-confirm')).not.toBeInTheDocument())
  await user.click(screen.getByTestId('mail-row-11'))
  await waitFor(() => expect(within(screen.getByTestId('mail-detail')).getByText('다른 메일')).toBeInTheDocument())

  release()
  expect(await screen.findByText('완전히 삭제했습니다')).toBeInTheDocument()
  await wait(50)
  // 지운 메일(10)이 아니라 지금 연 메일(11)이라 상세는 그대로 열려 있다.
  expect(screen.getByTestId('mail-detail')).toBeInTheDocument()
  expect(within(screen.getByTestId('mail-detail')).getByText('다른 메일')).toBeInTheDocument()
  expect(window.location.search).toContain('messageId=11')
})

test('받은편지함 보기에는 「완전히 삭제」·비우기 줄이 없다', async () => {
  const { user } = renderMail('/mail/1', {
    messages: [summary({ id: 10, seen: true })],
    handlers: [
      http.get('/api/v1/mail/messages/10', () => HttpResponse.json(detail({ id: 10, seen: true }))),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json([trashFolder()])),
    ],
  })
  await user.click(await screen.findByTestId('mail-row-10'))
  await screen.findByTestId('mail-detail')
  expect(screen.getByTestId('mail-trash')).toBeInTheDocument()
  await openMailMore(user)
  expect(screen.queryByTestId('mail-permanent-delete')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-trash-empty-row')).not.toBeInTheDocument()
})
