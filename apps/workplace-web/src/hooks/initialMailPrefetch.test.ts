// @vitest-environment jsdom
// 메일 첫 진입 미리 받기 — 주소 판정(순수) + MSW 흐름(WP-3212).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { createElement, type ReactNode } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthContextValue } from '@/hooks/auth-context-value'
import { AuthContext } from '@/hooks/auth-context-value'
import { resolveMailView } from '@/lib/mailView'
import { PENDING_PUSH_TARGET_KEY } from '@/lib/push/openTarget'

import { mailAccountKeys } from './queries/useMailAccounts'
import { mailMessagesInfiniteQuery } from './queries/useMailMessages'
import { mailPrefetchTarget, resetInitialMailPrefetchForTest, startInitialMailPrefetch, useInitialMailPrefetch } from './useInitialMailPrefetch'

const API = '/api/v1'
const server = setupServer()
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())
beforeEach(() => {
  resetInitialMailPrefetchForTest()
  window.history.replaceState(null, '', '/')
  sessionStorage.clear()
})

/**
 * 실행부 동적 import 는 전체 실행의 부하 속에서 몇 초가 걸릴 수 있다 — 늦으면 요청이 다음 테스트로 새어 두 테스트가 함께 깨진다.
 * 그래서 (1) 실행부를 beforeAll 에서 한 번 미리 불러 두고, (2) 끝 promise 를 돌려받는 테스트는 그것을 기다리며, 앱 셸 훅처럼 promise 가
 * 없는 테스트만 vi.waitFor(WAIT) 로 기다린다. 어느 쪽이든 실행부를 기다리므로 두 describe 모두 시간 제한(node 프로젝트 기본 5초)을
 * TEST_TIMEOUT 으로 늘린다 — WAIT 는 그보다 짧아야 한다.
 */
const WAIT = { timeout: 15_000 }
const TEST_TIMEOUT = 20_000
beforeAll(() => import('./initialMailPrefetchRun'), TEST_TIMEOUT)

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/** 메시지 목록 요청의 쿼리 파라미터를 모은다. */
const messageCalls: Record<string, string>[] = []
beforeEach(() => {
  messageCalls.length = 0
})

/** 화면(MailInbox)이 이 보기로 만드는 한 통씩 목록 키. 「아무것도 안 보냄」 단언은 startInitialMailPrefetch 가 돌려준 끝 promise 를 기다린 뒤에 한다. */
function screenKey(view: ReturnType<typeof resolveMailView>) {
  return mailMessagesInfiniteQuery(7, 'INBOX', '', view.unreadOnly, view.apiCategory, view.kind === 'needsReply', { folderId: view.folderId, flagged: false, view: undefined }).queryKey
}

interface Opts {
  accounts?: Record<string, unknown>[]
  accountsStatus?: number
  settingsStatus?: number
  listView?: string
}
function useHandlers({ accounts = [{ id: 7, classificationActive: true }], accountsStatus = 200, settingsStatus = 200, listView = 'MESSAGE' }: Opts = {}) {
  server.use(
    http.get(`${API}/mail/accounts`, () => (accountsStatus === 200 ? HttpResponse.json(accounts) : new HttpResponse(null, { status: accountsStatus }))),
    http.get(`${API}/mail/settings`, () => (settingsStatus === 200 ? HttpResponse.json({ composeMode: 'DOCK', listView }) : new HttpResponse(null, { status: settingsStatus }))),
    http.get(`${API}/mail/accounts/:id/unread-counts`, () => HttpResponse.json({ classificationActive: true })),
    http.get(`${API}/mail/accounts/:id/folders`, () => HttpResponse.json([])),
    http.get(`${API}/mail/accounts/:id/messages`, ({ request }) => {
      messageCalls.push(Object.fromEntries(new URL(request.url).searchParams))
      return HttpResponse.json([])
    }),
  )
}

describe('mailPrefetchTarget', () => {
  it('받은편지함 주소를 판정한다', () => {
    expect(mailPrefetchTarget('/mail', '')).toEqual({ accountId: null, list: true })
    expect(mailPrefetchTarget('/mail/7', '?messageId=3')).toEqual({ accountId: 7, list: true })
    expect(mailPrefetchTarget('/mail/7', '?folder=sent')).toEqual({ accountId: 7, list: false })
    expect(mailPrefetchTarget('/mail', '?messageId=3&q=a')).toEqual({ accountId: null, list: false })
    // 계정 없는 /mail 은 화면이 쿼리를 버리고 옮기므로 쿼리가 있으면 목록을 받지 않는다
    expect(mailPrefetchTarget('/mail', '?messageId=3')).toEqual({ accountId: null, list: false })
  })
  it('메일 화면이 아니면 null', () => {
    expect(mailPrefetchTarget('/mail/compose', '')).toBeNull()
    expect(mailPrefetchTarget('/mail/abc', '')).toBeNull()
    expect(mailPrefetchTarget('/issues', '')).toBeNull()
  })
})

