// Microsoft 365 연결 팝업 훅·M365 뷰어 출처(WP-2992) — 실제 api → 훅 경로를 MSW 로 지난다.
// 팝업은 window.open 을 가짜 창으로 바꾸고, 팝업의 결과는 같은 출처의 message 이벤트로 흉내 낸다(mailSettings.test 와 같은 방식).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { m365ContentPath, m365ViewerSource } from '@/api/m365Drive'
import type { ViewerItem } from '@/components/viewer/types'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'

const downloadBlob = vi.hoisted(() => vi.fn())
vi.mock('@/lib/download', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/download')>()),
  downloadBlob,
}))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))

import { useM365Connect } from './useM365Connect'

const START = '/api/v1/mail/oauth/m365/start'

/** 가짜 팝업 창 — location.href 로 인가 주소가 실렸는지 본다. */
const fakePopup = () => ({ location: { href: '' }, closed: false, close: vi.fn() })

function setup(options?: { onConnected?: () => void }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const hook = renderHook(() => useM365Connect(options), { wrapper })
  return { ...hook, invalidate }
}

/** 인가 주소의 state 가 mine 인 /start 로 연결을 누르고, 주소가 창에 실릴 때까지 기다린다(WP-3420). */
async function connectWithState() {
  server.use(http.get(START, () => HttpResponse.json({ authorizeUrl: 'https://login.microsoftonline.com/auth?state=mine' })))
  const popup = fakePopup()
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  const onConnected = vi.fn()
  const hook = setup({ onConnected })
  act(() => hook.result.current.start())
  await waitFor(() => expect(popup.location.href).toContain('state=mine'))
  return { ...hook, onConnected }
}

/** /start 응답을 받고 sharepoint 쿼리를 기록한다(없으면 null). */
function startApi(status = 200) {
  const seen: { sharepoint: string | null; search: string }[] = []
  server.use(
    http.get(START, ({ request }) => {
      const url = new URL(request.url)
      seen.push({ sharepoint: url.searchParams.get('sharepoint'), search: url.search })
      if (status !== 200) return HttpResponse.json({ message: 'x' }, { status })
      return HttpResponse.json({ authorizeUrl: 'https://login.microsoftonline.com/auth' })
    }),
  )
  return seen
}

/** /start 응답을 호출 차례마다 붙들어 둔다 — release(i, status) 로 i번째 요청을 원하는 순서에 푼다. */
function gatedStartApi(query = '') {
  const releases: ((status: number) => void)[] = []
  server.use(
    http.get(START, async () => {
      // 호출 번호는 요청이 온 때에 잡는다 — 게이트가 열린 뒤에 읽으면 두 응답의 번호가 같아진다.
      const call = releases.length + 1
      const status = await new Promise<number>((resolve) => releases.push(resolve))
      if (status !== 200) return HttpResponse.json({ message: 'x' }, { status })
      return HttpResponse.json({ authorizeUrl: `https://login.microsoftonline.com/auth?call=${call}${query}` })
    }),
  )
  const arrived = (count: number) => waitFor(() => expect(releases).toHaveLength(count))
  // 늦은 응답은 「아무 일도 안 함」을 단언하므로, 응답이 처리될 때까지 실제로 기다린 뒤 돌아온다.
  const release = async (index: number, status = 200) => {
    releases[index](status)
    await settleAbsence()
  }
  return { arrived, release }
}

const postResult = (data: unknown) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin }))
  })

