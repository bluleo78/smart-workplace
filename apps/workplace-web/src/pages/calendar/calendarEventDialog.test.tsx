// @vitest-environment jsdom
// happy-dom(화면 테스트 기본, WP-1002)과 날짜 칸·글자 수 제한·포커스 이동 처리가 달라 이 파일은 jsdom 에서 돈다.
// 캘린더 일정 만들기·수정·삭제와 일정 폼 — 화면 컴포넌트 테스트(WP-966, WP-995).
// 브라우저 없이 판정되는 아래 동작을 e2e/pages/calendar/calendar.spec.ts 에서 옮겼다:
// - 만들기·수정·삭제(확인 대화상자·destructive 버튼)·반복 회차 범위 선택의 payload·쿼리, 저장 중 잠금·같은 틱 연속 클릭 1회
// - 종일 → 날짜 칸(종료는 마지막 날 포함, WP-1072)·payload, 반복 입력 → RRULE, 간격·횟수·종료 날짜 검증 안내(저장 막힘), 폼이 담을 수 없는 반복 규칙 잠금·풀기
//   (규칙 자체는 lib/calendarEventForm.test·recurrence.test 가 지키고, 여기선 폼 입력 → 요청 연결을 본다)
// 본문·사이드바는 calendarPage.test.tsx 가 본다. 상세가 오기 전 참석자 줄 자리 잡기(높이)는 calendar.spec.ts 의 E2E(@layout)가 지킨다.
// 저장 요청·대화상자 전환까지 보려고 CalendarPage 를 renderScreen 으로 띄운다(calendarPageKit). 지금 = 2026-06-10 12:00 KST.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { INCOMPLETE_DATE_MESSAGE } from '@/lib/dateInput'
import { setBadInput } from '@/test/dateInput'
import { keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { fixClock, NOW, renderCalendar } from '@/test/kits/calendar/calendarPageKit'
import { settleAbsence } from '@/test/nextFrames'
import type { CalendarEvent } from '@/types/calendar'

import { attendee, calendarEvent, recurringCalendarEvent } from '../../../e2e/factories/calendar.factory'

fixClock()

// 토스트 수명 — 비우면 sonner 기본(4초). 토스트를 상세 재조회·닫힘 같은 느린 대기와 함께 봐야 하는 테스트는
// 무한으로 바꿔, 부하로 대기가 4초를 넘어도 토스트가 먼저 사라지는 경주를 없앤다(WP-2892 리뷰 후속).
const toastLife = vi.hoisted(() => ({ duration: undefined as number | undefined }))
// 실제 앱 토스트 영역에 수명만 위 값으로 넘긴다.
vi.mock('@/components/AppToaster', async (importOriginal) => {
  const { AppToaster } = await importOriginal<typeof import('@/components/AppToaster')>()
  return { AppToaster: () => <AppToaster duration={toastLife.duration} /> }
})
// 한 테스트가 늘린 토스트 수명이 다음 테스트로 새지 않게 기본으로 돌린다
afterEach(() => {
  toastLife.duration = undefined
})


// 반복 일정 — 마스터 id 와 6월 안의 주 단위 회차(월 보기에서 모두 보인다).
const MASTER_ID = 5
const OCC_DATES = ['2026-06-08T01:00:00Z', '2026-06-15T01:00:00Z', '2026-06-22T01:00:00Z']
const occTestId = (occ: string) => `calendar-event-${MASTER_ID}-${occ}`

/** 일정 칩을 눌러 대화상자를 연다. */
async function openEvent(user: { click: (el: Element) => Promise<void> }, testId: string) {
  await user.click((await screen.findAllByTestId(testId))[0])
  return screen.findByTestId('calendar-event-dialog')
}

describe('일정 만들기·수정·삭제', () => {
  test('새 일정을 저장하면 POST 하고 대화상자가 닫힌 뒤 다시 불러온 목록에 보인다', async () => {
    const { user, requests } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-new-event'))
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-title'))
    await user.paste('점심 약속')
    await user.click(screen.getByTestId('calendar-form-submit'))

    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    expect(requests.posts).toHaveLength(1)
    expect(requests.posts[0]).toMatchObject({ title: '점심 약속', allDay: false })
    expect(await screen.findByTestId('calendar-event-999')).toHaveTextContent('점심 약속')
  })

  test('일정을 열어 제목을 바꿔 저장하면 PATCH 하고 목록에 새 제목이 보인다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '팀 회의' })] })
    await openEvent(user, 'calendar-event-1')
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('수정된 회의')
    await user.click(screen.getByTestId('calendar-form-submit'))

    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    expect(requests.patches).toHaveLength(1)
    expect(requests.patches[0].url.pathname).toBe('/api/v1/calendar/events/1')
    expect(requests.patches[0].body).toMatchObject({ title: '수정된 회의' })
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    expect(await screen.findByText('수정된 회의')).toBeInTheDocument()
  })

  // WP-710 — 목록 응답은 회의를 판정하지 않고 상세(GET /events/{id})에만 onlineMeeting 이 실린다. 주최자 편집 폼에도 참가 버튼.
  test('주최자가 여는 편집 폼에도 회의 참가 버튼이 있고, 새 일정 폼에는 없다 (WP-710)', async () => {
    const joinUrl = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0'
    const meeting = calendarEvent({ id: 1, title: '팀 회의', onlineMeeting: { provider: 'TEAMS', joinUrl } })
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '팀 회의' })], detail: () => meeting })
    await openEvent(user, 'calendar-event-1')
    // 읽기 전용 상세가 아니라 편집 폼이다
    expect(screen.getByTestId('calendar-form-title')).toBeInTheDocument()
    const join = await screen.findByTestId('calendar-form-join')
    expect(join).toHaveTextContent('Teams 회의 참가')
    expect(join).toHaveAttribute('href', joinUrl)
    expect(join).toHaveAttribute('target', '_blank')
    expect(join.getAttribute('rel')).toMatch(/noopener/)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument(), { timeout: 3000 })
    await user.click(screen.getByTestId('calendar-new-event'))
    await screen.findByTestId('calendar-form-title')
    expect(screen.queryByTestId('calendar-form-join')).not.toBeInTheDocument()
  })

  // #128 — 삭제는 확인 대화상자를 거친다(대화상자가 바뀌어 보이고, 확인해야 DELETE). #142 — 확인 버튼은 destructive 스타일.
  test('삭제 → 확인 대화상자(destructive 버튼)에서 확인하면 DELETE 하고 칩이 사라진다 (#128·#142)', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    await openEvent(user, 'calendar-event-1')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await screen.findByTestId('calendar-confirm-delete-dialog')
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    const confirm = screen.getByTestId('calendar-confirm-delete-confirm')
    expect(confirm.className).toMatch(/bg-destructive/)

    await user.click(confirm)
    await waitFor(() => expect(screen.queryByTestId('calendar-event-1')).not.toBeInTheDocument())
    expect(requests.deletes.map((u) => u.pathname)).toEqual(['/api/v1/calendar/events/1'])
    expect(screen.queryByTestId('calendar-confirm-delete-dialog')).not.toBeInTheDocument()
  })

  test('삭제 확인에서 취소하면 DELETE 없이 일정이 남는다 (#128)', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    await openEvent(user, 'calendar-event-1')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-cancel'))
    await waitFor(() => expect(screen.queryByTestId('calendar-confirm-delete-dialog')).not.toBeInTheDocument())
    expect(requests.deletes).toHaveLength(0)
    expect(screen.getAllByTestId('calendar-event-1').length).toBeGreaterThan(0)
  })

  // WP-3479 — 닫히는 확인 창의 「삭제」는 취소한 일정을 지우지 않는다.
  test('삭제 확인에서 취소한 뒤 닫히는 창의 「삭제」를 눌러도 DELETE 하지 않는다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    await openEvent(user, 'calendar-event-1')
    await user.click(screen.getByTestId('calendar-form-delete'))
    const dialog = await screen.findByTestId('calendar-confirm-delete-dialog')
    keepClosingDialogContent()
    fireEvent.click(screen.getByTestId('calendar-confirm-delete-cancel'))
    expect(dialog).toHaveAttribute('data-state', 'closed')
    fireEvent.click(within(dialog).getByTestId('calendar-confirm-delete-confirm'))
    await settle()
    expect(requests.deletes).toHaveLength(0)
  })

  // WP-2604 — 삭제 확인(또는 범위 선택)을 거치는 동안 일정 창이 숨었다 다시 열려 열림 세션이 새로 시작된다.
  // 새 세션의 복원 대상은 다시 열린 순간의 초점(body)이라, 취소 후 창을 닫으면 초점이 칩으로 못 돌아갔다.
  test('삭제 확인에서 취소한 뒤 Esc 로 닫으면 초점이 연 일정 칩으로 돌아간다 (WP-2604)', async () => {
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-cancel'))
    await waitFor(() => expect(screen.queryByTestId('calendar-confirm-delete-dialog')).not.toBeInTheDocument())
    await screen.findByTestId('calendar-event-dialog')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(chip).toHaveFocus())
  })

  test('반복 회차의 범위 선택에서 취소한 뒤 Esc 로 닫으면 초점이 연 회차 칩으로 돌아간다 (WP-2604)', async () => {
    const { user } = await renderCalendar({ events: recurringCalendarEvent(MASTER_ID, OCC_DATES) })
    const chip = (await screen.findAllByTestId(occTestId(OCC_DATES[0])))[0]
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    const scope = await screen.findByTestId('calendar-recurrence-scope-dialog')
    await user.click(within(scope).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-recurrence-scope-dialog')).not.toBeInTheDocument())
    await screen.findByTestId('calendar-event-dialog')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(chip).toHaveFocus())
  })

  test('삭제 없이 Esc 로 닫아도 초점이 연 일정 칩으로 돌아간다 — 회귀 (WP-2604)', async () => {
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(chip).toHaveFocus())
  })

  // WP-2606 — 두 번째 단계(범위 선택·삭제 확인)가 성공해 일정 창이 닫히면, 창은 이미 숨은 채였고 확인창·범위창도 성공 전에 닫혀
  // 초점이 body 로 떨어졌다. 연 칩(사라졌으면 그 칩이 있던 날짜 칸)으로 돌려준다. 칩은 다시 그려질 수 있어 매번 다시 찾는다.
  test('반복 회차 범위 「이 일정만」 저장이 성공하면 초점이 연 회차 칩으로 간다 (WP-2606)', async () => {
    const { user, requests } = await renderCalendar({ events: recurringCalendarEvent(MASTER_ID, OCC_DATES) })
    await openEvent(user, occTestId(OCC_DATES[0]))
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('수정된 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('calendar-recurrence-scope-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    await waitFor(async () => expect((await screen.findAllByTestId(occTestId(OCC_DATES[0])))[0]).toHaveFocus())
  })

  test('단일 일정 삭제 확인에서 삭제하면 초점이 그 칩이 있던 날짜 칸으로 간다 (WP-2606)', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    const cell = chip.closest<HTMLElement>('[role="gridcell"]')
    expect(cell).not.toBeNull()
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-confirm'))
    await waitFor(() => expect(requests.deletes).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-1')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    await waitFor(() => expect(cell).toHaveFocus())
  })

  // 목록 보기는 칩이 행 자체라 지우면 칸이 없다 — 목록 루트(data-opener-area)가 초점을 받는다.
  test('목록 보기에서 일정을 삭제하면 초점이 목록으로 간다 (WP-2606)', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const agenda = await screen.findByTestId('calendar-view-agenda')
    await user.click(await within(agenda).findByTestId('calendar-event-1'))
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-confirm'))
    await waitFor(() => expect(requests.deletes).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-1')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    await waitFor(() => expect(agenda).toHaveFocus())
  })

  test('삭제가 실패하면 일정 창으로 돌아가고 초점을 칩으로 빼내지 않는다 (WP-2606)', async () => {
    const { user } = await renderCalendar(
      { events: [calendarEvent({ id: 1 })] },
      { handlers: [http.delete('/api/v1/calendar/events/:id', () => HttpResponse.json({ message: 'boom' }, { status: 500 }))] },
    )
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-confirm'))

    // 실패하면 일정 창이 다시 보이고 초점은 창 안에 있다 — 칩으로 보내지 않는다.
    const dialog = await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    expect(chip).not.toHaveFocus()
    expect(screen.getAllByTestId('calendar-event-1').length).toBeGreaterThan(0)
  })

  // WP-2606 리뷰 후속 1 — 월 보기 「+N」 팝오버에서 연 일정은 칩이 포털 안이라 칸에 속하지 않고, 일정 창이 열리며 팝오버가 닫히면 칩도 사라진다.
  // 연 요소를 그 날의 「+N」 단추로 바꿔 기억해 칸으로 폴백할 수 있게 한다.
  describe('「+N」 팝오버에서 연 일정 (WP-2606 리뷰 후속)', () => {
    const DAY = '2026-06-12'
    const dayEvents = [1, 2, 3, 4, 5].map((n) =>
      calendarEvent({ id: n, title: `일정 ${n}`, startsAt: `2026-06-12T0${n}:00:00Z`, endsAt: `2026-06-12T0${n}:30:00Z` }),
    )
    // jsdom 은 칸 높이가 0 이라 측정 전 값(3건)만 칸에 그린다 — 5건이면 4·5번째는 팝오버에만 있다.
    async function openFromPopover(user: UserEvent) {
      await user.click(await screen.findByTestId(`calendar-more-${DAY}`))
      const popover = await screen.findByTestId(`calendar-more-popover-${DAY}`)
      await user.click(within(popover).getByTestId('calendar-more-event-5'))
      await screen.findByTestId('calendar-event-dialog')
    }

    test('팝오버에서 연 일정을 삭제하면 초점이 그 날짜 칸으로 간다', async () => {
      const { user, requests } = await renderCalendar({ events: dayEvents })
      await openFromPopover(user)
      await user.click(screen.getByTestId('calendar-form-delete'))
      await user.click(await screen.findByTestId('calendar-confirm-delete-confirm'))
      await waitFor(() => expect(requests.deletes).toHaveLength(1))
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

      await waitFor(() => expect(screen.getByTestId(`calendar-cell-${DAY}`)).toHaveFocus())
    })

    test('팝오버에서 연 일정을 Esc 로 닫으면 초점이 그 날의 「+N」 단추로 간다', async () => {
      const { user } = await renderCalendar({ events: dayEvents })
      await openFromPopover(user)
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

      await waitFor(() => expect(screen.getByTestId(`calendar-more-${DAY}`)).toHaveFocus())
    })
  })

  // WP-2606 리뷰 후속 2 — 「이후 모든 일정」은 서버가 일정을 새 id 로 쪼개 칩의 키가 바뀐다. 옛 칩이 아니라 같은 일정의 새 칩으로 돌려준다.
  test('반복 범위 「이후 모든 일정」 저장으로 일정 id 가 바뀌면 초점이 새 회차 칩으로 간다 (WP-2606 리뷰 후속)', async () => {
    const NEW_ID = 77
    let seen: { events: CalendarEvent[] } | null = null
    const { user, state } = await renderCalendar(
      { events: recurringCalendarEvent(MASTER_ID, OCC_DATES) },
      {
        handlers: [
          http.patch('/api/v1/calendar/events/:id', () => {
            // 서버가 이후 회차를 새 마스터로 쪼갠 것처럼 id 만 바꿔 돌려준다.
            seen!.events = seen!.events.map((e) => ({ ...e, id: NEW_ID, masterEventId: NEW_ID }))
            return HttpResponse.json(seen!.events[0])
          }),
        ],
      },
    )
    seen = state
    await openEvent(user, occTestId(OCC_DATES[0]))
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('쪼갠 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-following'))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    await waitFor(async () =>
      expect((await screen.findAllByTestId(`calendar-event-${NEW_ID}-${OCC_DATES[0]}`))[0]).toHaveFocus(),
    )
  })

  // WP-2606 수정 요청(#2501) 1 — 목록 보기는 모든 회차가 한 루트 안에 있다. 같은 일정 칩을 목록 루트 전체에서 찾으면 연 회차가 아니라 화면 밖 첫 회차로 초점이 간다.
  test('목록 보기에서 「이후 모든 일정」 저장으로 id 가 바뀌어도 초점이 다른 회차 칩으로 가지 않고 목록으로 간다 (WP-2606 수정 요청)', async () => {
    const NEW_ID = 77
    const LIST_OCC = ['2026-06-15T01:00:00Z', '2026-06-22T01:00:00Z', '2026-06-29T01:00:00Z']
    let seen: { events: CalendarEvent[] } | null = null
    const { user, state } = await renderCalendar(
      { events: recurringCalendarEvent(MASTER_ID, LIST_OCC) },
      {
        handlers: [
          http.patch('/api/v1/calendar/events/:id', () => {
            seen!.events = seen!.events.map((e) => ({ ...e, id: NEW_ID, masterEventId: NEW_ID }))
            return HttpResponse.json(seen!.events[0])
          }),
        ],
      },
    )
    seen = state
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const agenda = await screen.findByTestId('calendar-view-agenda')
    // 세 번째 회차를 연다 — 저장 뒤 같은 id 의 칩은 첫 회차(화면 밖일 수 있는 다른 회차)가 먼저 나온다.
    await user.click(await within(agenda).findByTestId(occTestId(LIST_OCC[2])))
    await screen.findByTestId('calendar-event-dialog')
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('쪼갠 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-following'))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(within(agenda).getAllByTestId(`calendar-event-${NEW_ID}-${LIST_OCC[0]}`).length).toBeGreaterThan(0))

    await waitFor(() => expect(agenda).toHaveFocus())
    expect(within(agenda).getAllByTestId(`calendar-event-${NEW_ID}-${LIST_OCC[0]}`)[0]).not.toHaveFocus()
  })

  // WP-2606 수정 요청(#2501) — 반복 일정을 「전체 일정」으로 시각을 옮겨 저장하면 모든 회차의 칩 키(회차 시각)가 바뀐다. 재조회가 늦게 오는 동안 옛 행이 먼저 초점을 받고,
  // 그 행이 사라질 때 초점이 body 로 떨어지면 안 된다 — 목록으로 돌려준다. (실제 Chromium 에서는 재조회 사이에 도는 복원이 「초점이 이미 있다」며 기억을 비워 body 로 떨어졌고
  // 라이브로 확인했다. jsdom 은 그 사이 재그리기가 일어나지 않아 이 테스트는 끝 상태만 지킨다.)
  test('목록 보기에서 「전체 일정」으로 회차 시각이 바뀌어 연 행이 사라져도 초점이 body 로 떨어지지 않고 목록으로 간다 (WP-2606 수정 요청)', async () => {
    const LIST_OCC = ['2026-06-15T01:00:00Z', '2026-06-22T01:00:00Z', '2026-06-29T01:00:00Z']
    let seen: { events: CalendarEvent[] } | null = null
    let patched = false
    const { user, state } = await renderCalendar(
      { events: recurringCalendarEvent(MASTER_ID, LIST_OCC) },
      {
        handlers: [
          http.patch('/api/v1/calendar/events/:id', () => {
            // 서버가 모든 회차를 한 시간 뒤로 옮긴 것처럼 회차 시각(칩 키)만 바꿔 돌려준다 — id 는 그대로.
            patched = true
            seen!.events = seen!.events.map((e) => ({ ...e, occurrenceDate: e.occurrenceDate?.replace('T01:', 'T02:') ?? null }))
            return HttpResponse.json(seen!.events[0])
          }),
          // 저장 뒤 재조회가 늦게 온다 — 그동안 옛 행이 DOM 에 남아 먼저 초점을 받는다.
          http.get('/api/v1/calendar/events', async () => {
            if (patched) await new Promise((r) => setTimeout(r, 600))
            return HttpResponse.json(seen!.events)
          }),
        ],
      },
    )
    seen = state
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const agenda = await screen.findByTestId('calendar-view-agenda')
    await user.click(await within(agenda).findByTestId(occTestId(LIST_OCC[2])))
    await screen.findByTestId('calendar-event-dialog')
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('시각 바뀐 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-all'))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    // 옛 행(회차 시각 01:)이 사라지고 새 행(02:)이 그려질 때까지 기다린다.
    await waitFor(() => expect(within(agenda).queryByTestId(occTestId(LIST_OCC[2]))).not.toBeInTheDocument(), { timeout: 5000 })

    await waitFor(() => expect(agenda).toHaveFocus())
  })

  // WP-3559 — 단일 일정을 반복으로 바꿔 저장하면 저장 응답이 캐시에서 첫 회차 모양으로 바뀌어, 연 칩이 창보다 먼저 사라진다.
  describe('단일 일정을 반복으로 바꿔 저장 (WP-3559)', () => {
    // 저장 응답이 캐시에 만드는 회차 표기(0초 생략)와, 재조회가 줄 다른 표기(초까지) — 다르면 칩이 한 번 더 바뀐다.
    const CACHED_CHIP = 'calendar-event-1-2026-06-10T01:00Z'
    const REFETCHED_OCC = '2026-06-10T01:00:00Z'
    const refetchedOccurrence = () =>
      calendarEvent({
        id: 1,
        masterEventId: 1,
        occurrenceDate: REFETCHED_OCC,
        recurrenceRule: 'FREQ=DAILY',
        updatedAt: '2026-06-10T03:00:00Z',
      })

    /**
     * 화면을 띄우고 키보드로 칩을 열어 「매일」로 저장한다. 저장 뒤 목록 재조회는 release 를 부를 때까지 붙들고,
     * 그때 돌려줄 목록은 release 에 넘긴다. cell 은 처음 칩을 품었던 날짜 칸이다.
     */
    async function saveAsDaily() {
      let patched = false
      let release!: (events: CalendarEvent[]) => void
      const refetch = new Promise<CalendarEvent[]>((r) => (release = r))
      const view = await renderCalendar(
        { events: [calendarEvent({ id: 1 })] },
        {
          handlers: [
            http.patch('/api/v1/calendar/events/:id', async ({ request }) => {
              patched = true
              const body = (await request.json()) as Partial<CalendarEvent>
              // 서버는 마스터 모양(회차 날짜 없음)에 새 버전을 돌려준다 — 새 버전이어야 캐시에 합쳐진다.
              return HttpResponse.json(calendarEvent({ ...body, id: 1, updatedAt: '2026-06-10T03:00:00Z' }))
            }),
            http.get('/api/v1/calendar/events', async () =>
              HttpResponse.json(patched ? await refetch : [calendarEvent({ id: 1 })]),
            ),
          ],
        },
      )
      const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
      const cell = chip.closest<HTMLElement>('[role="gridcell"]')!
      chip.focus()
      await view.user.keyboard('{Enter}')
      await screen.findByTestId('calendar-form-recurrence-freq')
      await pick(view.user, 'calendar-form-recurrence-freq', '매일')
      await view.user.click(screen.getByTestId('calendar-form-submit'))
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
      return { ...view, cell, release }
    }

    test('단일 일정을 반복으로 바꿔 저장하면 초점이 새로 그려진 첫 회차 칩으로 가고, 재조회로 칩이 또 바뀌어도 남는다 (WP-3559)', async () => {
      const { release } = await saveAsDaily()
      await waitFor(() => expect(screen.getByTestId(CACHED_CHIP)).toHaveFocus())

      release([refetchedOccurrence()])
      await waitFor(() => expect(screen.queryByTestId(CACHED_CHIP)).not.toBeInTheDocument())
      await waitFor(() => expect(screen.getByTestId(`calendar-event-1-${REFETCHED_OCC}`)).toHaveFocus())
    })

    test('단일 일정을 반복으로 바꿔 저장한 뒤 재조회에서 그 날짜의 회차가 없어지면 초점이 날짜 칸으로 간다 (WP-3559)', async () => {
      const { cell, release } = await saveAsDaily()
      await waitFor(() => expect(screen.getByTestId(CACHED_CHIP)).toHaveFocus())

      release([])
      await waitFor(() => expect(screen.queryByTestId(CACHED_CHIP)).not.toBeInTheDocument())
      await waitFor(() => expect(cell).toHaveFocus())
    })

    test('단일 일정을 반복으로 바꿔 저장한 뒤 사용자가 초점을 옮기면 늦은 재조회가 빼앗지 않는다 (WP-3559)', async () => {
      const { user, release } = await saveAsDaily()
      await waitFor(() => expect(screen.getByTestId(CACHED_CHIP)).toHaveFocus())

      const monthButton = screen.getByTestId('calendar-view-month-btn')
      await user.click(monthButton)
      release([refetchedOccurrence()])
      await screen.findByTestId(`calendar-event-1-${REFETCHED_OCC}`)
      await settle()
      expect(monthButton).toHaveFocus()
    })

    test('제목만 바꾼 단일 저장은 초점이 연 칩으로 돌아간다 (WP-3559)', async () => {
      const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
      const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
      chip.focus()
      await user.keyboard('{Enter}')
      await screen.findByTestId('calendar-event-dialog')
      const title = screen.getByTestId('calendar-form-title')
      await user.clear(title)
      await user.paste('제목만 바꿈')
      const lists = requests.eventLists
      await user.click(screen.getByTestId('calendar-form-submit'))
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
      await waitFor(() => expect(requests.eventLists).toBeGreaterThan(lists))
      await settle()

      expect(screen.getAllByTestId('calendar-event-1')[0]).toHaveFocus()
    })
  })

  // WP-3611 리뷰 후속 — 여러 날 종일 막대는 날짜 칸 밖 겹층이라, 저장으로 막대가 새로 그려지면 연 칸 안에서 못 찾아 초점이 새 막대가 아니라 첫날 칸으로 갔다.
  describe('주 보기의 여러 날 종일 막대가 저장으로 새로 그려짐 (WP-3611 리뷰 후속)', () => {
    // 같은 주(6/7~6/13)의 두 막대 — 6/8~6/9, 6/11~6/12. 둘째를 열어, 새 막대 중 첫째(다른 회차)로 가지 않는지도 본다.
    const BAR_OCC = ['2026-06-07T15:00:00Z', '2026-06-10T15:00:00Z']
    const barOccurrence = (occ: string, id = MASTER_ID) =>
      calendarEvent({
        id,
        masterEventId: id,
        occurrenceDate: occ,
        recurrenceRule: 'FREQ=DAILY;INTERVAL=3',
        allDay: true,
        startsAt: occ,
        endsAt: new Date(Date.parse(occ) + 2 * 86_400_000).toISOString(),
      })

    test('「이후 모든 일정」 저장으로 일정 id 가 바뀌면 초점이 날짜 칸이 아니라 같은 날의 새 막대로 간다', async () => {
      const NEW_ID = 77
      let seen: { events: CalendarEvent[] } | null = null
      const { user, state } = await renderCalendar(
        { events: BAR_OCC.map((occ) => barOccurrence(occ)) },
        {
          handlers: [
            http.patch('/api/v1/calendar/events/:id', () => {
              seen!.events = BAR_OCC.map((occ) => barOccurrence(occ, NEW_ID))
              return HttpResponse.json(seen!.events[1])
            }),
          ],
        },
      )
      seen = state
      await user.click(screen.getByTestId('calendar-view-week-btn'))
      const bar = await within(await screen.findByTestId('calendar-allday-bars')).findByTestId(occTestId(BAR_OCC[1]))
      bar.focus()
      await user.keyboard('{Enter}')
      await screen.findByTestId('calendar-event-dialog')
      const title = screen.getByTestId('calendar-form-title')
      await user.clear(title)
      await user.paste('쪼갠 막대')
      await user.click(screen.getByTestId('calendar-form-submit'))
      await user.click(await screen.findByTestId('calendar-recurrence-scope-following'))
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

      await waitFor(() => expect(screen.getByTestId(`calendar-event-${NEW_ID}-${BAR_OCC[1]}`)).toHaveFocus())
    })

    // 앞 주에서 이어진 막대도 보이는 첫날(6/7)을 적어 둔다 — 연 막대가 이어진 막대였는지로 가린다.
    for (const { name, opened, saved, focused } of [
      {
        name: '「모든 일정」으로 시작일을 옮겨 앞 회차가 주 첫날에 걸치면 초점이 그 앞 회차가 아니라 날짜 칸으로 간다',
        opened: '2026-06-06T15:00:00Z',
        saved: ['2026-06-05T15:00:00Z', '2026-06-08T15:00:00Z'],
        focused: null,
      },
      {
        name: '앞 주에서 이어진 막대를 저장해 새로 그려지면 초점이 이어진 새 막대로 간다',
        opened: '2026-06-05T15:00:00Z',
        saved: ['2026-06-05T15:00:00Z', '2026-06-08T15:00:00Z'],
        focused: '2026-06-05T15:00:00Z',
      },
    ]) {
      test(name, async () => {
        const NEW_ID = 77
        let seen: { events: CalendarEvent[] } | null = null
        const { user, state } = await renderCalendar(
          { events: [barOccurrence(opened)] },
          {
            handlers: [
              http.patch('/api/v1/calendar/events/:id', () => {
                seen!.events = saved.map((occ) => barOccurrence(occ, NEW_ID))
                return HttpResponse.json(seen!.events[0])
              }),
            ],
          },
        )
        seen = state
        await user.click(screen.getByTestId('calendar-view-week-btn'))
        const bar = await within(await screen.findByTestId('calendar-allday-bars')).findByTestId(occTestId(opened))
        bar.focus()
        await user.keyboard('{Enter}')
        await screen.findByTestId('calendar-event-dialog')
        const title = screen.getByTestId('calendar-form-title')
        await user.clear(title)
        await user.paste('옮긴 막대')
        await user.click(screen.getByTestId('calendar-form-submit'))
        await user.click(await screen.findByTestId('calendar-recurrence-scope-all'))
        await screen.findByTestId(`calendar-event-${NEW_ID}-${saved[0]}`)
        await settle()

        const target = focused
          ? screen.getByTestId(`calendar-event-${NEW_ID}-${focused}`)
          : document.querySelector('[data-move-kind="day"][data-move-day="2026-06-07"]')
        await waitFor(() => expect(target).toHaveFocus())
      })
    }

    test('단일 일정을 반복으로 바꿔 저장하면 초점이 새로 그려진 첫 회차 막대로 가고, 재조회로 막대가 또 바뀌어도 남는다', async () => {
      const single = calendarEvent({ id: 1, allDay: true, startsAt: '2026-06-08T15:00:00Z', endsAt: '2026-06-11T15:00:00Z' })
      const REFETCHED = '2026-06-08T15:00:00Z'
      let patched = false
      let release!: (events: CalendarEvent[]) => void
      const refetch = new Promise<CalendarEvent[]>((r) => (release = r))
      const { user } = await renderCalendar(
        { events: [single] },
        {
          handlers: [
            http.patch('/api/v1/calendar/events/:id', async ({ request }) => {
              patched = true
              const body = (await request.json()) as Partial<CalendarEvent>
              return HttpResponse.json(calendarEvent({ ...single, ...body, id: 1, updatedAt: '2026-06-10T03:00:00Z' }))
            }),
            http.get('/api/v1/calendar/events', async () => HttpResponse.json(patched ? await refetch : [single])),
          ],
        },
      )
      await user.click(screen.getByTestId('calendar-view-week-btn'))
      const bars = await screen.findByTestId('calendar-allday-bars')
      within(bars).getByTestId('calendar-event-1').focus()
      await user.keyboard('{Enter}')
      await screen.findByTestId('calendar-form-recurrence-freq')
      await pick(user, 'calendar-form-recurrence-freq', '매주')
      await user.click(screen.getByTestId('calendar-form-submit'))
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
      // 저장 응답이 캐시에서 회차 모양이 되어 막대의 키가 바뀐다.
      await waitFor(() => expect(screen.queryByTestId('calendar-event-1')).not.toBeInTheDocument())
      await waitFor(() => expect(screen.getByTestId(/^calendar-event-1-/)).toHaveFocus())

      release([{ ...single, masterEventId: 1, occurrenceDate: REFETCHED, recurrenceRule: 'FREQ=WEEKLY', updatedAt: '2026-06-10T03:00:00Z' }])
      await waitFor(() => expect(screen.getByTestId(`calendar-event-1-${REFETCHED}`)).toHaveFocus())
    })
  })

  // WP-2606 수정 요청(#2501) 2 — 「+N」 단추가 없어(그 사이 일정이 줄어 사라짐) 연 요소가 날짜 칸 자신으로 폴백하면, 칸 찾기가 칸의 부모에서 시작해 그 칸이 빠졌다.
  test('「+N」 단추가 없어 날짜 칸으로 폴백한 일정을 삭제해도 초점이 body 가 아니라 그 날짜 칸으로 간다 (WP-2606 수정 요청)', async () => {
    const DAY = '2026-06-12'
    const dayEvents = [1, 2, 3, 4, 5].map((n) =>
      calendarEvent({ id: n, title: `일정 ${n}`, startsAt: `2026-06-12T0${n}:00:00Z`, endsAt: `2026-06-12T0${n}:30:00Z` }),
    )
    const { user, requests } = await renderCalendar({ events: dayEvents })
    await user.click(await screen.findByTestId(`calendar-more-${DAY}`))
    const popover = await screen.findByTestId(`calendar-more-popover-${DAY}`)
    // 팝오버가 열린 동안 「+N」 단추가 사라진 상황을 흉내 낸다 — 날짜로 찾는 표지만 지운다.
    screen.getByTestId(`calendar-more-${DAY}`).removeAttribute('data-more-trigger')
    await user.click(within(popover).getByTestId('calendar-more-event-5'))
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-confirm'))
    await waitFor(() => expect(requests.deletes).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    await waitFor(() => expect(screen.getByTestId(`calendar-cell-${DAY}`)).toHaveFocus())
  })

  // WP-2669 리뷰 후속 — 주·일 보기 종일 칸의 「+N」 도 같다: 단추가 없으면 role=group 종일 칸으로 폴백하고, 그 칸이 초점을 받아야 한다.
  test('주 보기 종일 「+N」 단추가 없어 종일 칸으로 폴백한 일정을 삭제해도 초점이 body 가 아니라 그 종일 칸으로 간다 (WP-2669 리뷰 후속)', async () => {
    const DAY = '2026-06-10'
    const dayEvents = [1, 2, 3, 4, 5].map((n) =>
      calendarEvent({ id: n, title: `종일 ${n}`, allDay: true, startsAt: `${DAY}T00:00:00+09:00`, endsAt: '2026-06-11T00:00:00+09:00' }),
    )
    const { user, requests } = await renderCalendar({ events: dayEvents })
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    await user.click(await screen.findByTestId(`calendar-more-${DAY}`))
    const popover = await screen.findByTestId(`calendar-more-popover-${DAY}`)
    // 팝오버가 열린 동안 「+N」 단추가 사라진 상황을 흉내 낸다 — 날짜로 찾는 표지만 지운다.
    screen.getByTestId(`calendar-more-${DAY}`).removeAttribute('data-more-trigger')
    await user.click(within(popover).getByTestId('calendar-more-event-5'))
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-confirm'))
    await waitFor(() => expect(requests.deletes).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    await waitFor(() => expect(document.querySelector(`[data-move-kind="day"][data-move-day="${DAY}"]`)).toHaveFocus())
  })

  // WP-2606 리뷰 후속 4 — 삭제는 연 칩이 곧 사라지므로 칩에 먼저 초점을 주지 않고 바로 칸으로 보낸다.
  test('삭제 성공 뒤 초점은 사라질 칩을 거치지 않고 바로 날짜 칸으로 간다 (WP-2606 리뷰 후속)', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    const confirm = await screen.findByTestId('calendar-confirm-delete-confirm')

    const focused: EventTarget[] = []
    const onFocusIn = (e: Event) => focused.push(e.target as EventTarget)
    document.addEventListener('focusin', onFocusIn)
    try {
      await user.click(confirm)
      await waitFor(() => expect(requests.deletes).toHaveLength(1))
      await waitFor(() => expect(screen.queryByTestId('calendar-event-1')).not.toBeInTheDocument())
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    } finally {
      document.removeEventListener('focusin', onFocusIn)
    }

    expect(focused).not.toContain(chip)
    expect(chip.closest('[role="gridcell"]') ?? screen.getByTestId('calendar-cell-2026-06-10')).toHaveFocus()
  })

  // 수정 요청(#2490) — 취소로 돌아온 창에서 「삭제」를 다시 누르면 창이 또 숨는데, 그때 늦게 도는 닫힘 초점 보정이 떠 있는 확인창에서 초점을 빼면 안 된다.
  test('삭제 → 취소 → 다시 삭제하면 초점이 확인창에 머문다 — 칩으로 빼내지 않는다 (WP-2604)', async () => {
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-cancel'))
    await waitFor(() => expect(screen.queryByTestId('calendar-confirm-delete-dialog')).not.toBeInTheDocument())
    await screen.findByTestId('calendar-event-dialog')

    await user.click(screen.getByTestId('calendar-form-delete'))
    const confirm = await screen.findByTestId('calendar-confirm-delete-dialog')
    // Radix 가 언마운트 뒤 setTimeout 으로 닫힘 초점을 부른다 — 지나갈 시간을 준 뒤에도 확인창 안에 있어야 한다.
    await new Promise((r) => setTimeout(r, 50))
    expect(confirm).toContainElement(document.activeElement as HTMLElement)
    expect(chip).not.toHaveFocus()
  })

  // 수정 요청(#2490) — 기억은 한 열림 동안만. 닫은 뒤 뒤로·앞으로 가기(주소만 바뀜, 칩을 누르지 않음)로 같은 일정을 다시 열어 닫으면 예전 칩으로 가지 않는다.
  test('칩으로 연 일정을 닫은 뒤 같은 일정 주소로 다시 열어 닫아도 초점이 예전 칩으로 가지 않는다 (WP-2604)', async () => {
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(chip).toHaveFocus())
    chip.blur()

    act(() => {
      window.history.pushState({}, '', '/calendar?eventId=1')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await screen.findByTestId('calendar-event-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 50))
    expect(chip).not.toHaveFocus()
  })

  // 딥링크(주소 이동)로 다른 일정을 열면 연 칩이 없다 — 앞서 연 칩을 기억해 두었다가 엉뚱한 곳으로 초점을 보내지 않는다.
  test('칩으로 연 일정을 닫은 뒤 주소로 다른 일정을 열어 닫아도 초점이 앞서 연 칩으로 가지 않는다 (WP-2604)', async () => {
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1 }), calendarEvent({ id: 2, title: '두 번째' })] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(chip).toHaveFocus())
    // 초점을 비워 둔다 — 안 그러면 Radix 기본 복원이 직전 초점(앞서 연 칩)으로 돌려 이 판정이 의미 없어진다.
    chip.blur()

    act(() => {
      window.history.pushState({}, '', '/calendar?eventId=2')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await screen.findByTestId('calendar-event-dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await new Promise((r) => setTimeout(r, 50))
    expect(chip).not.toHaveFocus()
  })

  // #130 — 저장 요청이 도는 동안 저장 버튼이 잠기고 「저장 중」을 보인다. 응답 뒤 닫힌다.
  test('저장 요청 중에는 저장 버튼이 비활성·「저장 중」이고 응답 뒤 닫힌다 (#130)', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { user, requests } = await renderCalendar({ holdPost: () => gate })
    await user.click(screen.getByTestId('calendar-new-event'))
    await user.click(await screen.findByTestId('calendar-form-title'))
    await user.paste('점심 약속')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.posts).toHaveLength(1))
    await waitFor(() => expect(screen.getByTestId('calendar-form-submit')).toBeDisabled())
    expect(screen.getByTestId('calendar-form-submit')).toHaveTextContent('저장 중')
    release()
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })

  // #584 — React 가 isPending 을 다시 그리기 전에 두 번 눌러도 POST 는 한 번.
  test('저장 버튼을 같은 틱에 두 번 눌러도 일정은 한 번만 만들어진다 (#584)', async () => {
    const { user, requests } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-new-event'))
    await user.click(await screen.findByTestId('calendar-form-title'))
    await user.paste('더블클릭이벤트테스트')
    const submit = screen.getByTestId('calendar-form-submit')
    act(() => {
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    expect(requests.posts).toHaveLength(1)
  })
})

