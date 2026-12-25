// 메일 사이드바(계정 스위처·폴더·하위 분류·보관/내 메일함) + 서버 메일함 보기 + 목록 이어 보기 — 화면 테스트(WP-984, WP-995).
// 활성 항목(aria-current)·안 읽은 수·트리 접기·메일함 목록 folderId·가져오기 POST(older)·상태 줄·모두 읽음 범위·
// 서버 이전 메일 가져오기(짧은 목록)는 브라우저 없이 판정되므로 mail-sidebar.spec.ts·mail-folders.spec.ts·mail-older.spec.ts 에서 옮겼다.
// 남은 E2E: 선택 행의 계산된 배경(@layout), 트리 들여쓰기·긴 이름 넘침(@layout), 스크롤로 다음 페이지 잇기(@layout).
// 메일 모듈만 renderScreen 으로 띄운다(testkit-b4).
import { onlineManager, useQueryClient } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useLayoutEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { expectBusyButton, expectReadyButton } from '@/test/dialogSubmit'
import { record, renderMail, unreadCounts } from '@/test/kits/mail/testkit-b4'
import { gate } from '@/test/loadErrorRetry'
import { pausedStatuses } from '@/test/offline'
import type { MailFolderSyncResult, MailServerFolder } from '@/types/mailFolder'
import type { EmailMessageSummary, MailOlderResult } from '@/types/mailMessage'

import { mailAccount, mailServerFolder, summary } from '../../../e2e/factories/mail.factory'

const LIST = '/api/v1/mail/accounts/1/messages'
const FOLDERS = '/api/v1/mail/accounts/1/folders'
const BOX_SYNC = `${FOLDERS}/5/sync`
const OLDER = '/api/v1/mail/accounts/1/messages/older'

// 목록 끝 감시 줄 — 짧은 목록은 끝이 바로 보이는 것과 같게, 관찰을 시작하면 곧 「보인다」고 알린다.
// jsdom 은 레이아웃이 없어 기본 구현(setup.ts)은 아무것도 알리지 않는다. 긴 목록을 스크롤해 잇는 것은 E2E @layout 이 본다.
beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private cb: IntersectionObserverCallback
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb
      }
      private timer: ReturnType<typeof setTimeout> | undefined
      observe(el: Element) {
        // 브라우저처럼 다음 프레임에 첫 교차를 알린다 — 그 전에 끊기면(disconnect) 알리지 않는다.
        this.timer = setTimeout(() => this.cb([{ isIntersecting: true, target: el } as IntersectionObserverEntry], this as unknown as IntersectionObserver), 16)
      }
      unobserve() {}
      disconnect() {
        clearTimeout(this.timer)
      }
      takeRecords() {
        return []
      }
    },
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  // 가짜 타이머를 쓴 테스트가 단언에서 실패해도 뒤 테스트로 새지 않게 늘 되돌린다.
  vi.useRealTimers()
})

const COUNTS = unreadCounts({ inbox: 4, byCategory: { 업무: 2, 개인: 1, 알림: 1, 프로모션: 0, 뉴스레터: 0 } })
const countsHandler = (c = COUNTS) => http.get('/api/v1/mail/accounts/:id/unread-counts', () => HttpResponse.json(c))

// ── 계정 스위처·폴더(mail-sidebar.spec) ─────────────────────────────────────────────

test('계정 스위처로 다른 계정을 고르면 /mail/:id 로 가고 폴더는 받은편지함으로 돌아간다', async () => {
  const list1 = record('get', LIST, () => HttpResponse.json([]))
  const { user, location } = renderMail('/mail/2?folder=sent', {
    accounts: [mailAccount({ id: 1, emailAddress: 'me@example.com' }), mailAccount({ id: 2, emailAddress: 'work@example.com' })],
    handlers: [list1.handler],
  })
  expect(await screen.findByTestId('mail-account-switcher')).toHaveTextContent('work@example.com')
  await user.click(screen.getByTestId('mail-account-switcher'))
  await user.click(await screen.findByTestId('mail-account-1'))
  await waitFor(() => expect(location()).toBe('/mail/1'))
  expect(screen.getByTestId('mail-account-switcher')).toHaveTextContent('me@example.com')
  await waitFor(() => expect(list1.calls.length).toBeGreaterThan(0))
  expect(list1.calls.every((c) => c.url.searchParams.get('folder') !== 'SENT')).toBe(true)
})

test('보낸편지함에 들어가면 그 항목만 aria-current=page 와 선택 표시(bg-selected·막대)를 갖는다', async () => {
  renderMail('/mail/1?folder=sent')
  const sent = await screen.findByTestId('mail-folder-sent')
  await waitFor(() => expect(sent).toHaveAttribute('aria-current', 'page'))
  const inbox = screen.getByTestId('mail-folder-inbox')
  expect(inbox).not.toHaveAttribute('aria-current', 'page')
  expect(sent.className).toMatch(/bg-selected/)
  expect(sent.className).toMatch(/selection-bar/)
  expect(inbox.className).not.toMatch(/bg-selected/)
  expect(inbox.className).not.toMatch(/selection-bar/)
})

test('기본 진입은 업무가 활성이고 업무로 목록을 받으며, 받은편지함·하위 분류마다 안 읽은 수(0 은 숨김)를 보인다(WP-186)', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  renderMail('/mail/1', { handlers: [list.handler, countsHandler()] })
  await waitFor(() => expect(list.last()?.url.searchParams.get('category')).toBe('업무'))
  await waitFor(() => expect(screen.getByTestId('mail-filter-category-업무')).toHaveAttribute('aria-current', 'page'))
  expect(screen.getByTestId('mail-folder-inbox')).not.toHaveAttribute('aria-current', 'page')
  expect(await screen.findByTestId('mail-count-inbox')).toHaveTextContent('4')
  expect(screen.getByTestId('mail-count-category-업무')).toHaveTextContent('2')
  expect(screen.queryByTestId('mail-count-category-프로모션')).not.toBeInTheDocument()
  expect(within(screen.getByTestId('mail-sidebar')).queryByText('분류', { exact: true })).not.toBeInTheDocument()
})

test('받은편지함을 누르면 category=all 로 가고 활성, 목록 API 엔 category 를 싣지 않는다(WP-186)', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  const { user, location } = renderMail('/mail/1', { handlers: [list.handler, countsHandler()] })
  await user.click(await screen.findByTestId('mail-folder-inbox'))
  await waitFor(() => expect(location()).toBe('/mail/1?category=all'))
  await waitFor(() => expect(screen.getByTestId('mail-folder-inbox')).toHaveAttribute('aria-current', 'page'))
  await waitFor(() => expect(list.last().url.searchParams.has('category')).toBe(false))
})

test('AI 분류가 꺼지면 하위 분류를 숨기고 받은편지함이 활성(WP-186)', async () => {
  renderMail(`/mail/1?category=${encodeURIComponent('업무')}`, { handlers: [countsHandler({ ...COUNTS, classificationActive: false })] })
  await waitFor(() => expect(screen.getByTestId('mail-folder-inbox')).toHaveAttribute('aria-current', 'page'))
  expect(screen.queryByTestId('mail-filter-category-업무')).not.toBeInTheDocument()
})

// ── 보관·내 메일함(mail-folders.spec, WP-961) ─────────────────────────────────────────────

const DAY = 86_400_000
const syncedAt = () => new Date().toISOString()
const since = (days: number) => new Date(Date.now() - days * DAY).toISOString()

/** 보관(안 읽은 2) + 프로젝트(3) › 견적(0) + 개인 보관(1) + 묶음(열 수 없음) › 하위. */
function folderList(over: Partial<Record<number, Partial<MailServerFolder>>> = {}): MailServerFolder[] {
  return [
    mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE', unreadCount: 2, ...over[1] }),
    mailServerFolder({ id: 5, displayName: '프로젝트', unreadCount: 3, ...over[5] }),
    mailServerFolder({ id: 6, displayName: '견적', parentId: 5, unreadCount: 0, ...over[6] }),
    mailServerFolder({ id: 7, displayName: '아주 긴 이름의 개인 보관 메일함 — 사이드바 폭을 넘는 이름', unreadCount: 1, ...over[7] }),
    mailServerFolder({ id: 8, displayName: '묶음', selectable: false, unreadCount: null, ...over[8] }),
    mailServerFolder({ id: 9, displayName: '묶음 하위', parentId: 8, unreadCount: 0, ...over[9] }),
  ]
}

