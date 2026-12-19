// 캘린더 일정 상세(?eventId)의 히스토리 닫기 규칙(WP-208) — 화면 컴포넌트 테스트(WP-995 세션 히스토리).
// E2E 에서 옮김 — e2e/pages/mobile/back-calendar.spec.ts (실제 시스템 뒤로가기 1건만 E2E 에 남는다 — back-calendar.spec @platform).
// E2E 에서 옮김 — e2e/pages/inbox.spec.ts (딥링크 실패 처리 #659·WP-208·WP-1703) · e2e/pages/mobile/back-calendar.spec.ts (유효한 딥링크의 ESC 닫기).
// 알림 → 일정 상세가 실제로 열리는 흐름은 inbox.spec.ts 의 @flow 가 지킨다.
// 일정 열기는 ?eventId push, 닫기(뒤로·취소·저장 완료)는 연 시점으로 되돌린다. 마크 없이 바깥에서 들어온 일정은 닫기가 -1 로 출발 화면을 간다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, test } from 'vitest'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { CalendarPage } from '@/pages/calendar/CalendarPage'
import { goBack, settleHistory } from '@/test/history'
import { fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'
import { renderScreen } from '@/test/renderScreen'

import { calendarEvent, recurringCalendarEvent } from '../../../e2e/factories/calendar.factory'

fixClock()

// CalendarPage 는 내려갈 때 일시 오류 토스트(id calendar-deeplink-transient)를 dismiss 한다. sonner 는 dismiss 를
// requestAnimationFrame 뒤 Toaster 에 알리고, Toaster 는 또 한 프레임 뒤에 지운다. 앞 테스트의 이 지연 dismiss 가
// 다음 테스트가 같은 id 로 띄운 새 토스트를 지우지 않도록, 매 테스트 전에 두 프레임을 먼저 흘려보낸다(WP-2807).
// 풀테스트에서 보고된 토스트 실패를 로컬에서 재현하지는 못했다 — 이 순서 섞임을 막는 예방이다. 다시 나면 그 실행 로그로 원인을 다시 본다.
beforeEach(async () => {
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
})

const EVENT = calendarEvent({ id: 42, title: '분기 경영 실적 리뷰', startsAt: '2026-06-11T01:00:00Z', endsAt: '2026-06-11T02:00:00Z' })
const OCCURRENCES = recurringCalendarEvent(5, ['2026-06-15T01:00:00Z', '2026-06-22T01:00:00Z'], { title: '주간 스탠드업' })

/** push 로 쌓인 새 히스토리 항목의 key — push 마다 달라야 한다(주소로 key 를 만들면 같은 주소를 두 번 push 했을 때
 * 같은 key 가 돼 새 항목을 가리지 못한다 — WP-2686 반려 3차 지적 3, calendarSeriesLink 와 같은 규칙). */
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
 * 반복 회차(OCCURRENCES) 일정 상세에서 제목을 고쳐 저장하고 범위 「이 일정만」을 고른다 — 범위 선택 동안 히스토리는 그대로이고,
 * 고른 뒤 PATCH 가 클릭 스냅숏의 회차 날짜(2026-06-15)로 나간다. 이후 닫기 위치는 호출한 테스트가 단언한다.
 */
async function saveOccurrenceAsThis(
  user: Awaited<ReturnType<typeof renderCalendar>>['user'],
  location: () => string,
  requests: Awaited<ReturnType<typeof renderCalendar>>['requests'],
) {
  await user.clear(await screen.findByTestId('calendar-form-title'))
  await user.type(screen.getByTestId('calendar-form-title'), '주간 스탠드업(변경)')
  await user.click(screen.getByTestId('calendar-form-submit'))
  expect(await screen.findByTestId('calendar-recurrence-scope-dialog')).toBeInTheDocument()
  expect(location()).toBe('/calendar?eventId=5')
  await user.click(screen.getByTestId('calendar-recurrence-scope-this'))
  await waitFor(() => expect(requests.patches).toHaveLength(1))
  expect(decodeURIComponent(requests.patches[0].url.toString())).toContain('2026-06-15')
}

describe('캘린더 일정 상세의 닫기 히스토리(WP-208)', () => {
  test('일정 클릭 → 뒤로가기·취소는 다이얼로그만 닫고 캘린더에 남는다(보기 유지)', async () => {
    const { user, location } = await renderCalendar({ events: [EVENT] })
    await user.click(await screen.findByTestId('calendar-event-42'))
    const dialog = await screen.findByTestId('calendar-event-dialog')
    expect(location()).toBe('/calendar?eventId=42')

    await goBack()
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    expect(location()).toBe('/calendar')
    // 같은 라우트라 리마운트가 없다 — 월 보기가 그대로.
    expect(screen.getByTestId('calendar-view-month')).toBeInTheDocument()

    await user.click(screen.getByTestId('calendar-event-42'))
    await user.click(within(await screen.findByTestId('calendar-event-dialog')).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    expect(location()).toBe('/calendar')
    expect(dialog).not.toBeInTheDocument()
  })

  test('반복 회차: 범위 선택은 클릭 스냅숏의 회차 날짜로 PATCH 하고, 성공 후 캘린더로 닫힌다', async () => {
    const { user, location, requests } = await renderCalendar({ events: OCCURRENCES })
    await user.click(await screen.findByTestId('calendar-event-5-2026-06-15T01:00:00Z'))
    await waitFor(() => expect(location()).toBe('/calendar?eventId=5'))
    await saveOccurrenceAsThis(user, location, requests)
    await waitFor(() => expect(location()).toBe('/calendar'))
    expect(screen.getByTestId('calendar-view-month')).toBeInTheDocument()
  })

  test('저장 응답 전에 뒤로 갔으면 늦게 온 저장 완료 닫기가 캘린더를 떠나지 않는다', async () => {
    // 붙잡은 PATCH 응답 — release() 로 풀고, heldCalls 로 저장 요청이 실제로 나갔는지 본다.
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let heldCalls = 0
    // 앱 안 기록을 하나 만든다(/apps → /calendar) — 그래야 낡은 닫기의 -1 이 앱 목록으로 빠지는지 드러난다.
    const { user, location, requests } = await renderCalendar({ events: [EVENT] }, {
      path: '/apps',
      handlers: [
        http.patch('/api/v1/calendar/events/42', async () => {
          heldCalls += 1
          await held
          return HttpResponse.json(EVENT)
        }),
      ],
    })
    await pushInApp('/calendar')
    await user.click(await screen.findByTestId('calendar-event-42'))
    await user.clear(await screen.findByTestId('calendar-form-title'))
    await user.type(screen.getByTestId('calendar-form-title'), '제목 변경')
    await user.click(screen.getByTestId('calendar-form-submit'))
    // 저장 요청이 핸들러에 붙잡힌 것을 확인한 뒤에야 뒤로 간다 — 저장이 안 나갔다면 아래 단언이 헛통과하지 않게.
    await waitFor(() => expect(heldCalls).toBe(1))
    await goBack()
    await waitFor(() => expect(location()).toBe('/calendar'))

    // 응답을 풀어 클라이언트가 늦게 온 onSuccess → closeDialog() 를 돌릴 시간을 준다 — 캡처한 위치 key 가 지금과 달라 무동작이어야 한다.
    release()
    await settleHistory()
    await settleHistory()
    expect(location()).toBe('/calendar')
    expect(heldCalls).toBe(1)
    expect(requests.patches).toHaveLength(0) // 붙잡은 핸들러가 kit 핸들러보다 앞서 응답해 kit 에는 기록되지 않는다
    expect(screen.getByTestId('calendar-view-month')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/calendar')
  })

  test('없는 일정 딥링크(앱 안 push) → 토스트 후 eventId 제거 → 일정 탭 후 뒤로·취소 모두 캘린더에 남는다', async () => {
    const { user, location } = await renderCalendar({ events: [EVENT] }, { path: '/apps' })
    // 앱 안 기록을 만든다 — eventId 가 남아 있으면 다음 탭이 replace 되어 닫기 -1 이 /apps 로 빠진다.
    await pushInApp('/calendar?eventId=999')
    expect(await screen.findByText('일정을 찾을 수 없거나 접근 권한이 없습니다')).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()

    await user.click(await screen.findByTestId('calendar-event-42'))
    await screen.findByTestId('calendar-event-dialog')
    expect(location()).toBe('/calendar?eventId=42')
    await goBack()
    await waitFor(() => expect(location()).toBe('/calendar'))
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()

    // 일정 다이얼로그엔 ‹ 가 없어 UI 닫기(취소)로 같은 경로를 검증한다.
    await user.click(screen.getByTestId('calendar-event-42'))
    await user.click(within(await screen.findByTestId('calendar-event-dialog')).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(location()).toBe('/calendar'))
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('calendar-view-month')).toBeInTheDocument()
  })

  // WP-2764: 404·403 만 「없음」이다 — 5xx·네트워크 같은 일시 오류는 일정이 있는데 잠시 못 가져온 것이라 다르게 안내하고 「다시 시도」를 둔다.
  // 어느 쪽이든 eventId 는 지운다(남기면 다음 일정 탭이 replace 가 되어 닫기 -1 로 캘린더를 떠난다).
  const TRANSIENT = '일정을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요'
  const NOT_FOUND = '일정을 찾을 수 없거나 접근 권한이 없습니다'

  test.each([
    ['502', () => HttpResponse.json({ message: 'bad gateway' }, { status: 502 })],
    ['네트워크 오류', () => HttpResponse.error()],
  ])('%s 로 실패하면 일시 오류 토스트가 남고 eventId 를 지우며 일정 탭 후 닫아도 캘린더에 남는다', async (_name, respond) => {
    const { user, location } = await renderCalendar(
      { events: [EVENT] },
      { path: '/apps', handlers: [http.get('/api/v1/calendar/events/999', respond)] },
    )
    await pushInApp('/calendar?eventId=999')
    expect(await screen.findByText(TRANSIENT)).toBeInTheDocument()
    expect(screen.queryByText(NOT_FOUND)).not.toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
    // 토스트가 곧바로 거둬지면 「다시 시도」를 누를 수 없다 — 라이브에서 정리 함수의 dismiss 가 새 토스트를 지웠다(그 증상을 지킨다).
    await new Promise((r) => setTimeout(r, 300))
    expect(screen.getByText(TRANSIENT)).toBeInTheDocument()
    expect(document.querySelector('[data-sonner-toast][data-removed="true"]')).toBeNull()
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()

    // 일시 오류 → 다른 일정 열기 → 취소 — 캘린더에 남는다(/apps 로 빠지지 않는다).
    await user.click(await screen.findByTestId('calendar-event-42'))
    await user.click(within(await screen.findByTestId('calendar-event-dialog')).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(location()).toBe('/calendar'))
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
  })

  test('일시 오류 토스트의 다시 시도는 같은 일정을 다시 조회해 열고, 닫으면 처음 링크처럼 출발 화면으로 돌아간다', async () => {
    let calls = 0
    const { user, location } = await renderCalendar(
      { events: [EVENT] },
      {
        path: '/apps',
        handlers: [
          http.get('/api/v1/calendar/events/999', () => {
            calls += 1
            // 첫 조회만 일시 오류 — 다시 시도의 재조회는 성공한다.
            if (calls === 1) return HttpResponse.json({ message: 'bad gateway' }, { status: 502 })
            return HttpResponse.json(calendarEvent({ id: 999, title: '재조회 일정', startsAt: '2026-06-11T01:00:00Z', endsAt: '2026-06-11T02:00:00Z' }))
          }),
        ],
      },
    )
    await pushInApp('/calendar?eventId=999')
    await user.click(await screen.findByRole('button', { name: '다시 시도' }))
    expect(await screen.findByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(location()).toBe('/calendar?eventId=999')
    expect(calls).toBeGreaterThanOrEqual(2)
    // 다시 시도는 처음 들어온 딥링크와 같은 모양(마크 없는 진입)으로 다시 건다 — 닫으면 처음 링크가 성공했을 때처럼 출발 화면(-1)으로 간다.
    await user.click(within(screen.getByTestId('calendar-event-dialog')).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(location()).toBe('/apps'))
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
  })

  test('일시 오류 토스트가 떠 있는 동안 다른 일정을 열면 토스트를 거두고, 그 뒤 낡은 다시 시도는 없다', async () => {
    const { user, location } = await renderCalendar(
      { events: [EVENT] },
      { path: '/apps', handlers: [http.get('/api/v1/calendar/events/999', () => HttpResponse.json({ message: 'bad gateway' }, { status: 502 }))] },
    )
    await pushInApp('/calendar?eventId=999')
    expect(await screen.findByText(TRANSIENT)).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
    await user.click(await screen.findByTestId('calendar-event-42'))
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(screen.queryByText(TRANSIENT)).not.toBeInTheDocument())
    // 열어 둔 일정은 그대로다(낡은 토스트가 주소를 덮어쓰지 않는다).
    expect(location()).toBe('/calendar?eventId=42')
  })

  // WP-2764 리뷰 후속: 딥링크 창이 열리면 새 일정 만들기 창이 닫힌다(WP-2544) — 쓰던 새 일정 폼을 잃지 않게 다시 시도는 그때 열지 않는다.
  test('새 일정 창이 열려 있으면 다시 시도는 창도 입력도 건드리지 않고 토스트를 남긴다', async () => {
    let calls = 0
    const { user, location } = await renderCalendar(
      { events: [EVENT] },
      {
        path: '/apps',
        handlers: [
          http.get('/api/v1/calendar/events/999', () => {
            calls += 1
            return HttpResponse.json({ message: 'bad gateway' }, { status: 502 })
          }),
        ],
      },
    )
    await pushInApp('/calendar?eventId=999')
    expect(await screen.findByText(TRANSIENT)).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
    await user.click(screen.getByTestId('calendar-new-event'))
    await user.type(await screen.findByTestId('calendar-form-title'), '쓰던 새 일정')
    // 모달이 열려 있어 바깥 클릭은 포인터 이벤트로는 막힌다 — 토스트 단추를 직접 눌러 본다.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    // 재조회·주소 이동이 없고, 쓰던 폼이 그대로이며, 토스트도 남는다. 「일어나지 않음」 확인이라 고정 대기가 불가피하다(WP-82) — 재조회 요청·이동이 나갈 시간을 준다.
    await new Promise((r) => setTimeout(r, 300))
    expect(calls).toBe(1)
    expect(location()).toBe('/calendar')
    expect((screen.getByTestId('calendar-form-title') as HTMLInputElement).value).toBe('쓰던 새 일정')
    expect(screen.getByText(TRANSIENT)).toBeInTheDocument()
  })

  test('403 이면 일시 오류가 아니라 찾을 수 없음 안내이고 eventId 를 지운다', async () => {
    const { location } = await renderCalendar(
      { events: [EVENT] },
      {
        path: '/apps',
        handlers: [http.get('/api/v1/calendar/events/999', () => HttpResponse.json({ message: 'forbidden' }, { status: 403 }))],
      },
    )
    await pushInApp('/calendar?eventId=999')
    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument()
    expect(screen.queryByText(TRANSIENT)).not.toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
  })

  // WP-2788: 같은 화면 세션에서 한 번 열어 캐시된 일정이 그사이 삭제·회수돼도, 같은 딥링크로 다시 들어오면 재조회 결과를 따른다.
  // 404·403 이면 캐시된 옛 일정으로 창을 열지 않고 「찾을 수 없음」 안내 + eventId 제거. 5xx 같은 일시 오류면 캐시로 연다.
  const CACHED = calendarEvent({ id: 999, title: '캐시될 일정', startsAt: '2026-06-11T01:00:00Z', endsAt: '2026-06-11T02:00:00Z' })

  /**
   * 첫 진입은 200(캐시를 채운다)으로 열었다 닫고, 도우미가 끝난 뒤(재진입)부터는 second 가 응답하게 한다.
   * 응답 전환을 요청 순번(calls === 1)에 묶으면 첫 진입에서 열린 편집 창의 재조회(WP-2791, staleTime 0)가 두 번째 응답을
   * 가로채 창을 닫는다 — 그래서 첫 진입을 닫고 다시 들어올 때부터 바꾼다(WP-2807).
   */
  async function openOnceThenClose(second: () => Response, opts?: { keepFresh?: boolean }) {
    let calls = 0
    // 도우미가 끝나 재진입 단계가 되면 true — 그 전(첫 진입·스냅숏 바꾸기)의 모든 조회는 CACHED 로 답한다.
    let reentered = false
    const rendered = await renderCalendar(
      { events: [EVENT] },
      {
        path: '/apps',
        handlers: [
          http.get('/api/v1/calendar/events/999', () => {
            calls += 1
            return reentered ? second() : HttpResponse.json(CACHED)
          }),
        ],
      },
    )
    await pushInApp('/calendar?eventId=999')
    const dialog = await screen.findByTestId('calendar-event-dialog')
    await rendered.user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(rendered.location()).toBe('/apps'))
    // 스냅숏(editing)을 다른 일정으로 바꿔 둔다 — 같은 id 의 스냅숏이 남아 있으면 재조회 자체가 일어나지 않아, 이 테스트가 겨냥하는
    // 「스냅숏은 다르고 react-query 캐시에만 옛 일정이 남은」 재진입을 만든다.
    await pushInApp('/calendar')
    await rendered.user.click(await screen.findByTestId('calendar-event-42'))
    await rendered.user.click(within(await screen.findByTestId('calendar-event-dialog')).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(rendered.location()).toBe('/calendar'))
    // 기본은 캐시를 낡은 것으로 만든다(앱 기본 staleTime 30초가 지난 뒤의 재진입). keepFresh(WP-2789)면 낡게 만들지 않고
    // 30초 안 재진입(캐시가 신선한 채)을 재현한다 — 딥링크 조회가 staleTime 0 이라 두 경우 모두 재조회해야 한다.
    if (!opts?.keepFresh) {
      await act(async () => {
        await rendered.queryClient.invalidateQueries({ predicate: (q) => (q.state.data as { id?: number } | undefined)?.id === 999, refetchType: 'none' })
      })
    }
    reentered = true
    return { ...rendered, calls: () => calls }
  }

  test.each([
    ['404', 404],
    ['403', 403],
  ])('캐시된 일정이 삭제된 뒤(%s) 같은 딥링크로 다시 들어오면 일정 창 대신 「찾을 수 없음」 안내를 보인다(WP-2788)', async (_name, status) => {
    const { location, calls } = await openOnceThenClose(() => HttpResponse.json({ message: 'gone' }, { status }))
    await pushInApp('/calendar?eventId=999')
    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument()
    expect(calls()).toBeGreaterThanOrEqual(2)
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
  })

  test.each([
    ['404', 404],
    ['403', 403],
  ])('캐시가 신선한 채(30초 안) 같은 딥링크로 다시 들어와도 다시 조회해 「찾을 수 없음」 안내를 보인다(%s, WP-2789)', async (_name, status) => {
    const { location, calls } = await openOnceThenClose(() => HttpResponse.json({ message: 'gone' }, { status }), { keepFresh: true })
    // 다시 들어온 진입이 제 요청을 한 번 보냈는지 본다 — 앞 진입의 요청 수와 섞이지 않게 진입 전 값과 비교한다.
    const before = calls()
    await pushInApp('/calendar?eventId=999')
    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument()
    expect(calls()).toBe(before + 1)
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
  })

  test('캐시가 신선한 채 다시 들어와 재조회가 200(내용 바뀜)이면 새 내용으로 열린다(WP-2789)', async () => {
    await openOnceThenClose(() => HttpResponse.json({ ...CACHED, title: '바뀐 제목' }), { keepFresh: true })
    await pushInApp('/calendar?eventId=999')
    const dialog = await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(within(dialog).getByTestId('calendar-form-title')).toHaveValue('바뀐 제목'))
  })

  test('캐시된 일정이 있고 재조회가 5xx 이면 캐시된 일정 창이 열리고 일시 오류 토스트는 없다(WP-2788)', async () => {
    const { location } = await openOnceThenClose(() => HttpResponse.json({ message: 'bad gateway' }, { status: 502 }))
    await pushInApp('/calendar?eventId=999')
    expect(await screen.findByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(location()).toBe('/calendar?eventId=999')
    expect(screen.queryByText(TRANSIENT)).not.toBeInTheDocument()
    expect(screen.queryByText(NOT_FOUND)).not.toBeInTheDocument()
  })

  test('캐시된 일정이 있고 재조회가 200(내용 바뀜)이면 새 내용으로 열린다(WP-2788)', async () => {
    await openOnceThenClose(() => HttpResponse.json({ ...CACHED, title: '바뀐 제목' }))
    await pushInApp('/calendar?eventId=999')
    const dialog = await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(within(dialog).getByTestId('calendar-form-title')).toHaveValue('바뀐 제목'))
  })

  // 재조회가 같은 내용으로 끝나면 deepLinkEvent 참조가 그대로(구조 공유)라 effect 가 그것만으로는 다시 돌지 않는다 —
  // 「첫 재조회가 끝났다」 표시(deepLinkReady)가 켜지며 다시 돌아야 창이 열린다(영영 안 열리는 회귀 방지, WP-2788).
  test('캐시된 일정이 있고 재조회가 같은 내용의 200 이어도 창이 열린다(WP-2788)', async () => {
    await openOnceThenClose(() => HttpResponse.json(CACHED))
    await pushInApp('/calendar?eventId=999')
    const dialog = await screen.findByTestId('calendar-event-dialog')
    expect(within(dialog).getByTestId('calendar-form-title')).toHaveValue('캐시될 일정')
  })
})