const CONFLICT_MESSAGE = '다른 사람이 먼저 이 일정을 수정했습니다. 최신 내용을 확인한 뒤 다시 저장해 주세요.'

describe('저장 충돌 감지 (WP-1920)', () => {
  test('일정을 고쳐 저장하면 연 때의 updatedAt 을 expectedUpdatedAt 으로 보낸다', async () => {
    const event = calendarEvent({ id: 1, title: '팀 회의', updatedAt: '2026-06-10T03:21:45Z' })
    const { user, requests } = await renderCalendar({ events: [event] })
    await openEvent(user, 'calendar-event-1')
    await user.click(screen.getByTestId('calendar-form-submit'))

    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].url.searchParams.get('expectedUpdatedAt')).toBe('2026-06-10T03:21:45Z')
  })

  test('반복 회차를 범위(이 일정만)로 저장해도 연 때의 updatedAt 을 보낸다', async () => {
    // 가상 회차는 마스터 행을 펼친 것이라 마스터의 updatedAt 을 싣는다 — 그 값이 그대로 가야 한다.
    const masterUpdatedAt = '2026-06-10T03:21:45Z'
    const { user, requests } = await renderCalendar({
      events: recurringCalendarEvent(MASTER_ID, OCC_DATES, { updatedAt: masterUpdatedAt }),
    })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByTestId('calendar-recurrence-scope-dialog')
    await user.click(screen.getByTestId('calendar-recurrence-scope-this'))

    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].url.searchParams.get('expectedUpdatedAt')).toBe(masterUpdatedAt)
  })

  test('저장이 409 EVENT_CONFLICT 면 안내 토스트를 띄우고 대화상자를 닫고 목록을 다시 불러온다', async () => {
    const { user, requests } = await renderCalendar(
      { events: [calendarEvent({ id: 1, title: '팀 회의' })] },
      {
        handlers: [
          http.patch('/api/v1/calendar/events/:id', () =>
            HttpResponse.json({ message: CONFLICT_MESSAGE, errors: { code: 'EVENT_CONFLICT' } }, { status: 409 }),
          ),
        ],
      },
    )
    await openEvent(user, 'calendar-event-1')
    const listsBefore = requests.eventLists
    await user.click(screen.getByTestId('calendar-form-submit'))

    expect(await screen.findByText(CONFLICT_MESSAGE)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(requests.eventLists).toBe(listsBefore + 1))
  })

  test('다른 409(EVENT_CONFLICT 아님)는 오류 토스트만 띄우고 대화상자를 연 채 둔다', async () => {
    const { user, requests } = await renderCalendar(
      { events: [calendarEvent({ id: 1, title: '팀 회의' })] },
      {
        handlers: [
          http.patch('/api/v1/calendar/events/:id', () =>
            HttpResponse.json({ message: '이미 처리된 요청입니다' }, { status: 409 }),
          ),
        ],
      },
    )
    await openEvent(user, 'calendar-event-1')
    const listsBefore = requests.eventLists
    await user.click(screen.getByTestId('calendar-form-submit'))

    expect(await screen.findByText('이미 처리된 요청입니다')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(requests.eventLists).toBe(listsBefore)
  })
})

