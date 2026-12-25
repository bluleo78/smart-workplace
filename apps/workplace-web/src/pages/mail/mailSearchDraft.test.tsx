// 메일 목록 검색 draft(WP-1003) — 페이지 테스트(WP-971).
// debounce 로 URL ?q 를 쓴 순간과 다시 렌더되는 사이에 더 친 글자가, 되돌아온 옛 q 로 덮여 지워지지 않는다(연락처 WP-999 와 같은 경합).
// URL 상태·입력값이라 브라우저 없이 판정된다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Link } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'

import { MAIL_PAGE_SIZE } from '@/lib/mailListPages'
import { resetMailMoveQueueForTest } from '@/lib/mailMoveQueue'
import { stubFirstVisitSentinel } from '@/test/firstVisitSentinel'
import { goBack, goForward } from '@/test/history'
import { renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import { gate } from '@/test/loadErrorRetry'
import { controlOnline } from '@/test/offline'
import { recordAnnouncements } from '@/test/recordAnnouncements'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { detail, mailAccount, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  // 옮기기 대기열은 모듈 상태라 다음 테스트로 번지지 않게 비운다.
  resetMailMoveQueueForTest()
})

/** 서버에 더 가져올 이전 메일이 없다는 응답. */
const olderDone = () => HttpResponse.json({ running: false, fetched: 0, saved: 0, syncedSince: null, hasMore: false })

const handlers = [
  http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount()])),
  http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary()])),
  http.get('/api/v1/mail/accounts/1/unread-counts', () =>
    HttpResponse.json({ classificationActive: false, inbox: 0, byCategory: {}, needsReply: 0 }),
  ),
]

test('debounce 로 q 를 쓰는 사이에 더 친 글자가 남는다', async () => {
  const { location } = renderPage('/mail/1', { handlers })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  // 페이지가 뜬 뒤에만 setTimeout 을 가짜로 바꿔 debounce 가 끝나는 순간을 정확히 잡는다.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  fireEvent.change(input, { target: { value: '점' } })
  // 300ms 가 지나 URL 에 「점」을 쓰는 바로 그 사이에 「심」을 더 친다 — 한 act 로 묶어 그 순서를 재현한다.
  act(() => {
    vi.advanceTimersByTime(300)
    fireEvent.change(input, { target: { value: '점심' } })
  })
  expect(location()).toBe('/mail/1?q=%EC%A0%90')
  expect(input).toHaveValue('점심')

  // 다음 debounce 가 끝나면 마지막 입력이 URL 에 들어간다.
  act(() => {
    vi.advanceTimersByTime(300)
  })
  expect(location()).toBe('/mail/1?q=%EC%A0%90%EC%8B%AC')
  expect(input).toHaveValue('점심')
})

// WP-2769 검색 필터로 결과가 바뀌면 스크린리더에 건수를 알린다 — 첫 진입·조회 실패에는 알리지 않는다.
function listHandlers(respond: (q: string | null) => Response) {
  return [
    http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount()])),
    http.get('/api/v1/mail/accounts/1/messages', ({ request }) => respond(new URL(request.url).searchParams.get('query'))),
    http.get('/api/v1/mail/accounts/1/unread-counts', () =>
      HttpResponse.json({ classificationActive: false, inbox: 0, byCategory: {}, needsReply: 0 }),
    ),
    http.post('/api/v1/mail/accounts/1/messages/older', olderDone),
  ]
}

test('첫 진입에는 목록 결과 안내가 비어 있다 (WP-2769)', async () => {
  renderPage('/mail/1', { handlers })
  await screen.findByText('프로젝트 회의 안내', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.getByTestId('mail-list-result-status')).toBeEmptyDOMElement()
})