const syncResult = (over: Partial<MailFolderSyncResult> = {}): MailFolderSyncResult => ({
  running: false, fetched: 3, saved: 3, seenChanged: 0, removed: 0, syncedSince: since(90), folderSyncedAt: syncedAt(), ...over,
})

/** 메일함 목록(가변)·안 읽은 수·목록(AI 배지가 붙은 10) — 목록 요청은 기록한다. */
function folderHandlers(folders: () => MailServerFolder[]) {
  const list = record('get', LIST, () =>
    HttpResponse.json([summary({ id: 10, aiCategory: '업무', aiNeedsReply: true, seen: false, categoryPending: true })]),
  )
  return {
    list,
    handlers: [list.handler, countsHandler(), http.get('/api/v1/mail/accounts/1/folders', () => HttpResponse.json(folders()))],
  }
}

test('보관은 기본 메일함 줄(「보관」·?box=1·안 읽은 2), 내 메일함은 트리(0 숨김·묶음은 펼치기 버튼)이고 접힘은 다시 그려도 남는다', async () => {
  const { handlers } = folderHandlers(() => folderList())
  const view = renderMail('/mail/1', { handlers })
  const { user, location } = view
  const archive = await within(await screen.findByTestId('mail-folder-toggle')).findByTestId('mail-folder-archive')
  expect(archive).toHaveTextContent('보관')
  expect(archive).toHaveAttribute('href', '/mail/1?box=1')
  expect(screen.getByTestId('mail-count-archive')).toHaveTextContent('2')

  expect(within(screen.getByTestId('mail-sidebar')).getByText('내 메일함', { exact: true })).toBeInTheDocument()
  const tree = screen.getByTestId('mail-user-folders')
  expect(within(tree).queryByTestId('mail-box-1')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-count-box-5')).toHaveTextContent('3')
  expect(screen.queryByTestId('mail-count-box-6')).not.toBeInTheDocument()
  expect(screen.getByTestId('mail-box-7')).toHaveAttribute('title', expect.stringMatching(/사이드바 폭을 넘는 이름/))

  // 묶음(selectable=false)은 링크가 아니라 펼치기 버튼 — 눌러도 이동하지 않는다.
  const group = screen.getByTestId('mail-box-8')
  expect(group.tagName).toBe('BUTTON')
  expect(group).toHaveAttribute('aria-expanded', 'true')
  await user.click(group)
  expect(group).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('mail-box-9')).not.toBeInTheDocument()
  expect(location()).toBe('/mail/1')

  // ▾ 로 프로젝트 접기 → 견적 숨김. 화면을 다시 그려도(새로 고침과 같이 계정별 저장소에서 읽어) 접힌 채.
  await user.click(screen.getByTestId('mail-box-toggle-5'))
  expect(screen.getByTestId('mail-box-toggle-5')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('mail-box-6')).not.toBeInTheDocument()
  view.unmount()
  const again = renderMail('/mail/1', { handlers: folderHandlers(() => folderList()).handlers })
  expect(await screen.findByTestId('mail-box-toggle-5')).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByTestId('mail-box-6')).not.toBeInTheDocument()
  await again.user.click(screen.getByTestId('mail-box-toggle-5'))
  expect(screen.getByTestId('mail-box-6')).toBeInTheDocument()
})

