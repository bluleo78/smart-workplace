// 캘린더 화면(본문·사이드바) — 화면 컴포넌트 테스트(WP-966, WP-995).
// 브라우저 없이 판정되는 아래 동작을 e2e/pages/calendar/ 의 calendar.spec.ts·calendar-issue-due.spec.ts·calendar-realtime.spec.ts·
// calendar-sidebar.spec.ts·calendar-reset.spec.ts·calendar-containers.spec.ts 에서 옮겼다(issue-due·realtime·containers spec 은 전부 옮겨 지웠다):
// - 본문: 헤더 접근성 이름·보기 전환, 요일·오늘 강조 표기, 일정 색, 반복 회차 표시
// - 이슈 마감 오버레이(조회 범위·칸·이동), resource.changed 실시간 반영
// - 사이드바: 미니 달력(한국어·이동·선택·점), 표시 토글, 캘린더 목록·만들기, 케밥 메뉴(모든 일정 삭제·연동 캘린더 제약)
// 일정 만들기·수정·삭제와 일정 폼은 calendarEventDialog.test.tsx 가 본다(같은 화면을 두 파일로 나눠 한 파일이 1분 넘게 돌지 않게).
// 기하(칸 정렬·높이·배지 넘침·월 칸 넘침)·끌기·키보드 포커스·새로고침 뒤 유지·화면 배선 1건은 그 E2E 들이 태그를 달고 지킨다.
// 사이드바의 동작도 상태를 페이지가 쥐고 있어 CalendarPage 를 renderScreen 으로 띄운다(App·앱 셸 없이, calendarPageKit).
// 지금 = 2026-06-10 12:00 KST(vitest 는 TZ=Asia/Seoul).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { setAccessToken } from '@/api/client'
import { HeaderDensityProvider } from '@/components/layout/HeaderDensityContext'
import { useEventStream } from '@/hooks/useEventStream'
import { CalendarPage } from '@/pages/calendar/CalendarPage'
import { currentScreenContext, withScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { dueIssue, fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'
import { stubHeaderResize } from '@/test/kits/calendar/headerResize'
import { controllableEvents, resourceChangedFrame } from '@/test/kits/projects/issueDetailEvents'

import { calendar, calendarEvent, recurringCalendarEvent } from '../../../e2e/factories/calendar.factory'
import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'

fixClock()

// 반복 일정 — 마스터 id 와 6월 안의 주 단위 회차(월 보기에서 모두 보인다).
const MASTER_ID = 5
const OCC_DATES = ['2026-06-08T01:00:00Z', '2026-06-15T01:00:00Z', '2026-06-22T01:00:00Z']
const occTestId = (occ: string) => `calendar-event-${MASTER_ID}-${occ}`

describe('헤더·보기·표기', () => {
  // WP-2466 — 목록 보기 빈 상태의 「새 일정」은 사이드바 버튼과 같은 새 일정 창을 연다.
  test('목록 보기에 일정이 없으면 빈 상태의 「새 일정」이 새 일정 창을 연다 (WP-2466)', async () => {
    const { user } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const agenda = await screen.findByTestId('calendar-view-agenda')
    // 빈 상태는 일정 조회가 끝나야 보인다 — 불러오는 중에는 「없음」을 단정하지 않는다
    await user.click(await within(agenda).findByTestId('calendar-agenda-empty-new'))
    expect(await screen.findByTestId('calendar-event-dialog')).toBeInTheDocument()
  })

  // WP-2466 — 일정 조회가 실패하면 0건이 아니라 모르는 상태다. 빈 상태·「새 일정」 대신 달력 위 오류 띠만 보인다.
  test('목록 보기에서 일정 조회가 실패하면 빈 상태를 보이지 않는다 (WP-2466)', async () => {
    const { user } = await renderCalendar(
      {},
      { handlers: [http.get('/api/v1/calendar/events', () => new HttpResponse(null, { status: 500 }))] },
    )
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    expect(await screen.findByTestId('calendar-events-error')).toBeInTheDocument()
    expect(within(screen.getByTestId('calendar-view-agenda')).queryByTestId('calendar-agenda-empty')).toBeNull()
  })

  // WP-2466 리뷰 후속 — 이슈 마감 조회가 실패하면 마감 레이어를 켠 동안은 0건을 단정하지 않고, 레이어를 끄면 그리지 않는 데이터라 기다리지 않는다.
  test('이슈 마감 조회가 실패해도 마감 레이어를 끄면 목록 빈 상태가 보인다 (WP-2466)', async () => {
    const { user } = await renderCalendar(
      {},
      { handlers: [http.get('/api/v1/me/issues', () => new HttpResponse(null, { status: 500 }))] },
    )
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    expect(await screen.findByText('이슈 마감을 불러오지 못했습니다')).toBeInTheDocument()
    const agenda = screen.getByTestId('calendar-view-agenda')
    expect(within(agenda).queryByTestId('calendar-agenda-empty')).toBeNull()
    expect(within(agenda).queryByTestId('calendar-agenda-loading')).toBeNull()

    await user.click(screen.getByTestId('calendar-layer-issue-dues'))
    expect(await within(agenda).findByTestId('calendar-agenda-empty')).toBeInTheDocument()
    // 그리지 않는 데이터의 실패는 알리지 않는다
    expect(screen.queryByText('이슈 마감을 불러오지 못했습니다')).toBeNull()
  })

  // #818 — ‹ › 의 이름이 글리프만이면 무의미하고, 뷰 버튼의 선택 상태가 배경색으로만 보이던 회귀.
  test('이전/다음 버튼 이름이 보기 단위를 따르고 뷰 버튼이 aria-pressed 로 선택을 알린다 (#818)', async () => {
    const { user } = await renderCalendar()
    expect(screen.getByTestId('calendar-prev')).toHaveAccessibleName('이전 달')
    expect(screen.getByTestId('calendar-next')).toHaveAccessibleName('다음 달')
    expect(screen.getByTestId('calendar-view-month-btn')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('calendar-view-week-btn')).toHaveAttribute('aria-pressed', 'false')

    await user.click(screen.getByTestId('calendar-view-day-btn'))
    expect(screen.getByTestId('calendar-prev')).toHaveAccessibleName('이전 날')
    expect(screen.getByTestId('calendar-next')).toHaveAccessibleName('다음 날')
    expect(screen.getByTestId('calendar-view-day-btn')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('calendar-view-month-btn')).toHaveAttribute('aria-pressed', 'false')
  })

  // WP-3582 — 좁은 머리 줄에서는 보기 단추가 선택 상자로 접힌다. 고른 보기는 단추와 같은 길로 본문에 나오고 저장된다.
  test('좁은 머리 줄의 선택 상자로 고른 보기가 본문에 나오고 다시 열어도 남는다 (WP-3582)', async () => {
    const resize = stubHeaderResize()
    // 머리 줄 요소는 앱 셸의 HeaderDensityProvider 에 등록된다 — 폭을 재는 이 테스트에서만 감싼다.
    const page = () => (
      <HeaderDensityProvider>
        <CalendarPage />
      </HeaderDensityProvider>
    )
    const first = await renderCalendar({}, {}, page())
    resize(528)
    await first.user.click(screen.getByRole('combobox', { name: '보기 전환' }))
    await first.user.click(screen.getByRole('option', { name: '주' }))
    expect(await screen.findByTestId('calendar-view-week')).toBeInTheDocument()
    first.unmount()

    await renderCalendar({}, {}, page())
    expect(await screen.findByTestId('calendar-view-week')).toBeInTheDocument()
    resize(528)
    expect(screen.getByRole('combobox', { name: '보기 전환' })).toHaveTextContent('주')
  })

  // WP-3582 — 옆 패널이 여닫혀 배치가 바뀌어도(단추 ↔ 선택 상자) 보던 보기와 기간이 남고, 아래 줄의 이동 단추도 같은 일을 한다.
  test('머리 줄이 좁아졌다 넓어져도 보기와 기간이 그대로고, 아래 줄에서도 기간을 옮긴다 (WP-3582)', async () => {
    const resize = stubHeaderResize()
    const { user } = await renderCalendar(
      {},
      {},
      <HeaderDensityProvider>
        <CalendarPage />
      </HeaderDensityProvider>,
    )
    const title = () => within(screen.getByTestId('page-header')).getByRole('heading', { level: 1 })
    expect(title()).toHaveTextContent('2026년 6월')
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    // 제목은 연월뿐이라, 오늘로 되돌아가는 회귀가 드러나도록 달이 바뀔 때까지 옮긴다.
    for (let i = 0; i < 4; i++) await user.click(screen.getByTestId('calendar-next'))
    expect(title()).toHaveTextContent('2026년 7월')

    resize(528)
    expect(screen.getByTestId('calendar-header-view-select')).toHaveTextContent('주')
    expect(title()).toHaveTextContent('2026년 7월')

    resize(368)
    const toolbar = within(screen.getByTestId('calendar-header-toolbar'))
    await user.click(toolbar.getByTestId('calendar-today'))
    expect(title()).toHaveTextContent('2026년 6월')
    for (let i = 0; i < 4; i++) await user.click(toolbar.getByTestId('calendar-next'))
    expect(title()).toHaveTextContent('2026년 7월')
    for (let i = 0; i < 4; i++) await user.click(toolbar.getByTestId('calendar-prev'))
    expect(title()).toHaveTextContent('2026년 6월')

    resize(700)
    expect(screen.getByTestId('calendar-view-week-btn')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('calendar-header-toolbar')).toBeNull()
    expect(title()).toHaveTextContent('2026년 6월')
  })

  // WP-1909 — 캘린더 안 시각은 24시간 HH:mm 하나로. 일 보기 축·칩, 목록 행에 「오전/오후」·한 자리 시가 없다.
  test('자정 시작 일정이 일 보기 칩·시간 축과 목록 행에서 24시간 HH:mm 로 보인다 (WP-1909)', async () => {
    // 2026-06-10 00:00 KST = 06-09T15:00Z
    const { user } = await renderCalendar({
      events: [calendarEvent({ id: 1, title: '자정 일정', startsAt: '2026-06-09T15:00:00Z', endsAt: '2026-06-09T16:00:00Z' })],
    })
    await user.click(screen.getByTestId('calendar-view-day-btn'))
    const day = await screen.findByTestId('calendar-view-day')
    const chip = await within(day).findByTestId('calendar-event-1')
    expect(chip.textContent).toMatch(/^00:00 /)
    expect(chip).not.toHaveTextContent('오전')
    expect(within(day).getByText('00:00')).toBeInTheDocument()
    expect(within(day).getByText('13:00')).toBeInTheDocument()
    expect(day).not.toHaveTextContent(/오전|오후/)

    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const row = await within(await screen.findByTestId('calendar-view-agenda')).findByTestId('calendar-event-1')
    expect(row).toHaveTextContent('00:00')
    expect(row).not.toHaveTextContent('오전')
  })

  // #176 — date-fns 로케일이 빠지면 요일이 「Mon」 으로 나왔다. 목록·주·일 보기 날짜 머리 모두 한국어.
  test('목록·주·일 보기의 요일이 한국어로 표시된다 (#176)', async () => {
    vi.setSystemTime(new Date('2026-06-08T03:00:00Z')) // 2026-06-08 = 월요일
    const { user } = await renderCalendar({
      events: [calendarEvent({ id: 1, startsAt: '2026-06-08T01:00:00Z', endsAt: '2026-06-08T02:00:00Z' })],
    })
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const agenda = await screen.findByTestId('calendar-view-agenda')
    await within(agenda).findByText(/6\.8 \(월\)/)
    expect(agenda).not.toHaveTextContent(/Mon/)

    for (const v of ['week', 'day'] as const) {
      await user.click(screen.getByTestId(`calendar-view-${v}-btn`))
      const grid = await screen.findByTestId(`calendar-view-${v}`)
      expect(within(grid).getByText('6.8 (월)')).toBeInTheDocument()
      expect(grid).not.toHaveTextContent(/Mon/)
    }
  })

  // #257 — 주·일 보기에서 오늘 날짜 머리만 primary 배지로 강조한다.
  test('주·일 보기에서 오늘 날짜 머리만 primary 배지로 강조된다 (#257)', async () => {
    vi.setSystemTime(new Date('2026-06-16T03:00:00Z')) // 2026-06-16 = 화요일
    const { user } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    const week = await screen.findByTestId('calendar-view-week')
    const badge = within(week).getByTestId('calendar-today-badge')
    expect(badge).toHaveTextContent('6.16 (화)')
    expect(badge).toHaveClass('bg-primary')
    // 다른 날은 배지 없이 글자만
    expect(within(week).getByText('6.15 (월)')).not.toHaveClass('bg-primary')
    expect(within(week).getAllByTestId('calendar-today-badge')).toHaveLength(1)

    await user.click(screen.getByTestId('calendar-view-day-btn'))
    const day = await screen.findByTestId('calendar-view-day')
    expect(within(day).getByTestId('calendar-today-badge')).toHaveTextContent('6.16 (화)')
    expect(within(day).getByTestId('calendar-today-badge')).toHaveClass('bg-primary')
  })

  // WP-1557 — 주·일 보기 오늘 열에만 현재 시각 선(빨간 선 + 점)을 긋는다. 위치는 시·분 × 한 칸 높이(48px).
  // 스크롤 위치(처음 열 때 지금 시각 근처)는 jsdom 이 재현하지 못해 e2e calendar-now-line.spec.ts 가 본다.
  test('주·일 보기에서 오늘 열에만 현재 시각 선이 지금 위치에 보인다 (WP-1557)', async () => {
    vi.setSystemTime(new Date('2026-06-16T05:30:00Z')) // 2026-06-16(화) 14:30 KST
    const { user } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    const week = await screen.findByTestId('calendar-view-week')
    const lines = within(week).getAllByTestId('calendar-grid-now')
    expect(lines).toHaveLength(1)
    // 일~토 열 중 화요일(index 2) 열 안에만 있다
    const columns = within(week).getAllByTestId('calendar-day-column')
    expect(columns.findIndex((col) => col.contains(lines[0]))).toBe(2)
    expect(lines[0]).toHaveStyle({ top: `${14.5 * 48}px` })
    expect(lines[0]).toHaveAccessibleName('현재 시각')
    expect(lines[0]).toHaveAttribute('role', 'separator')

    // 오늘이 없는 다음 주에는 선이 없다
    await user.click(screen.getByTestId('calendar-next'))
    await waitFor(() => expect(within(week).getByText('6.23 (화)')).toBeInTheDocument())
    expect(within(week).queryByTestId('calendar-grid-now')).not.toBeInTheDocument()

    // 일 보기(오늘로 돌아와서)에도 있다
    await user.click(screen.getByTestId('calendar-prev'))
    await user.click(screen.getByTestId('calendar-view-day-btn'))
    const day = await screen.findByTestId('calendar-view-day')
    expect(within(day).getByTestId('calendar-grid-now')).toHaveStyle({ top: `${14.5 * 48}px` })
  })

  // 종일 일정 타임존(KST) — 다중일 종일 [6/8, 6/10) 은 8·9일을 덮는 막대 하나이고 배타적 끝인 10일엔 없다.
  // 주 보기 종일 행만 eventsOnDay 를 따로 부르는 호출부라 그 연결을 본다(규칙 자체는 lib/calendar.test 가 지킨다).
  test('주 보기 종일 행 — 다중일 종일 일정이 걸친 날 범위의 막대 하나로 표시된다 (WP-3024)', async () => {
    const { user } = await renderCalendar({
      events: [
        calendarEvent({ id: 1, title: '워크숍', allDay: true, startsAt: '2026-06-08T00:00:00Z', endsAt: '2026-06-10T00:00:00Z' }),
      ],
    })
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    await screen.findByTestId('calendar-view-week')
    // 날마다 칩 둘이 아니라 이틀(6/8·6/9)에 걸친 막대 하나다.
    const bar = await screen.findByTestId('calendar-event-1')
    expect(screen.getAllByTestId('calendar-event-1')).toHaveLength(1)
    expect(bar).toHaveTextContent('워크숍')
    expect(bar.style.gridColumn).toMatch(/ \/ span 2$/)
  })

  // (기대 라벨은 vitest TZ=Asia/Seoul 에 의존한다)
  // WP-1910 — 여러 날 시간 일정은 조각마다 그날에 맞는 라벨(시작일 시작 시각·중간 「M/d부터」·마지막 「~끝 시각」).
  test('주 보기 — 여러 날 시간 일정 조각은 시작일에만 시작 시각을 붙인다 (WP-1910)', async () => {
    const { user } = await renderCalendar({
      events: [calendarEvent({ id: 1, title: '부산 출장', allDay: false, startsAt: '2026-06-08T00:00:00Z', endsAt: '2026-06-10T09:00:00Z' })],
    })
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    await screen.findByTestId('calendar-view-week')
    await waitFor(() => expect(screen.getAllByTestId('calendar-event-1')).toHaveLength(3))
    expect(screen.getAllByTestId('calendar-event-1').map((b) => b.textContent)).toEqual([
      '09:00 부산 출장', '6/8부터 부산 출장', '~18:00 부산 출장',
    ])
  })

  // WP-952 — 일정 색 = 직접 고른 색 › 첫 태그 색 › 캘린더 색. 남은 태그 색은 블록 앞 작은 점.
  test('태그가 붙은 일정은 월·주 보기에서 첫 태그 색으로 칠하고, 직접 고른 색이 먼저다 (WP-952)', async () => {
    const tag = (id: number, name: string, color: string) => ({ id, name, color })
    const { user } = await renderCalendar({
      events: [
        calendarEvent({ id: 1, title: '고객 미팅', tags: [tag(1, '고객', 'amber'), tag(2, '전사', 'violet')] }),
        calendarEvent({ id: 2, title: '직접 색 고른 일정', startsAt: '2026-06-10T04:00:00Z', endsAt: '2026-06-10T05:00:00Z', color: 'red', effectiveColor: 'red', tags: [tag(1, '고객', 'amber')] }),
        calendarEvent({ id: 3, title: '태그 없는 일정', startsAt: '2026-06-10T06:00:00Z', endsAt: '2026-06-10T07:00:00Z' }),
      ],
    })
    const chip = (id: number) => screen.getAllByTestId(`calendar-event-${id}`)[0]
    await screen.findByTestId('calendar-event-1')
    expect(chip(1).className).toMatch(/bg-amber-700/)
    const dots = within(chip(1)).getByTestId('calendar-event-extra-tags').querySelectorAll('span')
    expect(dots).toHaveLength(1)
    expect(dots[0].className).toMatch(/bg-violet-500/)
    expect(chip(2).className).toMatch(/bg-red-/)
    expect(within(chip(2)).queryByTestId('calendar-event-extra-tags')).not.toBeInTheDocument()
    expect(chip(3).className).toMatch(/bg-blue-600/)

    await user.click(screen.getByTestId('calendar-view-week-btn'))
    await screen.findByTestId('calendar-view-week')
    expect(chip(1).className).toMatch(/bg-amber-700/)
    expect(chip(2).className).toMatch(/bg-red-/)
    expect(chip(3).className).toMatch(/bg-blue-600/)
  })

  // #111·#174 — 마스터 id 를 공유하는 회차가 각자 고유 testid(복합 키)로 월·목록 보기에 모두 그려진다.
  test('반복 일정의 회차가 월·목록 보기에 각자 표시된다 (#111·#174)', async () => {
    const { user } = await renderCalendar({ events: recurringCalendarEvent(MASTER_ID, OCC_DATES) })
    for (const occ of OCC_DATES) expect(await screen.findByTestId(occTestId(occ))).toBeInTheDocument()

    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const agenda = await screen.findByTestId('calendar-view-agenda')
    for (const occ of OCC_DATES) expect(within(agenda).getByTestId(occTestId(occ))).toBeInTheDocument()
  })
})

describe('월 보기 「+N」 (WP-1139)', () => {
  // 「+N」이 클릭 처리 없는 글자라 누르면 칸의 「새 일정」이 열리고, 숨은 일정은 월 보기에서 볼 길이 없었다.
  // jsdom 은 칸 높이가 0 이라 측정 전 값(3건)만 칸에 그린다 — 5건이면 「+2」.
  const DAY = '2026-06-12'
  const dayEvents = [1, 2, 3, 4, 5].map((n) =>
    calendarEvent({ id: n, title: `일정 ${n}`, startsAt: `2026-06-12T0${n}:00:00Z`, endsAt: `2026-06-12T0${n}:30:00Z` }),
  )

  test('「+2」는 버튼이고, 누르면 새 일정 창 대신 그날 일정 전체를 보이며, 고르면 그 일정을 연다', async () => {
    const { user } = await renderCalendar({ events: dayEvents })
    const more = await screen.findByTestId(`calendar-more-${DAY}`)
    expect(more).toHaveRole('button')
    expect(more).toHaveTextContent('+2')
    expect(more).toHaveAccessibleName('6월 12일 일정 2개 더 보기')

    await user.click(more)
    const popover = await screen.findByTestId(`calendar-more-popover-${DAY}`)
    expect(within(popover).getByText('6월 12일 일정 5개')).toBeInTheDocument()
    expect(within(popover).getAllByRole('button').map((b) => b.textContent)).toEqual(['일정 1', '일정 2', '일정 3', '일정 4', '일정 5'])
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()

    // 칸에 없던 일정을 팝오버에서 고르면 팝오버가 닫히고 그 일정이 열린다(새 일정 창이 아니다).
    await user.click(within(popover).getByTestId('calendar-more-event-5'))
    await screen.findByTestId('calendar-event-dialog')
    expect(screen.getByTestId('calendar-form-title')).toHaveValue('일정 5')
    await waitFor(() => expect(screen.queryByTestId(`calendar-more-popover-${DAY}`)).not.toBeInTheDocument())
  })

  // WP-1541 — 마감 이슈가 한 날에 몰리면 칸이 늘어 6주가 화면 밖으로 밀렸다. 마감도 일정과 합쳐 칸 높이만큼만 채우고 「+N」 로 모은다.
  test('마감 이슈가 몰린 날은 마감도 「+N」에 들어가고, 팝오버에서 마감 이슈를 누르면 그 이슈가 열린다 (WP-1541)', async () => {
    const issues = [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
      createIssue({ id: 100 + n, projectKey: 'WP', number: 100 + n, title: `마감 ${n}`, status: 'IN_PROGRESS', dueDate: DAY }),
    )
    const { user, location } = await renderCalendar({ events: [dayEvents[0]], issues })
    const more = await screen.findByTestId(`calendar-more-${DAY}`)
    const cell = screen.getByTestId(`calendar-cell-${DAY}`)
    // 측정 전 3건 = 일정 1 + 마감 2, 나머지 6건이 「+6」
    expect(within(cell).getAllByTestId(/^calendar-issue-due-/)).toHaveLength(2)
    expect(more).toHaveTextContent('+6')
    expect(more).toHaveAccessibleName('6월 12일 일정·마감 이슈 6개 더 보기')

    await user.click(more)
    const popover = await screen.findByTestId(`calendar-more-popover-${DAY}`)
    expect(within(popover).getByText('6월 12일 일정 1개 · 마감 이슈 8개')).toBeInTheDocument()
    expect(within(popover).getAllByTestId(/^calendar-issue-due-/)).toHaveLength(8)

    await user.click(within(popover).getByTestId('calendar-issue-due-103'))
    await waitFor(() => expect(screen.queryByTestId(`calendar-more-popover-${DAY}`)).not.toBeInTheDocument())
    expect(location()).toBe('/projects/WP/issues/103')
  })
})

describe('이슈 마감 오버레이 (#109)', () => {
  // 조회 범위(assignee=me·dueFrom·dueTo)가 빠지면 가시 범위 밖·전체가 섞여도 화면은 멀쩡해 보인다 — 쿼리를 직접 본다.
  test('내 이슈 마감이 그 날 칸에만 칩으로 보이고, 조회는 보이는 범위로 하며, 누르면 이슈로 간다', async () => {
    const { user, requests, location } = await renderCalendar({ issues: [dueIssue()] })
    const cell = screen.getByTestId('calendar-cell-2026-06-12')
    const chip = await within(cell).findByTestId('calendar-issue-due-7')
    expect(chip).toHaveTextContent('로그인 버그')
    // 날짜 매칭 회귀(모든 칸에 렌더) 방지 + 일정 칩과 구분
    expect(screen.getAllByTestId('calendar-issue-due-7')).toHaveLength(1)
    expect(screen.queryByTestId('calendar-event-7')).not.toBeInTheDocument()

    const q = requests.meIssues[0]
    expect(q.get('assignee')).toBe('me')
    const dueFrom = q.get('dueFrom') ?? ''
    const dueTo = q.get('dueTo') ?? ''
    expect(dueFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(dueTo).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(dueFrom <= '2026-06-12' && '2026-06-12' <= dueTo).toBe(true)

    await user.click(chip)
    expect(location()).toBe('/projects/WP/issues/42')
  })

  // 주 보기 종일 줄·목록 보기는 월 보기와 다른 렌더 경로라 따로 본다.
  test('주 보기 종일 줄과 목록 보기에도 마감 이슈가 보인다', async () => {
    const { user } = await renderCalendar({
      issues: [dueIssue()],
      events: [calendarEvent({ id: 1, title: '팀 회의', startsAt: '2026-06-11T01:00:00Z', endsAt: '2026-06-11T02:00:00Z' })],
    })
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    const week = await screen.findByTestId('calendar-view-week')
    expect(await within(week).findByTestId('calendar-issue-due-7')).toHaveTextContent('로그인 버그')

    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const agenda = await screen.findByTestId('calendar-view-agenda')
    expect(within(agenda).getByTestId('calendar-event-1')).toBeInTheDocument()
    const dueRow = within(agenda).getByTestId('calendar-issue-due-7')
    expect(dueRow).toHaveTextContent('마감')
    expect(dueRow).toHaveTextContent('WP-42')
  })
})

describe('일정 변경 실시간 반영 (WP-61)', () => {
  // 통합 SSE 는 앱 셸(AppLayout)이 구독한다 — 화면만 띄우므로 같은 훅(useEventStream)을 곁에 붙여 프레임 → 무효화 → 재조회를 본다.
  // 스트림은 액세스 토큰이 있어야 연결하고, 연결될 때 생성 중 AI 대화를 다시 맞추려 /ai/chat/active 를 부른다.
  function Streamed() {
    useEventStream(1)
    return <CalendarPage />
  }
  afterEach(() => setAccessToken(null))

  async function renderStreamed(events: ReturnType<typeof calendarEvent>[]) {
    setAccessToken('test-token')
    const sse = controllableEvents()
    const view = await renderCalendar(
      { events },
      { handlers: [sse.handler, http.get('/api/v1/ai/chat/active', () => HttpResponse.json({ items: [], limit: 3 }))] },
      <Streamed />,
    )
    return { ...view, sse }
  }

  test('서버에서 만든 일정이 새로고침 없이 나타난다', async () => {
    const { state, sse } = await renderStreamed([calendarEvent({ id: 1, title: '주간 회의' })])
    expect(await screen.findByTestId('calendar-event-1')).toHaveTextContent('주간 회의')
    expect(screen.queryByText('AI 가 잡은 미팅')).not.toBeInTheDocument()

    state.events = [...state.events, calendarEvent({ id: 77, title: 'AI 가 잡은 미팅', startsAt: '2026-06-11T01:00:00Z', endsAt: '2026-06-11T02:00:00Z' })]
    await sse.push(resourceChangedFrame({ resource: 'calendar-event', op: 'created', scopeType: 'USER', scopeId: 1, ids: [77], actorId: 99 }))
    expect(await screen.findByTestId('calendar-event-77')).toHaveTextContent('AI 가 잡은 미팅')
  })

  test('서버에서 지운 일정이 화면에서 사라진다', async () => {
    const { state, sse } = await renderStreamed([
      calendarEvent({ id: 1, title: '주간 회의' }),
      calendarEvent({ id: 2, title: '삭제될 회의' }),
    ])
    expect(await screen.findByTestId('calendar-event-2')).toHaveTextContent('삭제될 회의')
    state.events = state.events.filter((e) => e.id !== 2)
    await sse.push(resourceChangedFrame({ resource: 'calendar-event', op: 'deleted', scopeType: 'USER', scopeId: 1, ids: [2], actorId: 99 }))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-2')).not.toBeInTheDocument())
    expect(screen.getByTestId('calendar-event-1')).toBeInTheDocument()
  })
})

// ─── 사이드바 ───

// 로컬 기본(1) + 로컬 업무(2) + M365 연동 쓰기 가능(10, accountEmail 보유)
const LOCAL_AND_LINKED = [
  calendar({ id: 1, name: 'Works 캘린더', isDefault: true }),
  calendar({ id: 2, name: '업무', isDefault: false }),
  calendar({ id: 10, name: 'Calendar', isDefault: false, isReadOnly: false, accountEmail: 'me@iacloud.kr', provider: 'M365_GRAPH' }),
]

const mini = () => screen.getByTestId('calendar-mini')
/** 미니 달력의 그 날 칸(<td data-day=ISO>). */
const miniDay = (iso: string) => mini().querySelector(`[data-day="${iso}"]`) as HTMLElement

describe('미니 달력', () => {
  // #652 — 래퍼 기본 locale={ko} 가 빠지면 「Su Mo Tu」, #793 — 이동 버튼 이름이 영문 기본값.
  test('요일 머리·캡션이 한국어이고 이전/다음 달 버튼·이동 영역 이름도 한국어다 (#652·#793·WP-1548)', async () => {
    await renderCalendar()
    expect(mini()).toHaveTextContent('2026년 6월')
    for (const d of ['일', '월', '화']) expect(mini()).toHaveTextContent(d)
    expect(mini()).not.toHaveTextContent('Su')
    expect(mini()).not.toHaveTextContent('Mo')
    expect(within(mini()).getByRole('button', { name: '이전 달' })).toBeInTheDocument()
    expect(within(mini()).getByRole('button', { name: '다음 달' })).toBeInTheDocument()
    expect(within(mini()).queryByRole('button', { name: /previous month|next month/i })).not.toBeInTheDocument()
    // WP-1548 — 이동 버튼을 감싼 <nav> 랜드마크 이름이 영문 기본값 「Navigation bar」였다.
    expect(within(mini()).getByRole('navigation', { name: '달력 이동' })).toBeInTheDocument()
    expect(within(mini()).queryByRole('navigation', { name: /navigation bar/i })).not.toBeInTheDocument()
  })

  // WP-3033 — CalendarPage 가 작은 달력 범위로 부른 공휴일이 사이드바 미니 달력에 닿는다(색 modifier + 버튼 이름).
  test('공휴일 조회 결과가 사이드바 미니 달력 날짜 버튼 이름에 실린다 (WP-3033)', async () => {
    await renderCalendar(
      {},
      { handlers: [http.get('/api/v1/calendar/holidays', () => HttpResponse.json([{ date: '2026-06-03', name: '전국동시지방선거' }]))] },
    )
    const btn = await within(mini()).findByRole('button', { name: '2026년 6월 3일 수요일 전국동시지방선거' })
    expect(btn.closest('td')?.className).toContain('text-destructive-text')
  })

  // WP-3075 리뷰 — 공휴일 이름(WP-3033)과 오늘·선택됨이 한 이름에 함께 붙는다(「날짜 공휴일, 오늘, 선택됨」).
  test('공휴일이면서 오늘·고른 날인 날짜 단추 이름에 공휴일·오늘·선택됨이 모두 붙는다 (WP-3075)', async () => {
    const { user } = await renderCalendar(
      {},
      {
        handlers: [
          http.get('/api/v1/calendar/holidays', () =>
            HttpResponse.json([
              { date: '2026-06-10', name: '테스트공휴일' },
              { date: '2026-06-03', name: '전국동시지방선거' },
            ]),
          ),
        ],
      },
    )
    // 처음엔 오늘(6/10)이 곧 고른 날이다.
    expect(await within(mini()).findByRole('button', { name: '2026년 6월 10일 수요일 테스트공휴일, 오늘, 선택됨' })).toBeInTheDocument()
    // 다른 공휴일을 고르면 그 날은 「공휴일, 선택됨」, 오늘은 「공휴일, 오늘」.
    await user.click(within(mini()).getByRole('button', { name: '2026년 6월 3일 수요일 전국동시지방선거' }))
    expect(await within(mini()).findByRole('button', { name: '2026년 6월 3일 수요일 전국동시지방선거, 선택됨' })).toBeInTheDocument()
    expect(within(mini()).getByRole('button', { name: '2026년 6월 10일 수요일 테스트공휴일, 오늘' })).toBeInTheDocument()
  })

  test('미니 달력과 본문 날짜가 양방향으로 따라간다', async () => {
    const { user } = await renderCalendar()
    expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 6월')
    // 미니 → 본문
    await user.click(within(mini()).getByRole('button', { name: '다음 달' }))
    expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 7월')
    expect(mini()).toHaveTextContent('2026년 7월')
    // 본문 → 미니
    await user.click(screen.getByTestId('calendar-today'))
    expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 6월')
    expect(mini()).toHaveTextContent('2026년 6월')
  })

  test('미니 달력에서 날짜를 고르면 선택 표시되고 본문 기준일이 그 날로 바뀐다', async () => {
    const { user } = await renderCalendar()
    await user.click(within(miniDay('2026-06-20')).getByRole('button'))
    await waitFor(() => expect(within(miniDay('2026-06-20')).getByRole('button')).toHaveAttribute('data-selected-single', 'true'))
    await user.click(screen.getByTestId('calendar-view-day-btn'))
    expect(await screen.findByTestId('calendar-view-day')).toHaveTextContent('6.20')
  })

  // WP-3075 — 날짜 단추 이름이 날짜만이면 스크린리더가 오늘·고른 날을 알리지 못한다. 순서는 「날짜, 오늘, 선택됨」 고정.
  test('날짜 단추 이름에 오늘·선택됨이 붙는다 — 오늘이 고른 날이면 「, 오늘, 선택됨」 (WP-3075)', async () => {
    const { user } = await renderCalendar()
    // 처음엔 오늘(6/10)이 곧 고른 날(anchor)이다.
    expect(within(mini()).getByRole('button', { name: '2026년 6월 10일 수요일, 오늘, 선택됨' })).toBeInTheDocument()
    // 다른 날은 날짜만.
    expect(within(mini()).getByRole('button', { name: '2026년 6월 15일 월요일' })).toBeInTheDocument()
    // 6/20 을 고르면 그 날은 「, 선택됨」, 오늘은 「, 오늘」만 남는다.
    await user.click(within(mini()).getByRole('button', { name: '2026년 6월 20일 토요일' }))
    expect(await within(mini()).findByRole('button', { name: '2026년 6월 20일 토요일, 선택됨' })).toBeInTheDocument()
    expect(within(mini()).getByRole('button', { name: '2026년 6월 10일 수요일, 오늘' })).toBeInTheDocument()
  })

  test('일정·마감이 있는 날에만 점을 찍는다', async () => {
    await renderCalendar({
      events: [calendarEvent({ id: 1, calendarId: 1, startsAt: '2026-06-11T01:00:00Z', endsAt: '2026-06-11T02:00:00Z' })],
      issues: [dueIssue('2026-06-13')],
    })
    await waitFor(() => expect(miniDay('2026-06-11').className).toMatch(/day-has-items/))
    await waitFor(() => expect(miniDay('2026-06-13').className).toMatch(/day-has-items/))
    expect(miniDay('2026-06-15').className).not.toMatch(/day-has-items/)
  })
})

// 토글별 표시 규칙은 lib/calendar.test(isEventVisible·markedDays)가 지키고, 여기선 세 토글이 그리드에 이어지는지 본다.
test('표시 토글로 이슈 마감·초대받은 일정·캘린더별 일정을 끄고 켠다', async () => {
  const { user } = await renderCalendar({
    events: [
      calendarEvent({ id: 1, title: '팀 회의', calendarId: 1, startsAt: '2026-06-11T01:00:00Z', endsAt: '2026-06-11T02:00:00Z' }),
      // 내 캘린더가 아닌(초대받은) 일정
      calendarEvent({ id: 2, title: '초대 일정', calendarId: 99, startsAt: '2026-06-11T03:00:00Z', endsAt: '2026-06-11T04:00:00Z' }),
    ],
    issues: [dueIssue('2026-06-11')],
  })
  expect(await screen.findByTestId('calendar-event-1')).toBeInTheDocument()
  expect(await screen.findByTestId('calendar-issue-due-7')).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: '캘린더 표시: Works 캘린더' })).toBeInTheDocument()

  await user.click(screen.getByTestId('calendar-layer-issue-dues'))
  expect(screen.queryByTestId('calendar-issue-due-7')).not.toBeInTheDocument()
  expect(screen.getByTestId('calendar-event-1')).toBeInTheDocument()

  expect(screen.getByTestId('calendar-event-2')).toBeInTheDocument()
  await user.click(screen.getByTestId('calendar-layer-invited'))
  expect(screen.queryByTestId('calendar-event-2')).not.toBeInTheDocument()
  expect(screen.getByTestId('calendar-event-1')).toBeInTheDocument()

  await user.click(screen.getByTestId('calendar-toggle-1'))
  expect(screen.queryByTestId('calendar-event-1')).not.toBeInTheDocument()
})

