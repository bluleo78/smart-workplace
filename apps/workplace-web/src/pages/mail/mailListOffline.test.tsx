// 메일 목록 끝에 연결이 끊긴 채 닿는 화면 테스트(WP-3401) — 받을 메일이 남았는데 못 받은 목록이 다 본 목록처럼 보이지 않는지 본다.
// 목록 끝은 두 갈래다: 로컬 다음 쪽(무한 쿼리)과 서버 「이전 메일」(mutation). 끊김은 onlineManager 로 만든다 — MSW 는 끊긴 동안에도
// 답하므로 「요청 0번」이 곧 요청을 보내지 않았다는 확인이다(조회는 TanStack 이 멈추고, 이전 메일 요청은 훅이 들고 있는다).
import { onlineManager } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'

import { MAIL_CONNECT_ACCOUNT_LABEL, MAIL_NO_ACCOUNT_TITLE, MAIL_PAUSED_DESCRIPTION } from '@/components/mail/mailEmptyCopy'
import { LIST_PAUSED_LABEL, NEXT_PAGE_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { MAIL_PAGE_SIZE } from '@/lib/mailListPages'
import { controlIntersection } from '@/test/kits/layout'
import { record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import { gate, showElementsWithin } from '@/test/loadErrorRetry'
import { settleAbsence } from '@/test/nextFrames'
import { controlOnline, pausedAnnounced, pausedStatuses, reachEnd } from '@/test/offline'
import type { MailTodoList } from '@/types/mailTodo'

import { detail, mailAccount, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'

const LIST = '/api/v1/mail/accounts/1/messages'
const OLDER = `${LIST}/older`
const RETRY_LABEL = '이전 메일을 가져오지 못했습니다 — 다시 시도'
const olderDone = { running: false, fetched: 0, saved: 0, syncedSince: null, hasMore: false }

const { goOffline, goOnline } = controlOnline()

// 목록 끝에 닿는 때를 테스트가 정한다 — 끊은 뒤에 닿아야 하므로 저절로 알리지 않는다.
let io: ReturnType<typeof controlIntersection>
beforeEach(() => {
  io = controlIntersection()
})

/** 목록 끝 푸터와 읽기 도구 안내(status)가 함께 끊김을 알리는지. */
async function expectPausedNotice() {
  await waitFor(() => expect(screen.getByTestId('mail-list-end')).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL))
  expect(pausedAnnounced()).toBe(true)
}

const shortList = [summary({ id: 11, subject: '점심 메뉴' })]

test('끊긴 채 목록 끝에 닿으면 다음 쪽을 못 받았다고 알리고, 다시 연결되면 이어 받는다(WP-3401)', async () => {
  const firstPage = Array.from({ length: MAIL_PAGE_SIZE }, (_, i) => summary({ id: 1000 - i, subject: `메일 ${i}` }))
  const list = record('get', LIST, (_call, count) =>
    HttpResponse.json(count === 1 ? firstPage : [summary({ id: 1, subject: '다음 쪽 첫 메일' })]))
  renderMail('/mail/1', { handlers: [list.handler] })
  await screen.findByTestId('mail-row-1000')

  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()
  expect(list.calls).toHaveLength(1)

  goOnline()
  await waitFor(() => expect(list.calls).toHaveLength(2))
  await waitFor(() => expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull())
  expect(await screen.findByTestId('mail-row-1')).toBeInTheDocument()
})

test('끊긴 채 이전 메일을 가져올 차례가 되면 알리고, 다시 연결되면 서버에 한 번 묻는다(WP-3401)', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderDone))
  renderMail('/mail/1', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')

  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()
  expect(olders.calls).toHaveLength(0)

  goOnline()
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  expect(olders.calls).toHaveLength(1)
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
})

test('이전 메일을 요청한 뒤 목록을 다시 받다 끊기면 「불러오는 중…」 대신 끊김을 알린다(WP-3401)', async () => {
  const { promise, release } = gate()
  // 두 번째 목록 조회(이전 메일 요청 뒤 다시 받기)를 붙잡아, 온라인에서 시작한 조회가 도중에 끊기게 한다.
  const list = record('get', LIST, async (_call, count) => {
    if (count !== 2) return HttpResponse.json(shortList)
    await promise
    return HttpResponse.error()
  })
  const olders = record('post', OLDER, () => new HttpResponse(null, { status: 500 }))
  // 재시도가 있어야 실패한 조회가 끝나지 않고 멈춘다(운영도 네트워크 오류를 한 번 더 부른다).
  renderMail('/mail/1', { handlers: [list.handler, olders.handler], queryRetry: 1 })
  await screen.findByTestId('mail-row-11')
  await reachEnd(io, 'mail-list-end')
  await waitFor(() => expect(list.calls).toHaveLength(2))

  goOffline()
  release()
  // 재시도 대기(1초)가 지난 뒤에 멈춘다.
  await waitFor(() => expect(screen.getByTestId('mail-list-end')).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL), { timeout: 4000 })
  await expectPausedNotice()

  goOnline()
  await waitFor(() => expect(screen.getByTestId('mail-list-end')).toHaveTextContent(RETRY_LABEL), { timeout: 4000 })
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
}, 15_000)