test('사용자 메일함이 없으면 구역을 숨기고, 보관도 없으면 보관 줄도 없다', async () => {
  const folders = record('get', '/api/v1/mail/accounts/1/folders', () => HttpResponse.json([]))
  renderMail('/mail/1', { handlers: [folders.handler, countsHandler()] })
  await waitFor(() => expect(folders.calls.length).toBeGreaterThan(0))
  expect(await screen.findByTestId('mail-folder-sent')).toBeInTheDocument()
  await act(() => new Promise((r) => setTimeout(r, 50)))
  expect(screen.queryByTestId('mail-folder-archive')).not.toBeInTheDocument()
  // WP-1681 서버 휴지통이 목록에 없으면 휴지통 줄도 없다.
  expect(screen.queryByTestId('mail-folder-trash')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-user-folders')).not.toBeInTheDocument()
  expect(within(screen.getByTestId('mail-sidebar')).queryByText('내 메일함', { exact: true })).not.toBeInTheDocument()
})

test('접힌 부모 안의 메일함을 주소로 열면 부모를 펼쳐 활성 행을 보인다', async () => {
  window.localStorage.setItem('mail-folder-collapsed:1', '[5]')
  const { handlers } = folderHandlers(() => folderList({ 6: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }))
  renderMail('/mail/1?box=6', {
    handlers: [...handlers, http.post('/api/v1/mail/accounts/1/folders/6/sync', () => HttpResponse.json(syncResult()))],
  })
  await waitFor(() => expect(screen.getByTestId('mail-box-toggle-5')).toHaveAttribute('aria-expanded', 'true'))
  expect(screen.getByTestId('mail-box-6')).toHaveAttribute('aria-current', 'page')
})

test('메일함 클릭 → folderId 로만 목록, 열 때 가져오기(older=false)·상태 줄·제목·배지 없음, 새로 고침·더 가져오기·토글·행 열기', async () => {
  let synced = false
  const { list, handlers } = folderHandlers(() => folderList(synced ? { 6: { folderSyncedAt: syncedAt(), syncedSince: since(90) } } : {}))
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  const syncs = record('post', '/api/v1/mail/accounts/1/folders/6/sync', async ({ url }) => {
    const older = url.searchParams.get('older') === 'true'
    if (!older) await held
    synced = true
    return HttpResponse.json(syncResult(older ? { saved: 4, syncedSince: since(180) } : {}))
  })
  const { user, location } = renderMail('/mail/1', {
    handlers: [syncs.handler, ...handlers, http.get('/api/v1/mail/messages/10', () => HttpResponse.json({}))],
  })
  await user.click(await screen.findByTestId('mail-box-6'))
  await waitFor(() => expect(location()).toBe('/mail/1?box=6'))
  await waitFor(() => expect(screen.getByTestId('mail-box-6')).toHaveAttribute('aria-current', 'page'))
  expect(screen.getByTestId('mail-filter-category-업무')).not.toHaveAttribute('aria-current', 'page')

  await waitFor(() => expect(list.last().url.searchParams.get('folderId')).toBe('6'))
  const q = list.last().url.searchParams
  expect(q.has('category')).toBe(false)
  expect(q.has('needsReply')).toBe(false)
  expect(q.has('folder')).toBe(false)

  await waitFor(() => expect(syncs.calls).toHaveLength(1))
  expect(syncs.last().url.searchParams.get('older')).toBe('false')
  expect(await screen.findByTestId('mail-box-status-text')).toHaveTextContent('메일함을 가져오는 중…')
  const listCalls = list.calls.length
  release()
  await waitFor(() => expect(screen.getByTestId('mail-box-status-text').textContent).toMatch(/^최근 90일 · .+에 가져옴$/))
  await waitFor(() => expect(list.calls.length).toBeGreaterThan(listCalls))
  expect(syncs.calls).toHaveLength(1)

  // 경로는 최상위 메일함부터 — 사이드바 구역 이름 「내 메일함」은 넣지 않는다(WP-979 §B-1).
  // 보이는 줄(첫 ol)만 본다 — 같은 nav 안의 접기 판정용 측정 사본(숨김)이 글자를 한 벌 더 갖는다.
  expect(screen.getByTestId('mail-breadcrumb').querySelector('ol')!.textContent).toMatch(/^프로젝트\s*견적$/)
  expect(screen.getByTestId('page-header').querySelector('h1')!.textContent).toBe('견적')
  await waitFor(() => expect(document.title).toMatch(/^견적 · 메일/))
  expect(screen.getByTestId('mail-row-10')).toBeInTheDocument()
  for (const id of ['mail-badge-category-10', 'mail-badge-needsreply-10', 'mail-badge-pending-10', 'mail-sync']) {
    expect(screen.queryByTestId(id)).not.toBeInTheDocument()
  }
  expect(screen.getByTestId('mail-unread-toggle')).toBeInTheDocument()

  await user.click(screen.getByTestId('mail-box-refresh'))
  await waitFor(() => expect(syncs.calls).toHaveLength(2))
  expect(syncs.last().url.searchParams.get('older')).toBe('false')

  await user.click(screen.getByTestId('mail-box-older'))
  await waitFor(() => expect(syncs.calls).toHaveLength(3))
  expect(syncs.last().url.searchParams.get('older')).toBe('true')
  expect(await screen.findByText('이전 메일 4통을 더 가져왔습니다')).toBeInTheDocument()

  await user.click(screen.getByTestId('mail-unread-toggle'))
  await waitFor(() => expect(location()).toMatch(/box=6&unread=true|unread=true&box=6/))
  await waitFor(() => expect(list.last().url.searchParams.get('unread')).toBe('true'))
  expect(list.last().url.searchParams.get('folderId')).toBe('6')

  await user.click(screen.getByTestId('mail-row-10'))
  await waitFor(() => expect(location()).toMatch(/messageId=10/))
  expect(location()).toMatch(/box=6/)
})

test('더 가져오기 결과는 다른 메일함을 연 뒤에도 토스트로 알린다', async () => {
  const { handlers } = folderHandlers(() => folderList({ 6: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }))
  let releaseOlder!: () => void
  const olderPending = new Promise<void>((resolve) => (releaseOlder = resolve))
  const folderSync = record('post', '/api/v1/mail/accounts/1/folders/6/sync', async ({ url }) => {
    const older = url.searchParams.get('older') === 'true'
    if (older) await olderPending
    return HttpResponse.json(syncResult(older ? { saved: 2, syncedSince: since(180) } : {}))
  })
  const archiveSync = record('post', '/api/v1/mail/accounts/1/folders/1/sync', () => HttpResponse.json(syncResult()))
  const { user } = renderMail('/mail/1?box=6', { handlers: [folderSync.handler, archiveSync.handler, ...handlers] })

  try {
    await waitFor(() => expect(screen.getByTestId('mail-box-status-text').textContent).toMatch(/^최근 90일 · .+에 가져옴$/))
    await user.click(screen.getByTestId('mail-box-older'))
    await waitFor(() => expect(folderSync.calls).toHaveLength(2))
    await user.click(await screen.findByTestId('mail-folder-archive'))
    await waitFor(() => expect(archiveSync.calls).toHaveLength(1))

    releaseOlder()
    expect(await screen.findByText('이전 메일 2통을 더 가져왔습니다')).toBeInTheDocument()
  } finally {
    releaseOlder()
  }
})

test('더 가져오기 중 필터를 지우면 현재 메일 목록 재조회가 끝날 때까지 빈 메일함으로 확정하지 않는다', async () => {
  const older = gate()
  const visibleRefresh = gate()
  let holdVisibleRefresh = false
  const list = record('get', LIST, async ({ url }) => {
    if (holdVisibleRefresh && !url.searchParams.has('unread')) await visibleRefresh.promise
    return HttpResponse.json([])
  })
  const folders = http.get('/api/v1/mail/accounts/1/folders', () =>
    HttpResponse.json(folderList({ 6: { folderSyncedAt: syncedAt(), syncedSince: since(90) } })),
  )
  const sync = record('post', '/api/v1/mail/accounts/1/folders/6/sync', async ({ url }) => {
    if (url.searchParams.get('older') === 'true') await older.promise
    return HttpResponse.json(syncResult(url.searchParams.get('older') === 'true' ? { saved: 1 } : { fetched: 0, saved: 0 }))
  })
  const { user, location } = renderMail('/mail/1?box=6', { handlers: [list.handler, folders, sync.handler] })

  try {
    await waitFor(() => expect(screen.getByTestId('mail-box-status-text').textContent).toMatch(/^최근 90일 · .+에 가져옴$/))
    await user.click(screen.getByTestId('mail-unread-toggle'))
    await waitFor(() => expect(location()).toMatch(/unread=true/))
    await waitFor(() => expect(list.calls.some((call) => call.url.searchParams.get('unread') === 'true')).toBe(true))

    await user.click(screen.getByTestId('mail-box-older'))
    await waitFor(() => expect(sync.calls.some((call) => call.url.searchParams.get('older') === 'true')).toBe(true))
    const unfilteredCalls = list.calls.filter((call) => !call.url.searchParams.has('unread')).length
    holdVisibleRefresh = true
    await user.click(screen.getByTestId('mail-unread-toggle'))
    await waitFor(() => expect(location()).not.toMatch(/unread=true/))

    older.release()
    await waitFor(() => expect(list.calls.filter((call) => !call.url.searchParams.has('unread')).length).toBeGreaterThan(unfilteredCalls))
    expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent('메일함을 가져오는 중…')
    expect(screen.queryByText('이 메일함에 메일이 없습니다')).not.toBeInTheDocument()

    visibleRefresh.release()
    await waitFor(() => expect(screen.getByTestId('mail-box-status-text').textContent).toMatch(/^최근 90일 · .+에 가져옴$/))
    expect(await screen.findByText('이 메일함에 메일이 없습니다')).toBeInTheDocument()
  } finally {
    older.release()
    visibleRefresh.release()
  }
})

test('이미 가져온 메일함에서 필터 목록을 다시 받는 동안 상태 줄은 가져오는 중으로 바뀌지 않는다', async () => {
  let releaseUnread!: () => void
  const unreadPending = new Promise<void>((resolve) => (releaseUnread = resolve))
  const list = record('get', LIST, async ({ url }) => {
    if (url.searchParams.get('unread') === 'true') await unreadPending
    return HttpResponse.json([])
  })
  const folders = http.get('/api/v1/mail/accounts/1/folders', () =>
    HttpResponse.json(folderList({ 6: { unreadCount: 3, folderSyncedAt: syncedAt(), syncedSince: since(90) } })),
  )
  const sync = http.post('/api/v1/mail/accounts/1/folders/6/sync', () => HttpResponse.json(syncResult({ fetched: 0, saved: 0 })))
  const { user } = renderMail('/mail/1?box=6', { handlers: [list.handler, countsHandler(), folders, sync] })

  try {
    const status = await screen.findByTestId('mail-box-status-text')
    await waitFor(() => expect(status.textContent).toMatch(/^최근 90일 · .+에 가져옴$/))
    const initialCalls = list.calls.length
    await user.click(screen.getByTestId('mail-unread-toggle'))
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(initialCalls))
    await waitFor(() => expect(list.last().url.searchParams.get('unread')).toBe('true'))

    expect(status).toHaveTextContent(/^최근 90일 · .+에 가져옴$/)
    expect(status).not.toHaveTextContent('메일함을 가져오는 중…')
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument()
  } finally {
    releaseUnread()
  }
})

test('보관을 열면 제목 「보관」, 가져오기는 보관 id 로 — 다른 보기에 갔다 다시 열면 또 가져온다', async () => {
  const { list, handlers } = folderHandlers(() => folderList())
  const syncs = record('post', '/api/v1/mail/accounts/1/folders/1/sync', () => HttpResponse.json(syncResult()))
  const { user } = renderMail('/mail/1', { handlers: [syncs.handler, ...handlers] })
  await user.click(await screen.findByTestId('mail-folder-archive'))
  await waitFor(() => expect(screen.getByTestId('mail-folder-archive')).toHaveAttribute('aria-current', 'page'))
  expect(screen.getByTestId('page-header').querySelector('h1')).toHaveTextContent(/^보관$/)
  await waitFor(() => expect(list.last().url.searchParams.get('folderId')).toBe('1'))
  await waitFor(() => expect(syncs.calls).toHaveLength(1))
  expect(syncs.last().url.searchParams.get('older')).toBe('false')
  await user.click(screen.getByTestId('mail-folder-inbox'))
  await waitFor(() => expect(screen.getByTestId('mail-folder-inbox')).toHaveAttribute('aria-current', 'page'))
  await user.click(screen.getByTestId('mail-folder-archive'))
  await waitFor(() => expect(syncs.calls).toHaveLength(2))
})

// ── 휴지통(WP-1681) ─────────────────────────────────────────────

/** 기본 목록 + 서버 휴지통(이름은 Deleted Items, 안 읽은 3 — 사이드바에는 수를 보이지 않는다). */
const withTrash = (over: Partial<MailServerFolder> = {}) => () => [
  ...folderList(),
  mailServerFolder({ id: 20, displayName: 'Deleted Items', role: 'TRASH', unreadCount: 3, ...over }),
]

test('휴지통은 「보관」 바로 다음 줄에 「휴지통」(서버 이름과 무관)·?box=20, 안 읽은 수 배지가 없고 내 메일함 트리에 없다', async () => {
  const { handlers } = folderHandlers(withTrash())
  renderMail('/mail/1', { handlers })
  const nav = await screen.findByTestId('mail-folder-toggle')
  const trash = await within(nav).findByTestId('mail-folder-trash')
  expect(trash).toHaveTextContent(/^휴지통$/)
  expect(trash).toHaveAttribute('href', '/mail/1?box=20')
  const links = within(nav).getAllByRole('link').map((a) => a.getAttribute('data-testid'))
  expect(links.indexOf('mail-folder-trash')).toBe(links.indexOf('mail-folder-archive') + 1)
  expect(within(trash).queryByText('3')).not.toBeInTheDocument()
  expect(within(screen.getByTestId('mail-user-folders')).queryByTestId('mail-box-20')).not.toBeInTheDocument()
})