describe('캘린더 관리', () => {
  /** 케밥 메뉴를 연다(호버 없이도 누를 수 있다 — 보이는지는 E2E @input·@layout 몫). */
  async function openMenu(user: { click: (el: Element) => Promise<void> }, id: number) {
    await user.click(screen.getByTestId(`calendar-menu-${id}`))
    await screen.findByTestId(`calendar-edit-${id}`)
  }

  // WP-687 — 이름은 서버 상한(100자)까지만 들어간다. 저장하면 { name, color } 로 POST 하고 목록이 새로 불린다.
  test('캘린더 목록이 보이고, ＋ 로 이름·색을 골라 만들면 POST 뒤 목록에 나타난다', async () => {
    const { user, requests } = await renderCalendar({
      calendars: [calendar({ id: 1, name: 'Works 캘린더', color: 'blue', isDefault: true }), calendar({ id: 2, name: '업무', color: 'green', isDefault: false })],
    })
    expect(screen.getByTestId('calendar-list-item-1')).toHaveTextContent('Works 캘린더')
    expect(screen.getByTestId('calendar-list-item-2')).toHaveTextContent('업무')

    await user.click(screen.getByTestId('calendar-add'))
    const name = (await screen.findByTestId('calendar-edit-name')) as HTMLInputElement
    expect(name).toHaveAttribute('maxLength', '100')
    await user.click(name)
    await user.paste('가'.repeat(101))
    expect(name.value).toBe('가'.repeat(100))
    await user.clear(name)
    await user.paste('개인')
    await user.click(screen.getByTestId('calendar-color-green'))
    await user.click(screen.getByTestId('calendar-edit-submit'))

    await waitFor(() => expect(requests.calendarPosts).toHaveLength(1))
    expect(requests.calendarPosts[0]).toMatchObject({ name: '개인', color: 'green' })
    await waitFor(() => expect(screen.queryByTestId('calendar-edit-dialog')).not.toBeInTheDocument())
    expect(await screen.findByTestId('calendar-list-item-99')).toHaveTextContent('개인')
  })

  // WP-1623 — 만들기가 실패하면 토스트로 알리고 창을 남긴다. 그 자리에서 Enter 로 다시 보내면 만들어지고 창이 닫힌다.
  test('캘린더 만들기가 실패하면 토스트를 띄우고 창이 남아, 다시 Enter 로 만들 수 있다', async () => {
    let failOnce = true
    const { user, requests } = await renderCalendar(
      {},
      {
        handlers: [
          http.post('/api/v1/calendars', () => {
            if (!failOnce) return undefined
            failOnce = false
            return new HttpResponse(null, { status: 500 })
          }),
        ],
      },
    )
    await user.click(screen.getByTestId('calendar-add'))
    await user.click(await screen.findByTestId('calendar-edit-name'))
    await user.paste('개인')
    await user.keyboard('{Enter}')

    expect(await screen.findByText('캘린더를 추가하지 못했습니다')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-edit-dialog')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('calendar-edit-submit')).toBeEnabled())

    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('calendar-edit-dialog')).not.toBeInTheDocument())
    expect(requests.calendarPosts).toEqual([{ name: '개인', color: 'blue' }])
    expect(await screen.findByTestId('calendar-list-item-99')).toHaveTextContent('개인')
  })

  // 확인하면 리셋 POST 뒤 일정 목록이 무효화돼 다시 불린다(무효화 키 회귀 가드).
  test('로컬 캘린더 케밥 「모든 일정 삭제」 → 확인하면 POST .../reset 하고 일정을 다시 불러온다', async () => {
    const { user, requests } = await renderCalendar({ calendars: LOCAL_AND_LINKED })
    await waitFor(() => expect(requests.eventLists).toBeGreaterThan(0))
    await openMenu(user, 1)
    await user.click(screen.getByTestId('calendar-reset-1'))
    expect(await screen.findByTestId('calendar-reset-confirm')).toHaveTextContent('Works 캘린더의 모든 일정을 영구 삭제합니다')
    const before = requests.eventLists
    await user.click(screen.getByTestId('calendar-reset-confirm-submit'))
    await waitFor(() => expect(requests.resets).toEqual([1]))
    await waitFor(() => expect(requests.eventLists).toBeGreaterThan(before))
  })

  // WP-2466 리뷰 후속 — 받은 데이터(빈 목록)가 있는 채 다시 조회가 실패해도 그 데이터로 그린 빈 상태는 남는다(통째로 비지 않는다).
  test('목록 보기에서 다시 조회가 실패해도 이미 받은 빈 목록의 빈 상태가 남는다 (WP-2466)', async () => {
    // 리셋 확인을 누르기 전까지는 빈 목록, 그 뒤 다시 부르면 실패
    let failFromNow = false
    let failedCalls = 0
    const { user } = await renderCalendar(
      { calendars: LOCAL_AND_LINKED },
      {
        handlers: [
          http.get('/api/v1/calendar/events', () => {
            if (!failFromNow) return HttpResponse.json([])
            failedCalls++
            return new HttpResponse(null, { status: 500 })
          }),
        ],
      },
    )
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    const agenda = await screen.findByTestId('calendar-view-agenda')
    expect(await within(agenda).findByTestId('calendar-agenda-empty')).toBeInTheDocument()

    // 「모든 일정 삭제」가 일정 목록을 무효화해 같은 기간을 다시 부른다 — 이번엔 실패
    await openMenu(user, 1)
    await user.click(screen.getByTestId('calendar-reset-1'))
    const submit = await screen.findByTestId('calendar-reset-confirm-submit')
    failFromNow = true
    await user.click(submit)
    await waitFor(() => expect(failedCalls).toBeGreaterThan(0))
    await waitFor(() => expect(screen.queryByTestId('calendar-reset-confirm')).not.toBeInTheDocument())
    expect(within(screen.getByTestId('calendar-view-agenda')).getByTestId('calendar-agenda-empty')).toBeInTheDocument()
  })

  // #608 — 연동 캘린더를 로컬에서 지우면 동기화가 다시 만들어 고아 데이터가 생긴다. 일괄 삭제·삭제 버튼을 감추고 이름 경고를 보인다.
  test('연동 캘린더는 케밥에 「모든 일정 삭제」가 없고, 편집 대화상자에 삭제 버튼 대신 이름 경고가 있다 (#608)', async () => {
    const { user } = await renderCalendar({ calendars: LOCAL_AND_LINKED })
    await openMenu(user, 10)
    expect(screen.queryByTestId('calendar-reset-10')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('calendar-edit-10'))
    const dialog = await screen.findByTestId('calendar-edit-dialog')
    expect(screen.getByTestId('calendar-edit-name')).toHaveValue('Calendar')
    expect(screen.getByTestId('calendar-edit-external-warning')).toHaveTextContent('실제 계정 캘린더명과 동기화되지 않습니다')
    expect(within(dialog).queryByRole('button', { name: '삭제' })).not.toBeInTheDocument()
  })

  test('로컬(기본 아닌) 캘린더 편집 대화상자에는 삭제 버튼이 있고 외부 경고가 없다 (#608 회귀)', async () => {
    const { user } = await renderCalendar({ calendars: LOCAL_AND_LINKED })
    await openMenu(user, 2)
    await user.click(screen.getByTestId('calendar-edit-2'))
    const dialog = await screen.findByTestId('calendar-edit-dialog')
    expect(screen.queryByTestId('calendar-edit-external-warning')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeInTheDocument()
  })
})

