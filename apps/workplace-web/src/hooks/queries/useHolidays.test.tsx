import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { beforeEach, expect, test } from 'vitest'

import { server } from '@/test/msw/server'

import { calendarKeys } from './calendarKeys'
import { useHolidays } from './useHolidays'

// 테스트가 쿼리 상태를 들여다볼 수 있게 클라이언트를 바깥에 둔다(테스트마다 새로 만든다).
let client: QueryClient

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

test('응답을 날짜별 이름 맵으로 바꾸고 from·to 를 쿼리로 보낸다', async () => {
  let query = ''
  server.use(
    http.get('/api/v1/calendar/holidays', ({ request }) => {
      query = new URL(request.url).search
      return HttpResponse.json([{ date: '2026-12-25', name: '성탄절', kind: 'PUBLIC' }])
    }),
  )
  const { result } = renderHook(() => useHolidays('2026-12-01', '2026-12-31'), { wrapper })
  expect(result.current.size).toBe(0)
  await waitFor(() => expect(result.current.get('2026-12-25')).toEqual(['성탄절']))
  expect(query).toContain('from=2026-12-01')
  expect(query).toContain('to=2026-12-31')
})

test('500 응답이면 빈 맵(화면이 깨지지 않는다)', async () => {
  let called = false
  server.use(
    http.get('/api/v1/calendar/holidays', () => {
      called = true
      return HttpResponse.json({ message: 'boom' }, { status: 500 })
    }),
  )
  const { result } = renderHook(() => useHolidays('2026-11-01', '2026-11-30'), { wrapper })
  await waitFor(() => expect(called).toBe(true))
  // 요청이 나간 것만으론 오류 상태로 정착했는지 모른다 — 실패 응답이 처리돼 쿼리가 끝난 뒤에도 빈 맵인지 본다.
  await waitFor(() => expect(client.getQueryState(calendarKeys.holidays('2026-11-01', '2026-11-30'))?.status).toBe('error'))
  expect(result.current.size).toBe(0)
})

test('일정 변경 무효화(calendarKeys.all)는 공휴일을 다시 받지 않는다', async () => {
  let calls = 0
  server.use(
    http.get('/api/v1/calendar/holidays', () => {
      calls += 1
      return HttpResponse.json([{ date: '2026-12-25', name: '성탄절', kind: 'PUBLIC' }])
    }),
  )
  const { result } = renderHook(() => useHolidays('2026-12-01', '2026-12-31'), { wrapper })
  await waitFor(() => expect(result.current.get('2026-12-25')).toEqual(['성탄절']))
  // 일정 저장·삭제 훅이 하는 무효화 — 공휴일 키가 ['calendar'] 아래면 여기서 다시 요청한다
  await client.invalidateQueries({ queryKey: calendarKeys.all })
  expect(calls).toBe(1)
})
