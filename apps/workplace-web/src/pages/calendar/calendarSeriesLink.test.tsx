// @vitest-environment jsdom
// 회차 스냅숏 재사용 막기(WP-2686) — 반복 회차를 닫은 뒤 ?eventId 만 있는 링크(시리즈)가 남은 회차 스냅숏을 다시 쓰지 않고,
// 같은 회차 칩으로 다시 여는 것(.openEdit)은 시리즈로 바뀌지 않는지를 페이지 테스트로 본다.
// 반대로 마스터 스냅숏이 남은 채 ?occurrence 링크를 받으면 그 회차를 다시 찾아야 하고(WP-2686 · 팀장 추가 요청),
// 못 찾아 마스터로 연 뒤 같은 주소로 또 찾지 않아야 한다(무한 재조회 방지).
// 재조회는 detail 모킹 카운터의 「닫은 시점 대비 증가분」으로, 무엇이 열렸는지(회차 vs 마스터)는 회의록 칸(event-note-pick)으로 판정한다 —
// 상세 창의 자체 조회(['calendar','event',id])와 딥링크 재조회(['calendar','events',id])는 쿼리 키가 달라 따로 센다.
// 상세 훅은 staleTime 0(WP-2791 — 다시 열 때 삭제·권한 상실을 재확인한다)이라 대화상자 (재)열림·재활성마다 상세 조회가 한 번 더 간다 —
// 세는 값은 「그 열림에서 한 번의 재조회」를 전제로 한다. 그보다 많으면 창이 열린 뒤 도는 재조회라 실패다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { settleHistory, withStaleHistoryKey } from '@/test/history'
import { fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'
import { server } from '@/test/msw/server'

import { calendarEvent, recurringCalendarEvent } from '../../../e2e/factories/calendar.factory'

fixClock()

const MASTER_ID = 5
// NOW = 2026-06-10 — 월 보기가 2026년 6월이라 이 두 회차 칩이 화면에 보인다.
const OCC = ['2026-06-15T01:00:00Z', '2026-06-22T01:00:00Z']
const MASTER = calendarEvent({ id: 5, title: '주간 스탠드업', recurrenceRule: 'FREQ=WEEKLY', occurrenceDate: null, startsAt: '2026-06-08T01:00:00Z' })

/** push 로 쌓인 새 히스토리 항목의 key — push 마다 달라야 한다(주소로 key 를 만들면 같은 주소를 두 번 push 했을 때
 * 같은 key 가 돼 새 항목을 가리지 못한다 — WP-2686 반려 3차 지적 3). */
let pushSeq = 0

/** 앱 안 링크 클릭(알림·홈 위젯)과 같은 push — react-router 가 쓰는 state 형식(key·idx+1, 열림 마크 없음)으로 기록하고 popstate 로 알린다. */
async function pushInApp(url: string) {
  act(() => {
    const prev = window.history.state as { idx?: number } | null
    window.history.pushState({ usr: null, key: `app${++pushSeq}`, idx: (prev?.idx ?? 0) + 1 }, '', url)
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
  })
  await settleHistory()
}

/**
 * state 모드 오버레이(AI 패널·모바일 시트) 열기 — 같은 주소 위에 표식만 단 새 히스토리 항목을 넣는다.
 * useHistoryParam(mode:'state') 의 push 와 같은 형식: 이전 state 를 이어받아 다른 열림 마크를 그대로 두고 자기 표식만 더한다.
 */
async function pushOverlay(mark = 'aiOpen') {
  act(() => {
    const prev = (window.history.state ?? {}) as { usr?: Record<string, unknown> | null; idx?: number }
    const idx = (prev.idx ?? 0) + 1
    const usr = { ...(prev.usr ?? {}), [mark]: 'side', [`historyParam:${mark}`]: idx }
    window.history.pushState({ usr, key: `overlay${++pushSeq}`, idx }, '', window.location.pathname + window.location.search)
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
  })
  await settleHistory()
}

/** 「그 뒤로 아무 일도 없음」(재조회·회차 검색이 더 생기지 않음)을 확인하는 고정 대기 — WP-82 허용 예외:
 * 부재 단언은 조건 대기로 잴 수 없어, 100ms 안에 한 번이라도 더 생기면 실패하도록 그 시간을 두고 다시 센다. */
function settleQuietly() {
  return new Promise((r) => setTimeout(r, 100))
}

describe('회차 스냅숏 재사용 막기(WP-2686)', () => {
  test('재조회가 끝나기 전에는 스냅숏으로 열리지 않고, 시리즈를 다시 찾아 연다', async () => {
    // 딥링크 재조회를 게이트로 묶어 응답 시점을 붙잡는다 — 재조회가 걸린 동안(마스터가 오기 전) 창이 뜨지 않아야 한다.
    let releaseDetail: (() => void) | undefined
    const detailGate = new Promise<void>((r) => {
      releaseDetail = r
    })
    // 호출 순서는 테스트가 보장한다(칩 열기 → 닫기 → 기준선 → pushInApp) — 첫 호출은 칩 상세, 두 번째가 딥링크 재조회다.
    let detailCall = 0
    // 단건 조회 모킹 — 호출될 때마다 detailGets 를 올린다(클로저 카운터).
    let detailGets = 0
    const { user, location, requests } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => {
          detailGets++
          detailCall++
          // 칩 상세(첫 호출)는 바로 답하고, 딥링크 재조회(두 번째)부터는 게이트가 풀릴 때까지 응답을 늦춘다.
          if (detailCall >= 2) return detailGate.then(() => MASTER)
          return MASTER
        },
      },
      { path: '/calendar' },
    )

    // 회차 칩으로 연 뒤 ESC 로 닫는다 — 회차 스냅숏(editing)이 남아 있는 상태를 만든다.
    await user.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    // 기준선 — 칩 열기·닫기 경로의 조회(상세 창 자체 조회·회차 회의록 조회)를 빼고 링크 진입의 증가분만 본다.
    const detailAfterClose = detailGets
    const noteAfterClose = requests.noteGets.length

    // ?eventId 만 있는 앱 안 링크를 연다 — 시리즈를 다시 조회해 마스터로 열어야 한다.
    await pushInApp('/calendar?eventId=5')

    // 재조회가 시작됐다(요청은 갔다) — 딥링크 재조회는 상세 창의 조회와 쿼리 키가 달라 네트워크 요청 하나가 더 간다(+1).
    await waitFor(() => expect(detailGets).toBe(detailAfterClose + 1))
    // 재조회 응답 전이라 마스터가 아직 없다 — 남은 회차 스냅숏으로는 한 순간도 열리지 않아야 한다.
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    // 게이트를 풀어 재조회 응답을 준다 — 마스터가 와서 창이 한 번에 열린다.
    releaseDetail!()
    await screen.findByTestId('calendar-event-dialog')
    // 회의록 칸이 없다는 것은 마스터(시리즈)가 editing 이 되었다는 뜻 — 고치기 전에는 회차 칸이 그대로 남는다.
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
    // 마스터는 회의록 칸이 없어 회의록을 조회하지 않는다 — 조회가 늘지 않는다.
    await waitFor(() => expect(requests.noteGets.length).toBe(noteAfterClose))
    // 주소의 검색부(location() 은 pathname + search)에 eventId=5 가 남는다.
    expect(location()).toBe('/calendar?eventId=5')
    // 재조회는 딥링크 한 번과 다시 열린 상세 창의 재조회 한 번뿐이다 — 창이 열린 뒤 늦게 걸리는 재조회가 더 나올 시간을 준 뒤 최종 재단언한다.
    await settleQuietly()
    expect(detailGets).toBe(detailAfterClose + 2)
  })

  test('회차 칩으로 다시 여는 것은 시리즈로 바꾸지 않는다', async () => {
    let detailGets = 0
    const { user } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => {
          detailGets++
          return MASTER
        },
      },
      { path: '/calendar' },
    )

    // 회차 칩으로 열고 ESC 로 닫는다.
    await user.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    const detailAfterClose2 = detailGets

    // 같은 회차 칩을 다시 연다 — 다시 열 때 상세를 한 번 다시 조회하지만(WP-2791) 회차 스냅숏이 그대로 유지되어야 한다(시리즈 마스터로 바꾸지 않는다).
    await user.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(detailGets).toBe(detailAfterClose2 + 1))
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    // 재조회는 다시 열림 하나에서 한 번뿐이다 — 창이 열린 뒤 도는 재조회가 더 있으면 실패한다.
    await settleQuietly()
    expect(detailGets).toBe(detailAfterClose2 + 1)
  })

  // 팀장 추가 요청(WP-2686) — 위와 반대 방향: 마스터(occurrenceDate 없음) 스냅숏이 남은 채 ?occurrence 링크를 받으면
  // isOtherOccurrence 는 마스터를 「다름」으로 보지 않아 다시 찾지 않는다 — 그래서 회차를 다시 찾아야 한다.
  test('마스터 스냅숏이 남은 채 회차 링크를 받으면 그 회차를 다시 찾아 연다', async () => {
    const lists: URLSearchParams[] = []
    const { user, location, requests } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => MASTER,
      },
      {
        path: '/calendar?eventId=5',
        handlers: [
          http.get('/api/v1/calendar/events', ({ request }) => {
            lists.push(new URL(request.url).searchParams)
            return HttpResponse.json(recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }))
          }),
        ],
      },
    )

    // ?eventId 진입으로 마스터가 열린 뒤 ESC 로 닫는다 — 마스터 스냅숏(occurrenceDate 없음)이 남는다.
    await screen.findByTestId('calendar-event-dialog')
    expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    const listAfterClose = lists.length
    const noteAfterClose = requests.noteGets.length

    // 회차 링크를 받는다 — 마스터 스냅숏을 그대로 쓰지 않고 그 회차를 다시 찾아야 한다.
    await pushInApp(`/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`)
    // 그 회차 시각부터 24시간 목록으로 회차를 다시 찾았다(월 보기 목록과 from 이 다르다).
    await waitFor(() => expect(lists.slice(listAfterClose).some((p) => p.get('from') === '2026-06-15T01:00:00.000Z')).toBe(true))
    // 회차로 열렸다 — 회의록 칸이 그 회차 키로 조회된다.
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(requests.noteGets.at(-1)?.searchParams.get('occurrenceDate')).toBe(OCC[0]))
    // 주소는 그대로다(재조회가 주소를 바꾸지 않는다).
    expect(location()).toBe(`/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`)
    // 찾은 뒤 같은 회차를 또 찾지 않는다 — 회차 시각 목록 조회는 한 번뿐이다.
    const searchCount = () => lists.filter((p) => p.get('from') === '2026-06-15T01:00:00.000Z').length
    expect(searchCount()).toBe(1)
    await settleQuietly()
    expect(searchCount()).toBe(1)
    expect(requests.noteGets.length).toBeGreaterThan(noteAfterClose)
  })

  // 리뷰 1(WP-2686 · PR #2621) — 회차를「찾으면」 기록하지 않는다: 회차 A 링크 → 닫기 → 시리즈 링크 → 닫기 →
  // 같은 A 링크를 다시 받았을 때 기록(searchedOccurrence) 때문에 마스터로 열리면 안 된다 — 그 회차를 다시 찾아야 한다.
  test('찾은 회차의 기록이 남지 않는다 — 시리즈를 거쳐 같은 회차 링크를 다시 받으면 그 회차로 연다', async () => {
    const lists: URLSearchParams[] = []
    const { user, location } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => MASTER,
      },
      {
        path: `/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`,
        handlers: [
          http.get('/api/v1/calendar/events', ({ request }) => {
            lists.push(new URL(request.url).searchParams)
            return HttpResponse.json(recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }))
          }),
        ],
      },
    )
    const searchCount = () => lists.filter((p) => p.get('from') === '2026-06-15T01:00:00.000Z').length

    // 회차 A 딥링크로 들어와 회차로 열린 뒤 닫는다.
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    expect(searchCount()).toBe(1)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    // 시리즈 링크(?eventId 만) — 마스터로 다시 찾는다.
    await pushInApp('/calendar?eventId=5')
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    // 같은 회차 링크를 다시 받는다 — 마스터 스냅숏 + 기록이 남아 있으면 마스터로 열린다(버그).
    await pushInApp(`/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`)
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    expect(location()).toBe(`/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`)
    // 그 회차를 다시 찾았다(목록 조회 2회) — 기록 때문에 건너뛰지 않는다.
    expect(searchCount()).toBe(2)
    await settleQuietly()
    expect(searchCount()).toBe(2)
  })

  // 리뷰 2(WP-2686 · PR #2621) — 칩으로 연 회차 → ESC 닫기 → 브라우저 앞으로 가기: 그 회차가 다시 열려야 한다.
  // 주소는 ?eventId 뿐이라 시리즈 링크와 같은 모양이지만, 칩으로 연 히스토리 항목으로 돌아오는 것이므로 재조회하지 않는다.
  test('회차 칩으로 연 뒤 닫고 앞으로 가면 그 회차가 다시 열린다', async () => {
    let detailGets = 0
    const { user } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => {
          detailGets++
          return MASTER
        },
      },
      { path: '/calendar' },
    )

    // 회차 칩으로 연 뒤 ESC 로 닫는다.
    await user.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    const detailAfterForwardBase = detailGets

    // 브라우저 앞으로 가기 — 칩으로 연 항목으로 돌아온다.
    act(() => window.history.forward())
    await settleHistory()
    // 그 회차가 다시 열려야 한다 — 회의록 칸이 회차 스냅숏 그대로 남는지(시리즈로 바뀌지 않는지)를 본다.
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    // 앞으로 가 다시 열 때도 상세 재조회는 한 번뿐이다(WP-2791 — 재조회는 스냅숏을 바꾸지 않는다).
    await waitFor(() => expect(detailGets).toBe(detailAfterForwardBase + 1))
    await settleQuietly()
    expect(detailGets).toBe(detailAfterForwardBase + 1)
  })

  // 리뷰 2 와 같은 회귀의 다른 갈래 — 회차 재검색이 걸린 동안 다른 회차 칩을 누르면 그 회차가 남아야 한다.
  // 칩 열기는 스냅숏 바꾸기(동기)와 주소 바꾸기(전이)로 두 번 그려진다 — 「칩이 지운 소실」 표식을 앞 렌더에서 먼저 비우면
  // 뒤 렌더의 실제 소실을 놓쳐 낡은 회차로 오인하고, 재검색 결과(마스터)가 방금 누른 칩을 덮는다(WP-2686 · PR #2621 리뷰 2).
  test('회차 재검색이 걸린 동안 다른 회차 칩을 누르면 그 회차가 시리즈로 바뀌지 않는다', async () => {
    let releaseGate: () => void = () => {}
    const gate = new Promise<void>((r) => {
      releaseGate = r
    })
    const { user, location } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => MASTER,
      },
      { path: `/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[1])}` },
    )

    // 회차 B(OCC[1]) 딥링크로 들어와 회차로 열린다.
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())

    // 다음 회차 검색(회차 A)의 응답을 붙잡는다 — 재검색 동안 창이 닫혀 칩을 누를 수 있다.
    const searching = '2026-06-15T01:00:00.000Z'
    let held = 0
    server.use(
      http.get('/api/v1/calendar/events', async ({ request }) => {
        if (new URL(request.url).searchParams.get('from') === searching) {
          held++
          await gate
        }
        return HttpResponse.json(recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }))
      }),
    )

    // 회차 A 링크를 받는다 — 재검색이 끝나기 전이라 대화상자가 닫힌다.
    await pushInApp(`/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`)
    await waitFor(() => expect(held).toBeGreaterThan(0))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    // 재검색이 걸린 동안 회차 B 칩을 누른다 — 그 회차가 열려야 하고(마스터로 바뀌면 회의록 칸이 사라진다).
    await user.click((await screen.findAllByTestId(`calendar-event-5-${OCC[1]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    expect(location()).toBe('/calendar?eventId=5')

    // 늦게 온 회차 A 검색 응답이 와도 방금 연 회차 B 를 덮지 않는다.
    releaseGate()
    await settleQuietly()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
  })

  // 리뷰 3(WP-2686 · PR #2621) — 회차 대화상자를 연 채 앱 안 링크가 ?eventId 로만 바뀌면 시리즈로 다시 찾는다.
  test('회차로 연 채 ?occurrence 가 주소에서 없어지면 시리즈로 다시 찾는다', async () => {
    let detailGets = 0
    const { location } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => {
          detailGets++
          return MASTER
        },
      },
      { path: `/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}` },
    )

    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    const detailAfterOpen = detailGets

    // 회차 상자를 연 채 ?eventId 만 남은 링크를 받는다 — 회의록 칸 있는 회차가 그대로 있으면 안 된다.
    await pushInApp('/calendar?eventId=5')
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
    expect(location()).toBe('/calendar?eventId=5')
    // 다시 찾는 동작은 한 번뿐이다(무한 재조회 없음) — 같은 일정이라 캐시로 바로 열리면 0회, 딥링크 조회(staleTime 0)가 다시
    // 서버로 가면 1회, 다시 열린 편집 창의 상세 조회(WP-2791, staleTime 0)가 한 번 더 가면 2회다(그래도 마스터로 갈린다).
    // 셋 다 정상이라 「최대 2회」까지 허용하고, 그보다 많으면 되풀이 조회다(WP-2789·WP-2791 머지가 겹쳐 풀테스트에서 드러났다).
    await settleQuietly()
    expect(detailGets).toBeLessThanOrEqual(detailAfterOpen + 2)
  })

  // 리뷰 4(WP-2686 · PR #2621) — 회차 목록 조회가 일시 실패해도 창은 마스터로 떠야 하고(기록이 없으면 needFetch 가 꺼지지 않아 창이 안 뜬다),
  // 그 기록은 닫힘에서 지워져 같은 링크를 다음에 받으면 다시 찾는다 — 「실패한 뒤 새로고침 전까지 늘 마스터로만 열린다」를 없앤다.
  test('회차 목록 조회가 실패해도 마스터로 열리고, 닫은 뒤 같은 링크는 다시 찾는다', async () => {
    const searches: URLSearchParams[] = []
    const { user, location } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => MASTER,
      },
      {
        path: `/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`,
        handlers: [
          http.get('/api/v1/calendar/events', ({ request }) => {
            const p = new URL(request.url).searchParams
            searches.push(p)
            // 회차 찾기(그 회차 시각부터 24시간)만 실패한다 — 월 보기는 그대로 그려 화면이 깨지지 않게.
            if (p.get('from') === '2026-06-15T01:00:00.000Z') return HttpResponse.json({ message: 'server error' }, { status: 500 })
            return HttpResponse.json(recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }))
          }),
        ],
      },
    )
    const searchCount = () => searches.filter((p) => p.get('from') === '2026-06-15T01:00:00.000Z').length

    // 회차를 못 찾았어도 창은 마스터로 뜬다(회의록 칸 없음) — 실패가 대화상자를 막지 않는다.
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
    expect(searchCount()).toBe(1)
    await settleQuietly()
    expect(searchCount()).toBe(1)
    expect(location()).toBe(`/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`)

    // 닫으면 기록이 지워진다 — 같은 링크를 다시 받으면 회차를 또 찾는다(재시도 기회가 생긴다).
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await pushInApp('/calendar')
    await pushInApp(`/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}`)
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(searchCount()).toBe(2))
    await settleQuietly()
    expect(searchCount()).toBe(2)
  })

  // 리뷰 5(WP-2686 · PR #2621) — 딥링크 404 로 eventId 가 지워진 자리는 스냅숏과 상관없다.
  // 그 자리의 닫힘 전이가 표식을 정하면(특히 꺼면) 앞에 남은 회차 스냅숏의 표식이 사라져 시리즈 링크가 회차를 다시 쓴다.
  test('없는 일정 딥링크로 eventId 가 지워져도 남은 회차 표식이 사라지지 않는다', async () => {
    const { user, location } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        // 없는 일정(id 99)은 404 — 딥링크 실패 경로가 주소에서 eventId 를 지운다.
        detail: (id) => (id === 99 ? undefined : MASTER),
      },
      { path: `/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}` },
    )

    // 회차로 열었다가 닫는다 — 「회차 스냅숏 + 닫힘 표식」이 남는다.
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    // 없는 일정 링크 — 404 가 주소의 eventId 를 지운다(스냅숏은 여전히 회차 5).
    await pushInApp('/calendar?eventId=99')
    await waitFor(() => expect(location()).toBe('/calendar'))

    // 시리즈 링크 — 남은 회차 스냅숏을 다시 쓰면 안 된다(표식이 404 자리에서 지워졌다면 회차로 열린다).
    await pushInApp('/calendar?eventId=5')
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
    expect(location()).toBe('/calendar?eventId=5')
  })

  // 팀장 추가 요청(WP-2686) — 회차를 못 찾아 마스터로 연 경우: 같은 주소를 다시 받아 또 찾지 않아야 한다(무한 재조회 방지).
  // 안 그러면 needFetch 가 영원히 켜 두어 대화상자가 끝내 뜨지 않는다.
  test('회차를 못 찾아 마스터로 연 뒤에도 같은 주소로 회차를 다시 찾지 않는다', async () => {
    const MISSING = '2026-07-20T01:00:00Z'
    const lists: URLSearchParams[] = []
    const { user } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => MASTER,
      },
      {
        path: '/calendar?eventId=5',
        handlers: [
          http.get('/api/v1/calendar/events', ({ request }) => {
            lists.push(new URL(request.url).searchParams)
            // 목록에는 OCC 두 회차만 있다 — MISSING 은 없다.
            return HttpResponse.json(recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }))
          }),
        ],
      },
    )

    // 마스터를 열었다 닫아 마스터 스냅숏을 남긴다.
    await screen.findByTestId('calendar-event-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    const searchCount = () => lists.filter((p) => p.get('from') === '2026-07-20T01:00:00.000Z').length

    // 목록에 없는 회차 링크를 받는다 — 못 찾았어도 창은 마스터로 떠야 한다(needFetch 가 꺼지지 않아 창이 안 뜨면 실패).
    await pushInApp(`/calendar?eventId=5&occurrence=${encodeURIComponent(MISSING)}`)
    await screen.findByTestId('calendar-event-dialog')
    expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument()
    // 그 주소는 한 번만 찾는다 — 같은 주소로 되풀이해 찾지 않는다.
    expect(searchCount()).toBe(1)
    await settleQuietly()
    expect(searchCount()).toBe(1)
    // 창은 계속 떠 있다(재조회 조건이 영원히 켜 있지 않다).
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
  })

  // 리뷰 2차 지적 1(WP-2686 · PR #2621) — 두 번째 단계(범위 선택)가 떠 있는 동안 주소가 ?eventId 로만 바뀌면
  // 재조회(staleOccurrence 경로)가 editing 을 마스터로 바꾸는데 단계는 남아, 확인하면 회차 내용이 시리즈 전체에 간다(WP-2682 위험 재발).
  test('회차의 범위 선택이 떠 있는 동안 ?eventId 만 남으면 범위 선택이 사라진다', async () => {
    const { user, requests } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => MASTER,
      },
      { path: `/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[0])}` },
    )

    // 회차로 열린 뒤 제목을 고쳐 저장한다 — 회차라 저장이 두 번째 단계(범위 선택)로 멈춘다.
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    await user.clear(screen.getByTestId('calendar-form-title'))
    await user.paste('A 만 고친 제목')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByTestId('calendar-recurrence-scope-dialog')

    // 앱 안 링크로 ?eventId 만 남으면 재조회가 마스터로 바꾼다 — 남은 범위 선택으로는 회차에서 고친 내용이 시리즈에 저장되면 안 된다.
    await pushInApp('/calendar?eventId=5')
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('calendar-recurrence-scope-dialog')).not.toBeInTheDocument())
    // 마스터로 다시 열렸다(회의록 칸 없음·제목은 원래 값) — 회차에서 고친 제목이 남아 있지 않다.
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
    expect((screen.getByTestId('calendar-form-title') as HTMLInputElement).value).toBe('주간 스탠드업')
    expect(requests.patches).toHaveLength(0)
  })

  // 리뷰 2차 지적 2(WP-2686 · PR #2621) — 칩으로 연 회차(주소는 ?eventId 뿐)가 떠 있는 동안 같은 주소의
  // 열림 마크 없는 앱 안 링크를 받으면 히스토리 항목이 바뀐 것이다 — 시리즈로 다시 찾아야 회차가 시리즈 주소에 남지 않는다.
  test('회차 칩으로 연 뒤 같은 주소의 앱 안 링크를 받으면 시리즈로 다시 찾는다', async () => {
    let detailGets = 0
    const { user } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => {
          detailGets++
          return MASTER
        },
      },
      { path: '/calendar' },
    )

    // 회차 칩으로 연다(열림 마크가 있는 히스토리 항목).
    await user.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    const detailAfterOpen = detailGets

    // 같은 주소에 열림 마크 없는 앱 안 링크 — 시리즈 링크다.
    await pushInApp('/calendar?eventId=5')
    await waitFor(() => expect(detailGets).toBeGreaterThan(detailAfterOpen))
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
    await settleQuietly()
    // 딥링크 재조회 한 번과 대화상자에 다시 걸린 상세 조회 한 번(WP-2791) — 그보다 더 늘어나지 않는다.
    expect(detailGets).toBe(detailAfterOpen + 2)
  })

  // 리뷰 2차 지적 3(WP-2686 · PR #2621) — 열림 마크는 항목에 남아 있어도 editing 은 모든 항목이 공유한다.
  // 칩 A 항목에서 앱 안 링크로 회차 B 를 연 뒤 A 항목으로 돌아오면 B 는 A 의 스냅숏이 아니다 — 재조회로 갈려야 한다.
  test('칩으로 연 항목으로 돌아오면 다른 항목에서 연 회차가 남지 않는다', async () => {
    const { user } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => MASTER,
      },
      { path: '/calendar' },
    )

    // 회차 A 칩으로 연다 — 그 항목에 열림 마크가 있다.
    await user.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())

    // 그 위에 회차 B 링크 — 재조회로 B 가 열린다.
    await pushInApp(`/calendar?eventId=5&occurrence=${encodeURIComponent(OCC[1])}`)
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect((screen.getByTestId('calendar-form-start') as HTMLInputElement).value.startsWith('2026-06-22')).toBe(true))

    // 칩 항목으로 돌아온다 — B 는 그 항목의 스냅숏이 아니므로 남으면 안 된다.
    act(() => window.history.back())
    await settleHistory()
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect((screen.getByTestId('calendar-form-start') as HTMLInputElement).value.startsWith('2026-06-08')).toBe(true))
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
  })

  // 반려 3차 지적 1(WP-2686 · PR #2621) — 칩으로 연 회차를 닫고 앞으로 다시 연 뒤 AI 패널(state push)을 열면
  // 같은 주소에 새 key 가 하나 더 쌓여 needFetch(스냅숏 갈래)가 걸리고, 그 결과 마스터로 다시 열리며
  // 저장 안 한 편집·두 번째 단계(범위 선택·삭제 확인)가 사라졌다 — 겹침 push 도 같은 열림 출처로 봐야 한다.
  test('회차로 연 채 AI 패널(state push)을 열어도 재조회로 마스터로 바뀌지 않는다', async () => {
    let detailGets = 0
    const { user, location } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => {
          detailGets++
          return MASTER
        },
      },
      { path: '/calendar' },
    )

    // 회차 칩으로 연 뒤 ESC 로 닫는다 — 회차 스냅숏과 닫힘 표식(staleOccurrence)이 남는다.
    await user.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    // 앞으로 가기 — 그 회차가 재조회 없이 다시 열린다(표식이 남아 있는 상태).
    act(() => window.history.forward())
    await settleHistory()
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    const detailAfterForward = detailGets

    // 같은 주소 위에 AI 패널 같은 state 모드 오버레이를 얹는다 — 새 key 가 생기지만 열림 마크는 이어받는다.
    await pushOverlay()
    await settleQuietly()
    // 재조회하지 않고 회차가 그대로여야 한다(마스터로 갈리면 회의록 칸이 사라지고 조회가 늘어난다).
    expect(detailGets).toBe(detailAfterForward)
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
    expect(location()).toBe('/calendar?eventId=5')

    // 오버레이를 닫아도(뒤로 가기) 같은 회차가 그대로다.
    act(() => window.history.back())
    await settleHistory()
    await settleQuietly()
    expect(detailGets).toBe(detailAfterForward)
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
  })

  // 반려 3차 지적 2(WP-2686 · PR #2621) — 알림 링크(열림 마크 없음)로 연 주소에서 회차 칩을 누르면 주소가 그대로라
  // 마크 없음이 남는다. 그 상태에서 AI 패널 열기·닫기(state push·pop)만으로 (2) 가 새 항목으로 보아
  // staleOccurrence 가 켜지고 재조회로 편집 중 마스터가 갈렸다.
  test('알림 링크로 연 주소에서 회차 칩을 누른 뒤 AI 패널을 열고 닫아도 시리즈로 다시 찾지 않는다', async () => {
    let detailGets = 0
    const { location } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => {
          detailGets++
          return MASTER
        },
      },
      // 열림 마크 없는 딥링크(알림·홈 위젯).
      { path: '/calendar?eventId=5' },
    )

    // 마스터로 열린 뒤 회차 칩을 누른다 — 같은 eventId 라 주소 전이가 없어(마크 없는 항목 그대로) 스냅숏만 회차로 바뀐다.
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())
    fireEvent.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    const detailAfterChip = detailGets

    // AI 패널 열기(state push) — 같은 주소에 표식만 단 새 항목이 쌓인다.
    await pushOverlay()
    await settleQuietly()
    expect(detailGets).toBe(detailAfterChip)
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
    expect(location()).toBe('/calendar?eventId=5')

    // AI 패널 닫기(pop) — 회차가 그대로여야 한다(재조회가 한 번이라도 생기면 마스터로 갈린다).
    act(() => window.history.back())
    await settleHistory()
    await settleQuietly()
    expect(detailGets).toBe(detailAfterChip)
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
  })

  // 반려 3차 리뷰 ①(WP-2686 · PR #2621) — 「같은 항목」 판정 ③을 전이 1회뿐인 직전 key 로 하면,
  // 오버레이를 얹은 뒤 아무 렌더나 한 번 더 일어나는 순간(오늘 버튼 등 주소 없는 상태 변경) ③이 거짓이 되어
  // needFetch 가 반전되고, 재조회 결과로 저장 안 한 회차 스냅숏이 마스터로 갈린다 — 스냅숏이 기억한 주소 인자로 매 렌더 비교해야 한다.
  test('오버레이를 얹은 뒤 화면이 한 번 더 그려져도 재조회로 마스터로 바뀌지 않는다', async () => {
    let detailGets = 0
    const { user, location } = await renderCalendar(
      {
        events: recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' }),
        detail: () => {
          detailGets++
          return MASTER
        },
      },
      { path: '/calendar' },
    )

    // 열림 마크 없는 앱 안 링크(알림·홈 위젯과 같음)로 연다 — 그 항목의 스냅숏도 마크가 없다(② 축이 무용한 자리).
    await pushInApp('/calendar?eventId=5')
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument())

    // 회차 칩으로 회차를 연 뒤 ESC 로 닫는다 — 회차 스냅숏과 닫힘 표식(staleOccurrence)이 남는다.
    fireEvent.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    // 앞으로 가기 — 그 회차가 재조회 없이 다시 열린다.
    act(() => window.history.forward())
    await settleHistory()
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    const detailAfterForward = detailGets

    // 같은 주소 위에 state 모드 오버레이(AI 패널 등) — 새 key 가 생기지만 주소 인자는 그대로다.
    await pushOverlay()
    await settleQuietly()
    expect(detailGets).toBe(detailAfterForward)

    // 주소를 바꾸지 않는 리렌더([오늘] 버튼 → anchor 상태 변경) — 이 렌더에서도 재조회하면 안 된다.
    fireEvent.click(screen.getByTestId('calendar-today'))
    await settleQuietly()
    expect(detailGets).toBe(detailAfterForward)
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
    expect(location()).toBe('/calendar?eventId=5')
  })
})

// WP-2745 — 일정 A 창이 열린 채(딥링크 재조회 캐시에 A 상세가 남은 상태) 다른 일정의 칩을 누르면
// openEdit 이 editing 을 동기로 바꾸지만 주소(?eventId)는 라우터 전이로 나중에 닿는다. 그 사이 한 렌더에서
// needFetch 가 켜져 캐시된 A 가 editing 을 A 로 되돌리고, 다음 렌더는 5 의 마스터를 연다 — 누른 회차가 아니라 앞 일정·마스터가 열렸다.
describe('열린 채 다른 일정 칩 열기(WP-2745)', () => {
  // 일정 상세 폼의 제목 입력값 — WP-2745 테스트들이 열린 일정을 가르는 신호로 읽는다.
  const formTitle = () => (screen.getByTestId('calendar-form-title') as HTMLInputElement).value

  const A = calendarEvent({ id: 7, title: '일정 A', startsAt: '2026-06-12T01:00:00Z', endsAt: '2026-06-12T02:00:00Z' })
  const B = calendarEvent({ id: 8, title: '일정 B', startsAt: '2026-06-16T01:00:00Z', endsAt: '2026-06-16T02:00:00Z' })
  // 반복 일정의 마스터 칩(occurrenceDate 없음) — 회차 칩이 아닌 「마스터로 여는」 경로용.
  const M = calendarEvent({
    id: 9,
    title: '매월 정례 회의',
    recurrenceRule: 'FREQ=MONTHLY',
    occurrenceDate: null,
    startsAt: '2026-06-18T01:00:00Z',
    endsAt: '2026-06-18T02:00:00Z',
  })
  // 공용 — ?eventId=7 딥링크로 A 를 연 상태(딥링크 재조회 캐시에 A 상세가 채워진 채)에서 시작한다.
  // detail 은 7 → A, 8 → B, 9 → 반복 마스터 M, 그 밖(5)은 마스터를 돌려줘 덮어쓰기가 일어나면 제목·회의록 칸이 달라져 드러난다.
  // WP-2745: 단건 조회가 간 id(detailIds)를 모아 둔다 — 「앞 일정 A(7)·시리즈 마스터(5)가 다시 조회되지 않는다」를 열기 직전 기준선(baseline) 대비로 본다.
  async function renderOpenedA() {
    const detailIds: number[] = []
    const view = await renderCalendar(
      {
        events: [A, B, M, ...recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' })],
        detail: (id) => {
          detailIds.push(id)
          return id === 7 ? A : id === 8 ? B : id === 9 ? M : MASTER
        },
      },
      { path: '/calendar?eventId=7' },
    )
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(formTitle()).toBe('일정 A'))
    // 열기 직전 시점의 조회 수 — 이후 늘어난 조회만 본다.
    const baseline = detailIds.length
    return { ...view, detailsSince: () => detailIds.slice(baseline) }
  }

  test('A 를 딥링크로 열어 상세가 캐시된 채 회차 칩 C 를 누르면 C(회차)가 열리고 A·마스터로 덮이지 않는다', async () => {
    // A 가 딥링크로 열려 상세가 캐시된 상태에서 시작한다(공용 도우미 renderOpenedA).
    const { location } = await renderOpenedA()

    // A 창이 열린 채 반복 일정 5 의 회차 칩 C 를 누른다 — 모달이 배경 포인터를 막으므로 user 대신 fireEvent 로 누른다(위 AI 패널 테스트와 같다).
    fireEvent.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])

    // C(회차)가 열렸다 — 회의록 칸이 있고 제목이 5 의 것이며 주소는 ?eventId=5 다.
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    await waitFor(() => expect(formTitle()).toBe('주간 스탠드업'))
    await waitFor(() => expect(location()).toBe('/calendar?eventId=5'))

    // 잠잠해진 뒤에도 같다 — 앞 일정 7 로 되돌았다가 5 의 마스터로 다시 열리는 경합을 잡는다.
    await settleQuietly()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
    expect(formTitle()).toBe('주간 스탠드업')
    expect(location()).toBe('/calendar?eventId=5')
  })

  test('다른 일정(마스터가 아닌 단일 일정 B) 칩을 눌러도 B 가 열리고 앞 일정 A 로 덮이지 않는다', async () => {
    const { location, detailsSince } = await renderOpenedA()

    // A 창이 열린 채 단일 일정 B 의 칩을 누른다 — 모달이 배경 포인터를 막으므로 fireEvent 로 누른다.
    fireEvent.click((await screen.findAllByTestId('calendar-event-8'))[0])

    // B 가 열렸고 주소는 ?eventId=8 이다 — 캐시된 A 로 되돌아가지 않는다.
    await waitFor(() => expect(formTitle()).toBe('일정 B'))
    await waitFor(() => expect(location()).toBe('/calendar?eventId=8'))

    // 잠잠해진 뒤에도 같다.
    await settleQuietly()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(formTitle()).toBe('일정 B')
    expect(location()).toBe('/calendar?eventId=8')
    // 앞 일정 A(7)·시리즈 마스터(5)는 다시 조회되지 않았다 — 되돌림의 원인인 재조회가 안 켜졌다는 직접 증거.
    expect(detailsSince()).not.toContain(7)
    expect(detailsSince()).not.toContain(5)
  })

  test('같은 시리즈 회차 C 를 연 뒤 다른 회차 칩을 누르면 누른 회차가 열린다', async () => {
    const { location, requests } = await renderOpenedA()

    // A → 회차 OCC[0] 을 연다 — 이 첫 클릭은 pendingOpen({id:5, from:7}) 경로(WP-2745 수정 경로)다.
    fireEvent.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    await waitFor(() => expect(location()).toBe('/calendar?eventId=5'))
    // 회차 구분 신호 — 회의록 칸은 열린 회차의 occurrenceDate 키로 조회된다. 지금은 OCC[0] 이다.
    await waitFor(() => expect(requests.noteGets.at(-1)?.searchParams.get('occurrenceDate')).toBe(OCC[0]))

    // 같은 시리즈의 다른 회차 OCC[1] 칩을 누른다 — 이 두 번째 클릭이 이 테스트가 따로 가르는 경로다: 주소의 id(5)가 이미 같아
    // open 이 전이를 안 일으키므로 pendingOpen 을 남기지 않고, editing 만 바뀐다(기존 WP-2682 경로). 첫 클릭의 pendingOpen 은 이미 지워졌다.
    fireEvent.click((await screen.findAllByTestId(`calendar-event-5-${OCC[1]}`))[0])

    // 누른 회차 OCC[1] 이 열렸다 — 회의록 칸 조회 키가 OCC[0] 에서 OCC[1] 로 바뀐다(앞 회차에 머물면 이 단언이 실패한다).
    await waitFor(() => expect(requests.noteGets.at(-1)?.searchParams.get('occurrenceDate')).toBe(OCC[1]))
    // 회차 표지가 남고(마스터로 바뀌지 않는다) 주소는 그대로 ?eventId=5 다.
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    expect(location()).toBe('/calendar?eventId=5')

    // 잠잠해진 뒤에도 같다 — 마스터·앞 회차로 되돌지 않는다.
    await settleQuietly()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
    expect(requests.noteGets.at(-1)?.searchParams.get('occurrenceDate')).toBe(OCC[1])
    expect(location()).toBe('/calendar?eventId=5')
  })

  test('칩으로 일정을 바꾼 뒤 앱 안 링크로 앞 일정 주소(?eventId=7)에 돌아오면 A 가 다시 열린다', async () => {
    const { location } = await renderOpenedA()

    // A → 회차 칩 C 를 연다 — 이때 pendingOpen({id:5, from:7}) 이 생겼다가 주소가 5 로 가면 렌더 중 조정으로 지워져야 한다.
    fireEvent.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    await waitFor(() => expect(formTitle()).toBe('주간 스탠드업'))
    // 주소가 5 에 닿아야 렌더 중 조정이 기록을 지운다 — 닿기 전에 push 하면 이 테스트가 해제 경로를 안 거친다.
    await waitFor(() => expect(location()).toBe('/calendar?eventId=5'))

    // 앱 안 링크(알림·홈 위젯과 같음)로 앞 일정 주소에 돌아온다 — 기록이 남아 있으면 재조회가 영구히 막혀 A 가 안 열린다.
    await pushInApp('/calendar?eventId=7')
    await waitFor(() => expect(formTitle()).toBe('일정 A'))
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
  })

  test('창이 안 열린 상태에서 칩을 눌러 여는 경로는 그대로다', async () => {
    const { location } = await renderCalendar(
      { events: [A, B, ...recurringCalendarEvent(MASTER_ID, OCC, { title: '주간 스탠드업' })], detail: (id) => (id === 7 ? A : id === 8 ? B : MASTER) },
      { path: '/calendar' },
    )
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()

    // ?eventId 없이 회차 칩을 누르면(pendingOpen 을 안 쓰는 경로) 회차가 열린다.
    fireEvent.click((await screen.findAllByTestId(`calendar-event-5-${OCC[0]}`))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument())
    await waitFor(() => expect(location()).toBe('/calendar?eventId=5'))

    await settleQuietly()
    expect(screen.queryByTestId('event-note-pick')).toBeInTheDocument()
    expect(formTitle()).toBe('주간 스탠드업')
    expect(location()).toBe('/calendar?eventId=5')
  })

  test('A 가 열린 채 반복 일정의 마스터 칩(회차 아님)을 누르면 마스터가 열리고 앞 일정 A 로 덮이지 않는다', async () => {
    const { location, detailsSince } = await renderOpenedA()

    // A 창이 열린 채 마스터 칩(occurrenceDate 없음 — 회차 칩이 아닌 열기 경로)을 누른다.
    fireEvent.click((await screen.findAllByTestId('calendar-event-9'))[0])

    // 마스터가 열렸고(회차 표지 없음) 주소는 ?eventId=9 다.
    await waitFor(() => expect(formTitle()).toBe('매월 정례 회의'))
    await waitFor(() => expect(location()).toBe('/calendar?eventId=9'))
    expect(screen.queryByTestId('event-note-pick')).not.toBeInTheDocument()

    // 잠잠해진 뒤에도 같고, 앞 일정 A(7)는 다시 조회되지 않았다.
    await settleQuietly()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(formTitle()).toBe('매월 정례 회의')
    expect(location()).toBe('/calendar?eventId=9')
    expect(detailsSince()).not.toContain(7)
  })

  // 열기가 주소를 안 바꾼 경우(낡은 위치라 useHistoryParam.open 이 무동작) pendingOpen 이 남으면
  // 주소는 ?eventId=7 에 머문 채 재조회가 영구히 꺼져 누른 일정 B 가 창에 남는다 — 기록을 안 남겨야 A 로 되돌아온다.
  test('열기가 주소를 안 바꾸면(낡은 위치) 전이 대기 기록이 남지 않아 주소가 가리키는 A 로 되돌아온다', async () => {
    const { location } = await renderOpenedA()

    // 브라우저 history key 를 라우터 위치 key 와 어긋나게 둔 채 누른다 — 앞선 전이가 아직 안 닿은 낡은 위치를 흉내 낸다(open 이 null 스냅숏으로 무동작).
    // 끝나면(단언이 실패해도) 원래 state 로 되돌아간다 — 같은 jsdom 창을 뒤 테스트가 쓴다.
    await withStaleHistoryKey(async () => {
      fireEvent.click((await screen.findAllByTestId('calendar-event-8'))[0])

      // 주소는 안 바뀌고(?eventId=7) 창은 주소가 가리키는 A 로 돌아온다 — 기록이 남았다면 B 가 남은 채 영구히 멈춘다.
      await waitFor(() => expect(formTitle()).toBe('일정 A'))
      await settleQuietly()
      expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
      expect(formTitle()).toBe('일정 A')
      expect(location()).toBe('/calendar?eventId=7')
    })
  })

  // 리뷰 후속(WP-2745, PR #2698 리뷰): 주소 전이가 닿기 전 렌더(editing=연 일정, 주소=앞 일정 from)에서
  // dialogOpen 이 editing.id === eventIdParam 을 요구하면 창이 한 렌더 닫혔다 다시 열려 폼이 다시 마운트된다(초점 이동·입력 잃음).
  // 전이 중에도 창이 마운트된 채 남아야 하므로, 칩을 누른 뒤 창 DOM 이 한 번이라도 떼어졌는지(MutationObserver)로 본다.
  test('다른 일정 칩으로 바꾸는 동안 일정 창이 한 번도 닫히지(DOM 에서 떼어지지) 않는다', async () => {
    const { location } = await renderOpenedA()

    // 창 DOM 이 떼어지는 변이를 모은다 — 닫혔다 다시 열리면 폼(calendar-form-title)이 떼어졌다 다시 붙는다.
    const form = screen.getByTestId('calendar-form-title')
    let removed = false
    const collect = (records: MutationRecord[]) => {
      for (const r of records) {
        r.removedNodes.forEach((n) => {
          if (n === form || (n instanceof HTMLElement && n.contains(form))) removed = true
        })
      }
    }
    const observer = new MutationObserver(collect)
    observer.observe(document.body, { childList: true, subtree: true })

    try {
      fireEvent.click((await screen.findAllByTestId('calendar-event-8'))[0])
      await waitFor(() => expect(formTitle()).toBe('일정 B'))
      await waitFor(() => expect(location()).toBe('/calendar?eventId=8'))
      await settleQuietly()
      // takeRecords 로 아직 전달 안 된 변이까지 모아 판정한다.
      collect(observer.takeRecords())
      expect(removed).toBe(false)
    } finally {
      observer.disconnect()
    }
  })
})