// 작업주 보기(WP-1815) — 월~금 5열. 조회 범위(from/to)는 calendarPageKit 이 요청 파라미터를 기록하지 않아
// 여기서는 값을 보지 않고(lib/calendar.test.ts 가 본다), 「주」와 조회를 공유하는지는 목록 조회 횟수로 본다.
describe('작업주 보기 (WP-1815)', () => {
  // 기준일 = 2026-11-18(수) 12:00 KST. 그 주 월~금은 11.16~11.20, 토는 11.21.
  const WED = '2026-11-18T03:00:00Z'
  const headers = (grid: HTMLElement) => within(grid).getAllByTestId('calendar-day-header').map((h) => h.textContent)

  test('보기 탭 순서가 월·작업주·주·일·목록이다', async () => {
    vi.setSystemTime(new Date(WED))
    await renderCalendar()
    const names = ['month', 'workweek', 'week', 'day', 'agenda'].map((k) => screen.getByTestId(`calendar-view-${k}-btn`).textContent)
    expect(names).toEqual(['월', '작업주', '주', '일', '목록'])
    // DOM 순서도 같아야 한다 — 버튼 줄 안에서 월 다음이 작업주.
    const buttons = screen.getAllByTestId(/^calendar-view-.*-btn$/).map((b) => b.textContent)
    expect(buttons).toEqual(['월', '작업주', '주', '일', '목록'])
  })

  test('월~금 5열만 그리고 토요일 일정은 주 보기에서만, 금~월 종일 일정은 금요일 칸에 보인다', async () => {
    vi.setSystemTime(new Date(WED))
    const { user } = await renderCalendar({
      events: [
        calendarEvent({ id: 1, title: '토요일 행사', startsAt: '2026-11-21T01:00:00Z', endsAt: '2026-11-21T02:00:00Z' }),
        calendarEvent({ id: 2, title: '금월 연휴', allDay: true, startsAt: '2026-11-19T15:00:00Z', endsAt: '2026-11-23T15:00:00Z' }),
      ],
    })
    await user.click(screen.getByTestId('calendar-view-workweek-btn'))
    const grid = await screen.findByTestId('calendar-view-workweek')
    expect(headers(grid)).toEqual(['11.16 (월)', '11.17 (화)', '11.18 (수)', '11.19 (목)', '11.20 (금)'])
    // 금~월 종일 일정은 작업주에서 금요일(11.20) 하나만 덮는 막대이고 뒤로 이어짐 표시가 붙는다(토·일 칸은 없다, WP-3024).
    const bar = await within(grid).findByTestId('calendar-event-2')
    expect(bar.style.gridColumn).toBe('5 / span 1')
    expect(bar).toHaveAttribute('data-continues-after', 'true')
    expect(within(grid).queryByTestId('calendar-event-1')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('calendar-view-week-btn'))
    const week = await screen.findByTestId('calendar-view-week')
    expect(await within(week).findByTestId('calendar-event-1')).toBeInTheDocument()
  })

  test('이전·다음은 한 주씩 옮긴다', async () => {
    vi.setSystemTime(new Date(WED))
    const { user } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-view-workweek-btn'))
    expect(screen.getByTestId('calendar-prev')).toHaveAccessibleName('이전 주')
    expect(screen.getByTestId('calendar-next')).toHaveAccessibleName('다음 주')
    await user.click(screen.getByTestId('calendar-next'))
    expect(headers(await screen.findByTestId('calendar-view-workweek'))[0]).toBe('11.23 (월)')
    await user.click(screen.getByTestId('calendar-prev'))
    await user.click(screen.getByTestId('calendar-prev'))
    expect(headers(screen.getByTestId('calendar-view-workweek'))[0]).toBe('11.9 (월)')
  })

  test('토요일에 열면 지난 월~금, 일요일에 열면 다가오는 월~금이 보인다', async () => {
    vi.setSystemTime(new Date('2026-11-21T03:00:00Z')) // 토
    const sat = await renderCalendar()
    await sat.user.click(screen.getByTestId('calendar-view-workweek-btn'))
    expect(headers(await screen.findByTestId('calendar-view-workweek'))[0]).toBe('11.16 (월)')
    sat.unmount()

    localStorage.clear()
    vi.setSystemTime(new Date('2026-11-22T03:00:00Z')) // 일
    const sun = await renderCalendar()
    await sun.user.click(screen.getByTestId('calendar-view-workweek-btn'))
    expect(headers(await screen.findByTestId('calendar-view-workweek'))[0]).toBe('11.23 (월)')
  })

  // 리뷰 후속 — 주말에 작업주에서 「새 일정」을 열면 지금(토요일)으로 잡혀 저장해도 격자에 안 보였다.
  test('토요일에 작업주에서 「새 일정」을 열면 시작이 보이는 금요일 같은 시각이고, 주 보기는 그대로 토요일이다', async () => {
    vi.setSystemTime(new Date('2026-11-21T03:00:00Z')) // 토 12:00 KST
    const { user } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-view-workweek-btn'))
    await screen.findByTestId('calendar-view-workweek')
    await user.click(screen.getByTestId('calendar-new-event'))
    expect(await screen.findByTestId('calendar-form-start')).toHaveValue('2026-11-20T12:00')
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

    await user.click(screen.getByTestId('calendar-view-week-btn'))
    await screen.findByTestId('calendar-view-week')
    await user.click(screen.getByTestId('calendar-new-event'))
    expect(await screen.findByTestId('calendar-form-start')).toHaveValue('2026-11-21T12:00')
  })

  test('헤더 제목은 같은 기준일의 주 보기와 같다', async () => {
    vi.setSystemTime(new Date('2026-12-02T03:00:00Z'))
    const { user } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-view-workweek-btn'))
    await screen.findByTestId('calendar-view-workweek')
    const workweekTitle = screen.getByTestId('calendar-title').textContent
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    await screen.findByTestId('calendar-view-week')
    expect(screen.getByTestId('calendar-title').textContent).toBe(workweekTitle)
  })

  test('마지막으로 쓴 작업주 보기로 다시 열린다', async () => {
    vi.setSystemTime(new Date(WED))
    const first = await renderCalendar()
    await first.user.click(screen.getByTestId('calendar-view-workweek-btn'))
    await screen.findByTestId('calendar-view-workweek')
    first.unmount()

    await renderCalendar()
    expect(screen.getByTestId('calendar-view-workweek-btn')).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByTestId('calendar-view-workweek')).toBeInTheDocument()
  })

  // WP-948 — E2E(다시 들어오면 마지막 보기) 의 데스크톱 부분. 월(기본) → 주 → 일 → 월 을 바꿀 때마다 다시 열어 그 보기로 열리는지 본다.
  // 모바일(기본 목록·select)은 pages/mobile/calendarAgenda.test.tsx, 데스크톱·모바일 따로 기억은 lib/calendar.test.ts 가 지킨다.
  test('다시 열면 마지막으로 쓴 보기(주·일·월)로 열린다 (WP-948)', async () => {
    vi.setSystemTime(new Date(WED))
    let current = await renderCalendar()
    // 처음엔 기본 보기(월)
    expect(screen.getByTestId('calendar-view-month-btn')).toHaveAttribute('aria-pressed', 'true')
    for (const view of ['week', 'day', 'month'] as const) {
      await current.user.click(screen.getByTestId(`calendar-view-${view}-btn`))
      expect(screen.getByTestId(`calendar-view-${view}-btn`)).toHaveAttribute('aria-pressed', 'true')
      current.unmount()
      current = await renderCalendar()
      expect(screen.getByTestId(`calendar-view-${view}-btn`)).toHaveAttribute('aria-pressed', 'true')
      expect(await screen.findByTestId(`calendar-view-${view}`)).toBeInTheDocument()
    }
  })

  test('주 ⇄ 작업주 전환은 일정을 다시 조회하지 않고 바로 보인다(깜빡임 없음)', async () => {
    vi.setSystemTime(new Date(WED))
    const { user, requests } = await renderCalendar({
      events: [calendarEvent({ id: 1, title: '수요일 회의', startsAt: '2026-11-18T01:00:00Z', endsAt: '2026-11-18T02:00:00Z' })],
    })
    await user.click(screen.getByTestId('calendar-view-week-btn'))
    expect(await within(await screen.findByTestId('calendar-view-week')).findByTestId('calendar-event-1')).toBeInTheDocument()
    const before = requests.eventLists
    await user.click(screen.getByTestId('calendar-view-workweek-btn'))
    // 전환 직후 같은 틱에 일정이 이미 있어야 한다(빈 격자 한 번 거치지 않음).
    expect(within(screen.getByTestId('calendar-view-workweek')).getByTestId('calendar-event-1')).toBeInTheDocument()
    expect(requests.eventLists).toBe(before)
  })

  test('AI 화면 참고는 월~금 기간과 토요일을 뺀 일정 수를 싣는다', async () => {
    vi.setSystemTime(new Date(WED))
    const { user } = await renderCalendar(
      {
        events: [
          calendarEvent({ id: 1, title: '수요일 회의', startsAt: '2026-11-18T01:00:00Z', endsAt: '2026-11-18T02:00:00Z' }),
          calendarEvent({ id: 2, title: '토요일 행사', startsAt: '2026-11-21T01:00:00Z', endsAt: '2026-11-21T02:00:00Z' }),
        ],
      },
      {},
      withScreenContextProbe(<CalendarPage />),
    )
    await user.click(screen.getByTestId('calendar-view-workweek-btn'))
    // 화면(월~금) 기간과 그 안의 일정 수(토요일 행사 제외 1건)를 싣는다.
    await waitFor(() =>
      expect(currentScreenContext()?.scope).toMatchObject({
        label: '작업주 보기',
        refs: { from: new Date('2026-11-15T15:00:00Z').toISOString(), to: new Date('2026-11-20T15:00:00Z').toISOString() },
        facts: [{ label: '기간', value: '2026-11-16 ~ 2026-11-20' }],
        count: 1,
      }),
    )
  })
})

