// @vitest-environment jsdom
// startInitialCalendarPrefetch — 첫 주소가 /calendar 일 때 tags·events·holidays 를 페이지와 같은 키로 한 번만 미리 요청한다 (WP-3215).
import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { calendarApi } from '@/api/calendar'
import { calendarTagsApi } from '@/api/calendarTags'
import { holidayApi } from '@/api/holidays'
import { saveLastView } from '@/lib/calendar'

import * as calendarInitialRange from './calendarInitialRange'
import { calendarQueryRanges } from './calendarInitialRange'
import { resetInitialCalendarPrefetchForTest, startInitialCalendarPrefetch } from './initialCalendarPrefetch'
import { calendarKeys } from './queries/calendarKeys'

vi.mock('@/api/calendar', () => ({ calendarApi: { list: vi.fn() } }))
vi.mock('@/api/calendarTags', () => ({ calendarTagsApi: { list: vi.fn() } }))
vi.mock('@/api/holidays', () => ({ holidayApi: { list: vi.fn() } }))

const owner = { userId: 1, tenantId: 1 }
const now = new Date(2026, 11, 22, 10, 0, 0)

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

beforeEach(() => {
  resetInitialCalendarPrefetchForTest()
  localStorage.clear()
  vi.mocked(calendarApi.list).mockReset().mockResolvedValue({ data: [] } as never)
  vi.mocked(calendarTagsApi.list).mockReset().mockResolvedValue({ data: [] } as never)
  vi.mocked(holidayApi.list).mockReset().mockResolvedValue({ data: [] } as never)
})

describe('startInitialCalendarPrefetch', () => {
  it('/calendar 에서 tags·events·holidays 세 키를 요청한다', async () => {
    const client = newClient()
    startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })
    const r = calendarQueryRanges('month', new Date(2026, 11, 22), false)
    await vi.waitFor(() => {
      expect(client.getQueryData(calendarKeys.tags)).toEqual([])
      expect(client.getQueryData(calendarKeys.range(r.events!.from, r.events!.to))).toEqual([])
      expect(client.getQueryState(calendarKeys.holidays(r.holidays.from, r.holidays.to))?.status).toBe('success')
    })
    expect(calendarApi.list).toHaveBeenCalledTimes(1)
    expect(calendarTagsApi.list).toHaveBeenCalledTimes(1)
    expect(holidayApi.list).toHaveBeenCalledTimes(1)
  })

  it('/calendar/ 끝 슬래시도 요청한다', async () => {
    startInitialCalendarPrefetch(newClient(), owner, { pathname: '/calendar/', now, mobile: false })
    await vi.waitFor(() => expect(calendarTagsApi.list).toHaveBeenCalledTimes(1))
  })

  it.each(['/calendar/week', '/mail'])('%s 는 요청하지 않는다', (pathname) => {
    startInitialCalendarPrefetch(newClient(), owner, { pathname, now, mobile: false })
    expect(calendarTagsApi.list).not.toHaveBeenCalled()
    expect(calendarApi.list).not.toHaveBeenCalled()
    expect(holidayApi.list).not.toHaveBeenCalled()
  })

  it.each(['?eventId=5&occurrence=2026-12-30T09:00:00Z', '?new=true&attendee=kim'])(
    '딥링크 %s 로 열려도 페이지가 처음 그릴 오늘 범위를 그대로 요청한다(리뷰 후속 확인)',
    async (search) => {
      window.history.replaceState(null, '', '/calendar' + search)
      try {
        const client = newClient()
        startInitialCalendarPrefetch(client, owner, { now, mobile: false })
        const r = calendarQueryRanges('month', new Date(2026, 11, 22), false)
        await vi.waitFor(() => expect(client.getQueryData(calendarKeys.range(r.events!.from, r.events!.to))).toEqual([]))
        expect(calendarTagsApi.list).toHaveBeenCalledTimes(1)
        expect(holidayApi.list).toHaveBeenCalledTimes(1)
      } finally {
        // 단언이 실패해도 주소를 되돌려 뒤 테스트에 번지지 않게 한다
        window.history.replaceState(null, '', '/')
      }
    },
  )

  it('두 번째 호출은 요청하지 않는다', async () => {
    const client = newClient()
    startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })
    startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })
    await vi.waitFor(() => expect(calendarTagsApi.list).toHaveBeenCalledTimes(1))
    expect(calendarApi.list).toHaveBeenCalledTimes(1)
  })

  it('범위 계산이 한 번 던져도 그 호출만 던지고 같은 문서의 다음 호출은 요청한다 (WP-3236 리뷰 후속)', async () => {
    const spy = vi.spyOn(calendarInitialRange, 'initialCalendarView').mockImplementationOnce(() => {
      throw new Error('저장된 보기 깨짐')
    })
    try {
      const client = newClient()
      expect(() => startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })).toThrow('저장된 보기 깨짐')
      const p = startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })
      expect(p).toBeInstanceOf(Promise)
      await p
      expect(calendarTagsApi.list).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('/mail 호출은 소비되지 않아 뒤의 /calendar 호출은 요청한다', async () => {
    const client = newClient()
    startInitialCalendarPrefetch(client, owner, { pathname: '/mail', now, mobile: false })
    startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })
    await vi.waitFor(() => expect(calendarTagsApi.list).toHaveBeenCalledTimes(1))
  })

  it('모바일 agenda 저장이면 events 는 요청하지 않고 holidays 는 청크 범위로 요청한다', async () => {
    saveLastView(owner, true, 'agenda')
    startInitialCalendarPrefetch(newClient(), owner, { pathname: '/calendar', now, mobile: true })
    await vi.waitFor(() => expect(holidayApi.list).toHaveBeenCalledTimes(1))
    expect(calendarApi.list).not.toHaveBeenCalled()
    expect(vi.mocked(holidayApi.list).mock.calls[0][0]).toBe('2026-12-22')
  })

  it('보내면 promise 를 돌려주고 세 조회가 끝나면 resolve 한다', async () => {
    const client = newClient()
    const p = startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })
    expect(p).toBeInstanceOf(Promise)
    await p
    expect(client.getQueryState(calendarKeys.tags)?.status).toBe('success')
  })

  it('주소가 /calendar 가 아니거나 이미 보냈으면 undefined', () => {
    const client = newClient()
    expect(startInitialCalendarPrefetch(client, owner, { pathname: '/mail', now, mobile: false })).toBeUndefined()
    startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })
    expect(startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })).toBeUndefined()
  })

  it('실패해도 resolve 한다', async () => {
    vi.mocked(calendarTagsApi.list).mockRejectedValue(new Error('500'))
    const p = startInitialCalendarPrefetch(newClient(), owner, { pathname: '/calendar', now, mobile: false })
    await expect(p).resolves.toBeUndefined()
  })

  it('실패하고 관찰자가 없으면 그 키의 캐시를 지운다', async () => {
    vi.mocked(calendarTagsApi.list).mockRejectedValue(new Error('500'))
    const client = newClient()
    startInitialCalendarPrefetch(client, owner, { pathname: '/calendar', now, mobile: false })
    await vi.waitFor(() => expect(calendarTagsApi.list).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(client.getQueryState(calendarKeys.tags)).toBeUndefined())
  })
})