describe('반복 회차 범위 선택 (#111)', () => {
  test('회차 하나만 수정 — PATCH /events/{masterId}?scope=THIS&occurrenceDate=<회차 값 그대로>', async () => {
    const { user, requests } = await renderCalendar({ events: recurringCalendarEvent(MASTER_ID, OCC_DATES) })
    await openEvent(user, occTestId(OCC_DATES[0]))
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('수정된 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    // 저장 → 편집 대화상자는 숨고 범위 선택이 뜬다
    await screen.findByTestId('calendar-recurrence-scope-dialog')
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    expect(requests.patches).toHaveLength(0)

    await user.click(screen.getByTestId('calendar-recurrence-scope-this'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    const { url, body } = requests.patches[0]
    expect(url.pathname).toBe(`/api/v1/calendar/events/${MASTER_ID}`)
    expect(url.searchParams.get('scope')).toBe('THIS')
    expect(url.searchParams.get('occurrenceDate')).toBe(OCC_DATES[0])
    expect(body.title).toBe('수정된 회차')
    expect(body.recurrenceRule).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId('calendar-recurrence-scope-dialog')).not.toBeInTheDocument())
  })

  test('회차 하나만 삭제 — DELETE /events/{masterId}?scope=THIS&occurrenceDate=<회차 값 그대로>', async () => {
    const { user, requests } = await renderCalendar({ events: recurringCalendarEvent(MASTER_ID, OCC_DATES) })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await user.click(screen.getByTestId('calendar-form-delete'))
    await screen.findByTestId('calendar-recurrence-scope-dialog')
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('calendar-recurrence-scope-this'))
    await waitFor(() => expect(requests.deletes).toHaveLength(1))
    const url = requests.deletes[0]
    expect(url.pathname).toBe(`/api/v1/calendar/events/${MASTER_ID}`)
    expect(url.searchParams.get('scope')).toBe('THIS')
    expect(url.searchParams.get('occurrenceDate')).toBe(OCC_DATES[0])
    await waitFor(() => expect(screen.queryByTestId('calendar-recurrence-scope-dialog')).not.toBeInTheDocument())
  })
})