describe('startInitialMailPrefetch', { timeout: TEST_TIMEOUT }, () => {
  it('계정·설정·분류 기본·대화 묶기로 목록을 한 번 받고 화면 키에 캐시한다', async () => {
    useHandlers({ listView: 'CONVERSATION' })
    const client = newClient()
    await startInitialMailPrefetch(client, { pathname: '/mail', search: '' })
    expect(messageCalls).toHaveLength(1)
    expect(messageCalls[0]).toMatchObject({ folder: 'INBOX', view: 'conversation' })
    expect(messageCalls[0].category).toBeTruthy()
    expect(client.getQueryData(mailMessagesInfiniteQuery(7, 'INBOX', '', false, messageCalls[0].category, false, { folderId: null, flagged: false, view: 'conversation' }).queryKey)).toBeDefined()
  })

  it('새로고침한 주소(history.state 에 열림 마크)는 앱 안 선택이라 화면과 같은 분류(category)로 받는다', async () => {
    useHandlers()
    // 열림 마크 — hasOpenMark 가 읽는 모양(history.state.usr['historyParam:messageId'] 가 숫자)
    window.history.replaceState({ usr: { 'historyParam:messageId': 1 } }, '', '/mail/7?messageId=3')
    const client = newClient()
    await startInitialMailPrefetch(client, { pathname: '/mail/7', search: '?messageId=3' })
    expect(messageCalls).toHaveLength(1)
    expect(messageCalls[0].category).toBeTruthy()
    const view = resolveMailView(new URLSearchParams('messageId=3'), true, { inAppSelection: true })
    expect(client.getQueryData(screenKey(view))).toBeDefined()
  })

  it('messageId 딥링크는 분류가 켜져 있어도 화면과 같은 키(category 없음)로 받는다', async () => {
    useHandlers()
    const client = newClient()
    await startInitialMailPrefetch(client, { pathname: '/mail/7', search: '?messageId=3' })
    expect(messageCalls).toHaveLength(1)
    expect(messageCalls[0]).not.toHaveProperty('category')
    const view = resolveMailView(new URLSearchParams('messageId=3'), true)
    expect(client.getQueryData(screenKey(view))).toBeDefined()
  })

  it('계정이 0개면 목록을 받지 않는다', async () => {
    useHandlers({ accounts: [] })
    const client = newClient()
    await startInitialMailPrefetch(client, { pathname: '/mail', search: '' })
    expect(messageCalls).toHaveLength(0)
  })

  it('목록에 없는 계정 번호면 목록을 받지 않는다', async () => {
    useHandlers()
    const client = newClient()
    await startInitialMailPrefetch(client, { pathname: '/mail/9', search: '' })
    expect(messageCalls).toHaveLength(0)
  })

  it('설정 조회가 실패하면 목록을 받지 않는다(계정은 받는다)', async () => {
    useHandlers({ settingsStatus: 500 })
    const client = newClient()
    await startInitialMailPrefetch(client, { pathname: '/mail', search: '' })
    expect(messageCalls).toHaveLength(0)
    expect(client.getQueryData(mailAccountKeys.all)).toBeDefined()
  })

  it('설정에 목록 보기가 없으면 한 통씩(view 없음)으로 받는다', async () => {
    useHandlers()
    server.use(http.get(`${API}/mail/settings`, () => HttpResponse.json({ composeMode: 'DOCK' })))
    await startInitialMailPrefetch(newClient(), { pathname: '/mail', search: '' })
    expect(messageCalls).toHaveLength(1)
    expect(messageCalls[0]).not.toHaveProperty('view')
  })

  it('앱 안 선택 여부를 직접 주면 history.state 의 열림 마크를 읽지 않는다', async () => {
    useHandlers()
    window.history.replaceState({ usr: { 'historyParam:messageId': 1 } }, '', '/mail/7?messageId=3')
    await startInitialMailPrefetch(newClient(), { pathname: '/mail/7', search: '?messageId=3' }, false)
    expect(messageCalls).toHaveLength(1)
    // 열림 마크가 있어도 false 를 받았으니 딥링크 보기 — category 없음
    expect(messageCalls[0]).not.toHaveProperty('category')
  })

  it('주소는 부른 때의 값으로 받는다 — 실행부를 불러오는 사이 바뀌어도 첫 주소의 보기다', async () => {
    useHandlers()
    const loc = { pathname: '/mail/7', search: '?messageId=3' }
    const done = startInitialMailPrefetch(newClient(), loc)
    loc.search = ''
    await done
    expect(messageCalls).toHaveLength(1)
    expect(messageCalls[0]).not.toHaveProperty('category')
  })

  it('분류가 꺼진 계정은 category 없이 받는다', async () => {
    useHandlers({ accounts: [{ id: 7, classificationActive: false }] })
    server.use(http.get(`${API}/mail/accounts/:id/unread-counts`, () => HttpResponse.json({ classificationActive: false })))
    await startInitialMailPrefetch(newClient(), { pathname: '/mail', search: '' })
    expect(messageCalls).toHaveLength(1)
    expect(messageCalls[0]).not.toHaveProperty('category')
  })

  it('다른 보기(?folder=sent)는 목록을 받지 않는다', async () => {
    useHandlers()
    const client = newClient()
    await startInitialMailPrefetch(client, { pathname: '/mail/7', search: '?folder=sent' })
    expect(messageCalls).toHaveLength(0)
    expect(client.getQueryData(mailAccountKeys.all)).toBeDefined()
  })

  it('두 번 불러도 요청은 한 번(문서당 한 번)', async () => {
    useHandlers()
    const client = newClient()
    const first = startInitialMailPrefetch(client, { pathname: '/mail', search: '' })
    expect(startInitialMailPrefetch(client, { pathname: '/mail', search: '' })).toBeUndefined()
    await first
    expect(messageCalls).toHaveLength(1)
    expect(startInitialMailPrefetch(client, { pathname: '/mail', search: '' })).toBeUndefined()
    expect(messageCalls).toHaveLength(1)
  })

  it('메일 주소가 아니면 done 을 세우지 않아 나중 호출이 받는다', async () => {
    useHandlers()
    const client = newClient()
    startInitialMailPrefetch(client, { pathname: '/login', search: '' })
    await startInitialMailPrefetch(client, { pathname: '/mail', search: '' })
    expect(messageCalls).toHaveLength(1)
  })

  it('계정 조회가 실패하면 실패 캐시를 남기지 않는다', async () => {
    useHandlers({ accountsStatus: 500 })
    const client = newClient()
    await startInitialMailPrefetch(client, { pathname: '/mail', search: '' })
    expect(client.getQueryState(mailAccountKeys.all)).toBeUndefined()
    expect(messageCalls).toHaveLength(0)
  })
})