test('이전 메일 요청이 끊겨 실패하면 「불러오는 중…」에 남지 않고 다시 시도를 보인다(WP-3401)', async () => {
  const { promise, release } = gate()
  const olders = record('post', OLDER, async () => {
    await promise
    return HttpResponse.error()
  })
  renderMail('/mail/1', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  await reachEnd(io, 'mail-list-end')
  await waitFor(() => expect(olders.calls).toHaveLength(1))

  goOffline()
  release()
  await waitFor(() => expect(screen.getByTestId('mail-list-end')).toHaveTextContent(RETRY_LABEL))
  expect(screen.getByTestId('mail-list-end')).not.toHaveTextContent('불러오는 중…')
})

test('이전 메일 다시 시도를 끊긴 채 누르면 같은 버튼이 끊김을 알리고, 다시 연결되면 이어 받는다(WP-3401)', async () => {
  const olders = record('post', OLDER, (_call, count) =>
    count === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(olderDone))
  const { user } = renderMail('/mail/1', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  await reachEnd(io, 'mail-list-end')
  const retry = await within(await screen.findByTestId('mail-list-end')).findByRole('button', { name: RETRY_LABEL })

  goOffline()
  await user.click(retry)
  await expectPausedNotice()
  expect(within(screen.getByTestId('mail-list-end')).getByRole('button', { name: NEXT_PAGE_PAUSED_LABEL })).toBe(retry)
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  expect(document.activeElement).toBe(retry)
  expect(olders.calls).toHaveLength(1)

  goOnline()
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  expect(olders.calls).toHaveLength(2)
})

// ── 끊긴 동안 보기를 옮길 때 — 이전 메일 요청은 자기를 만든 계정·폴더의 것이다 ──

/** 요청 기록의 폴더 — 어느 보기의 이전 메일을 물었는지. */
const folders = (calls: { url: URL }[]) => calls.map((c) => c.url.searchParams.get('folder'))

test('끊긴 채 요청한 뒤 계정을 옮기면 다시 연결돼도 그 요청은 원래 계정으로 간다(WP-3401)', async () => {
  const first = record('post', OLDER, () => HttpResponse.json(olderDone))
  const second = record('post', '/api/v1/mail/accounts/2/messages/older', () => HttpResponse.json(olderDone))
  const { user, location } = renderMail('/mail/1', {
    accounts: [mailAccount({ id: 1, emailAddress: 'me@example.com' }), mailAccount({ id: 2, emailAddress: 'work@example.com' })],
    messages: shortList,
    handlers: [first.handler, second.handler],
  })
  await screen.findByTestId('mail-row-11')
  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()

  await user.click(screen.getByTestId('mail-account-switcher'))
  await user.click(await screen.findByTestId('mail-account-2'))
  await waitFor(() => expect(location()).toBe('/mail/2'))

  goOnline()
  await waitFor(() => expect(first.calls.length + second.calls.length).toBeGreaterThan(0))
  expect(second.calls).toHaveLength(0)
  expect(first.calls).toHaveLength(1)
})

test('끊긴 채 요청한 뒤 다음 쪽이 있는 폴더로 옮기면 그 폴더에는 아무 안내가 없고, 돌아오면 다시 알린다(WP-3401)', async () => {
  const sentPage = Array.from({ length: MAIL_PAGE_SIZE }, (_, i) => summary({ id: 2000 - i, subject: `보낸 메일 ${i}` }))
  const list = record('get', LIST, ({ url }) => HttpResponse.json(url.searchParams.get('folder') === 'SENT' ? sentPage : shortList))
  const olders = record('post', OLDER, () => HttpResponse.json(olderDone))
  const { user, queryClient } = renderMail('/mail/1?category=all', { handlers: [list.handler, olders.handler] })
  await screen.findByTestId('mail-row-11')
  await user.click(screen.getByTestId('mail-folder-sent'))
  await screen.findByTestId('mail-row-2000')
  await user.click(screen.getByTestId('mail-folder-inbox'))
  await screen.findByTestId('mail-row-11')
  // 보낸편지함 목록을 낡음으로 표시 — 시간이 지난 뒤 돌아간 것처럼 다시 받기가 걸리고, 끊겨 있어 멈춘다.
  await act(() =>
    queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[0] === 'mail-messages' && q.queryKey.includes('SENT'),
      refetchType: 'none',
    }),
  )
  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()

  await user.click(screen.getByTestId('mail-folder-sent'))
  await screen.findByTestId('mail-row-2000')
  expect(screen.getByTestId('mail-list-end')).not.toHaveTextContent('불러오는 중…')
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()

  await user.click(screen.getByTestId('mail-folder-inbox'))
  await screen.findByTestId('mail-row-11')
  await expectPausedNotice()
})

test('끊긴 채 두 폴더에서 차례로 요청하면 다시 연결될 때 지금 폴더만 한 번 묻는다(WP-3401)', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderDone))
  const { user } = renderMail('/mail/1?category=all', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  await user.click(screen.getByTestId('mail-folder-sent'))
  await screen.findByTestId('mail-row-11')
  await user.click(screen.getByTestId('mail-folder-inbox'))
  await screen.findByTestId('mail-row-11')
  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()

  await user.click(screen.getByTestId('mail-folder-sent'))
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()

  goOnline()
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  expect(folders(olders.calls)).toEqual(['SENT'])
})