/** Radix Select — 트리거에 포커스 → Enter 로 열고 옵션을 누른다(jsdom 은 포인터로 열면 레이아웃이 없어 흔들린다). */
async function pick(user: UserEvent, testId: string, option: string) {
  screen.getByTestId(testId).focus()
  await user.keyboard('{Enter}')
  fireEvent.click(await screen.findByRole('option', { name: option }))
  // 닫힌 목록이 트리거로 포커스를 늦게 돌려준다 — 다 닫힌 뒤에 다음 칸을 다뤄야 Enter 가 앞 칸을 다시 열지 않는다.
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
}

/** 값만 바꾼다(키 입력이 의미 없는 칸) — react-hook-form 이 change 를 받는다. */
const setValue = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } })

/** 새 일정 대화상자를 열고 제목을 채운다. */
async function openNew(title: string) {
  const view = await renderCalendar()
  await view.user.click(screen.getByTestId('calendar-new-event'))
  await screen.findByTestId('calendar-event-dialog')
  // 제목 아래 칸은 첫 페인트 뒤 붙는다(WP-2544) — 붙기를 기다린 뒤 쓴다
  await screen.findByTestId('calendar-form-reminder')
  setValue('calendar-form-title', title)
  return view
}

describe('제목 검증 오류 안내 (WP-1901)', () => {
  test('제목을 비우고 저장하면 검증 문구가 alert 하나로 읽히고, 제목을 채우면 사라진다', async () => {
    const { user, requests } = await openNew('')
    await user.click(screen.getByTestId('calendar-form-submit'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('제목을 입력하세요')
    expect(screen.getAllByRole('alert').filter((el) => el.textContent === '제목을 입력하세요')).toHaveLength(1)
    expect(requests.posts).toHaveLength(0)
    await user.click(screen.getByTestId('calendar-form-title'))
    await user.paste('점심')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  test('제목 오류 문구를 제목 칸이 aria-describedby 로 가리키고, 제목을 채우면 연결이 풀린다 (WP-2853)', async () => {
    const { user } = await openNew('')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByRole('alert')
    const title = screen.getByTestId('calendar-form-title')
    expect(title).toHaveAttribute('aria-invalid', 'true')
    expect(title).toHaveAccessibleDescription('제목을 입력하세요')
    await user.click(title)
    await user.paste('점심')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(title).not.toHaveAttribute('aria-describedby')
    expect(title).not.toHaveAccessibleDescription()
  })
})

describe('장소·설명 오류 안내 연결 (WP-2853)', () => {
  test('장소·설명 길이 초과 오류 문구를 각 칸이 aria-describedby 로 가리킨다 (WP-2853)', async () => {
    const { user, requests } = await openNew('긴 글')
    await user.click(screen.getByTestId('calendar-form-location'))
    await user.paste('가'.repeat(201))
    await user.click(screen.getByTestId('calendar-form-description'))
    await user.paste('나'.repeat(10001))
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByText('장소는 200자 이하여야 합니다')
    expect(screen.getByTestId('calendar-form-location')).toHaveAccessibleDescription('장소는 200자 이하여야 합니다')
    expect(screen.getByTestId('calendar-form-description')).toHaveAccessibleDescription('설명은 10000자 이하여야 합니다')
    expect(requests.posts).toHaveLength(0)
  })
})

describe('종일', () => {
  // WP-2520 — 래핑 label 은 안 보이는 중복 input 에만 이름을 붙이므로 보이는 버튼에 aria-label 을 직접 단다.
  test('「종일」 체크박스(보이는 버튼)에 aria-label 「종일」이 직접 붙는다 (WP-2520)', async () => {
    await openNew('종일이름')
    const box = screen.getByTestId('calendar-form-allday')
    expect(box).toHaveAttribute('role', 'checkbox')
    expect(box).toHaveAttribute('aria-label', '종일')
  })

  // #575 — 종일 체크가 시작·종료를 자정 경계로 바꾸고 allDay 로 저장된다.
  // WP-1072 — 종일이면 날짜 칸만 보이고 종료는 마지막 날을 포함한다(하루 일정 = 같은 날). 저장은 그대로 배타적 끝(다음 날 0시).
  test('종일 체크 시 날짜 칸이 시작·종료 모두 그날로 보이고, 저장은 그날 0시 ~ 다음 날 0시 allDay 다 (#575, WP-1072)', async () => {
    const { user, requests } = await openNew('종일테스트일정')
    await user.click(screen.getByTestId('calendar-form-allday'))
    const start = screen.getByTestId('calendar-form-start') as HTMLInputElement
    const end = screen.getByTestId('calendar-form-end') as HTMLInputElement
    expect(start.type).toBe('date')
    expect(start).toHaveValue('2026-06-10')
    expect(end).toHaveValue('2026-06-10')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.posts).toHaveLength(1))
    const body = requests.posts[0] as { allDay: boolean; startsAt: string; endsAt: string }
    expect(body.allDay).toBe(true)
    // KST 자정 = 전날 15:00Z
    expect(new Date(body.startsAt).toISOString()).toBe('2026-06-09T15:00:00.000Z')
    expect(new Date(body.endsAt).toISOString()).toBe('2026-06-10T15:00:00.000Z')
  })

  // WP-1072 — 여러 날 종일 일정(동기화 UTC 자정 저장)을 열면 종료일이 마지막 날로 보이고, 고른 종료일이 달력에 포함되게 다음 날 0시로 저장된다.
  test('여러 날 종일 일정은 마지막 날을 종료일로 보이고, 종료일을 고치면 그 날까지 포함해 저장된다 (WP-1072)', async () => {
    const { user, requests } = await renderCalendar({
      events: [calendarEvent({ id: 1, title: '워크숍', allDay: true, startsAt: '2026-06-11T00:00:00Z', endsAt: '2026-06-13T00:00:00Z' })],
    })
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    // 제목 아래 칸은 첫 페인트 뒤 붙는다(WP-2799) — 붙기를 기다린 뒤 값 확인·고친다
    expect(await screen.findByTestId('calendar-form-start')).toHaveValue('2026-06-11')
    expect(screen.getByTestId('calendar-form-end')).toHaveValue('2026-06-12')

    setValue('calendar-form-end', '2026-06-14')
    expect(screen.getByTestId('calendar-form-end')).toHaveValue('2026-06-14')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    const body = requests.patches[0].body as { allDay: boolean; startsAt: string; endsAt: string }
    expect(body.allDay).toBe(true)
    expect(new Date(body.startsAt).toISOString()).toBe('2026-06-10T15:00:00.000Z')
    // 6/14 를 포함 → 6/15 0시(KST) 배타적 끝
    expect(new Date(body.endsAt).toISOString()).toBe('2026-06-14T15:00:00.000Z')
  })

  // WP-1072 — 날짜를 고치지 않은 저장은 저장된 시각(동기화 UTC 자정)을 그대로 보낸다 — 로컬 자정으로 바꿔 보내면 서버가 일정 변경으로 본다.
  test('종일 일정의 제목만 고쳐 저장하면 시작·종료 시각은 저장된 값 그대로다 (WP-1072)', async () => {
    const { user, requests } = await renderCalendar({
      events: [calendarEvent({ id: 1, title: '워크숍', allDay: true, startsAt: '2026-06-11T00:00:00Z', endsAt: '2026-06-13T00:00:00Z' })],
    })
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    await screen.findByTestId('calendar-event-dialog')
    setValue('calendar-form-title', '워크숍(장소 변경)')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    const body = requests.patches[0].body as { startsAt: string; endsAt: string }
    expect(new Date(body.startsAt).toISOString()).toBe('2026-06-11T00:00:00.000Z')
    expect(new Date(body.endsAt).toISOString()).toBe('2026-06-13T00:00:00.000Z')
  })

  // 제어 칸이라 빈 값을 버리면 지운 칸이 되살아났다 — 지울 수 있고, 빈 채 저장하면 막힌다.
  test('종일 종료일 칸을 지우면 빈 칸으로 남고 저장되지 않는다 (WP-1072)', async () => {
    const { user, requests } = await openNew('지우기')
    await user.click(screen.getByTestId('calendar-form-allday'))
    setValue('calendar-form-end', '')
    expect(screen.getByTestId('calendar-form-end')).toHaveValue('')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(screen.getByTestId('calendar-form-end')).toHaveAttribute('aria-invalid', 'true')
    expect(requests.posts).toHaveLength(0)
  })

  test('종일 종료일을 시작일보다 앞으로 고르면 안내하고 저장하지 않는다 — 같은 날은 허용된다 (WP-1072)', async () => {
    const { user, requests } = await openNew('하루')
    await user.click(screen.getByTestId('calendar-form-allday'))
    setValue('calendar-form-end', '2026-06-09')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('종료일은 시작일보다 앞설 수 없습니다')).toBeInTheDocument()
    expect(requests.posts).toHaveLength(0)
  })

  // WP-2853 — 순서 오류 문구를 종료 칸이 aria-describedby 로 가리킨다(시작 칸은 오류가 없어 연결이 없다).
  test('시작·종료 순서 오류 문구를 종료 칸이 aria-describedby 로 가리킨다 (WP-2853)', async () => {
    const { user } = await openNew('연결')
    await user.click(screen.getByTestId('calendar-form-allday'))
    setValue('calendar-form-end', '2026-06-09')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByText('종료일은 시작일보다 앞설 수 없습니다')
    const end = screen.getByTestId('calendar-form-end')
    expect(end).toHaveAccessibleDescription('종료일은 시작일보다 앞설 수 없습니다')
    expect(screen.getByTestId('calendar-form-start')).not.toHaveAttribute('aria-describedby')
  })

  // WP-1090 — 앞선 종료일을 고르면 칸도 그 날로 남고(시작일로 바꿔 보이지 않음), 같은 날로 다시 고르면 오류가 풀려 저장된다.
  test('종일 종료일을 하루 앞으로 골랐다가 같은 날로 되돌리면 저장된다 (WP-1090)', async () => {
    const { user, requests } = await openNew('되돌리기')
    await user.click(screen.getByTestId('calendar-form-allday'))
    setValue('calendar-form-end', '2026-06-09')
    expect(screen.getByTestId('calendar-form-end')).toHaveValue('2026-06-09')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('종료일은 시작일보다 앞설 수 없습니다')).toBeInTheDocument()

    setValue('calendar-form-end', '2026-06-10')
    expect(screen.getByTestId('calendar-form-end')).toHaveValue('2026-06-10')
    await waitFor(() => expect(screen.queryByText('종료일은 시작일보다 앞설 수 없습니다')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.posts).toHaveLength(1))
    const body = requests.posts[0] as { startsAt: string; endsAt: string }
    expect(new Date(body.startsAt).toISOString()).toBe('2026-06-09T15:00:00.000Z')
    expect(new Date(body.endsAt).toISOString()).toBe('2026-06-10T15:00:00.000Z')
  })

  test('종일 시작일을 종료일 뒤로 옮기면 종료일이 시작일로 따라온다 (WP-1072)', async () => {
    await openNew('옮기기')
    fireEvent.click(screen.getByTestId('calendar-form-allday'))
    setValue('calendar-form-start', '2026-06-15')
    expect(screen.getByTestId('calendar-form-start')).toHaveValue('2026-06-15')
    expect(screen.getByTestId('calendar-form-end')).toHaveValue('2026-06-15')
  })

  // WP-3688 — 예전엔 종료가 그대로 남아 1시간 회의가 경고 없이 여러 날 일정으로 저장됐다.
  test('시작만 앞당겨 저장하면 종료도 같은 길이로 옮겨져 저장된다 (WP-3688)', async () => {
    const { user, requests } = await renderCalendar({
      events: [calendarEvent({ id: 1, title: '주간 회의', startsAt: '2026-06-10T01:00:00Z', endsAt: '2026-06-10T02:00:00Z' })],
    })
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    await screen.findByTestId('calendar-form-start')
    setValue('calendar-form-start', '2026-06-04T10:00')
    expect(screen.getByTestId('calendar-form-end')).toHaveValue('2026-06-04T11:00')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    const body = requests.patches[0].body as { startsAt: string; endsAt: string }
    expect(new Date(body.startsAt).toISOString()).toBe('2026-06-04T01:00:00.000Z')
    expect(new Date(body.endsAt).toISOString()).toBe('2026-06-04T02:00:00.000Z')
  })

  // WP-711 — 종일을 켰다 끄면 체크 전 시각으로 돌아오고 그 시각으로 저장된다(예전엔 00:00~익일 00:00 시간 일정이 됐다).
  test('종일을 켰다 끄면 원래 시각으로 돌아오고 그 시각으로 저장된다 (WP-711)', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '주간 회의' })] })
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    // 제목 아래 칸은 첫 페인트 뒤 붙는다(WP-2799) — 붙기를 기다린 뒤 쓴다
    await screen.findByTestId('calendar-form-start')
    // 종일을 켜고 끄면 칸 종류(날짜 ↔ 날짜·시각)가 바뀌어 요소가 새로 그려진다 — 매번 다시 찾는다.
    const startInput = () => screen.getByTestId('calendar-form-start') as HTMLInputElement
    const endInput = () => screen.getByTestId('calendar-form-end') as HTMLInputElement
    const before = { start: startInput().value, end: endInput().value }
    expect(before.start).not.toMatch(/T00:00$/)

    await user.click(screen.getByTestId('calendar-form-allday'))
    expect(startInput()).toHaveValue('2026-06-10')
    await user.click(screen.getByTestId('calendar-form-allday'))
    expect(startInput()).toHaveValue(before.start)
    expect(endInput()).toHaveValue(before.end)

    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    const body = requests.patches[0].body as { allDay: boolean; startsAt: string; endsAt: string }
    expect(body.allDay).toBe(false)
    expect(new Date(body.startsAt).toISOString()).toBe('2026-06-10T01:00:00.000Z')
    expect(new Date(body.endsAt).toISOString()).toBe('2026-06-10T02:00:00.000Z')
  })
})