describe('목록 보기는 머리에 쓴 달 (WP-3699)', () => {
  // 지금 = 2026-06-10. 일정 목은 범위를 거르지 않고 모두 돌려주므로 화면의 거르기까지 함께 본다.
  const events = [
    calendarEvent({ id: 1, title: '6월 첫날', startsAt: '2026-06-01T00:00:00Z', endsAt: '2026-06-01T01:00:00Z' }),
    calendarEvent({ id: 2, title: '6월 말', startsAt: '2026-06-28T01:00:00Z', endsAt: '2026-06-28T02:00:00Z' }),
    calendarEvent({ id: 3, title: '7월 첫날', startsAt: '2026-07-01T01:00:00Z', endsAt: '2026-07-01T02:00:00Z' }),
    calendarEvent({ id: 4, title: '5월 말 종일', allDay: true, startsAt: '2026-05-31T00:00:00Z', endsAt: '2026-06-01T00:00:00Z' }),
  ]
  const issues = [
    dueIssue('2026-06-30'),
    createIssue({ id: 8, projectKey: 'WP', number: 43, title: '7월 마감', status: 'TODO', dueDate: '2026-07-01' }),
  ]
  const openAgenda = async (user: Awaited<ReturnType<typeof renderCalendar>>['user']) => {
    await user.click(screen.getByTestId('calendar-view-agenda-btn'))
    return screen.findByTestId('calendar-view-agenda')
  }
  const rowIds = (agenda: HTMLElement) =>
    within(agenda)
      .queryAllByTestId(/^calendar-(event|issue-due)-\d+$/)
      .map((el) => el.dataset.testid)

  test('그 달 1일~말일의 일정과 마감만 보이고 ‹ › 는 한 달씩 옮긴다', async () => {
    const ranges: string[] = []
    const { user } = await renderCalendar(
      { events, issues },
      {
        handlers: [
          // 마감 조회는 서버처럼 dueFrom~dueTo 를 양끝 포함으로 거른다 — 다음 달 1일 마감이 딸려 오는 것까지 같게 한다.
          http.get('/api/v1/me/issues', ({ request }) => {
            const q = new URL(request.url).searchParams
            const inRange = issues.filter((i) => i.dueDate! >= q.get('dueFrom')! && i.dueDate! <= q.get('dueTo')!)
            return HttpResponse.json(createIssueSearchResponse(inRange))
          }),
          // 보낸 조회 범위를 모으고 응답은 아래 기본 목에 맡긴다.
          http.get('/api/v1/calendar/events', ({ request }) => {
            const q = new URL(request.url).searchParams
            ranges.push(`${q.get('from')}~${q.get('to')}`)
          }),
        ],
      },
    )
    const agenda = await openAgenda(user)
    expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 6월')
    await waitFor(() =>
      expect(rowIds(agenda)).toEqual(['calendar-event-1', 'calendar-event-2', 'calendar-issue-due-7']),
    )
    // 6월 1일 00:00 ~ 7월 1일 00:00 (KST)
    expect(ranges).toContain('2026-05-31T15:00:00.000Z~2026-06-30T15:00:00.000Z')
    expect(screen.getByTestId('calendar-prev')).toHaveAccessibleName('이전 달')
    expect(screen.getByTestId('calendar-next')).toHaveAccessibleName('다음 달')

    await user.click(screen.getByTestId('calendar-next'))
    expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 7월')
    await waitFor(() =>
      expect(rowIds(screen.getByTestId('calendar-view-agenda'))).toEqual(['calendar-issue-due-8', 'calendar-event-3']),
    )
  })

  test('31일에서 › 를 눌러도 짧은 달을 건너뛰지 않는다', async () => {
    vi.setSystemTime(new Date('2027-01-31T03:00:00Z'))
    const { user } = await renderCalendar()
    await openAgenda(user)
    for (const month of ['2027년 2월', '2027년 3월']) {
      await user.click(screen.getByTestId('calendar-next'))
      expect(screen.getByTestId('calendar-title')).toHaveTextContent(month)
    }
  })

  // 목록은 기준일 행부터 보이므로 기준일이 달 중간이면 앞선 일정이 가려진다 — 이번 달은 오늘, 다른 달은 1일로 둔다.
  test('월 보기에서 넘어오면 기준일이 이번 달은 오늘, 다른 달은 1일이다', async () => {
    const { user } = await renderCalendar()
    const dayHeading = async () => {
      await user.click(screen.getByTestId('calendar-view-day-btn'))
      return screen.findByTestId('calendar-view-day')
    }
    await openAgenda(user)
    expect(await dayHeading()).toHaveTextContent('6.10')
    await user.click(screen.getByTestId('calendar-view-month-btn'))
    await user.click(screen.getByTestId('calendar-next'))
    await openAgenda(user)
    expect(await dayHeading()).toHaveTextContent('7.1 ')
  })

  // ‹ › 로 넘긴 달만 1일로 두고, 사람이 고른 날은 지킨다(리뷰 후속).
  test('월 보기에서 작은 달력으로 고른 날은 목록으로 넘어가도 그대로다', async () => {
    const { user } = await renderCalendar()
    await user.click(screen.getByTestId('calendar-next'))
    const mini = screen.getByTestId('calendar-mini')
    await user.click(mini.querySelector<HTMLElement>('[data-day="2026-07-20"] button')!)
    await openAgenda(user)
    await user.click(screen.getByTestId('calendar-view-day-btn'))
    expect(await screen.findByTestId('calendar-view-day')).toHaveTextContent('7.20')
  })

  test('작은 달력의 ‹ › 는 달만 넘긴 것이라 이번 달로 돌아오면 목록이 오늘 기준이다', async () => {
    const { user } = await renderCalendar()
    const mini = within(screen.getByTestId('calendar-mini'))
    await user.click(mini.getByRole('button', { name: /다음/ }))
    expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 7월')
    await user.click(mini.getByRole('button', { name: /이전/ }))
    await openAgenda(user)
    await user.click(screen.getByTestId('calendar-view-day-btn'))
    expect(await screen.findByTestId('calendar-view-day')).toHaveTextContent('6.10')
  })

  test('이웃 달 일정만 있으면 빈 상태를 보인다', async () => {
    const { user } = await renderCalendar({ events: [events[2], events[3]] })
    const agenda = await openAgenda(user)
    expect(await within(agenda).findByTestId('calendar-agenda-empty')).toBeInTheDocument()
  })

  test('AI 화면 참고의 일정 수는 화면의 일정 행 수와 같다', async () => {
    const { user } = await renderCalendar({ events }, {}, withScreenContextProbe(<CalendarPage />))
    const agenda = await openAgenda(user)
    await waitFor(() => expect(rowIds(agenda)).toEqual(['calendar-event-1', 'calendar-event-2']))
    await waitFor(() => expect(currentScreenContext()?.scope).toMatchObject({ label: '목록 보기', count: 2 }))
  })
})