test('검색으로 결과가 2건이 되면 「메일 2건」을 안내한다 (WP-2769)', async () => {
  renderPage('/mail/1', {
    handlers: listHandlers((q) =>
      HttpResponse.json(q ? [summary({ id: 11 }), summary({ id: 12, subject: '두번째' })] : [summary()]),
    ),
  })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(input, { target: { value: '회의' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일 2건'))
})

test('검색 결과가 0건이면 「검색 결과가 없습니다.」를 안내한다 (WP-2769)', async () => {
  renderPage('/mail/1', { handlers: listHandlers((q) => HttpResponse.json(q ? [] : [summary()])) })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(input, { target: { value: '없는말' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('검색 결과가 없습니다.'))
})

test('검색 조회가 실패하면 안내는 비어 있다 (WP-2769)', async () => {
  renderPage('/mail/1', {
    handlers: listHandlers((q) => (q ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json([summary()]))),
  })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(input, { target: { value: '실패' } })
  await screen.findByTestId('mail-list-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.getByTestId('mail-list-result-status')).toBeEmptyDOMElement()
})

test('다음 페이지가 더 있으면 「메일 N건 이상」을 안내한다 (WP-2769)', async () => {
  const full = Array.from({ length: MAIL_PAGE_SIZE }, (_, i) => summary({ id: 100 + i, subject: `메일 ${i}` }))
  renderPage('/mail/1', { handlers: listHandlers((q) => HttpResponse.json(q ? full : [summary()])) })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  fireEvent.change(input, { target: { value: '메일' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent(`메일 ${MAIL_PAGE_SIZE}건 이상`))
})

test('검색어 없이 0건이면 「메일이 없습니다.」를 안내한다 (WP-2769)', async () => {
  // 빈 받은편지함은 서버 이전 메일까지 확인한 뒤에 확정한다(WP-3417).
  // 목록 끝이 화면에 보이는 것으로 친다 — jsdom 기본 감시는 비어 있어 서버 이전 메일 요청이 나가지 않는다.
  stubFirstVisitSentinel()
  renderPage('/mail/1', { handlers: listHandlers((q) => HttpResponse.json(q ? [summary()] : [])) })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  // 검색어를 넣었다 지워 조건이 바뀐 뒤(첫 진입은 안내 안 함) 빈 메일함 문구를 확인한다.
  fireEvent.change(input, { target: { value: '가' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일 1건'))
  fireEvent.change(input, { target: { value: '' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일이 없습니다.'))
})

test('안 읽은 메일만 보기의 0건은 「읽지 않은 메일이 없습니다.」를 안내한다 (WP-2769)', async () => {
  stubFirstVisitSentinel()
  renderPage('/mail/1', {
    handlers: listHandlers((q) => HttpResponse.json(q ? [summary()] : [])),
  })
  const input = await screen.findByTestId('mail-search', {}, { timeout: PAGE_LOAD_TIMEOUT })
  // 조건이 바뀐 뒤에만 안내하므로 검색어로 한 번 바꾼 뒤 안 읽은 메일만을 켠다(검색어 없음·서버는 빈 목록).
  fireEvent.change(input, { target: { value: '가' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일 1건'))
  fireEvent.change(input, { target: { value: '' } })
  await waitFor(() => expect(screen.getByTestId('mail-list-result-status')).toHaveTextContent('메일이 없습니다.'))
  const { records, stop } = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  fireEvent.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(records).toContainEqual(['읽지 않은 메일이 없습니다.', 'polite']))
  stop()
})

// WP-3417 안내는 사용자가 보기를 옮긴 때만 — 메일함을 옮기면 읽고, 분류 사용 여부가 뒤늦게 정해지거나 상세를 닫는 것만으로는 읽지 않는다.
/** 요청 조건(folder·folderId·category)마다 다른 건수의 목록 — 어느 메일함의 목록이 그려졌는지 건수·제목으로 가른다. */
function viewListHandler() {
  const rows = (label: string, n: number) =>
    Array.from({ length: n }, (_, i) => summary({ id: 10 + i, subject: `${label} ${i + 1}` }))
  return http.get('/api/v1/mail/accounts/1/messages', ({ request }) => {
    const sp = new URL(request.url).searchParams
    if (sp.get('folderId') === '5') return HttpResponse.json(rows('프로젝트함', 3))
    if (sp.get('folder') === 'SENT') return HttpResponse.json(rows('보낸', 2))
    if (sp.get('category') === '업무') return HttpResponse.json(rows('업무', 1))
    return HttpResponse.json(rows('전체', 4))
  })
}

/** 서버 이전 메일 요청을 붙잡아 둔다 — 보낸편지함의 건수가 「N건 이상」에 머물러, 뒤따르는 조용한 갱신(aria-live=off)과 겹치지 않는다. */
const holdOlder = http.post('/api/v1/mail/accounts/1/messages/older', () => new Promise<never>(() => {}))

/** 분류가 꺼진 계정의 안 읽은 수 응답. */
const unreadCountsOff = () => HttpResponse.json(unreadCounts({ classificationActive: false }))

/** 부재 단언 전에 안내 영역의 「한 틱 뒤 채우기」가 지나가게 한다. */
const passAnnounceTick = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

/** 알림 누름 — 앱은 알림을 라우터 navigate(PUSH)로 연다(AppLayout 의 push-navigate). renderMail 의 extra 로 넣는다. */
const notification = <Link to="/mail/1?messageId=10">새 메일 알림</Link>
const openByNotification = () => fireEvent.click(screen.getByRole('link', { name: '새 메일 알림' }))

test('메일함을 옮기면 새 메일함의 건수를 읽는다 (WP-3417)', async () => {
  const { user } = renderMail('/mail/1', {
    handlers: [
      viewListHandler(),
      holdOlder,
      // 서버 메일함을 처음 열면 자동 동기화를 부른다.
      http.post('/api/v1/mail/accounts/1/folders/5/sync', () => HttpResponse.json({})),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json([mailServerFolder({ id: 5, displayName: '프로젝트' })])),
    ],
  })
  await screen.findByText('업무 1')
  const folderButton = await screen.findByTestId('mail-box-5')
  const { records, stop } = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  await user.click(screen.getByTestId('mail-folder-sent'))
  // 보낸편지함은 서버에 이전 메일이 더 있을 수 있어 「이상」이 붙는다.
  await waitFor(() => expect(records).toContainEqual(['메일 2건 이상', 'polite']))
  await user.click(folderButton)
  await waitFor(() => expect(records).toContainEqual(['메일 3건', 'polite']))
  stop()
})

test('첫 진입 뒤 분류가 꺼진 것으로 바뀌어 보기가 달라져도 읽지 않는다 (WP-3417)', async () => {
  const counts = gate()
  renderMail('/mail/1', {
    handlers: [
      viewListHandler(),
      http.get('/api/v1/mail/accounts/1/unread-counts', async () => {
        await counts.promise
        return unreadCountsOff()
      }),
    ],
  })
  await screen.findByText('업무 1')
  counts.release()
  await screen.findByText('전체 4')
  await passAnnounceTick()
  expect(screen.getByTestId('mail-list-result-status')).toBeEmptyDOMElement()
})

test('분류가 꺼진 계정에서 알림으로 연 메일을 닫아도 다시 읽지 않는다 (WP-3417)', async () => {
  const { user, location } = renderMail('/mail/1?messageId=10', {
    accounts: [mailAccount({ classificationActive: false })],
    handlers: [
      viewListHandler(),
      http.get('/api/v1/mail/accounts/1/unread-counts', unreadCountsOff),
      http.get('/api/v1/mail/messages/10', () => HttpResponse.json(detail({ id: 10 }))),
    ],
  })
  await screen.findByTestId('mail-detail')
  await screen.findByText('전체 4')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(location()).toBe('/mail/1'))
  await passAnnounceTick()
  expect(screen.getByTestId('mail-list-result-status')).toBeEmptyDOMElement()
})

test('임시보관함에서 보낸편지함으로 옮기면 건수를 읽는다 (WP-3417)', async () => {
  const { user } = renderMail('/mail/1?folder=drafts', { handlers: [viewListHandler(), holdOlder] })
  await user.click(await screen.findByTestId('mail-folder-sent'))
  await screen.findByText('보낸 1')
  const region = screen.getByTestId('mail-list-result-status')
  await waitFor(() => expect(region).toHaveTextContent('메일 2건 이상'))
  expect(region).toHaveAttribute('aria-live', 'polite')
})

// WP-3417 아직 가져오는 중인 0건은 「메일이 없습니다」로 확정해 읽지 않는다.
/** 가져온 적 없는 서버 메일함(5)을 여는 화면 — 가져오기 응답을 붙잡고, 풀면 목록이 rows 건이 된다. */
async function openUnsyncedFolder(rows: number) {
  const sync = gate()
  let synced = false
  const view = renderMail('/mail/1', {
    handlers: [
      http.get('/api/v1/mail/accounts/1/messages', ({ request }) => {
        if (new URL(request.url).searchParams.get('folderId') !== '5') return HttpResponse.json([summary()])
        return HttpResponse.json(synced ? Array.from({ length: rows }, (_, i) => summary({ id: 20 + i })) : [])
      }),
      http.post('/api/v1/mail/accounts/1/folders/5/sync', async () => {
        await sync.promise
        synced = true
        return HttpResponse.json({ running: false, fetched: rows, saved: rows })
      }),
      http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json([mailServerFolder({ id: 5, displayName: '프로젝트' })])),
    ],
  })
  const folderButton = await screen.findByTestId('mail-box-5')
  const recorded = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  await view.user.click(folderButton)
  const emptyStatus = within(await screen.findByTestId('mail-box-empty')).getByRole('status')
  expect(emptyStatus).toHaveTextContent('메일함을 가져오는 중…')
  await passAnnounceTick()
  return { ...recorded, sync, emptyStatus }
}

test('가져오는 중인 서버 메일함은 「메일이 없습니다」를 읽지 않고 가져온 뒤 건수를 읽는다 (WP-3417)', async () => {
  const { records, stop, sync } = await openUnsyncedFolder(2)
  expect(records).toEqual([])
  sync.release()
  await waitFor(() => expect(records).toContainEqual(['메일 2건', 'polite']))
  expect(records.map(([text]) => text)).not.toContain('메일이 없습니다.')
  stop()
})

test('가져온 뒤에도 빈 서버 메일함은 빈 상태 안내 하나만 읽는다 (WP-3417)', async () => {
  const { records, stop, sync, emptyStatus } = await openUnsyncedFolder(0)
  sync.release()
  // 같은 status 노드의 글이 바뀌어 읽힌다 — 결과 안내 영역은 소리 없이 문구만 맞춘다.
  await waitFor(() => expect(emptyStatus).toHaveTextContent('이 메일함에 메일이 없습니다'))
  await waitFor(() => expect(records).toEqual([['메일이 없습니다.', 'off']]))
  stop()
})

test.each([
  ['더 없음', olderDone],
  ['실패', () => HttpResponse.json({ message: 'x' }, { status: 500 })],
  ['아직 가져올 수 없음', () => HttpResponse.json({ running: true, fetched: 0, saved: 0, syncedSince: null, hasMore: true })],
])('빈 보낸편지함은 이전 메일 응답(%s)이 온 뒤에 「메일이 없습니다」를 읽는다 (WP-3417)', async (_, respond) => {
  stubFirstVisitSentinel()
  const older = gate()
  let requested = 0
  const { user } = renderMail('/mail/1', {
    handlers: [
      http.get('/api/v1/mail/accounts/1/messages', ({ request }) =>
        HttpResponse.json(new URL(request.url).searchParams.get('folder') === 'SENT' ? [] : [summary()]),
      ),
      http.post('/api/v1/mail/accounts/1/messages/older', async () => {
        requested += 1
        await older.promise
        return respond()
      }),
    ],
  })
  await screen.findByText('프로젝트 회의 안내')
  await waitFor(() => expect(requested).toBe(1))
  const { records, stop } = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  await user.click(screen.getByTestId('mail-folder-sent'))
  await screen.findByTestId('mail-list-empty')
  await waitFor(() => expect(requested).toBe(2))
  await passAnnounceTick()
  expect(records).toEqual([])
  older.release()
  await waitFor(() => expect(records).toContainEqual(['메일이 없습니다.', 'polite']))
  stop()
})

test('메일 화면에서 임시보관함을 거쳐 보낸편지함으로 옮기면 건수를 읽는다 (WP-3417)', async () => {
  const { user } = renderMail('/mail/1', { handlers: [viewListHandler(), holdOlder] })
  await screen.findByText('업무 1')
  await user.click(screen.getByTestId('mail-folder-drafts'))
  await waitFor(() => expect(screen.queryByTestId('mail-list-result-status')).not.toBeInTheDocument())
  await user.click(screen.getByTestId('mail-folder-sent'))
  await screen.findByText('보낸 1')
  const region = screen.getByTestId('mail-list-result-status')
  await waitFor(() => expect(region).toHaveTextContent('메일 2건 이상'))
  expect(region).toHaveAttribute('aria-live', 'polite')
})

test('임시보관함에 있다가 알림으로 메일을 바로 열면 건수를 읽지 않는다 (WP-3417)', async () => {
  const { location } = renderMail('/mail/1?folder=drafts', {
    extra: notification,
    accounts: [mailAccount({ classificationActive: false })],
    handlers: [
      viewListHandler(),
      holdOlder,
      http.get('/api/v1/mail/accounts/1/unread-counts', unreadCountsOff),
      http.get('/api/v1/mail/messages/10', () => HttpResponse.json(detail({ id: 10 }))),
    ],
  })
  await screen.findByTestId('mail-folder-sent')
  // 목록 화면이 messageId 를 든 채 새로 뜬다.
  openByNotification()
  await screen.findByTestId('mail-detail')
  await screen.findByText('전체 4')
  expect(location()).toBe('/mail/1?messageId=10')
  await passAnnounceTick()
  expect(screen.getByTestId('mail-list-result-status')).toBeEmptyDOMElement()
})

// WP-3417 리뷰 — 알림으로 메일을 열고 닫으며 바뀐 보기(업무 ↔ 받은편지함 전체)는 사용자가 옮긴 것이 아니다.
/** 분류를 쓰는 계정의 업무 보기에서 시작하는 화면. */
const classifiedHandlers = () => [viewListHandler(), holdOlder, http.get('/api/v1/mail/messages/10', () => HttpResponse.json(detail({ id: 10 })))]

test('분류를 쓰는 계정에서 알림으로 메일을 열고 닫아도 건수를 읽지 않는다 (WP-3417)', async () => {
  const { user, location } = renderMail('/mail/1', { extra: notification, handlers: classifiedHandlers() })
  await screen.findByText('업무 1')
  const { records, stop } = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  openByNotification()
  await screen.findByTestId('mail-detail')
  await screen.findByText('전체 4')
  await passAnnounceTick()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(location()).toBe('/mail/1'))
  await screen.findByText('업무 1')
  await passAnnounceTick()
  expect(records).toEqual([])
  stop()
})

test('주소로 처음부터 연 메일을 닫아도 건수를 읽지 않는다 (WP-3417)', async () => {
  const { user, location } = renderMail('/mail/1?messageId=10', { handlers: classifiedHandlers() })
  await screen.findByTestId('mail-detail')
  await screen.findByText('전체 4')
  const { records, stop } = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  await user.keyboard('{Escape}')
  await waitFor(() => expect(location()).toBe('/mail/1'))
  await screen.findByText('업무 1')
  await passAnnounceTick()
  expect(records).toEqual([])
  stop()
})

test('알림으로 연 메일을 둔 채 다른 메일함을 누르거나 뒤로 가기로 돌아오면 건수를 읽는다 (WP-3417)', async () => {
  const { user, location } = renderMail('/mail/1', { extra: notification, handlers: classifiedHandlers() })
  await screen.findByText('업무 1')
  openByNotification()
  await screen.findByText('전체 4')
  const { records, stop } = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  await user.click(screen.getByTestId('mail-folder-sent'))
  await waitFor(() => expect(records).toContainEqual(['메일 2건 이상', 'polite']))
  await goBack()
  expect(location()).toBe('/mail/1?messageId=10')
  await waitFor(() => expect(records).toContainEqual(['메일 4건 이상', 'polite']))
  stop()
})

/** 이미 가져온 서버 메일함(5)을 연 화면 — list 가 그때그때의 목록, sync 가 가져오기 응답이다. */
async function openFolder(
  list: (sp: URLSearchParams) => ReturnType<typeof summary>[],
  sync: () => Response | Promise<Response> = () => HttpResponse.json({ running: false, fetched: 0, saved: 0 }),
  beforeOpen?: (view: ReturnType<typeof renderMail>) => void | Promise<void>,
) {
  const view = renderMail('/mail/1', {
    handlers: [
      http.get('/api/v1/mail/accounts/1/messages', ({ request }) => {
        const sp = new URL(request.url).searchParams
        return HttpResponse.json(sp.get('folderId') === '5' ? list(sp) : [summary()])
      }),
      http.post('/api/v1/mail/accounts/1/folders/5/sync', sync),
      http.get('/api/v1/mail/accounts/1/folders', () =>
        HttpResponse.json([mailServerFolder({ id: 5, displayName: '프로젝트', folderSyncedAt: '2026-12-01T00:00:00Z' })]),
      ),
    ],
  })
  const folderButton = await screen.findByTestId('mail-box-5')
  await beforeOpen?.(view)
  const recorded = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  await view.user.click(folderButton)
  return { ...view, ...recorded }
}
const folderRows = (n: number) => Array.from({ length: n }, (_, i) => summary({ id: 20 + i, subject: `프로젝트함 ${i + 1}` }))

test('빈 서버 메일함에서 「안 읽은 메일만」을 끄거나 검색어를 지우면 「메일이 없습니다」를 읽는다 (WP-3417)', async () => {
  const { user, records, stop } = await openFolder(() => [])
  const emptyRead = () => records.filter(([text, live]) => text === '메일이 없습니다.' && live === 'polite').length
  await screen.findByText('이 메일함에 메일이 없습니다')
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(records).toContainEqual(['읽지 않은 메일이 없습니다.', 'polite']))
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(emptyRead()).toBe(1))
  const input = screen.getByTestId('mail-search')
  fireEvent.change(input, { target: { value: '없는말' } })
  await waitFor(() => expect(records).toContainEqual(['검색 결과가 없습니다.', 'polite']))
  fireEvent.change(input, { target: { value: '' } })
  await waitFor(() => expect(emptyRead()).toBe(2))
  stop()
})

test('서버 메일함의 메일을 모두 옮기면 안내 문구를 소리 없이 0건으로 맞춘다 (WP-3417)', async () => {
  const { user, records, stop } = await openFolder(() => folderRows(3))
  await waitFor(() => expect(records).toContainEqual(['메일 3건', 'polite']))
  // Ctrl 클릭으로 한 통을 고르면 선택 막대의 「모두 선택」이 나온다(실제 포인터 클릭은 detail >= 1).
  fireEvent.click(screen.getByTestId('mail-row-20'), { ctrlKey: true, detail: 1 })
  await user.click(await screen.findByTestId('mail-select-all'))
  await user.click(await screen.findByTestId('mail-bulk-trash'))
  await screen.findByText('이 메일함에 메일이 없습니다')
  await waitFor(() => expect(records.at(-1)).toEqual(['메일이 없습니다.', 'off']))
  stop()
})

test.each([
  ['가져온 뒤의 건수를', 200, '메일 5건'],
  ['가져오기가 실패하면 지금 건수를', 500, '메일 2건'],
])('메일이 일부 있는 서버 메일함을 열면 %s 한 번 읽는다 (WP-3417)', async (_, status, expected) => {
  const sync = gate()
  let rows = 2
  const { records, stop } = await openFolder(() => folderRows(rows), async () => {
    await sync.promise
    if (status !== 200) return HttpResponse.json({ message: 'x' }, { status })
    rows = 5
    return HttpResponse.json({ running: false, fetched: 3, saved: 3 })
  })
  await screen.findByText('프로젝트함 2')
  await passAnnounceTick()
  expect(records).toEqual([])
  sync.release()
  await waitFor(() => expect(records).toEqual([[expected, 'polite']]))
  await passAnnounceTick()
  expect(records).toHaveLength(1)
  stop()
})

test('서버 메일함을 가져오는 동안 검색한 결과는 기다리지 않고 읽는다 (WP-3417)', async () => {
  const { records, stop } = await openFolder((sp) => folderRows(sp.get('query') ? 1 : 2), () => new Promise<never>(() => {}))
  await screen.findByText('프로젝트함 2')
  fireEvent.change(screen.getByTestId('mail-search'), { target: { value: '회의' } })
  await waitFor(() => expect(records).toEqual([['메일 1건', 'polite']]))
  stop()
})

test('업무 목록에서 메일을 연 채 「안 읽은 메일만」이나 검색을 써도 업무 보기에 머문다 (WP-3417)', async () => {
  const requested: URLSearchParams[] = []
  const { user, location } = renderMail('/mail/1', {
    handlers: [
      http.get('/api/v1/mail/accounts/1/messages', ({ request }) => {
        const sp = new URL(request.url).searchParams
        requested.push(sp)
        return HttpResponse.json(sp.get('unreadOnly') === 'true' || sp.get('unread') === 'true' ? [] : [summary({ id: 10 })])
      }),
      holdOlder,
      http.get('/api/v1/mail/messages/10', () => HttpResponse.json(detail({ id: 10 }))),
    ],
  })
  await user.click(await screen.findByTestId('mail-row-10'))
  await screen.findByTestId('mail-detail')
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(location()).toBe('/mail/1?messageId=10&unread=true'))
  await user.click(await screen.findByTestId('mail-view-empty-show-all'))
  await waitFor(() => expect(location()).toBe('/mail/1?messageId=10'))
  fireEvent.change(screen.getByTestId('mail-search'), { target: { value: '회의' } })
  await waitFor(() => expect(requested.some((sp) => sp.get('query') === '회의')).toBe(true))
  // 어느 요청도 받은편지함 전체(category 없음)로 바뀌지 않았다.
  expect(requested.filter((sp) => sp.get('category') !== '업무').map(String)).toEqual([])
})

/** 메일 두 통(10·11)이 있고 10 을 열 수 있는 화면. */
const twoMailHandlers = () => [
  http.get('/api/v1/mail/accounts/1/messages', () => HttpResponse.json([summary({ id: 10 }), summary({ id: 11, subject: '둘째' })])),
  holdOlder,
  http.get('/api/v1/mail/messages/10', () => HttpResponse.json(detail({ id: 10 }))),
]

test.each(['목록에서', '알림으로'])('%s 연 메일을 닫아도 그사이 바꾼 거르기·검색이 남는다 (WP-3417)', async (how) => {
  const { user, location } = renderMail('/mail/1', {
    extra: notification,
    handlers: twoMailHandlers(),
  })
  const open = async () => {
    await screen.findByTestId('mail-row-10')
    if (how === '알림으로') openByNotification()
    else await user.click(screen.getByTestId('mail-row-10'))
    await screen.findByTestId('mail-detail')
  }
  const closeTo = async (path: string) => {
    await user.keyboard('{Escape}')
    await waitFor(() => expect(location()).toBe(path))
    await waitFor(() => expect(screen.queryByTestId('mail-detail')).not.toBeInTheDocument())
  }
  await open()
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(location()).toContain('unread=true'))
  await closeTo('/mail/1?unread=true')
  // 표식은 닫으며 지워져, 거르기를 바꾸지 않고 다시 연 메일은 뒤로 가기로 닫힌다.
  expect(window.history.state.usr).toBeNull()
  // 닫은 뒤 브라우저 뒤로 가기는 닫은 메일을 다시 열지 않고 열기 전 목록으로 간다.
  await goBack()
  await waitFor(() => expect(location()).toBe('/mail/1'))
  expect(screen.queryByTestId('mail-detail')).not.toBeInTheDocument()
  await open()
  fireEvent.change(screen.getByTestId('mail-search'), { target: { value: 'abc' } })
  await waitFor(() => expect(location()).toContain('q=abc'))
  await closeTo('/mail/1?q=abc')
})

// WP-3522 — 지우며 닫을 때도 Esc 와 같은 규칙을 따른다.
test('메일을 연 채 「안 읽은 메일만」을 켜고 삭제하면 한 번에 닫히고 거르기는 켜진 채 남는다 (WP-3417)', async () => {
  const { user, location } = renderMail('/mail/1', {
    handlers: twoMailHandlers(),
  })
  await user.click(await screen.findByTestId('mail-row-10'))
  await screen.findByTestId('mail-detail')
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(location()).toBe('/mail/1?messageId=10&unread=true'))
  await user.click(screen.getByTestId('mail-trash'))
  await waitFor(() => expect(location()).toBe('/mail/1?unread=true'))
  await waitFor(() => expect(screen.queryByTestId('mail-detail')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-unread-toggle')).toHaveAttribute('aria-pressed', 'true')
  // 뒤로 가도 지운 메일이 다시 열리지 않는다.
  await goBack()
  await waitFor(() => expect(location()).toBe('/mail/1'))
  expect(screen.queryByTestId('mail-detail')).not.toBeInTheDocument()
})

test('알림으로 연 메일을 닫은 뒤 앞으로 가기로 다시 열면 읽지 않고, 연 채 옮겨 간 메일함에 앞으로 가면 읽는다 (WP-3417)', async () => {
  const { user, location } = renderMail('/mail/1', { extra: notification, handlers: classifiedHandlers() })
  await screen.findByText('업무 1')
  const { records, stop } = recordAnnouncements(screen.getByTestId('mail-list-result-status'))
  openByNotification()
  await screen.findByText('전체 4')
  await goBack()
  await screen.findByText('업무 1')
  await goForward()
  await screen.findByText('전체 4')
  await passAnnounceTick()
  expect(records).toEqual([])
  await user.click(screen.getByTestId('mail-folder-sent'))
  await waitFor(() => expect(records).toContainEqual(['메일 2건 이상', 'polite']))
  await goBack()
  await waitFor(() => expect(records).toContainEqual(['메일 4건 이상', 'polite']))
  records.length = 0
  await goForward()
  await waitFor(() => expect(location()).toContain('folder=sent'))
  await waitFor(() => expect(records).toContainEqual(['메일 2건 이상', 'polite']))
  stop()
})

test('빈 서버 메일함을 가져오는 중에 거른 뒤 실패하면 실패 안내 하나만 읽고, 거르기를 끄면 지금 상태를 읽는다 (WP-3417)', async () => {
  const sync = gate()
  let rows = 0
  let failing = true
  const { user, records, stop } = await openFolder(() => folderRows(rows), async () => {
    await sync.promise
    if (failing) return HttpResponse.json({ message: 'x' }, { status: 500 })
    rows = 5
    return HttpResponse.json({ running: false, fetched: 5, saved: 5 })
  })
  const emptyStatus = within(await screen.findByTestId('mail-box-empty')).getByRole('status')
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(screen.getByTestId('mail-unread-toggle')).toHaveAttribute('aria-pressed', 'true'))
  sync.release()
  await waitFor(() => expect(emptyStatus).toHaveTextContent('메일함을 가져오지 못했습니다'))
  await passAnnounceTick()
  expect(records).toEqual([])
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(records).toEqual([['메일함을 가져오지 못했습니다', 'polite']]))
  // 실패를 읽었어도 다시 가져오면 그 건수를 읽는다.
  failing = false
  await user.click(screen.getByTestId('mail-box-refresh'))
  await waitFor(() => expect(records).toContainEqual(['메일 5건', 'polite']))
  stop()
})

const { goOffline, goOnline } = controlOnline()

test('메일이 일부 있는 서버 메일함을 연결이 끊긴 채 다시 열면 지금 건수를 한 번 읽는다 (WP-3417)', async () => {
  let rows = 2
  const { user, records, stop } = await openFolder(() => folderRows(rows), undefined, ({ queryClient }) => {
    // 테스트 기본값(always)은 끊겨도 보내므로 앱과 같은 기본값으로 되돌린다.
    queryClient.setDefaultOptions({ ...queryClient.getDefaultOptions(), mutations: { retry: false } })
  })
  await waitFor(() => expect(records).toEqual([['메일 2건', 'polite']]))
  await user.click(screen.getByTestId('mail-folder-sent'))
  await screen.findByText('프로젝트 회의 안내')
  // 보낸편지함의 안내는 행이 보인 뒤 한 틱 늦게 온다 — 읽은 것을 보고 비워야 다음 메일함의 기록에 섞이지 않는다(WP-3581).
  await waitFor(() => expect(records.at(-1)).toEqual(['메일 1건 이상', 'polite']))
  records.length = 0
  goOffline()
  await user.click(screen.getByTestId('mail-box-5'))
  await screen.findByText('프로젝트함 2')
  const counts = () => records.filter(([text]) => text !== '')
  await waitFor(() => expect(counts()).toEqual([['메일 2건', 'polite']]))
  // 다시 연결돼 가져오면 문구만 소리 없이 맞춘다 — 두 번 읽지 않는다.
  rows = 5
  goOnline()
  await waitFor(() => expect(counts().at(-1)).toEqual(['메일 5건', 'off']))
  expect(counts().filter(([, live]) => live === 'polite')).toHaveLength(1)
  stop()
})

test.each([
  ['메일이 있는', 2],
  ['빈', 0],
])('가져오기에 실패한 %s 서버 메일함에서 검색·안 읽은 메일만의 0건을 읽는다 (WP-3417)', async (_, rows) => {
  const { user, records, stop } = await openFolder(
    (sp) => (sp.get('query') || sp.get('unreadOnly') === 'true' || sp.get('unread') === 'true' ? [] : folderRows(rows)),
    () => HttpResponse.json({ message: 'x' }, { status: 500 }),
  )
  await waitFor(() => expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent('메일함을 가져오지 못했습니다'))
  const input = screen.getByTestId('mail-search')
  fireEvent.change(input, { target: { value: '없는말' } })
  await waitFor(() => expect(records).toContainEqual(['검색 결과가 없습니다.', 'polite']))
  fireEvent.change(input, { target: { value: '' } })
  await waitFor(() => expect(screen.getByTestId('mail-search')).toHaveValue(''))
  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(records).toContainEqual(['읽지 않은 메일이 없습니다.', 'polite']))
  stop()
})