test('WP-1681: 안 읽음만 보기 중에도 휴지통 링크는 안 읽음 거르기 없이 연다(보관 링크는 거르기를 이어 간다)', async () => {
  const { handlers } = folderHandlers(withTrash())
  renderMail('/mail/1?unread=true', { handlers })
  const nav = await screen.findByTestId('mail-folder-toggle')
  expect(await within(nav).findByTestId('mail-folder-archive')).toHaveAttribute('href', '/mail/1?box=1&unread=true')
  expect(await within(nav).findByTestId('mail-folder-trash')).toHaveAttribute('href', '/mail/1?box=20')
})

test('휴지통 보기 — 제목 「휴지통」·활성, 상태 줄은 「최근 30일 · …에 가져옴」과 새로 고침만(더 가져오기 없음)', async () => {
  const { list, handlers } = folderHandlers(withTrash({ folderSyncedAt: syncedAt(), syncedSince: since(45) }))
  const syncs = record('post', '/api/v1/mail/accounts/1/folders/20/sync', () => HttpResponse.json(syncResult({ syncedSince: since(30) })))
  const { user } = renderMail('/mail/1', { handlers: [syncs.handler, ...handlers] })
  await user.click(await screen.findByTestId('mail-folder-trash'))
  await waitFor(() => expect(screen.getByTestId('mail-folder-trash')).toHaveAttribute('aria-current', 'page'))
  expect(screen.getByTestId('page-header').querySelector('h1')).toHaveTextContent(/^휴지통$/)
  await waitFor(() => expect(list.last().url.searchParams.get('folderId')).toBe('20'))
  await waitFor(() => expect(syncs.calls).toHaveLength(1))
  await waitFor(() => expect(screen.getByTestId('mail-box-status-text').textContent).toMatch(/^최근 30일 · .+에 가져옴$/))
  expect(screen.queryByTestId('mail-box-older')).not.toBeInTheDocument()
  await user.click(screen.getByTestId('mail-box-refresh'))
  await waitFor(() => expect(syncs.calls).toHaveLength(2))
  expect(syncs.last().url.searchParams.get('older')).toBe('false')
})

test('휴지통을 동기화하면 휴지통 수를 다시 받을 때까지 진행 중으로 표시한다', async () => {
  const trashRefresh = gate()
  const list = record('get', LIST, () => HttpResponse.json([]))
  const trashCount = record('get', '/api/v1/mail/accounts/1/trash/count', async (_call, count) => {
    if (count > 1) await trashRefresh.promise
    return HttpResponse.json({ count: 5 })
  })
  const sync = record('post', '/api/v1/mail/accounts/1/folders/20/sync', () =>
    HttpResponse.json(syncResult({ syncedSince: since(30) })),
  )
  const { user } = renderMail('/mail/1', {
    handlers: [
      list.handler,
      trashCount.handler,
      http.get(FOLDERS, () => HttpResponse.json(withTrash({ folderSyncedAt: syncedAt(), syncedSince: since(30) })())),
      sync.handler,
    ],
  })
  try {
    await user.click(await screen.findByTestId('mail-folder-trash'))
    await waitFor(() => expect(sync.calls).toHaveLength(1))
    await waitFor(() => expect(trashCount.calls).toHaveLength(2))
    expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent('메일함을 가져오는 중…')

    trashRefresh.release()
    await waitFor(() => expect(screen.getByTestId('mail-box-status-text').textContent).toMatch(/^최근 30일 · .+에 가져옴$/))
  } finally {
    trashRefresh.release()
  }
})

test('목록에 없는 메일함 id 는 「찾을 수 없습니다」, 더 가져오기 비활성, 가져오기를 보내지 않는다', async () => {
  const { handlers } = folderHandlers(() => folderList())
  const syncs = record('post', '/api/v1/mail/accounts/1/folders/:id/sync', () => HttpResponse.json(syncResult()))
  renderMail('/mail/1?box=404', { handlers: [syncs.handler, ...handlers] })
  await waitFor(() => expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent('메일함을 찾을 수 없습니다'))
  expect(screen.getByTestId('mail-box-older')).toBeDisabled()
  await act(() => new Promise((r) => setTimeout(r, 50)))
  expect(syncs.calls).toHaveLength(0)
})

test('메일함 모두 읽음 — 건수 조회·실행 모두 folderId 범위(분류 없음), 본문은 asOf 그대로', async () => {
  const AS_OF = '2026-10-25T01:00:00.123456Z'
  const { handlers } = folderHandlers(() => folderList({ 5: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }))
  const count = record('get', '/api/v1/mail/accounts/1/messages/unread-count', () => HttpResponse.json({ count: 3, asOf: AS_OF }))
  const run = record('post', '/api/v1/mail/accounts/1/messages/mark-all-read', () => HttpResponse.json({ updated: 3 }))
  const { user } = renderMail('/mail/1?box=5', {
    handlers: [count.handler, run.handler, http.post('/api/v1/mail/accounts/1/folders/5/sync', () => HttpResponse.json(syncResult())), ...handlers],
  })
  await waitFor(() => expect(screen.getByTestId('mail-mark-all-read')).toBeEnabled())
  await user.click(screen.getByTestId('mail-mark-all-read'))
  await waitFor(() => expect(count.calls).toHaveLength(1))
  expect(count.last().url.searchParams.get('folderId')).toBe('5')
  expect(count.last().url.searchParams.has('category')).toBe(false)
  const dlg = await screen.findByTestId('mail-mark-all-dialog')
  expect(dlg).toHaveTextContent('프로젝트')
  expect(dlg).not.toHaveTextContent('내 메일함')
  expect(dlg).toHaveTextContent('3통')
  await user.click(screen.getByTestId('mail-mark-all-confirm'))
  await waitFor(() => expect(run.calls).toHaveLength(1))
  expect(run.last().url.searchParams.get('folderId')).toBe('5')
  expect(run.last().body).toEqual({ category: null, needsReply: false, query: null, asOf: AS_OF })
  expect(await screen.findByText('3통 읽음 처리')).toBeInTheDocument()
})