test('다른 폴더에서 새로 요청해도 먼저 보낸 요청의 결과는 그 폴더에 남는다(WP-3401)', async () => {
  const { promise, release } = gate()
  const olders = record('post', OLDER, async ({ url }) => {
    if (url.searchParams.get('folder') === 'INBOX') await promise
    return HttpResponse.json(olderDone)
  })
  const { user } = renderMail('/mail/1?category=all', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  await reachEnd(io, 'mail-list-end')
  await waitFor(() => expect(olders.calls).toHaveLength(1))

  await user.click(screen.getByTestId('mail-folder-sent'))
  await reachEnd(io, 'mail-list-end')
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  release()
  // 받은편지함으로 돌아오면 「더 이전 메일 없음」이 이미 적혀 있어 다시 묻지 않는다.
  await user.click(screen.getByTestId('mail-folder-inbox'))
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  expect(folders(olders.calls)).toEqual(['INBOX', 'SENT'])
})

test('같은 받은편지함 요청이 멈춰 있어도 다음 쪽이 있는 보기는 「불러오는 중…」 없이 자기 다음 쪽을 받는다(WP-3401)', async () => {
  // 「업무」와 「전체」는 목록은 따로지만 이전 메일 폴더(INBOX)가 같다 — 업무는 짧고 전체는 다음 쪽이 있다.
  const allPage = Array.from({ length: MAIL_PAGE_SIZE }, (_, i) => summary({ id: 3000 - i, subject: `전체 메일 ${i}` }))
  const nextPage = [summary({ id: 1, subject: '전체 다음 쪽 첫 메일' })]
  const list = record('get', LIST, ({ url }) => {
    if (url.searchParams.get('category')) return HttpResponse.json(shortList)
    return HttpResponse.json(url.searchParams.has('beforeId') ? nextPage : allPage)
  })
  const olders = record('post', OLDER, () => HttpResponse.json(olderDone))
  const { user } = renderMail('/mail/1', { handlers: [list.handler, olders.handler] })
  await screen.findByTestId('mail-row-11')
  await user.click(screen.getByTestId('mail-folder-inbox'))
  await screen.findByTestId('mail-row-3000')
  await user.click(screen.getByTestId('mail-filter-category-업무'))
  await screen.findByTestId('mail-row-11')
  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()

  await user.click(screen.getByTestId('mail-folder-inbox'))
  await screen.findByTestId('mail-row-3000')
  expect(screen.getByTestId('mail-list-end')).not.toHaveTextContent('불러오는 중…')
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()

  goOnline()
  expect(await screen.findByTestId('mail-row-1')).toBeInTheDocument()
})

// ── 멈춘 이전 메일 요청은 훅이 들고 있다 — TanStack 의 멈춘 mutation 이 아니다 ──

test('다시 연결된 뒤 이전 메일 응답이 늦어도 다른 화면의 멈춘 조회는 먼저 끝난다(WP-3401)', async () => {
  const { promise, release } = gate()
  const olders = record('post', OLDER, async () => {
    await promise
    return HttpResponse.json(olderDone)
  })
  const { queryClient } = renderMail('/mail/1', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()
  // 다른 화면의 조회 — 끊겨 있어 멈춘다.
  const other = vi.fn(async () => '다른 화면')
  void queryClient.prefetchQuery({ queryKey: ['other-screen'], queryFn: other })
  expect(queryClient.getQueryState(['other-screen'])?.fetchStatus).toBe('paused')

  goOnline()
  await waitFor(() => expect(olders.calls).toHaveLength(1))
  // 이전 메일 응답은 아직 붙잡혀 있다.
  await waitFor(() => expect(queryClient.getQueryData(['other-screen'])).toBe('다른 화면'))
  release()
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  expect(olders.calls).toHaveLength(1)
})

test('끊김·연결이 빠르게 오가도 들고 있던 이전 메일 요청은 한 번만 나간다(WP-3401)', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderDone))
  renderMail('/mail/1', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()

  act(() => {
    onlineManager.setOnline(true)
    onlineManager.setOnline(false)
    onlineManager.setOnline(true)
  })
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  await settleAbsence()
  expect(olders.calls).toHaveLength(1)
})

test('끊긴 채 요청하고 메일 목록 화면을 떠나면 다시 연결돼도 보내지 않는다(WP-3401)', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderDone))
  const { user, location } = renderMail('/mail/1', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  goOffline()
  await reachEnd(io, 'mail-list-end')
  await expectPausedNotice()

  // 앱 안에서 임시보관함으로 — 메일 목록 화면이 내려간다(QueryClient 는 그대로).
  await user.click(screen.getByTestId('mail-folder-drafts'))
  await waitFor(() => expect(location()).toContain('folder=drafts'))
  goOnline()
  await settleAbsence()
  expect(olders.calls).toHaveLength(0)
})

test('끊긴 동안 조용한 재시도가 돌아도 「준비하는 중」은 그대로이고, 다시 연결되면 한 번만 묻는다(WP-3401)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  onTestFinished(() => void vi.useRealTimers())
  const olders = record('post', OLDER, (_call, count) =>
    HttpResponse.json(count === 1 ? { ...olderDone, running: true, hasMore: true } : olderDone))
  renderMail('/mail/1', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  await reachEnd(io, 'mail-list-end')
  expect(await screen.findByTestId('mail-list-older-waiting')).toBeInTheDocument()

  goOffline()
  // 30초 뒤 타이머 재시도 — 끊겨 있어 보내지 않고 들고 있는다.
  await act(() => vi.advanceTimersByTimeAsync(70_000))
  expect(screen.getByTestId('mail-list-older-waiting')).toHaveTextContent('이전 메일을 준비하는 중입니다')
  expect(screen.queryByText('불러오는 중…')).toBeNull()
  expect(olders.calls).toHaveLength(1)

  goOnline()
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(5_000))
  expect(olders.calls).toHaveLength(2)
})

test('이전 메일 요청이 도는 중 다른 폴더에서도 요청하고 돌아와도 같은 요청을 겹쳐 보내지 않는다(WP-3401)', async () => {
  const { promise, release } = gate()
  const olders = record('post', OLDER, async () => {
    await promise
    return HttpResponse.json(olderDone)
  })
  const { user } = renderMail('/mail/1?category=all', { messages: shortList, handlers: [olders.handler] })
  await screen.findByTestId('mail-row-11')
  await reachEnd(io, 'mail-list-end')
  await waitFor(() => expect(olders.calls).toHaveLength(1))
  await user.click(screen.getByTestId('mail-folder-sent'))
  await reachEnd(io, 'mail-list-end')
  await waitFor(() => expect(olders.calls).toHaveLength(2))

  await user.click(screen.getByTestId('mail-folder-inbox'))
  // 받은편지함 요청은 아직 도는 중 — 목록 끝에 다시 닿아도 기다리기만 한다.
  await waitFor(() => expect(screen.getByTestId('mail-list-end')).toHaveTextContent('불러오는 중…'))
  await reachEnd(io, 'mail-list-end')
  await settleAbsence()
  expect(folders(olders.calls)).toEqual(['INBOX', 'SENT'])

  release()
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  expect(olders.calls).toHaveLength(2)
})