describe('반복 입력 → 요청', () => {
  test('빈도·간격·횟수·리마인더가 RRULE·reminderMinutes 로 저장된다', async () => {
    const { user, requests } = await openNew('격주 스프린트')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    setValue('calendar-form-recurrence-interval', '2')
    await pick(user, 'calendar-form-recurrence-end', '횟수')
    setValue('calendar-form-recurrence-count', '3')
    await pick(user, 'calendar-form-reminder', '10분 전')
    await user.click(screen.getByTestId('calendar-form-submit'))

    await waitFor(() => expect(requests.posts).toHaveLength(1))
    expect(requests.posts[0]).toMatchObject({ recurrenceRule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=3', reminderMinutes: 10 })
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })

  // WP-760 — 간격은 서버 상한(999)까지만.
  test('반복 간격이 999 를 넘으면 저장하지 않고 안내한다 (WP-760)', async () => {
    const { user, requests } = await openNew('매일 점검')
    await pick(user, 'calendar-form-recurrence-freq', '매일')
    setValue('calendar-form-recurrence-interval', '1000')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('간격은 999 이하여야 합니다')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(requests.posts).toHaveLength(0)
  })

  // WP-905 — 횟수도 서버 상한(999)까지만. 21억 넘는 값이면 서버의 「1 이상」 대신 상한 안내.
  test('반복 횟수가 999 를 넘으면 저장하지 않고 상한을 안내한다 (WP-905)', async () => {
    const { user, requests } = await openNew('매일 점검')
    await pick(user, 'calendar-form-recurrence-freq', '매일')
    await pick(user, 'calendar-form-recurrence-end', '횟수')
    setValue('calendar-form-recurrence-count', '2147483648')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('횟수는 999 이하여야 합니다')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(requests.posts).toHaveLength(0)
  })

  // WP-1916 — 0 은 브라우저 기본 제출 검증이 zod 를 앞서면 앱 안내·요청 차단이 한 번에 사라진다.
  test('반복 횟수 0 은 앱 안내가 뜨고 요청이 없다 (WP-1916)', async () => {
    const { user, requests } = await openNew('주간 스탠드업')
    setValue('calendar-form-start', '2026-06-15T09:00')
    setValue('calendar-form-end', '2026-06-15T09:30')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    await pick(user, 'calendar-form-recurrence-end', '횟수')
    setValue('calendar-form-recurrence-count', '0')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('횟수는 1 이상이어야 합니다')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-recurrence-count')).toHaveAttribute('aria-invalid', 'true')
    expect(requests.posts).toHaveLength(0)
  })

  // WP-1916 — 빈 칸(간격)도 같은 방식 — zod 의 한국어 문구가 뜨고 요청은 없다.
  test('반복 간격 빈 칸은 앱 안내가 뜨고 요청이 없다 (WP-1916)', async () => {
    const { user, requests } = await openNew('주간 회의')
    setValue('calendar-form-start', '2026-06-15T09:00')
    setValue('calendar-form-end', '2026-06-15T09:30')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    setValue('calendar-form-recurrence-interval', '')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('간격은 1 이상이어야 합니다')).toBeInTheDocument()
    expect(requests.posts).toHaveLength(0)
  })

  // WP-1916 리뷰 후속 — 간격·횟수를 둘 다 비우면 두 안내가 각각 보이고 두 칸이 모두 막힌다(앞 안내가 뒤 안내를 가리지 않는다).
  test('반복 간격·횟수를 둘 다 비우면 두 안내가 각각 보이고 두 칸이 막힌다 (WP-1916)', async () => {
    const { user, requests } = await openNew('주간 회의')
    setValue('calendar-form-start', '2026-06-15T09:00')
    setValue('calendar-form-end', '2026-06-15T09:30')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    await pick(user, 'calendar-form-recurrence-end', '횟수')
    setValue('calendar-form-recurrence-interval', '')
    setValue('calendar-form-recurrence-count', '')
    await user.click(screen.getByTestId('calendar-form-submit'))

    expect(await screen.findByText('간격은 1 이상이어야 합니다')).toBeInTheDocument()
    expect(screen.getByText('횟수는 1 이상이어야 합니다')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-recurrence-interval')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByTestId('calendar-form-recurrence-count')).toHaveAttribute('aria-invalid', 'true')
    expect(requests.posts).toHaveLength(0)
  })

  test('반복 간격·횟수 오류 문구를 각 칸이 가리킨다 (WP-2853)', async () => {
    const { user } = await openNew('주간 회의')
    setValue('calendar-form-start', '2026-06-15T09:00')
    setValue('calendar-form-end', '2026-06-15T09:30')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    await pick(user, 'calendar-form-recurrence-end', '횟수')
    setValue('calendar-form-recurrence-interval', '')
    setValue('calendar-form-recurrence-count', '')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByText('간격은 1 이상이어야 합니다')
    expect(screen.getByTestId('calendar-form-recurrence-interval')).toHaveAccessibleDescription('간격은 1 이상이어야 합니다')
    expect(screen.getByTestId('calendar-form-recurrence-count')).toHaveAccessibleDescription('횟수는 1 이상이어야 합니다')
  })

  // WP-1916 리뷰 후속 — 막혔던 두 칸을 채우면 안내가 사라지고(aria-invalid 풀림) 저장까지 이어진다.
  test('간격·횟수를 채우면 안내가 사라지고 저장 성공까지 이어진다 (WP-1916)', async () => {
    const { user, requests } = await openNew('격주 스프린트')
    setValue('calendar-form-start', '2026-06-15T09:00')
    setValue('calendar-form-end', '2026-06-15T09:30')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    await pick(user, 'calendar-form-recurrence-end', '횟수')
    setValue('calendar-form-recurrence-interval', '')
    setValue('calendar-form-recurrence-count', '')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('간격은 1 이상이어야 합니다')).toBeInTheDocument()
    expect(screen.getByText('횟수는 1 이상이어야 합니다')).toBeInTheDocument()

    setValue('calendar-form-recurrence-interval', '2')
    setValue('calendar-form-recurrence-count', '3')
    await waitFor(() => expect(screen.queryByText('간격은 1 이상이어야 합니다')).not.toBeInTheDocument())
    expect(screen.queryByText('횟수는 1 이상이어야 합니다')).not.toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-recurrence-interval')).not.toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByTestId('calendar-form-recurrence-count')).not.toHaveAttribute('aria-invalid', 'true')

    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.posts).toHaveLength(1))
    const saved = requests.posts[0] as { startsAt: string; endsAt: string; recurrenceRule: string }
    expect(saved.recurrenceRule).toBe('FREQ=WEEKLY;INTERVAL=2;COUNT=3')
    // 고친 값으로 실제로 저장됐는지까지 — 09:00~09:30 KST = 자정~00:30 UTC
    expect(new Date(saved.startsAt).toISOString()).toBe('2026-06-15T00:00:00.000Z')
    expect(new Date(saved.endsAt).toISOString()).toBe('2026-06-15T00:30:00.000Z')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })

  // WP-904 — 종료 날짜 칸이 내보내는 5자리 연도는 RRULE 조립에서 깨져 「저장」이 아무 반응도 없었다.
  test('반복 종료 날짜 연도가 5자리면 범위 안내를 보이고 저장하지 않는다 (WP-904)', async () => {
    const { user, requests } = await openNew('주간 회의')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    await pick(user, 'calendar-form-recurrence-end', '날짜까지')
    setValue('calendar-form-recurrence-until', '20260-10-23')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('날짜는 1900-01-01 ~ 9999-12-31 사이여야 합니다')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-recurrence-until')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(requests.posts).toHaveLength(0)
  })

  test('반복 종료 날짜 오류 문구를 종료 날짜 칸이 가리킨다 (WP-2853)', async () => {
    const { user } = await openNew('주간 회의')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    await pick(user, 'calendar-form-recurrence-end', '날짜까지')
    setValue('calendar-form-recurrence-until', '')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByText('종료 날짜를 입력하세요')
    const until = screen.getByTestId('calendar-form-recurrence-until')
    expect(until).toHaveAccessibleDescription('종료 날짜를 입력하세요')
  })

  // #114 — 종료 날짜가 시작일보다 이르면 고아 반복이 저장되던 문제.
  test('반복 종료 날짜가 시작일보다 이전이면 검증 안내를 보이고 저장하지 않는다 (#114)', async () => {
    const { user, requests } = await openNew('Orphan 방지')
    setValue('calendar-form-start', '2026-06-19T09:00')
    setValue('calendar-form-end', '2026-06-19T10:00')
    await pick(user, 'calendar-form-recurrence-freq', '매주')
    await pick(user, 'calendar-form-recurrence-end', '날짜까지')
    setValue('calendar-form-recurrence-until', '2026-06-10')
    await user.click(screen.getByTestId('calendar-form-submit'))
    expect(await screen.findByText('반복 종료 날짜는 시작일 이후여야 합니다')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(requests.posts).toHaveLength(0)
  })
})

