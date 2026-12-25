// 다른 곳으로 옮긴 파일·폴더의 옛 주소(WP-3317) — 못 찾았을 때만 지금 위치를 조회해 새 주소로 바꾼다.
// 옛 주소는 폴더 링크 카드·앱 링크 칩·북마크가 그대로 쓰므로 DrivePage 가 받아 낸다.
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test } from 'vitest'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { DriveUploadProvider } from '@/components/drive/upload/DriveUploadProvider'
import { driveKeys } from '@/hooks/queries/driveKeys'
import { isProtectedKey } from '@/lib/resourceInvalidation'
import { DrivePage } from '@/pages/drive/DrivePage'
import { API, driveBaseHandlers, fileSideHandlers, renderDrivePage } from '@/test/kits/drive/testkit-b6'
import { gate } from '@/test/loadErrorRetry'
import { settleAbsence } from '@/test/nextFrames'
import { controlOnline } from '@/test/offline'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'
import type { DriveFile, DriveFolder, DriveLocation } from '@/types/drive'

import { createFile, createFolder, createSpace } from '../../../e2e/factories/drive.factory'

// 옛 공간(1)과 새 공간(2). 폴더 10 은 옛 위치, 30 은 새 위치.
const OLD = 1
const NEW = 2

const notFound = () => HttpResponse.json({ message: '찾을 수 없습니다' }, { status: 404 })

type Items = { folders: DriveFolder[]; files: DriveFile[] }
const NONE: Items = { folders: [], files: [] }

/**
 * 서버 흉내 — listings 는 「공간:폴더」별 목록이고 없는 키는 404(지워짐·옮겨짐·권한 없음).
 * spaces 에 없는 공간은 비구성원이라 404. location 은 위치 조회의 답이며 요청 주소를 calls 에 모은다.
 */
function server({
  spaces = [OLD, NEW],
  listings = {},
  location = () => notFound(),
}: {
  spaces?: number[]
  listings?: Record<string, Items>
  location?: (url: URL) => Response | Promise<Response>
}) {
  const calls: string[] = []
  const handlers: RequestHandler[] = [
    http.get(`${API}/locations`, ({ request }) => {
      const url = new URL(request.url)
      calls.push(url.search)
      return location(url)
    }),
    http.get(`${API}/spaces/:id`, ({ params }) =>
      spaces.includes(Number(params.id))
        ? HttpResponse.json(createSpace({ id: Number(params.id), name: `공간 ${String(params.id)}` }))
        : notFound(),
    ),
    http.get(`${API}/spaces/:id/items`, ({ request, params }) => {
      const parent = new URL(request.url).searchParams.get('parentId') ?? ''
      const listing = spaces.includes(Number(params.id)) ? listings[`${String(params.id)}:${parent}`] : undefined
      return listing ? HttpResponse.json(listing) : notFound()
    }),
    http.get(`${API}/folders/:id/path`, () => HttpResponse.json([])),
    ...fileSideHandlers(80),
    http.get(`${API}/files/80/content`, () => new HttpResponse('본문', { headers: { 'Content-Type': 'text/plain' } })),
    ...driveBaseHandlers(),
  ]
  return { handlers, calls }
}

const at = (spaceId: number, folderId: number | null) => () =>
  HttpResponse.json<DriveLocation>({ spaceId, folderId })

const movedFile = createFile({ id: 80, folderId: 30, name: 'moved.txt' })
const movedListing: Items = { folders: [], files: [movedFile] }
const movedFolderListing: Items = { folders: [createFolder({ id: 11, name: '옮겨 온 하위' })], files: [] }

/** 어느 「찾을 수 없음」 안내도 없고 목록 조회 실패 안내도 없다. */
function expectNoFailureNotice() {
  expect(screen.queryByText('드라이브 공간을 불러올 수 없습니다')).toBeNull()
  expect(screen.queryByText('폴더를 찾을 수 없습니다')).toBeNull()
  expect(screen.queryByText('파일을 찾을 수 없습니다')).toBeNull()
  expect(screen.queryByTestId('drive-items-error')).toBeNull()
}

