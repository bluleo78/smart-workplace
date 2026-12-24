// 메일 목록 끝에 연결이 끊긴 채 닿는 화면 테스트(WP-3401) — 받을 메일이 남았는데 못 받은 목록이 다 본 목록처럼 보이지 않는지 본다.
// 목록 끝은 두 갈래다: 로컬 다음 쪽(무한 쿼리)과 서버 「이전 메일」(mutation). 끊김은 onlineManager 로 만든다 — MSW 는 끊긴 동안에도
// 답하므로 「요청 0번」이 곧 요청을 보내지 않았다는 확인이다(조회는 TanStack 이 멈추고, 이전 메일 요청은 훅이 들고 있는다).
import { onlineManager } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import { HttpResponse } from 'msw'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'

import { NEXT_PAGE_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { MAIL_PAGE_SIZE } from '@/lib/mailListPages'
import { controlIntersection } from '@/test/kits/layout'
import { record, renderMail } from '@/test/kits/mail/testkit-b4'
import { gate } from '@/test/loadErrorRetry'
import { settleAbsence } from '@/test/nextFrames'
import { controlOnline, pausedAnnounced, reachEnd } from '@/test/offline'

import { mailAccount, summary } from '../../../e2e/factories/mail.factory'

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