describe('폼이 담을 수 없는 반복 규칙 (WP-708)', () => {
  // MCP 로 만든 「매주 월·수」 — 예전엔 폼이 BYDAY 를 버려 저장하면 「매주 월요일」로 바뀌었다.
  const mondayWednesday = () => recurringCalendarEvent(MASTER_ID, OCC_DATES, { recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,WE' })

  async function openLocked() {
    const view = await renderCalendar({ events: mondayWednesday() })
    await view.user.click(await screen.findByTestId(`calendar-event-${MASTER_ID}-${OCC_DATES[0]}`))
    // 제목 아래 칸은 첫 페인트 뒤 붙는다(WP-2799) — 잠긴 규칙 줄이 붙기를 기다린 뒤 쓴다(뒤이어 freq 가 없다는 단언이 「아직 안 붙어서」가 아니라 「잠겨서」인지 확실히 하기)
    await screen.findByTestId('calendar-form-recurrence-locked')
    return view
  }

  test('반복 칸이 잠기고, 저장해도 원래 규칙 그대로 PATCH 한다', async () => {
    const { user, requests } = await openLocked()
    expect(screen.getByTestId('calendar-form-recurrence-locked')).toHaveTextContent('저장해도 원래 규칙이 유지됩니다')
    expect(screen.queryByTestId('calendar-form-recurrence-freq')).not.toBeInTheDocument()
    expect(screen.queryByTestId('calendar-form-recurrence-interval')).not.toBeInTheDocument()

    setValue('calendar-form-title', '수정된 회의')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-all'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].body).toMatchObject({ title: '수정된 회의', recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,WE' })
  })

  test('「새 규칙으로 바꾸기」로 풀면 「매주」로 채워지고, 반복 안 함으로 저장할 수 있다', async () => {
    const { user, requests } = await openLocked()
    await user.click(screen.getByTestId('calendar-form-recurrence-unlock'))
    expect(screen.queryByTestId('calendar-form-recurrence-locked')).not.toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-recurrence-freq')).toHaveTextContent('매주')
    await pick(user, 'calendar-form-recurrence-freq', '반복 안 함')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-all'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].body.recurrenceRule ?? null).toBeNull()
  })
})