test('다음 쪽 다시 시도가 끊겨 멈춘 채 다른 폴더에 다녀와도 끊김 안내가 남는다(WP-3401)', async () => {
  const firstPage = Array.from({ length: MAIL_PAGE_SIZE }, (_, i) => summary({ id: 1000 - i, subject: `메일 ${i}` }))
  let nextCalls = 0
  const list = record('get', LIST, ({ url }) => {
    if (url.searchParams.get('folder') === 'SENT') return HttpResponse.json(shortList)
    if (!url.searchParams.has('beforeId')) return HttpResponse.json(firstPage)
    nextCalls++
    return nextCalls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([summary({ id: 1, subject: '다음 쪽 첫 메일' })])
  })
  const { user } = renderMail('/mail/1?category=all', { handlers: [list.handler] })
  await screen.findByTestId('mail-row-1000')
  // 보낸편지함을 먼저 받아 둔다 — 끊긴 뒤에도 옮겨 갈 수 있게.
  await user.click(screen.getByTestId('mail-folder-sent'))
  await screen.findByTestId('mail-row-11')
  await user.click(screen.getByTestId('mail-folder-inbox'))
  await screen.findByTestId('mail-row-1000')
  await reachEnd(io, 'mail-list-end')
  const retry = await within(screen.getByTestId('mail-list-end')).findByRole('button', { name: '불러오지 못했습니다 — 다시 시도' })
  goOffline()
  await user.click(retry)
  await expectPausedNotice()

  await user.click(screen.getByTestId('mail-folder-sent'))
  await screen.findByTestId('mail-row-11')
  await user.click(screen.getByTestId('mail-folder-inbox'))
  await screen.findByTestId('mail-row-1000')
  await expectPausedNotice()

  goOnline()
  expect(await screen.findByTestId('mail-row-1')).toBeInTheDocument()
  expect(nextCalls).toBe(2)
})

// ── 받은 적 없는 목록을 끊긴 채 열 때(WP-3473) ──

/** 받은 적 없는 보기가 「없음」으로 보이는 빈 화면들. */
const EMPTY_STATES = ['mail-list-empty', 'mail-category-empty', 'mail-needsreply-empty', 'mail-view-empty']