test('메일함 안 읽은 수가 0 이면 모두 읽음이 꺼지고, 가져오기 실패는 서버 문구 토스트', async () => {
  const { handlers } = folderHandlers(() => folderList())
  renderMail('/mail/1?box=6', {
    handlers: [
      http.post('/api/v1/mail/accounts/1/folders/6/sync', () =>
        HttpResponse.json({ status: 502, message: '메일 서버에 연결하지 못했습니다' }, { status: 502 }),
      ),
      ...handlers,
    ],
  })
  expect(await screen.findByText('메일 서버에 연결하지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent('메일함을 가져오지 못했습니다'))
  expect(screen.getByTestId('mail-mark-all-read')).toBeDisabled()
})

/** 서버 메일함 상태 줄과 빈 목록 안내를 함께 확인하고 라이브 영역을 돌려준다. */
async function expectBoxState(statusText: string | RegExp, title: string) {
  return waitFor(() => {
    expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent(statusText)
    const region = within(screen.getByTestId('mail-box-empty')).getByRole('status')
    expect(within(region).getByText(title, { exact: true })).toBeInTheDocument()
    return region
  })
}

test.each([
  { name: '조회 실패', response: () => new HttpResponse(null, { status: 500 }), text: '메일함 목록을 불러오지 못했습니다' },
  { name: '삭제된 주소', response: () => HttpResponse.json([]), text: '메일함을 찾을 수 없습니다' },
])('폴더 조회가 대기하는 동안 0건을 확정하지 않고 $name 결과를 두 영역에 표시한다', async ({ response, text }) => {
  const folders = gate()
  const list = record('get', LIST, () => HttpResponse.json([]))
  const { queryClient } = renderMail('/mail/1?box=5', {
    handlers: [
      list.handler,
      http.get(FOLDERS, async () => {
        await folders.promise
        return response()
      }),
    ],
  })
  try {
    await waitFor(() => {
      expect(list.calls).toHaveLength(1)
      expect(queryClient.isFetching({ queryKey: ['mail-messages', 1] })).toBe(0)
    })
    const loading = await expectBoxState('메일함을 가져오는 중…', '메일함을 가져오는 중…')
    expect(loading).not.toHaveTextContent('이 메일함에 메일이 없습니다')
    expect(screen.getByTestId('mail-box-refresh')).toBeDisabled()
    folders.release()
    expect(await expectBoxState(text, text)).toBe(loading)
  } finally {
    folders.release()
  }
})

test.each(['메일함 목록', '메일 목록'])('빈 메일함의 %s 배경 재조회는 상태 안내를 바꾸지 않는다', async (target) => {
  const requery = gate()
  const syncedFolder = { 8: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }
  let holdRequery = false
  const folders = record('get', FOLDERS, async (_call, count) => {
    if (holdRequery && count > 1) await requery.promise
    return HttpResponse.json(folderList(syncedFolder))
  })
  const list = record('get', LIST, async (_call, count) => {
    if (holdRequery && count > 1) await requery.promise
    return HttpResponse.json([])
  })
  const { queryClient } = renderMail('/mail/1?box=8', { handlers: [folders.handler, list.handler] })
  try {
    const status = await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')
    const statusText = screen.getByTestId('mail-box-status-text')
    const previousText = statusText.textContent
    const previousLiveText = status.textContent
    const queryKey = target === '메일함 목록'
      ? ['mail-unread-counts', 1, 'folders']
      : queryClient.getQueryCache().findAll({ queryKey: ['mail-messages', 1] })[0]?.queryKey
    expect(queryKey).toBeDefined()
    holdRequery = true

    let refetch!: Promise<void>
    await act(async () => {
      refetch = queryClient.invalidateQueries({ queryKey, exact: true })
    })
    await waitFor(() => expect(target === '메일함 목록' ? folders.calls : list.calls).toHaveLength(2))
    expect(screen.getByTestId('mail-box-status-text')).toBe(statusText)
    expect(statusText).toHaveTextContent(previousText ?? '')
    expect(within(screen.getByTestId('mail-box-empty')).getByRole('status')).toBe(status)
    expect(status).toHaveTextContent(previousLiveText ?? '')

    requery.release()
    await act(async () => refetch)
    expect(await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')).toBe(status)
  } finally {
    requery.release()
  }
})

test('메일함 목록의 배경 재조회 실패는 기존 메일함 빈 상태를 유지한다', async () => {
  const requery = gate()
  const folders = record('get', FOLDERS, async (_call, count) => {
    if (count > 1) {
      await requery.promise
      return new HttpResponse(null, { status: 500 })
    }
    return HttpResponse.json(folderList({ 8: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }))
  })
  const list = record('get', LIST, () => HttpResponse.json([]))
  const { queryClient } = renderMail('/mail/1?box=8', { handlers: [folders.handler, list.handler] })
  try {
    const status = await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')
    const statusText = screen.getByTestId('mail-box-status-text')
    let refetch!: Promise<void>
    await act(async () => {
      refetch = queryClient.invalidateQueries({ queryKey: ['mail-unread-counts', 1, 'folders'], exact: true })
    })
    await waitFor(() => expect(folders.calls).toHaveLength(2))
    expect(statusText).toHaveTextContent(/^최근 90일 · .+에 가져옴$/)
    requery.release()
    await act(async () => refetch)
    expect(screen.getByTestId('mail-box-status-text')).toBe(statusText)
    expect(await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')).toBe(status)
    expect(screen.queryByTestId('mail-box-folders-error')).not.toBeInTheDocument()
  } finally {
    requery.release()
  }
})

test('폴더와 메일 목록을 처음 받지 못해도 두 오류에 재시도를 보인다', async () => {
  const folders = record('get', FOLDERS, (_call, count) => count === 1
    ? new HttpResponse(null, { status: 500 })
    : HttpResponse.json(folderList({ 5: { selectable: false, folderSyncedAt: syncedAt(), syncedSince: since(90) } })))
  const list = record('get', LIST, (_call, count) => count === 1
    ? new HttpResponse(null, { status: 500 })
    : HttpResponse.json([]))
  const { user } = renderMail('/mail/1?box=5', { handlers: [folders.handler, list.handler] })

  await expectBoxState('메일함 목록을 불러오지 못했습니다', '메일함 목록을 불러오지 못했습니다')
  expect(screen.getByTestId('mail-box-refresh')).toBeDisabled()
  const folderRetry = within(screen.getByTestId('mail-box-folders-error')).getByRole('button', { name: /다시 시도/ })
  expect(within(screen.getByTestId('mail-list-error')).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()

  await user.click(folderRetry)
  await waitFor(() => expect(folders.calls).toHaveLength(2))
  await waitFor(() => expect(screen.queryByTestId('mail-box-folders-error')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-list-error')).toBeInTheDocument()

  await user.click(within(screen.getByTestId('mail-list-error')).getByRole('button', { name: /다시 시도/ }))
  await waitFor(() => expect(list.calls).toHaveLength(2))
  await waitFor(() => expect(screen.queryByTestId('mail-list-error')).not.toBeInTheDocument())
  expect(screen.getByTestId('mail-box-empty')).toBeInTheDocument()
})

test('메일함 목록 오류 안내는 서버 메일함 보기에서만 표시한다', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  renderMail('/mail/1', {
    handlers: [
      list.handler,
      http.get(FOLDERS, () => new HttpResponse(null, { status: 500 })),
    ],
  })

  await waitFor(() => expect(list.calls).toHaveLength(1))
  expect(screen.queryByTestId('mail-box-folders-error')).not.toBeInTheDocument()
})

test.each(['syncing', 'sync-failed', 'missing'] as const)('%s 상태의 메일함에는 목록 오류 배너를 겹쳐 보이지 않는다', async (state) => {
  const sync = gate()
  const list = record('get', LIST, (_call, count) => count === 1
    ? HttpResponse.json([])
    : new HttpResponse(null, { status: 500 }))
  const folders = http.get(FOLDERS, () => HttpResponse.json(state === 'missing' ? [] : folderList()))
  const syncHandler = http.post(BOX_SYNC, async () => {
    if (state === 'syncing') await sync.promise
    return state === 'syncing' ? HttpResponse.json(syncResult()) : new HttpResponse(null, { status: 500 })
  })
  const view = renderMail('/mail/1?box=5', { handlers: [list.handler, folders, syncHandler] })
  const { queryClient } = view
  const copy = state === 'syncing'
    ? '메일함을 가져오는 중…'
    : state === 'sync-failed'
      ? '메일함을 가져오지 못했습니다'
      : '메일함을 찾을 수 없습니다'

  try {
    await expectBoxState(copy, copy)
    const listQuery = queryClient.getQueryCache().findAll({ queryKey: ['mail-messages', 1] })
      .find((query) => query.queryKey[7] === 5)
    expect(listQuery).toBeDefined()
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: listQuery!.queryKey, exact: true })
    })
    expect(list.calls).toHaveLength(2)
    expect(screen.queryByTestId('mail-list-error')).not.toBeInTheDocument()
    const status = await expectBoxState(copy, copy)
    expect(status).toBeInTheDocument()
  } finally {
    view.unmount()
    sync.release()
  }
})

/** 네트워크를 끈 첫 렌더에서도 메일함 메타데이터는 캐시에 있는 상태를 만든다. */
function SeedCachedMailFolder() {
  const queryClient = useQueryClient()
  queryClient.setQueryData(
    ['mail-unread-counts', 1, 'folders'],
    folderList({ 5: { selectable: false, folderSyncedAt: syncedAt(), syncedSince: since(90) } }),
  )
  return null
}

test('오프라인으로 멈춘 첫 메일 조회는 빈 메일함 완료로 보이지 않는다', async () => {
  onlineManager.setOnline(false)
  const view = renderMail('/mail/1?box=5', { extra: <SeedCachedMailFolder /> })
  try {
    const listQuery = view.queryClient.getQueryCache().findAll({ queryKey: ['mail-messages', 1] })
      .find((query) => query.queryKey[7] === 5)
    expect(listQuery?.state.status).toBe('pending')
    expect(listQuery?.state.fetchStatus).toBe('paused')
    // WP-3473 끊겨 멈춘 것은 「가져오는 중」이 아니라 끊김으로 알린다.
    // 끊김은 목록의 상시 status 가 읽으므로 빈 화면은 status 를 두지 않는다(WP-3473).
    await waitFor(() => expect(screen.getByTestId('mail-box-status-text')).toHaveTextContent(LIST_PAUSED_LABEL))
    const empty = screen.getByTestId('mail-box-empty')
    expect(empty).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(within(empty).queryByRole('status')).toBeNull()
  } finally {
    view.unmount()
    act(() => onlineManager.setOnline(true))
  }
})

test('계정 목록이 실패한 뒤 끊긴 채 다시 시도하면 사이드바의 같은 단추가 끊김을 알리고, 「계정 없음」이 없다(WP-3473)', async () => {
  const { user } = renderMail('/mail/1', {
    handlers: [http.get('/api/v1/mail/accounts', () => new HttpResponse(null, { status: 500 }))],
  })
  const notice = await screen.findByTestId('mail-sidebar-accounts-error')
  const retry = within(notice).getByRole('button', { name: '다시 시도' })
  expect(notice).toHaveAttribute('role', 'alert')
  act(() => onlineManager.setOnline(false))
  try {
    await user.click(retry)
    await waitFor(() => expect(screen.getByTestId('mail-sidebar-accounts-error')).toHaveTextContent(LIST_PAUSED_LABEL))
    expect(within(screen.getByTestId('mail-sidebar-accounts-error')).getByRole('button', { name: '다시 시도' })).toBe(retry)
    expect(retry).toHaveFocus()
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    // 메일 목록은 받았어도 사이드바의 끊김은 본문의 상시 status 가 한 번 읽는다.
    expect(screen.getByTestId('mail-sidebar-accounts-error')).not.toHaveAttribute('role')
    await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))
    expect(screen.queryByTestId('mail-no-account')).toBeNull()
    expect(screen.getByTestId('mail-manage-accounts')).toHaveTextContent('계정 관리')
  } finally {
    act(() => onlineManager.setOnline(true))
  }
})