// WP-1916 리뷰 후속 — noValidate 뒤 브라우저 기본 검증(말풍선)이 제출을 막지 않으니, 덜 넣은 날짜(값이 '' 로 올라
// 「시작을 입력하세요」로 오안내되던 칸)는 앱이 validity.badInput 을 직접 읽어 완성 안내를 남기고 저장을 멈춘다.
// jsdom 은 날짜를 덜 칠 수 없어 src/test/dateInput 의 setBadInput 으로 validity 를 흉내 낸다.
describe('덜 넣은 날짜 안내 (WP-1916 리뷰 후속)', () => {
  test('날짜를 덜 넣은 채 저장하면 완성 안내가 뜨고 요청이 없다', async () => {
    const { user, requests } = await openNew('덜 넣은 날짜')
    const start = screen.getByTestId('calendar-form-start') as HTMLInputElement
    setBadInput(start, true)

    await user.click(screen.getByTestId('calendar-form-submit'))

    expect(await screen.findByText(INCOMPLETE_DATE_MESSAGE)).toBeInTheDocument()
    expect(start).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByText('시작을 입력하세요')).not.toBeInTheDocument()
    expect(requests.posts).toHaveLength(0)
  })

  test('덜 넣은 칸을 완성하면 안내가 사라지고 저장 성공까지 이어진다', async () => {
    const { user, requests } = await openNew('완성하기')
    const start = screen.getByTestId('calendar-form-start') as HTMLInputElement
    setBadInput(start, true)
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByText(INCOMPLETE_DATE_MESSAGE)

    // 칸을 완성하면 change 가 오고(완성 전엔 이벤트가 오지 않는다) 앱 안내를 스스로 지운다.
    setValue('calendar-form-start', '2026-06-15T09:00')
    setValue('calendar-form-end', '2026-06-15T09:30')
    setBadInput(screen.getByTestId('calendar-form-start'), false)
    await waitFor(() => expect(screen.queryByText(INCOMPLETE_DATE_MESSAGE)).not.toBeInTheDocument())

    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.posts).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })

  // 리뷰 후속 — 종일 칸은 값을 고칠 때마다 trigger 가 돌아, resolver 가 모르는 「덜 넣은 날짜」 수동 안내를 지운다.
  // 완성하지 않은 칸의 안내·aria-invalid 는 다른 칸을 고쳐도 남아야 한다(안 지우면 안내가 조기 소멸한다).
  test('종일에서 완성하지 않은 칸의 안내는 다른 칸을 고쳐도 유지된다 (WP-1916 리뷰 후속)', async () => {
    const { user, requests } = await openNew('종일 덜 넣은 날짜')
    await user.click(screen.getByTestId('calendar-form-allday'))
    setBadInput(screen.getByTestId('calendar-form-end') as HTMLInputElement, true)
    await user.click(screen.getByTestId('calendar-form-submit'))
    await screen.findByText(INCOMPLETE_DATE_MESSAGE)
    expect(screen.getByTestId('calendar-form-end')).toHaveAttribute('aria-invalid', 'true')

    setValue('calendar-form-start', '2026-06-15')
    await waitFor(() => expect(screen.getByText(INCOMPLETE_DATE_MESSAGE)).toBeInTheDocument())
    expect(screen.getByTestId('calendar-form-end')).toHaveAttribute('aria-invalid', 'true')
    expect(requests.posts).toHaveLength(0)
  })
})

