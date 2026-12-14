// @vitest-environment jsdom
// 캘린더 딥링크 ?occurrence(WP-1703) — 노트 하단 연결 일정 링크가 가리키는 반복 회차를 연다.
// 회차 시각은 순간으로 비교한다: 목록이 0초를 줄인 '…T01:00Z' 로 돌려줘도 링크의 '…T01:00:00Z' 회차를 찾아야 한다.
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { calendarKeys } from '@/hooks/queries/calendarKeys'
import { fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'

import { calendarEvent, recurringCalendarEvent } from '../../../e2e/factories/calendar.factory'

fixClock()

const MASTER = calendarEvent({ id: 7, title: '주간 회의', recurrenceRule: 'FREQ=WEEKLY', occurrenceDate: null, startsAt: '2026-11-18T01:00:00Z' })
const LINK_OCC = '2026-11-25T01:00:00Z'

/** 목록 API 가 회차 시각을 0초 없이('…T01:00Z') 돌려주는 경우. from/to 를 requests 에 남긴다. */
function shortForm(requests: URLSearchParams[]) {
  return http.get('/api/v1/calendar/events', ({ request }) => {
    requests.push(new URL(request.url).searchParams)
    return HttpResponse.json(recurringCalendarEvent(7, ['2026-11-18T01:00Z', '2026-11-25T01:00Z', '2026-12-02T01:00Z']))
  })
}

describe('캘린더 딥링크 ?occurrence', () => {
  // WP-2682: 반복 회차는 모두 마스터 id 를 쓴다 — 이미 같은 시리즈의 다른 회차가 열려(스냅숏) 있어도 ?occurrence 가 바뀌면 그 회차를 다시 찾아 연다.
  test('같은 시리즈의 회차 A 가 열린 채 회차 B 딥링크로 이동하면 B 를 연다(회의록은 B 키로 조회)', async () => {
    const lists: URLSearchParams[] = []
    // B 창(12-02 01:00Z 부터) 목록 응답은 테스트가 gate 를 풀 때까지 붙잡아, 다시 찾는 중의 화면을 본다.
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const gated = http.get('/api/v1/calendar/events', async ({ request }) => {
      const p = new URL(request.url).searchParams
      lists.push(p)
      if (p.get('from') === '2026-12-02T01:00:00.000Z') await gate
      return HttpResponse.json(recurringCalendarEvent(7, ['2026-11-18T01:00Z', '2026-11-25T01:00Z', '2026-12-02T01:00Z']))
    })
    const { requests } = await renderCalendar(
      { detail: () => MASTER },
      { path: `/calendar?eventId=7&occurrence=${encodeURIComponent(LINK_OCC)}`, handlers: [gated] },
    )
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(requests.noteGets.at(-1)?.searchParams.get('occurrenceDate')).toBe('2026-11-25T01:00Z'))
    act(() => {
      window.history.pushState({}, '', `/calendar?eventId=7&occurrence=${encodeURIComponent('2026-12-02T01:00:00Z')}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    // 다시 찾는 동안에는 앞 회차(A) 대화상자가 숨는다
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    release()
    await screen.findByTestId('calendar-event-dialog')
    // 제목 아래 칸은 첫 페인트 뒤 붙는다(WP-2799) — 붙기를 기다린 뒤 회차 값 확인
    expect(((await screen.findByTestId('calendar-form-start')) as HTMLInputElement).value.startsWith('2026-12-02')).toBe(true)
    await waitFor(() => expect(requests.noteGets.at(-1)?.searchParams.get('occurrenceDate')).toBe('2026-12-02T01:00Z'))
    // B 창(12-02 01:00Z 부터) 목록 조회가 실제로 나갔다
    expect(lists.some((p) => p.get('from') === '2026-12-02T01:00:00.000Z')).toBe(true)
  })

  // WP-2764 리뷰 후속: 일정 조회의 백그라운드 재조회(창 포커스 등)가 끝날 때마다 딥링크 effect 가 다시 돌면
  // 진행 중이던 회차 찾기가 취소되고 목록 조회가 한 번 더 나간다 — 재조회가 오가도 회차 찾기는 한 번이다.
  test('회차를 찾는 동안 일정 재조회가 오가도 회차 목록 조회는 한 번만 나간다', async () => {
    // 월 보기의 목록 조회도 같은 API 라 회차 찾기 조회(그 회차 시각부터 하루)만 센다.
    const lists: URLSearchParams[] = []
    let details = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    // 두 번째 일정 조회(백그라운드 재조회)는 잡아 둬 「재조회 중」 상태가 렌더에 실제로 나타나게 한다.
    let releaseDetail: () => void = () => {}
    const detailGate = new Promise<void>((resolve) => {
      releaseDetail = resolve
    })
    const gated = http.get('/api/v1/calendar/events', async ({ request }) => {
      const p = new URL(request.url).searchParams
      if (p.get('from') === '2026-11-25T01:00:00.000Z') {
        lists.push(p)
        await gate
      }
      return HttpResponse.json(recurringCalendarEvent(7, ['2026-11-18T01:00Z', '2026-11-25T01:00Z', '2026-12-02T01:00Z']))
    })
    const { queryClient } = await renderCalendar(
      {
        detail: async () => {
          details += 1
          if (details >= 2) await detailGate
          return MASTER
        },
      },
      { path: `/calendar?eventId=7&occurrence=${encodeURIComponent(LINK_OCC)}`, handlers: [gated] },
    )
    await waitFor(() => expect(lists).toHaveLength(1))
    // 창 포커스·무효화가 일으키는 것과 같다 — 열린 일정 조회가 백그라운드로 다시 나갔다 끝난다(테스트 클라이언트는 포커스 재조회를 꺼 둬 직접 건다).
    let refetch!: Promise<unknown>
    act(() => {
      refetch = queryClient.refetchQueries({ queryKey: calendarKeys.event(7) })
    })
    await waitFor(() => expect(details).toBe(2))
    // 「재조회 중」 렌더가 effect 를 다시 돌릴 시간을 준다 — 일어나지 않음 확인이라 고정 대기가 불가피하다(WP-82).
    await new Promise((r) => setTimeout(r, 50))
    await act(async () => {
      releaseDetail()
      await refetch
    })
    release()
    await screen.findByTestId('calendar-event-dialog')
    expect(lists).toHaveLength(1)
  })

  // WP-2682 리뷰: 범위 선택이 회차 A 로 떠 있는 동안 ?occurrence 만 B 로 바뀌면 그 선택은 취소돼야 한다 — A 의 내용이 B 에 저장되지 않게.
  test('회차 A 의 범위 선택이 떠 있는 동안 회차 B 로 이동하면 범위 선택이 사라지고 저장 요청이 나가지 않는다', async () => {
    const lists: URLSearchParams[] = []
    const { user, requests } = await renderCalendar(
      { detail: () => MASTER },
      { path: `/calendar?eventId=7&occurrence=${encodeURIComponent(LINK_OCC)}`, handlers: [shortForm(lists)] },
    )
    await screen.findByTestId('calendar-event-dialog')
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('A 만 고친 제목')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByTestId('calendar-recurrence-scope-dialog')
    act(() => {
      window.history.pushState({}, '', `/calendar?eventId=7&occurrence=${encodeURIComponent('2026-12-02T01:00:00Z')}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    // B 를 다시 찾아 열린 뒤에도 범위 선택은 없고 저장 요청도 없다 — 제목 아래 칸은 첫 페인트 뒤 붙는다(WP-2799)
    await screen.findByTestId('calendar-event-dialog')
    expect(((await screen.findByTestId('calendar-form-start')) as HTMLInputElement).value.startsWith('2026-12-02')).toBe(true)
    expect(screen.queryByTestId('calendar-recurrence-scope-dialog')).not.toBeInTheDocument()
    expect(requests.patches).toHaveLength(0)
  })

  // WP-2682 리뷰: 숨김(다시 찾는 중) 동안 격자에서 같은 시리즈 회차 C 칩을 누르면 C 가 열리고, 늦게 온 B 조회가 C 를 덮지 않는다.
  test('B 를 다시 찾는 동안 같은 시리즈 회차 C 칩을 누르면 C 가 열리고 늦게 온 B 응답이 덮지 않는다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const gated = http.get('/api/v1/calendar/events', async ({ request }) => {
      if (new URL(request.url).searchParams.get('from') === '2026-12-02T01:00:00.000Z') await gate
      return HttpResponse.json(recurringCalendarEvent(7, ['2026-11-18T01:00Z', '2026-11-25T01:00Z', '2026-12-02T01:00Z']))
    })
    const { user } = await renderCalendar(
      { detail: () => MASTER },
      { path: `/calendar?eventId=7&occurrence=${encodeURIComponent(LINK_OCC)}`, handlers: [gated] },
    )
    await screen.findByTestId('calendar-event-dialog')
    act(() => {
      window.history.pushState({}, '', `/calendar?eventId=7&occurrence=${encodeURIComponent('2026-12-02T01:00:00Z')}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await user.click((await screen.findAllByTestId('calendar-event-7-2026-11-18T01:00Z'))[0])
    // 제목 아래 칸은 첫 페인트 뒤 붙는다(WP-2799) — 붙기를 기다린 뒤 회차 값 확인
    expect(((await screen.findByTestId('calendar-form-start')) as HTMLInputElement).value.startsWith('2026-11-18')).toBe(true)
    release()
    // 붙잡았던 B 응답이 풀려도 C 그대로 — 한 번 더 그려질 시간을 준다
    await new Promise((r) => setTimeout(r, 100))
    expect((screen.getByTestId('calendar-form-start') as HTMLInputElement).value.startsWith('2026-11-18')).toBe(true)
  })

  test('그 회차 객체로 열리고 회의록은 그 회차 키로 조회한다(목록이 …T01:00Z 로 써도)', async () => {
    const lists: URLSearchParams[] = []
    const { requests } = await renderCalendar(
      { detail: () => MASTER },
      { path: `/calendar?eventId=7&occurrence=${encodeURIComponent(LINK_OCC)}`, handlers: [shortForm(lists)] },
    )
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(requests.noteGets.length).toBeGreaterThan(0))
    expect(requests.noteGets.at(-1)?.searchParams.get('occurrenceDate')).toBe('2026-11-25T01:00Z')
    // 그 시각부터 24시간 창으로 조회했다
    const q = lists.find((p) => p.get('from') === '2026-11-25T01:00:00.000Z')
    expect(q?.get('to')).toBe('2026-11-26T01:00:00.000Z')
  })

  test('목록에 그 회차가 없으면 마스터로 열린다(회의록 줄·오류 없음)', async () => {
    const { requests } = await renderCalendar(
      { detail: () => MASTER },
      {
        path: `/calendar?eventId=7&occurrence=${encodeURIComponent(LINK_OCC)}`,
        handlers: [http.get('/api/v1/calendar/events', () => HttpResponse.json([]))],
      },
    )
    await screen.findByTestId('calendar-event-dialog')
    expect(screen.getByTestId('calendar-form-title')).toBeInTheDocument()
    expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument()
    expect(requests.noteGets).toHaveLength(0)
  })

  test('occurrence 없이 eventId 만이면 지금처럼 마스터로 열린다', async () => {
    const lists: URLSearchParams[] = []
    const { requests } = await renderCalendar({ detail: () => MASTER }, { path: '/calendar?eventId=7', handlers: [shortForm(lists)] })
    await screen.findByTestId('calendar-event-dialog')
    expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument()
    expect(requests.noteGets).toHaveLength(0)
  })
})