test('동기화가 500으로 실패하면 빈 목록에서도 실패를 알리고 새로 고침으로 복구한다', async () => {
  const sync = gate()
  let retried = false
  const { user } = renderMail('/mail/1?box=5', {
    handlers: [
      http.get(FOLDERS, () => HttpResponse.json(folderList(retried ? { 5: { folderSyncedAt: syncedAt(), syncedSince: since(90) } } : {}))),
      http.post(BOX_SYNC, async () => {
        await sync.promise
        return retried ? HttpResponse.json(syncResult()) : new HttpResponse(null, { status: 500 })
      }),
    ],
  })
  try {
    const loading = await expectBoxState('메일함을 가져오는 중…', '메일함을 가져오는 중…')
    sync.release()
    expect(await expectBoxState('메일함을 가져오지 못했습니다', '메일함을 가져오지 못했습니다')).toBe(loading)

    retried = true
    await user.click(screen.getByTestId('mail-box-refresh'))
    expect(await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')).toBe(loading)
  } finally {
    sync.release()
  }
})

// 초점 유지는 jsdom 이 흉내 내지 않아 E2E(mail-sync-tooltip)가 본다.
test('메일함을 가져오는 중에는 새로 고침·더 가져오기를 끄지 않고 aria 로 알리며 누르기를 무시한다(WP-3561)', async () => {
  const reply = gate()
  const sync = record('post', BOX_SYNC, async () => {
    await reply.promise
    return HttpResponse.json(syncResult())
  })
  const { user } = renderMail('/mail/1?box=5', {
    handlers: [
      http.get(FOLDERS, () => HttpResponse.json(folderList({ 5: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }))),
      sync.handler,
    ],
  })
  try {
    await waitFor(() => expect(sync.calls).toHaveLength(1))
    const buttons = [screen.getByTestId('mail-box-refresh'), screen.getByTestId('mail-box-older')]
    for (const button of buttons) {
      await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
      expectBusyButton(button)
      await user.click(button)
    }
    reply.release()
    for (const button of buttons) {
      await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
      expectReadyButton(button)
    }
    expect(sync.calls).toHaveLength(1)
  } finally {
    reply.release()
  }
})

test('동기화 성공이나 마지막 가져온 시각이 없으면 미동기화로 알린다', async () => {
  // 묶음 메일함은 주소로 열어도 자동 가져오기를 하지 않는다.
  renderMail('/mail/1?box=8', {
    handlers: [http.get(FOLDERS, () => HttpResponse.json(folderList()))],
  })
  await expectBoxState('아직 가져오지 않았습니다', '아직 가져오지 않았습니다')
})

test('빈 메일함의 동기화가 성공하면 시각이 없어도 확정된 0건을 알린다', async () => {
  renderMail('/mail/1?box=5', {
    handlers: [
      http.get(FOLDERS, () => HttpResponse.json(folderList())),
      http.post(BOX_SYNC, () => HttpResponse.json(syncResult({ fetched: 0, saved: 0, folderSyncedAt: null, syncedSince: null }))),
    ],
  })
  await expectBoxState('메일함을 가져왔습니다', '이 메일함에 메일이 없습니다')
})

/** 주소가 바뀐 첫 DOM을 읽는다. 레이아웃 이펙트는 자동 가져오기를 보내는 이펙트보다 먼저 실행된다. */
function FolderEntryProbe({ onEnter }: { onEnter: () => void }) {
  const { search } = useLocation()
  useLayoutEffect(() => {
    if (new URLSearchParams(search).get('box') === '5') onEnter()
  }, [search, onEnter])
  return null
}

test('캐시에 0건인 메일함을 다시 열면 자동 동기화 요청 전 첫 화면부터 진행 중으로 알린다', async () => {
  const reentrySync = gate()
  const sync = record('post', BOX_SYNC, async (_call, count) => {
    if (count === 2) await reentrySync.promise
    return HttpResponse.json(syncResult())
  })
  let captureReentry = false
  const commits: { row?: string | null; empty?: string | null }[] = []
  const { user, location } = renderMail('/mail/1?box=5', {
    handlers: [
      sync.handler,
      http.get(FOLDERS, () => HttpResponse.json(folderList({ 5: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }))),
    ],
    extra: (
      <FolderEntryProbe onEnter={() => {
        if (!captureReentry) return
        const empty = screen.getByTestId('mail-box-empty')
        commits.push({
          row: screen.getByTestId('mail-box-status-text').textContent,
          empty: within(empty).queryByRole('status')?.firstElementChild?.textContent,
        })
      }} />
    ),
  })
  try {
    await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')
    await user.click(screen.getByTestId('mail-folder-inbox'))
    await waitFor(() => expect(location()).not.toContain('box=5'))
    captureReentry = true

    await user.click(screen.getByTestId('mail-box-5'))
    await waitFor(() => expect(sync.calls).toHaveLength(2))
    expect(commits).toEqual([{ row: '메일함을 가져오는 중…', empty: '메일함을 가져오는 중…' }])
    const loading = await expectBoxState('메일함을 가져오는 중…', '메일함을 가져오는 중…')

    reentrySync.release()
    expect(await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')).toBe(loading)
  } finally {
    reentrySync.release()
  }
})

test.each([
  { button: 'mail-box-refresh', result: 'success' },
  { button: 'mail-box-older', result: 'failure' },
])('이미 동기화된 0건 메일함에서 $button 후 보류된 목록이 $result 응답을 받을 때까지 진행 상태를 유지한다', async ({ button, result }) => {
  const requery = gate()
  const retry = gate()
  let holdList = false
  let retrying = false
  const list = record('get', LIST, async () => {
    if (retrying) {
      await retry.promise
      return HttpResponse.json([])
    }
    if (!holdList) return HttpResponse.json([])
    await requery.promise
    return result === 'failure' ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([])
  })
  const { user } = renderMail('/mail/1?box=5', {
    handlers: [
      list.handler,
      http.get(FOLDERS, () => HttpResponse.json(folderList({ 5: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }))),
      http.post(BOX_SYNC, () => HttpResponse.json(syncResult())),
    ],
  })
  try {
    const ready = await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')
    const previousListCalls = list.calls.length
    holdList = true
    await user.click(screen.getByTestId(button))
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(previousListCalls))
    expect(await expectBoxState('메일함을 가져오는 중…', '메일함을 가져오는 중…')).toBe(ready)
    expect(within(ready).getByText('잠시만 기다려 주세요.', { exact: true })).toBeInTheDocument()
    expect(ready).not.toHaveTextContent('이 메일함에 메일이 없습니다')
    requery.release()
    if (result === 'failure') {
      expect(await expectBoxState('메일 목록을 불러오지 못했습니다', '메일 목록을 불러오지 못했습니다')).toBe(ready)

      retrying = true
      const retryButton = within(screen.getByTestId('mail-list-error')).getByRole('button', { name: /다시 시도/ })
      await user.click(retryButton)
      await waitFor(() => {
        expect(retryButton).toHaveAttribute('aria-busy', 'true')
        expect(retryButton).toHaveFocus()
      })
      retry.release()
    }
    expect(await expectBoxState(/^최근 90일 · .+에 가져옴$/, '이 메일함에 메일이 없습니다')).toBe(ready)
  } finally {
    requery.release()
    retry.release()
  }
})

// ── 목록 이어 보기 — 서버 이전 메일(mail-older.spec, WP-965) ─────────────────────────────────────────────

const HOUR = 3_600_000
const BASE = Date.parse('2026-10-20T10:00:00Z')
const row = (id: number): EmailMessageSummary =>
  summary({ id, subject: `메일 ${id}`, seen: true, hasAttachment: false, receivedAt: `${new Date(BASE - (1000 - id) * HOUR).toISOString().slice(0, 19)}.123456Z` })
const rows = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => row(from - i))
const olderResult = (over: Partial<MailOlderResult> = {}): MailOlderResult => ({
  running: false, fetched: 0, saved: 0, syncedSince: null, hasMore: false, ...over,
})