beforeEach(() => {
  toastError.mockClear()
  downloadBlob.mockClear()
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('useM365Connect', () => {
  test('start() 는 sharepoint 없이 /start 를 부르고 팝업을 인가 주소로 보낸다', async () => {
    const seen = startApi()
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    expect(result.current.phase).toBe('connecting')
    await waitFor(() => expect(popup.location.href).toBe('https://login.microsoftonline.com/auth'))
    expect(seen).toEqual([{ sharepoint: null, search: '' }])
  })

  test('start({ sharepoint: true }) 는 ?sharepoint=true 로 부른다', async () => {
    const seen = startApi()
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { result } = setup()
    act(() => result.current.start({ sharepoint: true }))
    await waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0].sharepoint).toBe('true')
  })

  test('start({ sharepointWrite: true }) 는 ?sharepointWrite=true 만 부른다(WP-3310)', async () => {
    const seen = startApi()
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { result } = setup()
    act(() => result.current.start({ sharepointWrite: true }))
    await waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0].search).toBe('?sharepointWrite=true')
  })

  test('onConnected 는 연결에 성공했을 때만 부른다(WP-3310)', async () => {
    startApi()
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const onConnected = vi.fn()
    const { result } = setup({ onConnected })
    act(() => result.current.start())
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(onConnected).not.toHaveBeenCalled()
    act(() => result.current.start())
    await postResult({ source: 'm365-oauth', ok: true })
    expect(onConnected).toHaveBeenCalledTimes(1)
  })

  test('팝업이 막히면 차단 토스트를 보이고 /start 를 부르지 않는다', async () => {
    const seen = startApi()
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { result } = setup()
    act(() => result.current.start())
    expect(toastError).toHaveBeenCalledWith('팝업이 차단되었습니다. 팝업을 허용한 뒤 다시 시도하세요.')
    expect(result.current.phase).toBe('idle')
    expect(seen).toHaveLength(0)
  })

  test('/start 가 실패하면 팝업을 닫고 실패 토스트 뒤 idle 로 돌아간다', async () => {
    startApi(500)
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    await waitFor(() => expect(result.current.phase).toBe('idle'))
    expect(popup.close).toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Microsoft 계정을 연결하지 못했습니다. 다시 시도해 주세요.')
  })

  test('성공 결과를 받으면 m365-drive 쿼리를 무효화하고 idle 로 돌아간다', async () => {
    startApi()
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { result, invalidate } = setup()
    act(() => result.current.start())
    await postResult({ source: 'm365-oauth', ok: true })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['m365-drive'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mail-accounts'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['calendar', 'calendars'] })
    expect(result.current.phase).toBe('idle')
  })

  test('실패 결과를 받으면 실패 토스트 뒤 idle 로 돌아간다', async () => {
    startApi()
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { result, invalidate } = setup()
    act(() => result.current.start())
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(toastError).toHaveBeenCalledWith('Microsoft 계정을 연결하지 못했습니다. 다시 시도해 주세요.')
    expect(invalidate).not.toHaveBeenCalled()
    expect(result.current.phase).toBe('idle')
  })

  test('결과 없이 팝업이 닫히면 토스트 없이 idle 로 돌아간다', async () => {
    startApi()
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    popup.closed = true
    await waitFor(() => expect(result.current.phase).toBe('idle'), { timeout: 3000 })
    expect(toastError).not.toHaveBeenCalled()
  })

  /** 첫 연결 → 로그인 창 닫힘 → 같은 창으로 다시 연결(첫 /start 는 아직 응답 전). */
  async function reconnectAfterClose() {
    const api = gatedStartApi()
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    await api.arrived(1)
    popup.closed = true
    await waitFor(() => expect(result.current.phase).toBe('idle'), { timeout: 3000 })
    popup.closed = false
    act(() => result.current.start())
    await api.arrived(2)
    return { api, popup, result }
  }

  test('앞 요청의 늦은 성공이 새 로그인 창의 주소를 덮지 않는다 (WP-3371)', async () => {
    const { api, popup } = await reconnectAfterClose()
    await api.release(1)
    await waitFor(() => expect(popup.location.href).not.toBe(''))
    popup.location.href = 'https://login.microsoftonline.com/signing-in'
    await api.release(0)
    expect(popup.location.href).toBe('https://login.microsoftonline.com/signing-in')
    expect(popup.close).not.toHaveBeenCalled()
  })

  test('앞 요청의 늦은 실패가 새 연결을 끊지 않는다 (WP-3371)', async () => {
    const { api, popup, result } = await reconnectAfterClose()
    await api.release(0, 500)
    expect(result.current.phase).toBe('connecting')
    expect(toastError).not.toHaveBeenCalled()
    expect(popup.close).not.toHaveBeenCalled()
  })

  test('로그인 창을 닫은 뒤 온 실패는 알리지 않는다 (WP-3371)', async () => {
    const api = gatedStartApi()
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    await api.arrived(1)
    popup.closed = true
    await waitFor(() => expect(result.current.phase).toBe('idle'), { timeout: 3000 })
    await api.release(0, 500)
    expect(toastError).not.toHaveBeenCalled()
  })

  test('로그인 창을 닫자마자 온 실패는 취소로 본다 (WP-3371)', async () => {
    const api = gatedStartApi()
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    await api.arrived(1)
    // 감시(600ms)가 창이 닫힌 것을 알아채기 전에 실패가 온다.
    popup.closed = true
    await api.release(0, 500)
    await waitFor(() => expect(result.current.phase).toBe('idle'), { timeout: 3000 })
    expect(toastError).not.toHaveBeenCalled()
  })

  test('화면을 떠난 뒤 온 주소로는 보내지 않고 창을 닫는다 (WP-3371)', async () => {
    const api = gatedStartApi()
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result, unmount } = setup()
    act(() => result.current.start())
    await api.arrived(1)
    unmount()
    await api.release(0)
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(popup.location.href).toBe('')
  })

  test('결과를 받은 뒤 늦게 온 주소로는 보내지 않고 창을 닫는다 (WP-3371)', async () => {
    const api = gatedStartApi()
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    await api.arrived(1)
    await postResult({ source: 'm365-oauth', ok: true })
    await api.release(0)
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(popup.location.href).toBe('')
  })

  test('다시 시도가 차단되면 앞 요청의 늦은 실패를 알리지 않는다 (WP-3371)', async () => {
    const api = gatedStartApi()
    const open = vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    await api.arrived(1)
    open.mockReturnValue(null)
    act(() => result.current.start())
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(result.current.phase).toBe('idle')
    await api.release(0, 500)
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  /** 한 화면에 연결 자리가 둘 — A 에서 연결을 누른 뒤 B 에서 다시 누른다(같은 창을 돌려받는다). */
  function twoPlaces() {
    startApi()
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const onA = vi.fn()
    const onB = vi.fn()
    const a = setup({ onConnected: onA })
    const b = setup({ onConnected: onB })
    act(() => a.result.current.start())
    act(() => b.result.current.start())
    return { a, b, onA, onB }
  }

  test('다른 자리에서 다시 연결하면 실패 결과는 한 번만 알린다 (WP-3371)', async () => {
    twoPlaces()
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  test('다른 자리에서 다시 연결하면 성공 콜백은 나중 자리만 받는다 (WP-3371)', async () => {
    const { a, b, onA, onB } = twoPlaces()
    await postResult({ source: 'm365-oauth', ok: true })
    expect(onB).toHaveBeenCalledTimes(1)
    expect(onA).not.toHaveBeenCalled()
    expect(a.result.current.phase).toBe('idle')
    expect(b.result.current.phase).toBe('idle')
  })

  test('다른 자리에서 다시 연결하면 앞 자리는 조용히 풀린다 (WP-3371)', async () => {
    const { a, b } = twoPlaces()
    await waitFor(() => expect(a.result.current.phase).toBe('idle'), { timeout: 3000 })
    expect(b.result.current.phase).toBe('connecting')
    expect(toastError).not.toHaveBeenCalled()
  })

  test('창을 이어받은 자리가 사라져도 앞 자리가 성공을 듣고 목록을 다시 받는다 (WP-3371)', async () => {
    const { a, b, onA } = twoPlaces()
    await waitFor(() => expect(a.result.current.phase).toBe('idle'), { timeout: 3000 })
    b.unmount()
    await postResult({ source: 'm365-oauth', ok: true })
    expect(a.invalidate).toHaveBeenCalledWith({ queryKey: ['m365-drive'] })
    expect(onA).not.toHaveBeenCalled()
  })

  test('연결을 기다리지 않는 자리는 실패를 알리지 않는다 (WP-3371)', async () => {
    const { invalidate } = setup()
    await postResult({ source: 'm365-oauth', ok: false, error: 'connect_failed' })
    expect(toastError).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalled()
  })

  test('다른 연결의 성공은 목록만 다시 받고 내 연결을 끝내지 않는다(WP-3420)', async () => {
    const { result, invalidate, onConnected } = await connectWithState()
    await postResult({ source: 'm365-oauth', ok: true, state: 'other' })
    expect(result.current.phase).toBe('connecting')
    expect(onConnected).not.toHaveBeenCalled()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['m365-drive'] })
    await postResult({ source: 'm365-oauth', ok: true, state: 'mine' })
    expect(onConnected).toHaveBeenCalledTimes(1)
    expect(result.current.phase).toBe('idle')
  })

  test('다른 연결의 실패는 알리지 않고 내 연결의 결과를 계속 기다린다(WP-3420)', async () => {
    const { result } = await connectWithState()
    await postResult({ source: 'm365-oauth', ok: false, state: 'other' })
    expect(toastError).not.toHaveBeenCalled()
    expect(result.current.phase).toBe('connecting')
    await postResult({ source: 'm365-oauth', ok: false, state: 'mine' })
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  test('주소를 받기 전에 온 다른 연결의 결과는 내 것이 아니다(WP-3420)', async () => {
    const api = gatedStartApi('&state=mine')
    vi.spyOn(window, 'open').mockReturnValue(fakePopup() as unknown as Window)
    const onConnected = vi.fn()
    const { result } = setup({ onConnected })
    act(() => result.current.start())
    await api.arrived(1)
    await postResult({ source: 'm365-oauth', ok: true, state: 'other' })
    expect(result.current.phase).toBe('connecting')
    expect(onConnected).not.toHaveBeenCalled()
    // 뒤늦게 내 주소를 받으면 그 state 의 결과로 끝난다 — 앞 결과 때문에 시도를 잃지 않았다.
    await api.release(0)
    await postResult({ source: 'm365-oauth', ok: true, state: 'mine' })
    expect(onConnected).toHaveBeenCalledTimes(1)
  })

  test('로그인 창을 열 때 앞 콜백 화면의 자동 닫기를 멈추게 표시한다(WP-3420)', () => {
    startApi()
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const { result } = setup()
    act(() => result.current.start())
    expect(popup).toHaveProperty('__m365PopupTaken', true)
  })

  // 중복 판정은 마지막 결과만 기억한다 — 사이에 다른 결과가 끼면 같은 결과가 다시 오고, 다시 그려지기 전일 수 있다.
  test('내 결과가 다시 그리기 전에 거듭 와도 한 번만 알린다(WP-3420)', async () => {
    const { onConnected } = await connectWithState()
    act(() => {
      for (const state of ['mine', 'other', 'mine']) {
        window.dispatchEvent(
          new MessageEvent('message', { data: { source: 'm365-oauth', ok: true, state }, origin: window.location.origin }),
        )
      }
    })
    expect(onConnected).toHaveBeenCalledTimes(1)
  })

  test('창을 다른 자리가 이어받았어도 내 state 의 결과는 알린다(WP-3420)', async () => {
    let calls = 0
    server.use(
      http.get(START, () => HttpResponse.json({ authorizeUrl: `https://login.microsoftonline.com/auth?state=s${++calls}` })),
    )
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const onA = vi.fn()
    const onB = vi.fn()
    const a = setup({ onConnected: onA })
    const b = setup({ onConnected: onB })
    act(() => a.result.current.start())
    // A 가 주소를 받은 뒤에 B 를 눌러야 A 가 자기 state 를 안다.
    await waitFor(() => expect(popup.location.href).toContain('state=s1'))
    act(() => b.result.current.start())
    await postResult({ source: 'm365-oauth', ok: true, state: 's1' })
    expect(onA).toHaveBeenCalledTimes(1)
    expect(onB).not.toHaveBeenCalled()
    expect(b.result.current.phase).toBe('connecting')
  })

  test('창을 넘겨준 시도에 내 state 의 실패가 오면 알리지 않고 풀린다(WP-3420)', async () => {
    let calls = 0
    server.use(
      http.get(START, () => HttpResponse.json({ authorizeUrl: `https://login.microsoftonline.com/auth?state=s${++calls}` })),
    )
    const popup = fakePopup()
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
    const a = setup({ onConnected: vi.fn() })
    const b = setup({ onConnected: vi.fn() })
    act(() => a.result.current.start())
    await waitFor(() => expect(popup.location.href).toContain('state=s1'))
    act(() => b.result.current.start())
    // 앞 콜백 화면의 완료 요청이 새 로그인에 끊겨 실패로 오는 경우
    await postResult({ source: 'm365-oauth', ok: false, state: 's1', error: 'connect_failed' })
    expect(toastError).not.toHaveBeenCalled()
    expect(a.result.current.phase).toBe('idle')
    expect(b.result.current.phase).toBe('connecting')
  })
})

describe('m365ViewerSource', () => {
  test('fetchConverted 는 꼬리 ?start=true 를 떼고 PDF 를 받는다', async () => {
    let search = ''
    server.use(
      http.get('/api/v1/drive/m365/drives/d1/items/i1/content', ({ request }) => {
        search = new URL(request.url).search
        return new HttpResponse(new Blob(['%PDF-1.4']), { status: 200 })
      }),
    )
    const res = await m365ViewerSource.fetchConverted('/api/v1/drive/m365/drives/d1/items/i1/content?accountId=7&format=pdf?start=true')
    expect(res.status).toBe(200)
    expect(search).toBe('?accountId=7&format=pdf')
  })

  test('fetchConverted 는 실패를 { status: "error" } 로 돌린다', async () => {
    server.use(
      http.get('/api/v1/drive/m365/drives/d1/items/i1/content', () => HttpResponse.json({ message: 'x' }, { status: 500 })),
    )
    const res = await m365ViewerSource.fetchConverted('/api/v1/drive/m365/drives/d1/items/i1/content?accountId=7&format=pdf')
    expect(res).toEqual({ status: 'error' })
  })

  test('download 는 Content-Disposition 의 원래 이름으로 저장한다', async () => {
    let search = ''
    server.use(
      http.get('/api/v1/drive/m365/drives/d1/items/i1/content', ({ request }) => {
        search = new URL(request.url).search
        return new HttpResponse(new Blob(['x']), {
          status: 200,
          headers: { 'Content-Disposition': "attachment; filename*=UTF-8''%EB%B3%B4%EA%B3%A0%EC%84%9C.docx" },
        })
      }),
    )
    await m365ViewerSource.download?.({
      name: 'fallback.docx',
      downloadPath: m365ContentPath('d1', 'i1', 7, 'download'),
    } as ViewerItem)
    expect(search).toContain('download=true')
    expect(downloadBlob).toHaveBeenCalledWith('보고서.docx', expect.any(Blob))
  })
})