// WP-2791 — 같은 일정을 다시 열 때 서버에서 이미 지워졌거나 권한이 없어졌으면 안내하고 닫는다.
// 앱 QueryClient 와 같은 staleTime 30_000 으로 도는 renderScreen 이라, 상세 훅의 staleTime 0 이 없으면 캐시가 그대로 쓰여 안내가 안 뜬다.
describe('다시 연 편집 대화상자의 삭제·권한 없음 안내 (WP-2791)', () => {
  const GONE = '일정을 찾을 수 없거나 접근 권한이 없습니다'
  // 「안내가 뜨지 않는다」는 settleAbsence 뒤에 본다 — sonner 가 토스트를 다음 작업으로 미뤄
  // 그리므로, 닫힘 직후 바로 보면 잘못 뜬 안내도 아직 없어 거짓으로 통과한다.

  /** 상세 GET 의 응답 상태를 테스트 중에 바꿀 수 있는 핸들러 — 호출 횟수도 센다. */
  function switchableDetail() {
    const ctl = { status: 200, calls: 0 }
    const handler = http.get('/api/v1/calendar/events/:id', ({ params }) => {
      ctl.calls++
      if (ctl.status !== 200) return HttpResponse.json({ message: 'x' }, { status: ctl.status })
      return HttpResponse.json(calendarEvent({ id: Number(params.id), title: '팀 회의' }))
    })
    return { ctl, handler }
  }

  async function openCloseReopen(status: number) {
    const { ctl, handler } = switchableDetail()
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '팀 회의' })] }, { handlers: [handler] })
    await openEvent(user, 'calendar-event-1')
    await waitFor(() => expect(ctl.calls).toBe(1))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    ctl.status = status
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    return { user, ctl }
  }

  test.each([404, 403])('다시 열 때 상세가 %i 면 토스트로 안내하고 대화상자를 닫는다', async (status) => {
    const { ctl } = await openCloseReopen(status)
    expect(await screen.findByText(GONE)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    expect(ctl.calls).toBeGreaterThanOrEqual(2)
  })

  test('다시 열 때 상세가 500 이면 안내 없이 대화상자가 열린 채다', async () => {
    const { ctl } = await openCloseReopen(500)
    await waitFor(() => expect(ctl.calls).toBeGreaterThanOrEqual(2))
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    await settleAbsence()
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
  })

  test('대화상자에서 삭제를 마쳐도 「찾을 수 없거나」 토스트는 뜨지 않는다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1 })] })
    await openEvent(user, 'calendar-event-1')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-confirm-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-1')).not.toBeInTheDocument())
    await waitFor(() => expect(requests.deletes).toHaveLength(1))
    await settleAbsence()
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
  })

  // 리뷰 후속 1 — 같은 키에 남은 지난 열림의 404·403 은 재조회가 끝나기 전 첫 렌더에서부터 isError 여서,
  // 재조회가 200 으로 끝나기 전에 오류가 떠 있는 동안에 이미 창을 닫아버렸다.
  test('지난 열림의 캐시 오류만으로는 닫히지 않고, 이번 재조회가 성공하면 열린 채다 (WP-2791 리뷰 후속)', async () => {
    const { ctl, handler } = switchableDetail()
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '팀 회의' })] }, { handlers: [handler] })

    // 1번 열림: 정상(200) — 닫는다
    await openEvent(user, 'calendar-event-1')
    await waitFor(() => expect(ctl.calls).toBe(1))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    // 2번 열림: 서버가 404 — 안내 후 닫히고, 오류가 그 키에 남는다
    ctl.status = 404
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    expect(await screen.findByText(GONE)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    // 남은 안내 토스트가 3번의 단언과 섞이지 않게 먼저 없어진다(sonner 기본 4초)
    await waitFor(() => expect(screen.queryByText(GONE)).not.toBeInTheDocument(), { timeout: 6000 })

    // 3번 열림: 서버가 다시 200 — 남은 오류 때문에 재조회가 끝나기 전에 닫히면 안 된다
    ctl.status = 200
    vi.setSystemTime(new Date(NOW.getTime() + 60_000)) // 지난 열림의 오류 시각과 이번 열림을 가른다(고정 시계)
    const callsBeforeReopen = ctl.calls // 404 안내가 건낸 무효화 재조회까지 셀 수 있으므로 3번 열림분을 따로 센다
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(ctl.calls).toBeGreaterThanOrEqual(callsBeforeReopen + 1))
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    await settleAbsence()
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
  })

  // 리뷰 후속 2 — 창이 열려 있는 동안 내가 만든 변경(저장·참석자·RSVP) 뒤의 무효화 재조회도 같은 안내로 닫혔다.
  /** RSVP 거절을 마치는 순간 상세 조회가 status 로 바뀌는 초대 일정 시나리오 — 403·404 두 갈래가 공통으로 쓴다. */
  async function rsvpThenDetailGone(status: number) {
    // RSVP 성공·GONE 토스트를 재조회·닫힘 대기와 함께 보므로 수명을 무한으로 둬 sonner 4초 타이머와 경주하지 않게 한다
    toastLife.duration = Infinity
    const ctl = { detailStatus: 200, rsvp: 0 }
    // 초대받은 일정(내 캘린더 목록 밖) — 읽기 전용 상세가 열리고 RSVP 줄이 보인다
    const invited = calendarEvent({
      id: 1,
      calendarId: 77,
      calendarName: '초대받은 일정',
      myRole: 'ATTENDEE',
      myRsvpStatus: 'NEEDS_ACTION',
      attendees: [attendee('ATTENDEE', 1), attendee('ORGANIZER', 2)],
    })
    const handlers = [
      http.patch('/api/v1/calendar/events/:id/rsvp', () => {
        ctl.rsvp++
        // 내 응답을 받은 뒤 상세가 사라진(403: 권한 회수 / 404: 남이 지움) 상황 — 이어지는 상세 재조회가 실패한다
        ctl.detailStatus = status
        return new HttpResponse(null, { status: 204 })
      }),
      http.get('/api/v1/calendar/events/:id', () => {
        if (ctl.detailStatus !== 200) return HttpResponse.json({ message: 'x' }, { status: ctl.detailStatus })
        return HttpResponse.json(invited)
      }),
    ]
    const { user } = await renderCalendar({ events: [invited] }, { handlers })
    await openEvent(user, 'calendar-event-1')
    const rsvpRow = await screen.findByTestId('event-detail-rsvp')
    await user.click(within(rsvpRow).getByTestId('rsvp-btn-declined'))
    await waitFor(() => expect(ctl.rsvp).toBe(1))
    // RSVP 성공 토스트를 확인한다 — 수명을 무한으로 두어 이어지는 상세 재조회·대화상자 닫힘이 부하로 길어져도 남아 있다(WP-2892)
    expect(await screen.findByText('참석 여부를 업데이트했습니다')).toBeInTheDocument()
    return { user, ctl }
  }

  // RSVP 거절로 권한이 사라져 403 이 난 경우, 조작은 성공했는데 오류 안내가 뜨면 그 성공이 잘못된 것처럼 보인다.
  test('내 변경(RSVP) 직후 상세가 403 이면 「찾을 수 없거나」 안내 없이 닫힌다 (WP-2791 리뷰 후속)', async () => {
    await rsvpThenDetailGone(403)
    // 재조회가 403 으로 끝나면 창은 닫히되 「찾을 수 없거나」 안내는 뜨지 않는다(RSVP 성공 안내는 도우미가 이미 확인했다)
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await settleAbsence()
    expect(screen.queryByText(GONE)).not.toBeInTheDocument()
  })

  // 리뷰 후속 2 의 반대 갈래 — 내 변경으로 일정을 지울 수 없으므로(삭제는 확인 대화상자 경로가 open 을 먼저 끈다),
  // 열림 중에 난 404 는 남이 지운 것이다. 이유를 알리지 않고 닫히면 왜 사라졌는지 모른다 — 404 는 언제나 안내한다.
  test('내 변경 직후 상세가 404 면 「찾을 수 없거나」 안내하고 닫힌다 (WP-2791 리뷰 후속)', async () => {
    await rsvpThenDetailGone(404)
    // 대기 시간을 줄이려 GONE 토스트를 먼저 본다(수명은 도우미가 무한으로 두었다) — 닫힘 확인은 그 뒤에 한다
    expect(await screen.findByText(GONE)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })
})

// WP-2928 — 「표시 형식」(showAs): 알림 바로 아래 선택. 기본 「다른 용무 중」, 고르면 요청 본문 showAs 로 간다.
describe('표시 형식 (WP-2928)', () => {
  test('새 일정 창의 「표시 형식」은 알림 다음 행에 있고 기본 「다른 용무 중」이며 옵션 다섯 개가 정해진 순서다', async () => {
    const { user } = await openNew('점심')
    const select = screen.getByTestId('calendar-form-show-as')
    expect(screen.getByLabelText('표시 형식')).toBe(select)
    expect(select).toHaveTextContent('다른 용무 중')
    // 알림 바로 다음 칸 — 폼 칸(calendar-form-*)을 문서 순서로 늘어놓았을 때 이웃이다
    const ids = Array.from(screen.getByTestId('calendar-event-dialog').querySelectorAll('[data-testid^="calendar-form-"]')).map((el) => el.getAttribute('data-testid'))
    expect(ids.indexOf('calendar-form-show-as')).toBe(ids.indexOf('calendar-form-reminder') + 1)

    await user.click(select)
    const options = await screen.findAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['약속 없음', '다른 곳에서 작업 중', '미정', '다른 용무 중', '부재 중'])
  })

  test('「미정」을 골라 저장하면 POST 본문 showAs 가 tentative 다', async () => {
    const { user, requests } = await openNew('가제 회의')
    await pick(user, 'calendar-form-show-as', '미정')
    expect(screen.getByTestId('calendar-form-show-as')).toHaveTextContent('미정')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.posts).toHaveLength(1))
    expect(requests.posts[0]).toMatchObject({ showAs: 'tentative' })
  })

  test('고르지 않고 저장하면 POST 본문 showAs 는 busy 다', async () => {
    const { user, requests } = await openNew('기본값')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.posts).toHaveLength(1))
    expect(requests.posts[0]).toMatchObject({ showAs: 'busy' })
  })

  test('showAs 가 tentative 인 일정의 고치기 창에는 「미정」이 골라져 있고, 안 바꾸고 저장하면 showAs 를 싣지 않는다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '가제', showAs: 'tentative' })] })
    await openEvent(user, 'calendar-event-1')
    expect(await screen.findByTestId('calendar-form-show-as')).toHaveTextContent('미정')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    // 안 바꾼 표시 형식은 빼서 서버가 저장된 값을 지키고 Outlook 에도 되쓰지 않는다
    expect(requests.patches[0].body).not.toHaveProperty('showAs')
  })

  test('고치기 창에서 「부재 중」으로 바꿔 저장하면 PATCH 본문 showAs 가 oof 다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '가제', showAs: 'tentative' })] })
    await openEvent(user, 'calendar-event-1')
    await user.click(await screen.findByTestId('calendar-form-show-as'))
    await user.click(await screen.findByRole('option', { name: '부재 중' }))
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].body).toMatchObject({ showAs: 'oof' })
  })

  test('showAs 가 없는 옛 응답의 일정은 「다른 용무 중」으로 열리고 그대로 저장하면 showAs 를 싣지 않는다', async () => {
    const legacy = { ...calendarEvent({ id: 1, title: '옛 일정' }), showAs: undefined } as unknown as CalendarEvent
    const { user, requests } = await renderCalendar({ events: [legacy] })
    await openEvent(user, 'calendar-event-1')
    expect(await screen.findByTestId('calendar-form-show-as')).toHaveTextContent('다른 용무 중')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].body).not.toHaveProperty('showAs')
  })
})

// WP-3105 — 일정 창 제목은 다른 창과 같은 기본 다이얼로그 제목 스타일(18px 굵게)이어야 한다.
// 작은 회색 글씨로 되돌아가면 위계가 깨지므로 클래스로 고정한다 — 크기는 tailwind-merge 가 text-lg 하나만 남기니 text-lg 로, 색은 크기와 따로 남으니 text-muted-foreground 가 없는지로 본다.
describe('대화상자 제목 위계 (WP-3105)', () => {
  test('새 일정 창 제목 「새 일정」은 기본 제목 스타일이다', async () => {
    const { user } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-new-event'))
    const dialog = await screen.findByTestId('calendar-event-dialog')
    const heading = within(dialog).getByRole('heading', { name: '새 일정' })
    expect(heading).toHaveClass('text-lg', 'font-semibold')
    expect(heading).not.toHaveClass('text-muted-foreground')
  })

  // 조직자가 자기 일정을 누르면 보기 없이 바로 편집 창이 열린다(기존 편집 테스트와 같은 여는 방법).
  test('편집 창 제목 「일정 수정」도 기본 제목 스타일이다', async () => {
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '팀 회의' })] })
    const dialog = await openEvent(user, 'calendar-event-1')
    const heading = within(dialog).getByRole('heading', { name: '일정 수정' })
    expect(heading).toHaveClass('text-lg', 'font-semibold')
    expect(heading).not.toHaveClass('text-muted-foreground')
  })
})