test('보낸편지함 — 짧은 목록은 끝이 바로 보여 서버 보낸편지함(SENT) 이전 메일을 가져오고 「더 이전 메일 없음」', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderResult()))
  renderMail('/mail/1?folder=sent', { messages: rows(1000, 999), handlers: [olders.handler] })
  expect(await screen.findByTestId('mail-row-999')).toBeInTheDocument()
  await waitFor(() => expect(olders.calls).toHaveLength(1))
  expect(olders.last().url.searchParams.get('folder')).toBe('SENT')
  expect(await screen.findByTestId('mail-list-no-older')).toHaveTextContent('더 이전 메일 없음')
})

test('최근 범위에 보낸 메일이 하나도 없어도 빈 목록에서 이전 메일을 가져와 붙인다', async () => {
  let loaded = false
  renderMail('/mail/1?folder=sent', {
    handlers: [
      http.get(LIST, () => HttpResponse.json(loaded ? [row(500)] : [])),
      http.post(OLDER, () => {
        loaded = true
        return HttpResponse.json(olderResult({ fetched: 1, saved: 1 }))
      }),
    ],
  })
  expect(await screen.findByTestId('mail-row-500')).toBeInTheDocument()
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
})

test('다른 분류(개인) 보기에서는 서버에서 가져오지 않는다', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderResult()))
  renderMail(`/mail/1?category=${encodeURIComponent('개인')}`, { messages: rows(1000, 999), handlers: [olders.handler] })
  expect(await screen.findByTestId('mail-row-999')).toBeInTheDocument()
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(olders.calls).toHaveLength(0)
  expect(screen.queryByTestId('mail-list-no-older')).not.toBeInTheDocument()
})

test('가져오기에 실패하면 목록 끝에 「다시 시도」 — 스스로 다시 부르지 않고, 누르면 다시 불러 끝을 보인다', async () => {
  let fail = true
  const olders = record('post', OLDER, () =>
    fail ? HttpResponse.json({ message: '메일 서버에 연결하지 못했습니다' }, { status: 502 }) : HttpResponse.json(olderResult()),
  )
  const { user } = renderMail('/mail/1', { messages: rows(1000, 999), handlers: [olders.handler] })
  const retry = await within(await screen.findByTestId('mail-list-end')).findByRole('button', {
    name: '이전 메일을 가져오지 못했습니다 — 다시 시도',
  })
  await act(() => new Promise((r) => setTimeout(r, 100)))
  expect(olders.calls).toHaveLength(1)
  fail = false
  await user.click(retry)
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  expect(olders.calls).toHaveLength(2)
})

test('다시 시도 중에도 같은 버튼이 남아 포커스를 지키고, 성공하면 사라진다 (WP-1862)', async () => {
  let fail = true
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  const olders = record('post', OLDER, async () => {
    if (fail) return HttpResponse.json({ message: '메일 서버에 연결하지 못했습니다' }, { status: 502 })
    await gate
    return HttpResponse.json(olderResult())
  })
  const { user } = renderMail('/mail/1', { messages: rows(1000, 999), handlers: [olders.handler] })
  const end = await screen.findByTestId('mail-list-end')
  const retry = await within(end).findByRole('button', { name: '이전 메일을 가져오지 못했습니다 — 다시 시도' })
  fail = false
  await user.click(retry)
  await waitFor(() => expect(olders.calls).toHaveLength(2))
  // 재시도가 아직 끝나지 않은 동안 — 같은 버튼 노드가 마운트된 채 포커스를 갖는다.
  expect(within(end).getByRole('button')).toBe(retry)
  expect(document.activeElement).toBe(retry)
  release()
  expect(await screen.findByTestId('mail-list-no-older')).toBeInTheDocument()
  expect(retry).not.toBeInTheDocument()
})

test('이전 메일이 아직 가져올 수 없음(running)이면 빈 목록에 「불러오는 중…」 없이 빈 상태만, 되풀이해 묻지 않는다 (WP-1878)', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderResult({ running: true, hasMore: true })))
  renderMail('/mail/1', { handlers: [http.get(LIST, () => HttpResponse.json([])), olders.handler] })
  // WP-1947: 규격 레이아웃(아이콘+제목+설명)으로 그려진다.
  const emptyBox = await screen.findByTestId('mail-list-empty')
  expect(emptyBox.querySelector('svg')).not.toBeNull()
  expect(within(emptyBox).getByText('받은 메일이 없습니다')).toBeInTheDocument()
  expect(within(emptyBox).getByText('새로고침 단추를 눌러보세요.')).toBeInTheDocument()
  // 문구가 가리키는 단추가 실제로 그려진다 — 가리키는데 없던 것이 WP-1864 의 원래 실패 모드다.
  expect(screen.getByTestId('mail-sync')).toBeInTheDocument()
  await waitFor(() => expect(olders.calls).toHaveLength(1))
  await waitFor(() => expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument())
  await act(() => new Promise((r) => setTimeout(r, 300)))
  expect(olders.calls).toHaveLength(1)
  expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()
})

// ── 빈 상태 문구 회귀 가드(WP-1864 리뷰) — 검색 0건·보낸편지함은 받은편지함 안내와 다른 문구를 쓴다 ─────

test('검색 결과가 0건이면 「검색 결과가 없습니다」와 「다른 검색어로 찾아보세요.」를 보인다 (WP-1864)', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  renderMail('/mail/1?q=없는검색어', { handlers: [list.handler] })
  const emptyBox = await screen.findByTestId('mail-list-empty')
  // 실제로 검색을 건 목록을 받아야 빈 상태다 — 받은편지함 기본 0건과 구분된다.
  expect(list.last().url.searchParams.get('query')).toBe('없는검색어')
  expect(within(emptyBox).getByText('검색 결과가 없습니다')).toBeInTheDocument()
  expect(within(emptyBox).getByText('다른 검색어로 찾아보세요.')).toBeInTheDocument()
  expect(within(emptyBox).queryByText('새로고침 단추를 눌러보세요.')).not.toBeInTheDocument()
})

test('보낸편지함이 비어 있으면 「보낸 메일이 없습니다」와 「메일을 보내면 여기에 모입니다.」를 보인다 (WP-1864)', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  renderMail('/mail/1?folder=sent', { handlers: [list.handler] })
  const emptyBox = await screen.findByTestId('mail-list-empty')
  expect(list.last().url.searchParams.get('folder')).toBe('SENT')
  expect(within(emptyBox).getByText('보낸 메일이 없습니다')).toBeInTheDocument()
  expect(within(emptyBox).getByText('메일을 보내면 여기에 모입니다.')).toBeInTheDocument()
  expect(within(emptyBox).queryByText('새로고침 단추를 눌러보세요.')).not.toBeInTheDocument()
  // 검색을 안 건 상태에서 mail-list-empty 를 그리고 동기화 단추(showSyncControls)가 없는 실제 보기는 보낸편지함뿐이다
  // (별표 모아 보기+검색도 이 빈 상태에 오지만 검색 문구로 간다 — 2026-11-23 실측). 단추가 없으니 단추 문구도 없다(WP-1864 리뷰 후속 ①).
  expect(screen.queryByTestId('mail-sync')).not.toBeInTheDocument()
})