/** 앱 셸 훅을 띄운다 — useAuth 는 활성 테넌트만 본다. */
function renderShellHook(client: QueryClient, tenantId: number | null = 1) {
  const auth = { activeTenant: tenantId == null ? null : { tenantId } } as unknown as AuthContextValue
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(AuthContext.Provider, { value: auth }, createElement(QueryClientProvider, { client }, children))
  return renderHook(() => useInitialMailPrefetch(), { wrapper })
}

describe('useInitialMailPrefetch (앱 셸 훅)', { timeout: TEST_TIMEOUT }, () => {
  it('메일 밖 주소(/issues)에서 렌더돼도 문서당 한 번을 소비해 나중 메일 호출이 요청하지 않는다', () => {
    useHandlers()
    const client = newClient()
    window.history.replaceState(null, '', '/issues')
    renderShellHook(client)
    expect(startInitialMailPrefetch(client, { pathname: '/mail', search: '' })).toBeUndefined()
    expect(messageCalls).toHaveLength(0)
    expect(client.getQueryData(mailAccountKeys.all)).toBeUndefined()
  })

  it('로그인 전에 탭한 메일 알림 목적지가 남아 있으면 / 에서 렌더돼도 그 목적지로 목록을 받는다', async () => {
    useHandlers()
    const client = newClient()
    sessionStorage.setItem(PENDING_PUSH_TARGET_KEY, JSON.stringify({ tenantId: 1, url: '/mail/7?messageId=3' }))
    renderShellHook(client, 1)
    await vi.waitFor(() => expect(messageCalls).toHaveLength(1), WAIT)
    // 알림 이동은 열림 마크 없는 딥링크라 전체 보기(category 없음)다
    expect(messageCalls[0]).not.toHaveProperty('category')
    // 훅은 끝 promise 를 버리므로 남은 요청(메일함 등)이 끝날 때까지 기다린다 — 핸들러를 되돌린 뒤 다음 테스트에서 처리 안 된 요청이 되지 않게.
    await vi.waitFor(() => expect(client.isFetching()).toBe(0), WAIT)
  })

  it('다른 테넌트의 알림 목적지면 전체 리로드로 옮겨 가므로 받지 않는다', () => {
    useHandlers()
    const client = newClient()
    sessionStorage.setItem(PENDING_PUSH_TARGET_KEY, JSON.stringify({ tenantId: 2, url: '/mail/7' }))
    renderShellHook(client, 1)
    expect(client.getQueryCache().getAll()).toHaveLength(0)
    expect(messageCalls).toHaveLength(0)
  })
})