describe('옛 주소를 지금 위치로 연다 (WP-3317)', () => {
  // 폴더 링크 카드가 옛 링크 주소를 그대로 여는 경우 — 옛 공간 구성원이 아니어도 새 위치가 열려야 한다.
  test('옛 공간 비구성원이 옛 폴더 주소를 열면 새 공간의 폴더가 열린다', async () => {
    const s = server({ spaces: [NEW], listings: { '2:10': movedFolderListing }, location: at(NEW, 10) })
    const view = renderDrivePage(OLD, { search: '?folderId=10', handlers: s.handlers })
    expect(await screen.findByText('옮겨 온 하위', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(view.location()).toBe('/drive/spaces/2?folderId=10')
    expect(s.calls).toEqual(['?folderId=10'])
    expectNoFailureNotice()
  })

  test('파일만 옮겨진 옛 주소(folderId + preview)는 파일의 지금 폴더로 열린다', async () => {
    const s = server({ listings: { '1:10': NONE, '1:30': movedListing }, location: at(OLD, 30) })
    const view = renderDrivePage(OLD, { search: '?folderId=10&preview=80', handlers: s.handlers })
    await screen.findByRole('dialog', { name: /moved\.txt/ }, { timeout: PAGE_LOAD_TIMEOUT })
    expect(view.location()).toBe('/drive/spaces/1?folderId=30&preview=80')
    expect(s.calls).toEqual(['?fileId=80'])
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
  })

  test('다른 공간 루트로 옮긴 파일은 folderId 없이 열린다', async () => {
    const s = server({ spaces: [NEW], listings: { '2:': movedListing }, location: at(NEW, null) })
    const view = renderDrivePage(OLD, { search: '?folderId=10&preview=80', handlers: s.handlers })
    await screen.findByRole('dialog', { name: /moved\.txt/ }, { timeout: PAGE_LOAD_TIMEOUT })
    expect(view.location()).toBe('/drive/spaces/2?preview=80')
  })

  test('highlight 는 새 주소까지 남아 그 행을 강조한다', async () => {
    const s = server({ spaces: [OLD, NEW], listings: { '2:10': movedListing }, location: at(NEW, 10) })
    const view = renderDrivePage(OLD, { search: '?folderId=10&highlight=80', handlers: s.handlers })
    await waitFor(
      () => expect(screen.getByTestId('drive-row-file-80')).toHaveAttribute('data-highlighted', 'true'),
      { timeout: PAGE_LOAD_TIMEOUT },
    )
    await waitFor(() => expect(view.location()).toBe('/drive/spaces/2?folderId=10'))
  })

  test('파일은 없고 폴더만 옮겨졌으면 새 폴더에서 파일을 찾을 수 없음을 알린다', async () => {
    const s = server({
      spaces: [NEW],
      listings: { '2:10': movedFolderListing },
      location: (url) => (url.searchParams.has('fileId') ? notFound() : at(NEW, 10)()),
    })
    const view = renderDrivePage(OLD, { search: '?folderId=10&preview=80', handlers: s.handlers })
    expect(await screen.findByTestId('preview-not-found', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(view.location()).toBe('/drive/spaces/2?folderId=10&preview=80')
  })
})

describe('지금 위치도 없으면 항목을 찾을 수 없다고 알린다 (WP-3317)', () => {
  test.each([
    ['?preview=80', '파일을 찾을 수 없습니다'],
    ['?folderId=10&preview=80', '파일을 찾을 수 없습니다'],
    ['?folderId=10', '폴더를 찾을 수 없습니다'],
  ])('두 공간 모두 권한 없음 %s → %s', async (search, title) => {
    const s = server({ spaces: [] })
    const view = renderDrivePage(OLD, { search, handlers: s.handlers })
    expect(await screen.findByRole('heading', { name: title }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByText('드라이브 공간을 불러올 수 없습니다')).toBeNull()
    expect(view.location()).toBe(`/drive/spaces/1${search}`)
  })

  test('같은 위치라는 답이면 이동하지 않고 지금 안내를 둔다(되풀이 없음)', async () => {
    const s = server({ listings: { '1:10': NONE }, location: at(OLD, 10) })
    const view = renderDrivePage(OLD, { search: '?folderId=10&preview=80', handlers: s.handlers })
    expect(await screen.findByTestId('preview-not-found', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(view.location()).toBe('/drive/spaces/1?folderId=10&preview=80')
    expect(s.calls).toEqual(['?fileId=80'])
  })
})

describe('같은 위치라는데 목록에 없으면 한 번 더 불러온다 (WP-3317)', () => {
  const listed: Items = { folders: [], files: [createFile({ id: 80, folderId: 10, name: 'moved.txt' })] }
  const fail = () => HttpResponse.json({}, { status: 500 })
  const ok = (items: Items) => () => HttpResponse.json(items)

  /** 목록 답을 호출 순번으로 정한다 — requests 는 지금까지의 목록 호출 수. */
  function sameServer(answer: (n: number) => Response) {
    const s = server({ location: at(OLD, 10) })
    const counter = { requests: 0 }
    s.handlers.unshift(http.get(`${API}/spaces/:id/items`, () => answer(++counter.requests)))
    return { ...s, counter }
  }

  const open = (handlers: RequestHandler[]) =>
    renderDrivePage(OLD, { search: '?folderId=10&preview=80', handlers })

  test('다시 불러온 목록에 있으면 파일이 열린다', async () => {
    const s = sameServer((n) => (n === 1 ? ok(NONE)() : ok(listed)()))
    open(s.handlers)
    await screen.findByRole('dialog', { name: /moved\.txt/ }, { timeout: PAGE_LOAD_TIMEOUT })
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
    expect(s.counter.requests).toBe(2)
  })

  test('다시 불러와도 없으면 그때 찾을 수 없음을 알린다(한 번만 다시 부른다)', async () => {
    const s = sameServer(ok(NONE))
    open(s.handlers)
    expect(await screen.findByTestId('preview-not-found', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(s.counter.requests).toBe(2)
    expect(s.calls).toEqual(['?fileId=80'])
  })

  test('폴더 목록이 404 였다가 되살아나면 다시 불러오는 동안 「없음」을 비추지 않고 파일이 열린다', async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const s = server({ location: at(OLD, 10) })
    let requests = 0
    s.handlers.unshift(
      http.get(`${API}/spaces/:id/items`, async () => {
        if (++requests === 1) return notFound()
        await gate
        return HttpResponse.json(listed)
      }),
    )
    open(s.handlers)
    await waitFor(() => expect(requests).toBe(2), { timeout: PAGE_LOAD_TIMEOUT })
    expect(screen.queryByTestId('drive-folder-not-found')).toBeNull()
    release()
    await screen.findByRole('dialog', { name: /moved\.txt/ })
  })

  test('공간이 404 였다가 되살아나면 공간도 다시 불러와 파일이 열린다', async () => {
    const s = sameServer(ok(listed))
    let requests = 0
    s.handlers.unshift(
      http.get(`${API}/spaces/:id`, () =>
        ++requests === 1 ? notFound() : HttpResponse.json(createSpace({ id: OLD, name: '공간 1' })),
      ),
    )
    open(s.handlers)
    await screen.findByRole('dialog', { name: /moved\.txt/ }, { timeout: PAGE_LOAD_TIMEOUT })
    expect(requests).toBe(2)
  })

  test('목록 조회가 실패하면 「없음」 대신 목록 오류와 다시 시도를 두고, 되풀이해 부르지 않는다', async () => {
    let broken = true
    const s = sameServer(() => (broken ? fail() : ok(listed)()))
    const view = open(s.handlers)
    const retry = await screen.findByTestId('drive-items-error-retry', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await waitFor(() => expect(s.counter.requests).toBe(2))
    await new Promise((r) => setTimeout(r, 300))
    expect(s.counter.requests).toBe(2)
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
    broken = false
    await view.user.click(retry)
    await screen.findByRole('dialog', { name: /moved\.txt/ })
  })

  test('낡은 목록이 남은 채 다시 부르기가 실패하면 창에 다시 시도를 둔다', async () => {
    const s = sameServer((n) => (n === 1 ? ok(NONE)() : fail()))
    open(s.handlers)
    expect(
      await screen.findByTestId('drive-preview-list-error', {}, { timeout: PAGE_LOAD_TIMEOUT }),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
    expect(s.counter.requests).toBe(2)
  })
})

describe('전체 다시 불러오기 (WP-3317)', () => {
  // 재연결 catch-up 이 위치 조회까지 다시 부르면 안내가 닫혔다 다시 열린다.
  test('위치 조회는 재연결 catch-up 무효화에서 빠진다', () => {
    expect(isProtectedKey(driveKeys.location('file', 80, '1:10'))).toBe(true)
    expect(isProtectedKey(driveKeys.items(1, null))).toBe(false)
  })
})

describe('조회 중·실패 (WP-3317)', () => {
  test.each([
    ['비구성원', [NEW]],
    ['옛 공간 구성원', [OLD, NEW]],
  ])('%s — 조회하는 동안 「찾을 수 없음」이 보이지 않는다', async (_, spaces) => {
    const wait = gate()
    const s = server({
      spaces,
      listings: { '2:10': movedListing },
      location: async () => {
        await wait.promise
        return at(NEW, 10)()
      },
    })
    const view = renderDrivePage(OLD, { search: '?folderId=10&preview=80', handlers: s.handlers })
    await waitFor(() => expect(s.calls).toHaveLength(1), { timeout: PAGE_LOAD_TIMEOUT })
    expect(await screen.findByText('지금 위치를 확인하는 중…')).toBeInTheDocument()
    expectNoFailureNotice()
    wait.release()
    await screen.findByRole('dialog', { name: /moved\.txt/ })
    expect(view.location()).toBe('/drive/spaces/2?folderId=10&preview=80')
  })

  test.each([
    ['공간을 못 여는 사람', [NEW], '?folderId=10'],
    ['폴더가 안 보이는 구성원', [OLD, NEW], '?folderId=10'],
    ['파일이 목록에 없는 구성원', [OLD, NEW], '?preview=80'],
  ])('위치 조회가 5xx 면 없다고 단정하지 않고 다시 시도로 이어진다 — %s', async (_, spaces, search) => {
    let fail = true
    const s = server({
      spaces,
      listings: { '1:': NONE, '2:10': movedFolderListing, '2:': movedListing },
      location: () =>
        fail ? HttpResponse.json({}, { status: 500 }) : at(NEW, search.includes('preview') ? null : 10)(),
    })
    const view = renderDrivePage(OLD, { search, handlers: s.handlers })
    const retry = await screen.findByRole('button', { name: '다시 시도' }, { timeout: PAGE_LOAD_TIMEOUT })
    expect(screen.getByText('지금 위치를 확인하지 못했습니다')).toBeInTheDocument()
    expectNoFailureNotice()
    expect(view.location()).toBe(`/drive/spaces/1${search}`)
    fail = false
    await view.user.click(retry)
    await waitFor(() => expect(view.location()).toMatch(/^\/drive\/spaces\/2\?/))
  })
})

describe('조회하지 않는 경우 (WP-3317)', () => {
  test('휴지통 화면에서는 조회하지 않는다', async () => {
    const s = server({ spaces: [] })
    s.handlers.unshift(http.get(`${API}/spaces/:id/trash`, notFound))
    renderDrivePage(OLD, { search: '?view=trash&folderId=10', handlers: s.handlers })
    expect(
      await screen.findByRole('heading', { name: '드라이브 공간을 불러올 수 없습니다' }, { timeout: PAGE_LOAD_TIMEOUT }),
    ).toBeInTheDocument()
    expect(s.calls).toEqual([])
  })

  test('주소가 항목을 가리키지 않으면 공간 안내만 보인다', async () => {
    const s = server({ spaces: [] })
    renderDrivePage(OLD, { handlers: s.handlers })
    expect(
      await screen.findByRole('heading', { name: '드라이브 공간을 불러올 수 없습니다' }, { timeout: PAGE_LOAD_TIMEOUT }),
    ).toBeInTheDocument()
    expect(s.calls).toEqual([])
  })

  test('채널 파일 탭(임베드)에서는 조회하지 않는다', async () => {
    const s = server({ listings: {} })
    renderScreen(
      <AIAssistantProvider hotkeysEnabled={false}>
        <DriveUploadProvider>
          <DrivePage spaceId={OLD} />
        </DriveUploadProvider>
      </AIAssistantProvider>,
      { path: '/chat?filesFolder=10', handlers: s.handlers },
    )
    expect(await screen.findByText('폴더를 찾을 수 없습니다', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(s.calls).toEqual([])
  })

  // WP-3513: 위치를 조회하지 않아도 목록 조회 실패는 「없는 파일」의 근거가 아니다.
  test('채널 파일 탭에서 목록 조회가 실패하면 「없음」 없이 오류만 알리고, 다시 시도가 성공하면 파일이 열린다', async () => {
    let broken = true
    const s = server({ listings: {} })
    s.handlers.unshift(
      http.get(`${API}/spaces/:id/items`, () =>
        broken ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(movedListing),
      ),
    )
    const { user } = renderScreen(
      <AIAssistantProvider hotkeysEnabled={false}>
        <DriveUploadProvider>
          <DrivePage spaceId={OLD} />
        </DriveUploadProvider>
      </AIAssistantProvider>,
      { path: '/chat?filesFolder=30&preview=80', handlers: s.handlers },
    )
    const retry = await screen.findByTestId('drive-items-error-retry', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
    broken = false
    await user.click(retry)
    expect(await screen.findByRole('dialog', { name: /moved\.txt/ })).toBeInTheDocument()
    expect(s.calls).toEqual([])
  })
})

describe('목록을 새로 받지 못한 동안의 판정 (WP-3513)', () => {
  const { goOffline, goOnline } = controlOnline()
  const fail = () => HttpResponse.json({ message: 'x' }, { status: 500 })
  /** 폴더 목록의 답을 그때그때 정하는 핸들러를 앞에 둔 서버 */
  function listServer(answer: () => Response | Promise<Response>) {
    const s = server({})
    s.handlers.unshift(http.get(`${API}/spaces/:id/items`, answer))
    return s
  }

  test('채널 파일 탭에서 낡은 목록의 다시 받기가 끊겨 멈추면 「없음」으로 알리지 않고, 다시 연결되면 파일이 열린다', async () => {
    let items = NONE
    const s = listServer(() => HttpResponse.json(items))
    const { queryClient } = renderScreen(
      <AIAssistantProvider hotkeysEnabled={false}>
        <DriveUploadProvider>
          <DrivePage spaceId={OLD} />
        </DriveUploadProvider>
      </AIAssistantProvider>,
      { path: '/chat?filesFolder=30', handlers: s.handlers },
    )
    await screen.findByTestId('drive-empty-folder', {}, { timeout: PAGE_LOAD_TIMEOUT })
    items = movedListing
    goOffline()
    // 멈춘 재조회의 약속은 끝나지 않으므로 기다리지 않는다.
    void queryClient.invalidateQueries({ queryKey: driveKeys.itemsAll(OLD) })
    await waitFor(() => expect(queryClient.getQueryState(driveKeys.items(OLD, 30))?.fetchStatus).toBe('paused'))
    act(() => {
      window.history.pushState(null, '', '/chat?filesFolder=30&preview=80')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await settleAbsence()
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
    goOnline()
    expect(await screen.findByRole('dialog', { name: /moved\.txt/ })).toBeInTheDocument()
  })

  test('첫 조회가 실패해도 highlight 가 남아, 다시 시도가 성공하면 그 행을 강조한다', async () => {
    let broken = true
    const s = listServer(() => (broken ? fail() : HttpResponse.json(movedListing)))
    const { user, location } = renderDrivePage(OLD, { search: '?folderId=30&highlight=80', handlers: s.handlers })
    const retry = await screen.findByTestId('drive-items-error-retry', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(location()).toMatch(/highlight=80/)
    broken = false
    await user.click(retry)
    await waitFor(() => expect(screen.getByTestId('drive-row-file-80')).toHaveAttribute('data-highlighted', 'true'))
    await waitFor(() => expect(location()).not.toMatch(/highlight/))
  })

  test.each(['끊겨 멈추면', '실패하면'])('받아 둔 목록의 다시 받기가 %s highlight 를 남기고, 새 목록을 받으면 그 행을 강조한다', async (kind) => {
    let mode: 'old' | 'broken' | 'new' = 'old'
    const s = listServer(() => (mode === 'broken' ? fail() : HttpResponse.json(mode === 'old' ? NONE : movedListing)))
    const { queryClient, location } = renderDrivePage(OLD, { search: '?folderId=30', handlers: s.handlers })
    await screen.findByTestId('drive-empty-folder', {}, { timeout: PAGE_LOAD_TIMEOUT })
    const state = () => queryClient.getQueryState(driveKeys.items(OLD, 30))
    if (kind === '실패하면') mode = 'broken'
    else goOffline()
    void queryClient.invalidateQueries({ queryKey: driveKeys.itemsAll(OLD) })
    await waitFor(() => expect(kind === '실패하면' ? state()?.status : state()?.fetchStatus).toBe(kind === '실패하면' ? 'error' : 'paused'))
    act(() => {
      window.history.pushState(null, '', `/drive/spaces/${OLD}?folderId=30&highlight=80`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await settleAbsence()
    expect(location()).toMatch(/highlight=80/)
    mode = 'new'
    if (kind === '실패하면') void queryClient.invalidateQueries({ queryKey: driveKeys.itemsAll(OLD) })
    else goOnline()
    await waitFor(() => expect(screen.getByTestId('drive-row-file-80')).toHaveAttribute('data-highlighted', 'true'))
    await waitFor(() => expect(location()).not.toMatch(/highlight/))
  })

  test('휴지통에서 파일 주소로 열고 폴더 목록 조회만 실패하면 목록 오류를 알리고, 다시 시도하면 파일이 열린다', async () => {
    let broken = true
    let wait: ReturnType<typeof gate> | null = null
    const s = listServer(async () => {
      await wait?.promise
      return broken ? fail() : HttpResponse.json(movedListing)
    })
    s.handlers.unshift(http.get(`${API}/spaces/:id/trash`, () => HttpResponse.json({ items: [] })))
    const { user } = renderDrivePage(OLD, { search: '?view=trash&folderId=30&preview=80', handlers: s.handlers })
    const retry = await screen.findByTestId('drive-preview-list-error-retry', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(screen.queryByTestId('preview-not-found')).toBeNull()
    broken = false
    wait = gate()
    await user.click(retry)
    // 다시 받는 동안에도 안내가 사라지지 않는다.
    await settleAbsence()
    expect(screen.getByTestId('drive-preview-list-error')).toBeInTheDocument()
    wait.release()
    expect(await screen.findByRole('dialog', { name: /moved\.txt/ })).toBeInTheDocument()
  })
})
