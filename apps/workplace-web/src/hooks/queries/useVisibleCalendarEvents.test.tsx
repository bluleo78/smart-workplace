// useVisibleCalendarEvents(WP-2199) — 홈 오늘 일정이 캘린더 화면의 표시 설정(끈 캘린더·초대받은 일정)을 따르는지 본다.
// 일정·내 캘린더 목록은 MSW 로, 표시 설정은 saveLayers 로 localStorage 에 미리 심어 네트워크·저장소 계층에서 판정한다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { beforeEach, expect, test } from 'vitest'

import { AuthContext } from '@/hooks/auth-context-value'
import { saveLayers } from '@/lib/calendar'
import { server } from '@/test/msw/server'
import { testAuthValue } from '@/test/renderWithProviders'

import { calendar, calendarEvent } from '../../../e2e/factories/calendar.factory'
import { useVisibleCalendarEvents } from './useVisibleCalendarEvents'

const OWNER = { userId: 1, tenantId: 1 }
// 내 캘린더는 1·2 — 일정 id 는 calendarId 와 같게 두어 단언이 읽기 쉽다. 99 는 초대받아 보이는 남의 캘린더 일정.
const EVENTS = [calendarEvent({ id: 1, calendarId: 1 }), calendarEvent({ id: 2, calendarId: 2 }), calendarEvent({ id: 99, calendarId: 99 })]
const CALENDARS = [calendar({ id: 1 }), calendar({ id: 2, isDefault: false })]

beforeEach(() => localStorage.clear())

/** QueryClient(재시도 끔)·AuthContext 로 감싼 wrapper — userId 를 바꿔 다른 사용자 저장값을 본다. */
function makeWrapper(userId = 1) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const auth = { ...testAuthValue, user: { ...testAuthValue.user!, id: userId } }
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
    </QueryClientProvider>
  )
}

function mockApi(opts: { calendars?: 'ok' | 'error' | 'slow' } = {}) {
  server.use(
    http.get('/api/v1/calendar/events', () => HttpResponse.json(EVENTS)),
    http.get('/api/v1/calendars', async () => {
      if (opts.calendars === 'error') return new HttpResponse(null, { status: 500 })
      if (opts.calendars === 'slow') await delay(300)
      return HttpResponse.json(CALENDARS)
    }),
  )
}

const ids = (data: { id: number }[] | undefined) => data?.map((e) => e.id)

test('숨긴 캘린더의 일정은 data 에서 빠진다', async () => {
  saveLayers(OWNER, { hiddenCalendarIds: [2], issueDues: true, invited: true })
  mockApi()
  const { result } = renderHook(() => useVisibleCalendarEvents('2026-06-10', '2026-06-11'), { wrapper: makeWrapper() })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(ids(result.current.data)).toEqual([1, 99])
})

test('초대받은 일정을 끄면 내 캘린더에 없는 calendarId 일정이 빠진다', async () => {
  saveLayers(OWNER, { hiddenCalendarIds: [], issueDues: true, invited: false })
  mockApi()
  const { result } = renderHook(() => useVisibleCalendarEvents('2026-06-10', '2026-06-11'), { wrapper: makeWrapper() })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(ids(result.current.data)).toEqual([1, 2])
})

test('캘린더 목록이 오기 전에는 isLoading 이 true 다', async () => {
  saveLayers(OWNER, { hiddenCalendarIds: [2], issueDues: true, invited: true })
  mockApi({ calendars: 'slow' })
  const { result } = renderHook(() => useVisibleCalendarEvents('2026-06-10', '2026-06-11'), { wrapper: makeWrapper() })
  // 일정이 먼저 와도 목록 전에는 로딩 — 숨길 일정이 잠깐 비치지 않게 한다.
  await waitFor(() => expect(result.current.data).toBeDefined())
  expect(result.current.isLoading).toBe(true)
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(ids(result.current.data)).toEqual([1, 99])
})

test('캘린더 목록이 500 이면 일정을 그대로 보이고 로딩은 끝난다', async () => {
  saveLayers(OWNER, { hiddenCalendarIds: [2], issueDues: true, invited: false })
  mockApi({ calendars: 'error' })
  const { result } = renderHook(() => useVisibleCalendarEvents('2026-06-10', '2026-06-11'), { wrapper: makeWrapper() })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(ids(result.current.data)).toEqual([1, 2, 99])
})

test('다른 사용자의 저장값은 무시한다', async () => {
  saveLayers({ userId: 2, tenantId: 1 }, { hiddenCalendarIds: [1, 2], issueDues: true, invited: false })
  mockApi()
  const { result } = renderHook(() => useVisibleCalendarEvents('2026-06-10', '2026-06-11'), { wrapper: makeWrapper(1) })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(ids(result.current.data)).toEqual([1, 2, 99])
})