// 서버 메일함·별표 모아 보기는 각각 자기 빈 상태(mail-box-empty·mail-flagged-empty)를 그려 mail-list-empty 로
// 오지 않는다 — 두 테스트는 그 두 보기에 단추 문구가 따라오지 않음을 지키는 회귀 가드다(WP-1864 재반려 1).
// 단추가 없는 갈래의 문구 자체는 mailEmptyCopy.test.ts 가 단위로 지킨다(WP-1864 리뷰 후속 ① — 렌더로는 닿지 않는다).

test('서버 메일함 보기는 동기화 단추가 없고 그 안내 문구도 없다 (WP-1864)', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  renderMail('/mail/1?box=5', {
    handlers: [
      list.handler,
      // 가져온 메일함(folderSyncedAt 있음) — 상태 줄이 새로 고침을 맡아 목록 위 동기화 단추는 그리지 않는다.
      http.get(FOLDERS, () => HttpResponse.json(folderList({ 5: { folderSyncedAt: syncedAt(), syncedSince: since(90) } }))),
    ],
  })
  expect(await screen.findByTestId('mail-box-empty')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-sync')).not.toBeInTheDocument()
  expect(screen.queryByText('새로고침 단추를 눌러보세요.')).not.toBeInTheDocument()
})

test('별표 모아 보기는 동기화 단추가 없고 그 안내 문구도 없다 (WP-1864)', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  renderMail('/mail/1?flagged=true', { handlers: [list.handler] })
  expect(await screen.findByTestId('mail-flagged-empty')).toBeInTheDocument()
  expect(screen.queryByTestId('mail-sync')).not.toBeInTheDocument()
  expect(screen.queryByText('새로고침 단추를 눌러보세요.')).not.toBeInTheDocument()
})

test('running 으로 기다리던 중 목록이 다시 받아지면 이전 메일을 다시 묻는다 (WP-1878)', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderResult({ running: true, hasMore: true })))
  const { queryClient } = renderMail('/mail/1', { handlers: [http.get(LIST, () => HttpResponse.json([])), olders.handler] })
  await waitFor(() => expect(olders.calls).toHaveLength(1))
  await waitFor(() => expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument())
  // 목록이 다시 받아지기 전에는 되풀이하지 않는다.
  await act(() => new Promise((r) => setTimeout(r, 200)))
  expect(olders.calls).toHaveLength(1)
  // 목록 재조회(동기화·메일 변경 알림·주기 재조회가 하는 일) → 기다림이 끝나 다시 묻는다.
  await act(() => queryClient.invalidateQueries({ queryKey: ['mail-messages', 1] }))
  await waitFor(() => expect(olders.calls).toHaveLength(2))
})

test('메일이 있는 목록이 running 으로 기다리면 「이전 메일을 준비하는 중입니다」를 보이고, 빈 목록에는 두지 않는다 (WP-1878 리뷰 후속)', async () => {
  const olders = record('post', OLDER, () => HttpResponse.json(olderResult({ running: true, hasMore: true })))
  renderMail('/mail/1', { messages: rows(1000, 999), handlers: [olders.handler] })
  expect(await screen.findByTestId('mail-list-older-waiting')).toHaveTextContent('이전 메일을 준비하는 중입니다')
  // 기다림 안내는 「불러오는 중…」·「더 이전 메일 없음」과 함께 보이지 않는다.
  expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()
  expect(screen.queryByTestId('mail-list-no-older')).not.toBeInTheDocument()
})

test('running 기다림은 목록이 다시 받아지지 않아도 30초 뒤 조용히 다시 묻고, 연달아 running 이면 간격을 두 배로 늘린다 (WP-1878 리뷰 후속)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  const olders = record('post', OLDER, () => HttpResponse.json(olderResult({ running: true, hasMore: true })))
  renderMail('/mail/1', { handlers: [http.get(LIST, () => HttpResponse.json([])), olders.handler] })
  expect(await screen.findByTestId('mail-list-empty')).toBeInTheDocument()
  await waitFor(() => expect(olders.calls).toHaveLength(1))
  // 30초 전에는 묻지 않는다.
  await act(() => vi.advanceTimersByTimeAsync(29_000))
  expect(olders.calls).toHaveLength(1)
  await act(() => vi.advanceTimersByTimeAsync(1_500))
  await waitFor(() => expect(olders.calls).toHaveLength(2))
  // 조용한 재시도 동안에도 빈 목록에 「불러오는 중…」이 보이지 않는다.
  expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()
  // 두 번째 running 뒤에는 60초 — 30초 만에는 다시 묻지 않는다.
  await act(() => vi.advanceTimersByTimeAsync(31_000))
  expect(olders.calls).toHaveLength(2)
  await act(() => vi.advanceTimersByTimeAsync(30_000))
  await waitFor(() => expect(olders.calls).toHaveLength(3))
})

test('조용한 재시도가 실패해도 「다시 시도」 줄로 바꾸지 않고 기다림을 이어 간다 (WP-1878 리뷰 후속)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  let n = 0
  const olders = record('post', OLDER, () => {
    n += 1
    // 처음은 running, 타이머 재시도는 502, 그다음(목록 갱신 뒤 다시 묻기)은 다시 running.
    if (n === 2) return HttpResponse.json({ message: '메일 서버에 연결하지 못했습니다' }, { status: 502 })
    return HttpResponse.json(olderResult({ running: true, hasMore: true }))
  })
  renderMail('/mail/1', { messages: rows(1000, 999), handlers: [olders.handler] })
  expect(await screen.findByTestId('mail-list-older-waiting')).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(30_500))
  // 실패하면 훅이 목록을 다시 받아(서버가 그 전에 받은 메일이 있을 수 있다) 기다림이 풀리고 곧바로 한 번 더 묻는다 — 그 답은 running.
  await waitFor(() => expect(olders.calls).toHaveLength(3))
  // 사용자가 누르지 않은 요청의 실패라 다시 시도 줄은 없고, 기다림 안내로 돌아온다.
  expect(await screen.findByTestId('mail-list-older-waiting')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '이전 메일을 가져오지 못했습니다 — 다시 시도' })).not.toBeInTheDocument()
  expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument()
})

test('사이드바·메일함 nav 에 이름이 있고 회신필요가 있으면 AI 필터 nav 도 있다 — 랜드마크 이름(WP-1774)', async () => {
  const list = record('get', LIST, () => HttpResponse.json([]))
  renderMail('/mail/1', { handlers: [list.handler, countsHandler(unreadCounts({ inbox: 4, needsReply: 2 }))] })
  const aside = await screen.findByRole('complementary', { name: '메일 사이드바' })
  const folders = await within(aside).findByRole('navigation', { name: '메일함' })
  expect(within(folders).getByTestId('mail-folder-inbox')).toBeInTheDocument()
  expect(await within(aside).findByRole('navigation', { name: 'AI 필터' })).toBeInTheDocument()
})

// ── WP-2392 할 일 제안 항목 ─────────────────────────────────────────────────────────

const todoList = (suggestedCount: number) =>
  http.get('/api/v1/mail/todo-suggestions', () => HttpResponse.json({ items: [], suggestedCount, acceptedCount: 0, doneCount: 0, defaultProjectKey: null }))

test('할 일 제안 항목 — 제안 개수가 숫자로 붙고 0 이면 숫자 없이 항목만 보인다', async () => {
  renderMail('/mail/1', { handlers: [todoList(6)] })
  const item = await screen.findByTestId('mail-folder-todos')
  expect(item).toHaveTextContent('할 일 제안')
  expect(await within(item).findByTestId('mail-count-todos')).toHaveTextContent('6')
})

test('할 일 제안이 0개면 숫자 없이 항목은 보인다', async () => {
  renderMail('/mail/1', { handlers: [todoList(0)] })
  const item = await screen.findByTestId('mail-folder-todos')
  expect(within(item).queryByTestId('mail-count-todos')).toBeNull()
})

test('할 일 제안 항목 — ?folder=todos 에서 활성 표시, 누르면 그 보기로 간다', async () => {
  const { user, location } = renderMail('/mail/1?folder=todos', { handlers: [todoList(2)] })
  const item = await screen.findByTestId('mail-folder-todos')
  expect(item).toHaveAttribute('aria-current', 'page')
  await user.click(screen.getByTestId('mail-folder-sent'))
  await waitFor(() => expect(location()).toBe('/mail/1?folder=sent'))
  expect(screen.getByTestId('mail-folder-todos')).not.toHaveAttribute('aria-current')
  await user.click(screen.getByTestId('mail-folder-todos'))
  await waitFor(() => expect(location()).toBe('/mail/1?folder=todos'))
})