/** 첫 목록을 못 받은 채 끊겼다고 본문과 읽기 도구(status)가 함께 알리고, 빈 화면·목록 끝은 없는지. */
function expectFirstListPaused() {
  expect(screen.getByTestId('mail-list-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(true)
  for (const id of EMPTY_STATES) expect(screen.queryByTestId(id)).toBeNull()
  // 목록 끝이 없으니 이전 메일을 요청하지도, 그 끊김 문구를 읽지도 않는다.
  expect(screen.queryByTestId('mail-list-end')).toBeNull()
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
  expect(screen.queryByText('불러오는 중…')).toBeNull()
}

test.each([
  ['보낸편지함', 'mail-folder-sent'],
  ['분류 업무', 'mail-filter-category-업무'],
  ['회신필요 보기', 'mail-filter-needsreply'],
])('끊긴 채 받은 적 없는 %s 를 열면 빈 화면 대신 끊김을 알리고, 다시 연결되면 받는다(WP-3473)', async (_name, entry) => {
  const list = record('get', LIST, (_call, count) =>
    HttpResponse.json(count === 1 ? shortList : [summary({ id: 77, subject: '그 보기의 메일' })]))
  const olders = record('post', OLDER, () => HttpResponse.json(olderDone))
  const counts = http.get('/api/v1/mail/accounts/:id/unread-counts', () => HttpResponse.json(unreadCounts({ needsReply: 1 })))
  const { user } = renderMail('/mail/1?category=all', { handlers: [list.handler, olders.handler, counts] })
  await screen.findByTestId('mail-row-11')
  const link = await screen.findByTestId(entry)

  goOffline()
  await user.click(link)
  await screen.findByTestId('mail-list-error')
  expectFirstListPaused()
  await settleAbsence()
  expect(olders.calls).toHaveLength(0)

  goOnline()
  expect(await screen.findByTestId('mail-row-77')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-list-error')).toBeNull()
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

/** 서버 메일함 하나(id 5)와, 열면 나가는 자동 가져오기 — 끊긴 동안에는 다시 연결된 뒤에 도착한다. */
function serverBoxHandlers() {
  const box = mailServerFolder({ id: 5, displayName: '프로젝트', folderSyncedAt: new Date().toISOString() })
  return [
    http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json([box])),
    http.post('/api/v1/mail/accounts/1/folders/5/sync', () => HttpResponse.json({ running: false, fetched: 0, saved: 0 })),
  ]
}

test('끊긴 채 받은 적 없는 서버 메일함을 열면 「가져오는 중」 대신 끊김을 알린다(WP-3473)', async () => {
  const list = record('get', LIST, ({ url }) =>
    HttpResponse.json(url.searchParams.has('folderId') ? [summary({ id: 77, subject: '보관한 메일' })] : shortList))
  const { user } = renderMail('/mail/1', {
    handlers: [
      list.handler,
      ...serverBoxHandlers(),
    ],
  })
  await screen.findByTestId('mail-row-11')
  const link = await screen.findByTestId('mail-box-5')

  goOffline()
  await user.click(link)
  await waitFor(() => expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(screen.getByTestId('mail-box-empty')).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(screen.queryByText('메일함을 가져오는 중…')).toBeNull()
  expect(screen.getByTestId('mail-box-refresh')).toBeDisabled()
  expect(screen.getByTestId('mail-box-older')).toBeDisabled()

  goOnline()
  expect(await screen.findByTestId('mail-row-77')).toBeInTheDocument()
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

test('서버 메일함 첫 목록이 실패한 뒤 끊긴 채 다시 시도해도 배너의 같은 단추와 초점이 남는다(WP-3473)', async () => {
  // 다시 연결한 뒤의 응답은 붙잡아 받는 동안을 본다(그 전에는 자동 가져오기 뒤의 재조회도 바로 답한다).
  const second = gate()
  let holding = false
  const list = record('get', LIST, async ({ url }) => {
    if (!url.searchParams.has('folderId')) return HttpResponse.json(shortList)
    if (holding) await second.promise
    return new HttpResponse(null, { status: 500 })
  })
  const { user } = renderMail('/mail/1?box=5', {
    handlers: [
      list.handler,
      ...serverBoxHandlers(),
    ],
  })
  const retry = within(await screen.findByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(within(screen.getByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(retry).toHaveFocus()
  // 배너도 빈 화면과 같은 끊김으로 말하고, 눌리지 않는다. 읽기는 status 가 맡아 alert 가 아니다.
  const banner = screen.getByTestId('mail-list-error')
  expect(banner).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(banner).not.toHaveTextContent('목록을 불러오지 못했습니다')
  expect(banner).not.toHaveAttribute('role')
  expect(banner.querySelector('.text-destructive')).toBeNull()
  expect(retry).toHaveAttribute('aria-disabled', 'true')

  // 다시 연결돼 받는 동안 — 실패 문구·alert 로 돌아가지 않는다. 받기가 실패로 끝나면 그때 실패를 말한다.
  holding = true
  goOnline()
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  expect(banner).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(banner).not.toHaveAttribute('role')
  expect(retry).toHaveFocus()
  second.release()
  await waitFor(() => expect(banner).toHaveTextContent('목록을 불러오지 못했습니다'))
  expect(banner).toHaveAttribute('role', 'alert')
})

test('받은 적 없는 서버 메일함의 끊김은 옮기기 전부터 있던 status 노드가 읽고, 빈 화면은 겹쳐 읽지 않는다(WP-3473)', async () => {
  const { promise, release } = gate()
  const list = record('get', LIST, async ({ url }) => {
    if (!url.searchParams.has('folderId')) return HttpResponse.json(shortList)
    await promise
    return HttpResponse.json([summary({ id: 77, subject: '보관한 메일' })])
  })
  const { user } = renderMail('/mail/1', {
    handlers: [
      list.handler,
      ...serverBoxHandlers(),
    ],
  })
  await screen.findByTestId('mail-row-11')
  const link = await screen.findByTestId('mail-box-5')
  const before = screen.getAllByRole('status')

  goOffline()
  await user.click(link)
  const empty = await screen.findByTestId('mail-box-empty')
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
  const status = pausedStatuses(LIST_PAUSED_LABEL)[0]
  expect(before).toContain(status)
  expect(within(empty).queryByRole('status')).toBeNull()

  goOnline()
  // 받는 동안에도 같은 안내가 남고(다른 보기의 첫 목록과 같은 규칙), 멈춘 것이 아니니 status 는 비운다.
  await waitFor(() => expect(status.textContent).toBe(''))
  expect(screen.getByTestId('mail-box-empty')).toBe(empty)
  expect(empty).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(within(empty).queryByRole('status')).toBeNull()
  release()
  expect(await screen.findByTestId('mail-row-77')).toBeInTheDocument()
})

test('끊긴 채 연 메일을 닫으면 초점이 다시 시도에 남고, 다시 연결되면 목록으로 이어진다(WP-3473)', async () => {
  showElementsWithin('[data-testid="mail-list"]')
  const message = http.get('/api/v1/mail/messages/11', () => HttpResponse.json(detail({ id: 11, subject: '점심 메뉴', seen: true })))
  // 다시 연결한 뒤의 목록 응답은 붙잡는다 — 실제 요청처럼 받는 중이 한 번 그려지게.
  const { promise, release } = gate()
  const list = record('get', LIST, async (_call, count) => {
    if (count > 1) await promise
    return HttpResponse.json(shortList)
  })
  const { user, location } = renderMail('/mail/1?messageId=11', { handlers: [message, list.handler] })
  await screen.findByRole('heading', { name: '점심 메뉴' })
  await screen.findByTestId('mail-row-11')

  goOffline()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(location()).not.toContain('messageId'))
  const retry = within(await screen.findByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })
  await waitFor(() => expect(retry).toHaveFocus())

  goOnline()
  // 받는 동안 — 같은 단추에 초점이 남아 있다. 끝나면 목록으로 이어진다.
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  expect(retry).toHaveFocus()
  release()
  await screen.findByTestId('mail-row-11')
  await waitFor(() => expect(screen.getByTestId('mail-list')).toContainElement(document.activeElement as HTMLElement))
})

test('끊긴 채 서버 메일함의 메일을 닫아도 다시 연결돼 목록을 받으면 그 행으로 초점이 간다(WP-3473)', async () => {
  showElementsWithin('[data-testid="mail-list"]')
  const first = gate()
  const list = record('get', LIST, async () => {
    await first.promise
    return HttpResponse.json(shortList)
  })
  goOffline()
  const { user, location } = renderMail('/mail/1?box=5&messageId=11', {
    handlers: [
      list.handler,
      http.get('/api/v1/mail/messages/11', () => HttpResponse.json(detail({ id: 11, subject: '점심 메뉴', seen: true }))),
      ...serverBoxHandlers(),
    ],
  })
  // 목록을 받은 적 없이 끊긴 동안 닫는다.
  await screen.findByTestId('mail-box-empty')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(location()).not.toContain('messageId'))
  await settleAbsence()

  goOnline()
  first.release()
  await screen.findByTestId('mail-row-11')
  await waitFor(() => expect(screen.getByTestId('mail-list')).toContainElement(document.activeElement as HTMLElement))
})

// ── 계정 목록을 받은 적 없이 끊길 때(WP-3473) ──

const ACCOUNTS = '/api/v1/mail/accounts'

/** 끊긴 동안 「계정 없음」으로 말하는 것이 본문·사이드바 어디에도 없는지. */
function expectNoAccountClaim() {
  expect(screen.queryByText(MAIL_NO_ACCOUNT_TITLE)).toBeNull()
  expect(screen.queryByText(MAIL_CONNECT_ACCOUNT_LABEL)).toBeNull()
}

test('끊긴 채 /mail 을 열면 「계정 없음」 대신 끊김을 알리고, 다시 연결되면 첫 계정 목록을 보인다(WP-3473)', async () => {
  goOffline()
  const { location } = renderMail('/mail', { messages: shortList })
  const error = await screen.findByTestId('mail-accounts-error')
  expect(error).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(error).not.toHaveAttribute('role')
  expect(within(error).getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-disabled', 'true')
  const sidebar = screen.getByTestId('mail-sidebar-accounts-error')
  expect(sidebar).toHaveTextContent(LIST_PAUSED_LABEL)
  // 읽는 곳은 본문의 status 하나뿐이다.
  expect(sidebar).not.toHaveAttribute('role')
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
  expectNoAccountClaim()

  goOnline()
  expect(await screen.findByTestId('mail-row-11')).toBeInTheDocument()
  expect(location()).toMatch(/^\/mail\/1/)
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

test('끊긴 채 /mail?folder=drafts 를 열면 주소를 그대로 두고 끊김을 알린다(WP-3473)', async () => {
  goOffline()
  const { location } = renderMail('/mail?folder=drafts')
  expect(await screen.findByTestId('mail-accounts-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  await settleAbsence()
  expect(location()).toBe('/mail?folder=drafts')
  expectNoAccountClaim()
})

test('끊긴 채 /mail/1 을 처음 열면 사이드바가 「없음」을 말하지 않고, 다시 연결해 받는 동안 목록 안내와 초점이 남는다(WP-3473)', async () => {
  showElementsWithin('[data-testid="mail-list"]')
  const { promise, release } = gate()
  const accounts = http.get(ACCOUNTS, async () => {
    await promise
    return HttpResponse.json([mailAccount({ id: 1 })])
  })
  const listGate = gate()
  const list = record('get', LIST, async () => {
    await listGate.promise
    return HttpResponse.json(shortList)
  })
  goOffline()
  renderMail('/mail/1', { handlers: [accounts, list.handler] })
  const retry = within(await screen.findByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })
  expect(screen.getByTestId('mail-sidebar-accounts-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  expectNoAccountClaim()
  act(() => retry.focus())

  goOnline()
  // 계정 응답은 아직 붙잡혀 있다 — 본문을 「불러오는 중…」으로 갈아 끼우지 않고, 사이드바도 끊김 안내를 남긴다.
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  expect(retry).toHaveFocus()
  listGate.release()
  await screen.findByTestId('mail-row-11')
  expect(screen.getByTestId('mail-sidebar-accounts-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  expectNoAccountClaim()
  await waitFor(() => expect(screen.getByTestId('mail-list')).toContainElement(document.activeElement as HTMLElement))

  release()
  expect(await screen.findByTestId('mail-account-switcher')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-sidebar-accounts-error')).toBeNull()
})

test('연결된 채 계정이 0개면 지금처럼 「없습니다」를 보인다(WP-3473)', async () => {
  renderMail('/mail', { accounts: [] })
  expect(await screen.findByTestId('mail-empty-accounts')).toHaveTextContent(MAIL_NO_ACCOUNT_TITLE)
  expect(screen.getByTestId('mail-no-account')).toBeInTheDocument()
})

/** 받은편지함(전체)을 받은 뒤 끊고, 받은 적 없는 보낸편지함을 열어 안내의 다시 시도를 돌려준다. */
async function openSentOffline(sent: (count: number) => Response | Promise<Response>) {
  let sentCalls = 0
  const list = record('get', LIST, ({ url }) =>
    url.searchParams.get('folder') === 'SENT' ? sent(++sentCalls) : HttpResponse.json(shortList))
  const view = renderMail('/mail/1?category=all', { handlers: [list.handler] })
  await screen.findByTestId('mail-row-11')
  goOffline()
  await view.user.click(screen.getByTestId('mail-folder-sent'))
  const retry = within(await screen.findByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })
  return { ...view, retry }
}

test('다시 연결돼 첫 목록을 받는 동안 같은 단추와 초점이 남는다(WP-3473)', async () => {
  showElementsWithin('[data-testid="mail-list"]')
  const { promise, release } = gate()
  const { retry } = await openSentOffline(async () => {
    await promise
    return HttpResponse.json([summary({ id: 77, subject: '보낸 메일' })])
  })
  act(() => retry.focus())

  goOnline()
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  const error = screen.getByTestId('mail-list-error')
  expect(error).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(within(error).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(retry).toHaveFocus()
  // 받는 중에는 오류처럼 다시 읽히지 않고, 실제로 멈춘 것이 아니니 status 도 비운다.
  expect(error).not.toHaveAttribute('role')
  expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(false)

  release()
  await screen.findByTestId('mail-row-77')
  await waitFor(() => expect(document.activeElement).not.toBe(document.body))
})

test('첫 목록이 실패한 뒤 끊긴 채 다시 시도하면 끊김을 알리고, 다시 실패하면 실패 문구로 돌아온다(WP-3473)', async () => {
  const list = record('get', LIST, () => new HttpResponse(null, { status: 500 }))
  const { user } = renderMail('/mail/1', { handlers: [list.handler] })
  const retry = within(await screen.findByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })
  expect(screen.getByTestId('mail-list-error')).toHaveTextContent('목록을 불러오지 못했습니다')

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(screen.getByTestId('mail-list-error')).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(within(screen.getByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(true)

  goOnline()
  await waitFor(() => expect(screen.getByTestId('mail-list-error')).toHaveTextContent('목록을 불러오지 못했습니다'))
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
  expect(within(screen.getByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(list.calls).toHaveLength(2)
})

test('끊긴 채 연 보기에서 이미 받은 보기로 옮기면 끊김 안내가 없다(WP-3473)', async () => {
  const { user } = await openSentOffline(() => HttpResponse.json([]))

  await user.click(screen.getByTestId('mail-folder-inbox'))
  await screen.findByTestId('mail-row-11')
  expect(screen.queryByTestId('mail-list-error')).toBeNull()
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

// ── 리뷰 후속(WP-3473) ──

test('분류를 끈 계정을 끊긴 채 열어도 다시 연결돼 목록보다 계정·안 읽은 수가 먼저 오면 안내와 초점이 남는다(WP-3473)', async () => {
  showElementsWithin('[data-testid="mail-list"]')
  const { promise, release } = gate()
  const list = record('get', LIST, async () => {
    await promise
    return HttpResponse.json(shortList)
  })
  goOffline()
  renderMail('/mail/1', {
    accounts: [mailAccount({ id: 1, classificationActive: false })],
    handlers: [
      list.handler,
      http.get('/api/v1/mail/accounts/1/unread-counts', () => HttpResponse.json(unreadCounts({ classificationActive: false }))),
    ],
  })
  const retry = within(await screen.findByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })
  act(() => retry.focus())

  goOnline()
  // 계정이 와서 분류를 끈 계정임을 알면 보기가 업무에서 받은편지함으로 바뀌고 목록 요청도 다시 나간다.
  await screen.findByTestId('mail-account-switcher')
  await waitFor(() => expect(list.calls.some((c) => !c.url.searchParams.get('category'))).toBe(true))
  expect(screen.getByTestId('mail-list-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(within(screen.getByTestId('mail-list-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(retry).toHaveFocus()

  release()
  expect(await screen.findByTestId('mail-row-11')).toBeInTheDocument()
})

test.each([
  ['임시보관함', 'drafts', 'mail-drafts-error', 'mail-drafts-empty'],
  ['예약됨', 'scheduled', 'mail-scheduled-error', 'mail-scheduled-empty'],
])('%s을 끊긴 채 처음 열면 「없음」 대신 끊김을 알리고, 다시 연결되면 받는다(WP-3473)', async (_name, folder, errorId, emptyId) => {
  goOffline()
  renderMail(`/mail/1?folder=${folder}`, { handlers: [http.get('/api/v1/mail/drafts/scheduled', () => HttpResponse.json([]))] })
  const error = await screen.findByTestId(errorId)
  expect(error).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(within(error).getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-disabled', 'true')
  expect(screen.queryByTestId(emptyId)).toBeNull()
  // 목록과 사이드바의 계정 목록이 함께 끊겨도 한 번만 읽는다.
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))

  goOnline()
  expect(await screen.findByTestId(emptyId)).toBeInTheDocument()
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

test('임시보관함이 실패한 뒤 끊긴 채 다시 시도하면 같은 단추가 끊김을 알리고 초점이 남는다(WP-3473)', async () => {
  const drafts = record('get', '/api/v1/mail/drafts', (_call, count) =>
    count === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([]))
  const { user } = renderMail('/mail/1?folder=drafts', { handlers: [drafts.handler] })
  const error = await screen.findByTestId('mail-drafts-error')
  expect(error).toHaveTextContent('임시보관함을 불러오지 못했습니다')
  const retry = within(error).getByRole('button', { name: '다시 시도' })

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(error).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(within(screen.getByTestId('mail-drafts-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(retry).toHaveFocus()

  goOnline()
  expect(await screen.findByTestId('mail-drafts-empty')).toBeInTheDocument()
})

test('할 일 제안에서도 사이드바 계정 목록의 끊김을 한 번 읽는다(WP-3473)', async () => {
  goOffline()
  renderMail('/mail/1?folder=todos')
  expect(await screen.findByTestId('mail-sidebar-accounts-error')).not.toHaveAttribute('role')
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
})

const TODO_LIST = '/api/v1/mail/todo-suggestions'

/** 제안 한 건짜리 할 일 목록 응답. */
const todoList: MailTodoList = {
  items: [
    {
      id: 1, kind: 'MY_TASK', status: 'SUGGESTED', title: '견적서 보내기', dueDate: null, evidence: null,
      messageId: 11, accountId: 1, subject: '견적 요청', fromName: '김지은', fromAddress: 'jieun@test.local',
      receivedAt: '2026-12-01T00:00:00Z', mailUrl: '/mail/1?messageId=11', issueKey: null, createdAt: '2026-12-01T00:00:00Z',
      delayed: false, autoCompletedAt: null, replyExcerpt: null, replyMailUrl: null, undoable: false,
      likelyDoneKind: null, likelyDoneAt: null, likelyDoneExcerpt: null, likelyDoneMailUrl: null, decidedAt: null,
    },
  ],
  suggestedCount: 1,
  acceptedCount: 1,
  doneCount: 0,
  defaultProjectKey: 'WP',
}

test('할 일 제안을 끊긴 채 처음 열면 스켈레톤 대신 끊김을 알리고, 다시 연결돼 받는 동안에도 단추·초점이 남는다(WP-3491)', async () => {
  showElementsWithin('[data-testid="mail-todo-card-1"]')
  const { promise, release } = gate()
  const todos = record('get', TODO_LIST, async () => {
    await promise
    return HttpResponse.json(todoList)
  })
  goOffline()
  renderMail('/mail/1?folder=todos', { handlers: [todos.handler] })
  const error = await screen.findByTestId('mail-todo-error')
  expect(error).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(screen.queryByTestId('mail-todo-loading')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
  const retry = within(error).getByRole('button', { name: '다시 시도' })
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  act(() => retry.focus())

  goOnline()
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  expect(screen.queryByTestId('mail-todo-loading')).toBeNull()
  expect(within(screen.getByTestId('mail-todo-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(retry).toHaveFocus()

  release()
  const card = await screen.findByTestId('mail-todo-card-1')
  await waitFor(() => expect(card).toContainElement(document.activeElement as HTMLElement))
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

test('할 일 목록만 끊긴 채 처음 받게 되면 그 끊김을 한 번 읽는다(WP-3491)', async () => {
  const todos = record('get', TODO_LIST, () => HttpResponse.json(todoList))
  const { user } = renderMail('/mail/1?folder=todos', { handlers: [todos.handler] })
  await screen.findByTestId('mail-todo-card-1')
  await screen.findByTestId('mail-account-switcher')

  // 계정 목록은 이미 받았으므로, 아직 받은 적 없는 「담은 할 일」 탭의 목록만 멈춘다.
  goOffline()
  await user.click(screen.getByRole('tab', { name: /담은 할 일/ }))
  expect(await screen.findByTestId('mail-todo-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
})

test.each(['/mail', '/mail/1', '/mail/1?folder=drafts'])('끊긴 채 %s 를 처음 열면 status 가 빈 채 붙은 뒤 같은 노드가 끊김을 말한다(WP-3473)', async (path) => {
  goOffline()
  renderMail(path)
  // 그린 직후 — 안내는 이미 보이지만 status 는 아직 비어 있다(문구를 담은 채 붙으면 읽지 않는 리더가 많다).
  expect(screen.getAllByText(LIST_PAUSED_LABEL).length).toBeGreaterThan(0)
  expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)
  const before = screen.getAllByRole('status')
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
  expect(before).toContain(pausedStatuses(LIST_PAUSED_LABEL)[0])
})

test('메일 목록과 메일함 목록이 함께 실패한 뒤 메일함 목록만 끊긴 채 다시 시도하면 메일 목록은 실패와 서버 사유를 그대로 보인다(WP-3473)', async () => {
  const failed = (message: string) => HttpResponse.json({ status: 400, message }, { status: 400 })
  const { user } = renderMail('/mail/1?box=5', {
    handlers: [
      http.get(LIST, () => failed('메일 비밀번호를 읽지 못했습니다')),
      http.get('/api/v1/mail/accounts/1/folders', () => failed('메일함을 읽지 못했습니다')),
    ],
  })
  const banner = await screen.findByTestId('mail-list-error')
  const foldersError = await screen.findByTestId('mail-box-folders-error')
  expect(banner).toHaveTextContent('메일 비밀번호를 읽지 못했습니다')

  goOffline()
  await user.click(within(foldersError).getByRole('button', { name: '다시 시도' }))
  await waitFor(() => expect(foldersError).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(screen.getByTestId('mail-list-error')).toHaveTextContent('메일 비밀번호를 읽지 못했습니다')
  expect(screen.getByTestId('mail-list-error')).toHaveAttribute('role', 'alert')
})

test('좁은 창에서 메일을 연 채 끊겨도 읽히게 status 는 숨는 목록 칸 밖에 있다(WP-3473)', async () => {
  goOffline()
  // 상세는 받지 못한 채로 둔다 — 이 테스트는 목록 칸과 status 의 자리만 본다.
  renderMail('/mail/1?messageId=11', { handlers: [http.get('/api/v1/mail/messages/11', () => new Promise<never>(() => {}))] })
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
  expect(screen.getByTestId('mail-list')).not.toContainElement(pausedStatuses(LIST_PAUSED_LABEL)[0])
})

test('메일함 목록이 실패한 뒤 끊긴 채 다시 시도하면 끊김을 알리고, 다시 받는 동안에도 단추와 초점이 남는다(WP-3473)', async () => {
  const { promise, release } = gate()
  const box = mailServerFolder({ id: 5, displayName: '프로젝트', folderSyncedAt: new Date().toISOString() })
  let ok = false
  const { user } = renderMail('/mail/1?box=5', {
    messages: shortList,
    handlers: [
      http.get('/api/v1/mail/accounts/1/folders', async () => {
        if (!ok) return new HttpResponse(null, { status: 500 })
        await promise
        return HttpResponse.json([box])
      }),
      http.post('/api/v1/mail/accounts/1/folders/5/sync', () => HttpResponse.json({ running: false, fetched: 0, saved: 0 })),
    ],
  })
  const error = await screen.findByTestId('mail-box-folders-error')
  expect(error).toHaveTextContent('메일함 목록을 불러오지 못했습니다')
  const retry = within(error).getByRole('button', { name: '다시 시도' })

  goOffline()
  await user.click(retry)
  await waitFor(() => expect(error).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(error).not.toHaveTextContent('메일함 목록을 불러오지 못했습니다')
  expect(error).not.toHaveAttribute('role')
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  expect(retry).toHaveFocus()
  expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1)

  ok = true
  goOnline()
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  expect(screen.getByTestId('mail-box-folders-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(retry).toHaveFocus()
  expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)

  release()
  await waitFor(() => expect(screen.queryByTestId('mail-box-folders-error')).toBeNull())
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

test('끊긴 채 받은 적 없는 메일을 열면 실패 대신 끊김을 알리고, 다시 연결돼 받는 동안 단추·초점이 남는다(WP-3491)', async () => {
  showElementsWithin('[data-testid="mail-detail-pane"]')
  const { promise, release } = gate()
  const message = http.get('/api/v1/mail/messages/11', async () => {
    await promise
    return HttpResponse.json(detail({ id: 11, subject: '점심 메뉴', seen: true, bodyText: '김치찌개입니다' }))
  })
  const { user } = renderMail('/mail/1', { messages: shortList, handlers: [message] })
  const row = await screen.findByTestId('mail-row-11')

  goOffline()
  await user.click(row)
  const panel = await screen.findByTestId('mail-detail-error')
  expect(panel).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(panel).toHaveTextContent(MAIL_PAUSED_DESCRIPTION)
  expect(panel).not.toHaveTextContent('메일을 불러오지 못했습니다')
  expect(panel).not.toHaveAttribute('role')
  // 목록은 받았으므로 이 status 는 연 메일의 끊김이다.
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
  const retry = within(panel).getByRole('button', { name: '다시 시도' })
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  act(() => retry.focus())

  goOnline()
  await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
  const pane = screen.getByTestId('mail-detail-pane')
  expect(within(pane).queryByText('불러오는 중…')).toBeNull()
  expect(screen.getByTestId('mail-detail-error')).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(within(screen.getByTestId('mail-detail-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
  expect(retry).toHaveFocus()
  expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)

  release()
  await screen.findByText('김치찌개입니다')
  await waitFor(() => {
    expect(document.activeElement).not.toBe(document.body)
    expect(pane).toContainElement(document.activeElement as HTMLElement)
  })
})

test('서버 메일함의 재조회 실패 뒤 다시 시도가 끊겨 멈추면 상태 줄과 빈 메일함 안내도 끊김을 말한다(WP-3517)', async () => {
  let failing = false
  const list = record('get', LIST, ({ url }) => {
    if (!url.searchParams.has('folderId')) return HttpResponse.json(shortList)
    return failing ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([])
  })
  const { user, queryClient } = renderMail('/mail/1?box=5', { handlers: [list.handler, ...serverBoxHandlers()] })
  await waitFor(() => expect(screen.getByTestId('mail-box-empty')).toBeInTheDocument())
  await waitFor(() => expect(list.calls.length).toBeGreaterThan(0))

  failing = true
  await act(() => queryClient.refetchQueries({ queryKey: ['mail-messages', 1] }))
  const banner = await screen.findByTestId('mail-list-error')

  goOffline()
  await user.click(within(banner).getByRole('button', { name: '다시 시도' }))
  await waitFor(() => expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent(LIST_PAUSED_LABEL))
  expect(screen.getByTestId('mail-box-empty')).toHaveTextContent(LIST_PAUSED_LABEL)
  await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
})