describe('바깥 화면에서 연 일정(마크 없는 진입)', () => {
  test('삭제 → 확인 창이 뜨고 확인하면 DELETE 후 -1 로 출발 화면으로 돌아간다', async () => {
    const { user, location, requests } = await renderCalendar({ events: [EVENT] }, { path: '/apps' })
    await pushInApp('/calendar?eventId=42')
    await user.click(await screen.findByTestId('calendar-form-delete'))
    // 2단계로 넘어가도 히스토리는 그대로 — 캘린더에 남아 확인 다이얼로그가 뜬다.
    expect(await screen.findByTestId('calendar-confirm-delete-dialog')).toBeInTheDocument()
    expect(location()).toBe('/calendar?eventId=42')
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('calendar-confirm-delete-confirm'))

    await waitFor(() => expect(requests.deletes).toHaveLength(1))
    expect(requests.deletes[0].pathname).toBe('/api/v1/calendar/events/42')
    // 성공 후 일반 닫기 — 마크 없는 바깥 진입이라 -1 로 출발 화면(/apps).
    await waitFor(() => expect(location()).toBe('/apps'))
  })

  test('반복 회차 수정 → 범위 선택이 뜨고 고르면 회차 날짜로 PATCH 한 뒤 출발 화면으로', async () => {
    const { user, location, requests } = await renderCalendar({ events: OCCURRENCES }, { path: '/apps' })
    await pushInApp('/calendar?eventId=5')
    await saveOccurrenceAsThis(user, location, requests)
    await waitFor(() => expect(location()).toBe('/apps'))
  })

  test('2단계 다이얼로그(범위 선택·삭제 확인) 취소는 URL 을 건드리지 않고 일정 상세로 돌아간다', async () => {
    const { user, location } = await renderCalendar({ events: [...OCCURRENCES.slice(0, 1), EVENT] }, { path: '/apps' })
    // 반복 일정 — 삭제는 범위 선택 단계를 거친다.
    await pushInApp('/calendar?eventId=5')
    await user.click(await screen.findByTestId('calendar-form-delete'))
    const scope = await screen.findByTestId('calendar-recurrence-scope-dialog')
    await user.click(within(scope).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-recurrence-scope-dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(location()).toBe('/calendar?eventId=5')

    // 단일 일정 삭제 확인 취소도 같다 — 일정 상세로 돌아가고 URL 이 유지된다.
    // 마크 없는 바깥 진입이라 뒤로가기는 출발 화면(/apps)으로 간다 — 거기서 다시 단일 일정을 바깥 진입으로 연다.
    await goBack()
    await waitFor(() => expect(location()).toBe('/apps'))
    await pushInApp('/calendar?eventId=42')
    await user.click(await screen.findByTestId('calendar-form-delete'))
    await screen.findByTestId('calendar-confirm-delete-dialog')
    await user.click(screen.getByTestId('calendar-confirm-delete-cancel'))
    await waitFor(() => expect(screen.queryByTestId('calendar-confirm-delete-dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(location()).toBe('/calendar?eventId=42')
  })
})

// 딥링크(?eventId) 실패 처리(#659·WP-208) — 삭제됐거나 권한이 없는 일정으로 들어오면 다이얼로그 없이 캘린더를 보이고 안내한 뒤
// eventId 를 주소에서 지운다(남기면 다음 일정 열기가 push 되지 않아 닫기가 캘린더를 떠난다).
describe('딥링크 실패·ESC 닫기', () => {
  test('존재하지 않는 eventId 딥링크는 다이얼로그 없이 월 보기와 안내를 보이고 eventId 를 지운다', async () => {
    let fetched = 0
    const { location } = renderScreen(
      // 캘린더 화면은 AI 패널 모드(useAssistant)를 읽는다 — AppLayout 과 같은 Provider 로 감싼다.
      <AIAssistantProvider hotkeysEnabled={false}>
        <CalendarPage />
      </AIAssistantProvider>,
      {
        path: '/calendar?eventId=999',
        handlers: [
          http.get('/api/v1/calendar/events/999', () => {
            fetched++
            return HttpResponse.json({ message: '일정을 찾을 수 없습니다' }, { status: 404 })
          }),
          // 캘린더 목록·일정·태그와 할 일 패널(내 이슈)은 빈 값으로 둔다.
          http.get('/api/v1/calendars', () => HttpResponse.json([])),
          http.get('/api/v1/calendar/events', () => HttpResponse.json([])),
          http.get('/api/v1/calendar/tags', () => HttpResponse.json([])),
          http.get('/api/v1/calendar/holidays', () => HttpResponse.json([])),
          http.get('/api/v1/me/issues', () => HttpResponse.json({ items: [], nextCursor: null, hasMore: false })),
        ],
      },
    )
    expect(await screen.findByText('일정을 찾을 수 없거나 접근 권한이 없습니다')).toBeInTheDocument()
    expect(fetched).toBeGreaterThan(0)
    expect(screen.getByTestId('calendar-view-month')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
  })

  test('회차 딥링크(?occurrence)가 실패하면 occurrence 도 함께 지운다(WP-1703)', async () => {
    // eventId 없이 남은 occurrence 는 다음에 붙는 다른 eventId 에 잘못 붙는다.
    const { location } = renderScreen(
      <AIAssistantProvider hotkeysEnabled={false}>
        <CalendarPage />
      </AIAssistantProvider>,
      {
        path: '/calendar?eventId=999&occurrence=2026-11-25T01%3A00%3A00Z',
        handlers: [
          http.get('/api/v1/calendar/events/999', () => HttpResponse.json({ message: '일정을 찾을 수 없습니다' }, { status: 404 })),
          http.get('/api/v1/calendars', () => HttpResponse.json([])),
          http.get('/api/v1/calendar/events', () => HttpResponse.json([])),
          http.get('/api/v1/calendar/tags', () => HttpResponse.json([])),
          http.get('/api/v1/calendar/holidays', () => HttpResponse.json([])),
          http.get('/api/v1/me/issues', () => HttpResponse.json({ items: [], nextCursor: null, hasMore: false })),
        ],
      },
    )
    expect(await screen.findByText('일정을 찾을 수 없거나 접근 권한이 없습니다')).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/calendar'))
  })

  test('딥링크(?eventId)로 열린 일정은 ESC 가 eventId 만 지우고 캘린더에 남는다', async () => {
    const { user, location } = await renderCalendar(
      { events: [calendarEvent({ id: 42, title: '분기 경영 실적 리뷰' })] },
      { path: '/calendar?eventId=42' },
    )
    await screen.findByTestId('calendar-event-dialog')
    expect(screen.getByTestId('calendar-form-title')).toHaveValue('분기 경영 실적 리뷰')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(location()).toBe('/calendar'))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })
})
