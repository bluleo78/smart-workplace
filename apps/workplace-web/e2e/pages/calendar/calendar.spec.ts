// 캘린더 E2E — 브라우저가 필요한 판정만 남겼다(WP-966).
// - @wiring: /calendar 진입 → 일정 API → 월 보기 칩 + 보기 전환(화면당 1건)
// - @layout: 데스크톱 목록 보기 세로 스크롤(WP-1662)·기준일 자리(WP-3699)·이슈 마감 줄 긴 제목 줄바꿈(WP-3540), 상세 전 참석자 줄 자리(높이),주 보기 종일 칸 정렬·날짜 열 높이·겹치는 일정 나란히(WP-1138)·좁은 칸 넘침과 빈 열 넓히기(WP-1154)·맞닿은 일정 2px 틈(WP-2927), 모바일 오늘 배지 넘침, lg 경계를 넘어도 그리드 유지(WP-1472)
// - @input: 주 보기 시간 구간 끌어 만들기(끌기·한 칸 누르기·저장을 한 로드에서)
// 헤더 접근성 이름·요일·오늘 강조·일정 색·반복 회차 표시, 만들기·수정·삭제·반복 범위 선택 payload, 일정 폼 입력·검증은
// src/pages/calendar/calendarPage.test.tsx·calendarEventDialog.test.tsx(renderScreen)가 지킨다.
// 월 보기 격자 키보드(roving tabindex·방향키·Enter)는 MonthView.test.tsx, 마지막 보기 기억은 calendarPage.test.tsx·pages/mobile/calendarAgenda.test.tsx·lib/calendar.test.ts 가 지킨다(WP-2433).
import type { Page } from '@playwright/test'

import type { CalendarEvent } from '../../../src/types/calendar'
import { attendee, calendar, calendarEvent } from '../../factories/calendar.factory'
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf, expectInside } from '../../fixtures/layout'
import { gate, measureBox, resizeAndSettle } from '../../fixtures/wait'

/**
 * GET/POST /api/v1/calendar/events 를 메서드별로 분기 모킹.
 * store 배열을 공유해 POST 후 GET 이 최신 목록을 반환하도록 한다.
 */
async function stubCalendarEvents(page: Page, store: CalendarEvent[]) {
  await page.route(
    (url) => url.pathname.startsWith('/api/v1/calendar/events'),
    (route) => {
      const method = route.request().method()

      if (method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(store),
        })
      }

      if (method === 'POST') {
        const body = JSON.parse(route.request().postData() ?? '{}') as Partial<CalendarEvent>
        const newEvent = calendarEvent({ id: 999, title: body.title ?? '새 일정', ...body })
        store.push(newEvent)
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify(newEvent),
        })
      }

      if (method === 'PATCH') {
        const url = new URL(route.request().url())
        const id = Number(url.pathname.split('/').pop())
        const body = JSON.parse(route.request().postData() ?? '{}') as Partial<CalendarEvent>
        const idx = store.findIndex((e) => e.id === id)
        if (idx !== -1) store[idx] = { ...store[idx], ...body }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(store[idx] ?? {}),
        })
      }

      if (method === 'DELETE') {
        const url = new URL(route.request().url())
        const id = Number(url.pathname.split('/').pop())
        const idx = store.findIndex((e) => e.id === id)
        if (idx !== -1) store.splice(idx, 1)
        return route.fulfill({ status: 204 })
      }

      return route.fallback()
    },
  )
}

test(
  '월 뷰 진입 + 일정 표시 + 뷰 전환',
  { tag: ['@wiring', '@smoke'] },
  async ({ authenticatedPage: page }) => {
    // 현재 시각을 2026-06-10 으로 고정 → 월 뷰가 2026-06 을 표시
    await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))

    const store: CalendarEvent[] = [calendarEvent()]
    await stubCalendarEvents(page, store)

    await page.goto('/calendar')

    // 월 뷰 루트 및 일정 카드 노출 확인
    await expect(page.getByTestId('calendar-view-month')).toBeVisible()
    await expect(page.getByTestId('calendar-event-1')).toBeVisible()

    // 아젠다 뷰 전환
    await page.getByTestId('calendar-view-agenda-btn').click()
    await expect(page.getByTestId('calendar-view-agenda')).toBeVisible()
    await expect(page.getByTestId('calendar-event-1')).toBeVisible()

    // 주 뷰 전환
    await page.getByTestId('calendar-view-week-btn').click()
    await expect(page.getByTestId('calendar-view-week')).toBeVisible()

    // 일 뷰 전환
    await page.getByTestId('calendar-view-day-btn').click()
    await expect(page.getByTestId('calendar-view-day')).toBeVisible()
  },
)

// WP-1662 데스크톱 목록 보기는 부모(페이지 본문)가 고정 높이에 overflow-hidden 이라, 목록 루트가 스스로 스크롤하지 않으면
// 화면 아래 일정이 잘려 닿을 수 없었다. 휠만으로 끝까지 내려 마지막 일정이 화면 안에 들어오는지 본다 — scrollIntoView 는
// 잘라 내는 조상도 코드로 스크롤해 수정 없이도 통과하므로 쓰지 않는다. 스크롤 기하는 jsdom 이 잴 수 없어 @layout.
test('데스크톱 목록 보기 — 일정이 많으면 휠로 세로 스크롤해 마지막 일정까지 닿는다 (WP-1662)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.clock.setFixedTime(new Date('2026-06-01T03:00:00Z'))
  // 2026년 6월 1~6일에 하루 10건 — 목록 범위(이번 달) 안에 60건(화면 높이를 넘기기에 충분하다)
  const store = Array.from({ length: 60 }, (_, i) => {
    const day = String(Math.floor(i / 10) + 1).padStart(2, '0')
    const hour = String(i % 10).padStart(2, '0')
    return calendarEvent({ id: 1000 + i, title: `목록 일정 ${i + 1}`, startsAt: `2026-06-${day}T${hour}:00:00Z`, endsAt: `2026-06-${day}T${hour}:30:00Z` })
  })
  await stubCalendarEvents(page, store)

  await page.goto('/calendar')
  await page.getByTestId('calendar-view-agenda-btn').click()
  const agenda = page.getByTestId('calendar-view-agenda')
  const lastRow = page.getByTestId('calendar-event-1059')
  await expect(lastRow).toBeAttached()
  // 오류 띠 없이 정상 상태에서 잰다(이슈 마감·캘린더 조회는 fixture 가 빈 성공으로 깐다)
  await expect(page.getByTestId('calendar-events-error')).toHaveCount(0)
  // 목록 자체가 넘쳐 스크롤 영역이 되고, 처음엔 마지막 일정이 화면 밖이다
  await expect.poll(() => agenda.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await expect(lastRow).not.toBeInViewport()

  // 목록 위에서 휠을 굴려 맨 아래까지 내린다
  const box = await agenda.boundingBox()
  if (!box) throw new Error('목록 보기 상자를 잴 수 없다')
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 200))
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 4000)
      return agenda.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)
    })
    .toBe(true)
  await expect(lastRow).toBeInViewport()
})

/** 그 달들의 날마다 두 건 — id 는 월일 + 순번(6월 15일 첫 일정 = 6150). */
function dailyEvents(...months: number[]): CalendarEvent[] {
  return months.flatMap((month) =>
    Array.from({ length: 60 }, (_, i) => {
      const day = Math.floor(i / 2) + 1
      const date = `2026-0${month}-${String(day).padStart(2, '0')}`
      return calendarEvent({ id: month * 1000 + day * 10 + (i % 2), title: `${month}월 ${day}일 일정`, startsAt: `${date}T0${1 + (i % 2)}:00:00Z`, endsAt: `${date}T0${1 + (i % 2)}:30:00Z` })
    }),
  )
}

/** 데스크톱 목록에서 그 일정 행의 위쪽이 목록 맨 위에 붙어 있다. */
async function expectAgendaTop(page: Page, id: number) {
  await expect
    .poll(async () => {
      const [row, root] = [await page.getByTestId(`calendar-event-${id}`).boundingBox(), await page.getByTestId('calendar-view-agenda').boundingBox()]
      return row && root ? Math.abs(row.y - root.y) : null
    })
    .toBeLessThanOrEqual(1)
}

// WP-3699 목록이 달 전체라 기준일로 내려가지 않으면 「오늘」·작은 달력에서 고른 날이 화면 밖에 있고, 스크롤한 채 달을 넘기면 다음 달 첫머리가 가려진다.
// 스크롤 위치는 jsdom 이 잴 수 없어 @layout.
test('데스크톱 목록 보기 — 오늘·고른 날 자리로 옮기고 ‹ › 로 넘긴 달은 처음부터 보인다 (WP-3699)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.clock.setFixedTime(new Date('2026-06-15T03:00:00Z'))
  await stubCalendarEvents(page, dailyEvents(6, 7))
  await page.goto('/calendar')
  await page.getByTestId('calendar-view-agenda-btn').click()
  const agenda = page.getByTestId('calendar-view-agenda')

  await expectAgendaTop(page, 6150)
  // 읽느라 내린 뒤 「오늘」을 누르면 같은 날이어도 돌아온다
  await agenda.evaluate((el) => el.scrollTo(0, 0))
  await expectAgendaTop(page, 6010)
  await page.getByTestId('calendar-today').click()
  await expectAgendaTop(page, 6150)
  // 작은 달력에서 이미 고른 날을 다시 눌러도 돌아온다
  await agenda.evaluate((el) => el.scrollTo(0, 0))
  await expectAgendaTop(page, 6010)
  await page.getByTestId('calendar-mini').locator('[data-day="2026-06-15"] button').click()
  await expectAgendaTop(page, 6150)
  // 같은 달의 다른 날
  await page.getByTestId('calendar-mini').locator('[data-day="2026-06-05"] button').click()
  await expectAgendaTop(page, 6050)
  // 넘긴 달은 1일부터 — 이미 받아 둔 달로 돌아와도 같다
  await page.getByTestId('calendar-next').click()
  await expectAgendaTop(page, 7010)
  await agenda.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await page.getByTestId('calendar-prev').click()
  await expectAgendaTop(page, 6010)
})

// WP-3699 리뷰 후속 — 일정·마감·캘린더 목록은 따로 온다. 하나가 늦거나 실패해도 온 행만으로 오늘 자리에 맞추고, 사람이 스크롤한 뒤에는 늦게 온 행이 자리를 빼앗지 않는다.
test('데스크톱 목록 보기 — 캘린더 목록·마감이 늦게 와도 오늘 자리로 옮기고, 스크롤한 뒤에는 옮기지 않는다 (WP-3699)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.clock.setFixedTime(new Date('2026-06-15T03:00:00Z'))
  await stubCalendarEvents(page, dailyEvents(6))
  const calendars = gate()
  const dues = gate()
  await page.route(
    (url) => url.pathname === '/api/v1/calendars',
    async (route) => {
      await calendars.p
      await route.fulfill({ json: [calendar({ id: 1 })] })
    },
  )
  await page.route(
    (url) => url.pathname === '/api/v1/me/issues' && url.searchParams.has('dueFrom'),
    async (route) => {
      await dues.p
      await route.fulfill({ json: createIssueSearchResponse([createIssue({ id: 1, projectKey: 'WP', number: 1, title: '늦게 온 마감', dueDate: '2026-06-03' })]) })
    },
  )
  await page.goto('/calendar')
  // 「초대받은 일정」을 끄면 캘린더 목록이 오기 전에는 내 일정인지 몰라 한 건도 보이지 않는다
  await page.getByTestId('calendar-layer-invited').click()
  await page.getByTestId('calendar-view-agenda-btn').click()
  const agenda = page.getByTestId('calendar-view-agenda')
  await expect(agenda).toBeVisible()
  await expect(page.getByTestId('calendar-event-6150')).toHaveCount(0)
  calendars.release()
  await expectAgendaTop(page, 6150)

  await agenda.hover()
  await page.mouse.wheel(0, -5000)
  await expectAgendaTop(page, 6010)
  dues.release()
  await expect(page.getByTestId('calendar-issue-due-1')).toBeVisible()
  await expectAgendaTop(page, 6010)
})

// WP-3699 리뷰 후속 — 오늘까지 이어지는 여러 날 일정은 시작한 날에 놓여, 오늘 시작한 행만 맨 위로 올리면 화면 위로 밀려 안 보인다.
test('데스크톱 목록 보기 — 오늘까지 이어지는 일정부터 보이되 오늘 행은 화면 안에 남는다 (WP-3699)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.clock.setFixedTime(new Date('2026-06-15T03:00:00Z'))
  await stubCalendarEvents(page, [
    ...dailyEvents(6),
    // 달 초에 시작한 긴 일정 — 여기에 맞추면 오늘이 화면 아래로 밀린다
    calendarEvent({ id: 1, title: '장기 파견', allDay: true, startsAt: '2026-06-02T00:00:00Z', endsAt: '2026-07-01T00:00:00Z' }),
    calendarEvent({ id: 2, title: '컨퍼런스', allDay: true, startsAt: '2026-06-13T00:00:00Z', endsAt: '2026-06-17T00:00:00Z' }),
  ])
  await page.goto('/calendar')
  await page.getByTestId('calendar-view-agenda-btn').click()
  await expectAgendaTop(page, 2)
  await expectInside(page.getByTestId('calendar-event-6151'), page.getByTestId('calendar-view-agenda'))
})

// WP-3540 목록 보기의 이슈 마감 줄은 제목 칸이 줄바꿈되지 않으면 긴 제목(띄어쓰기 없는 URL)에 밀려 목록 전체에 가로 스크롤이 생긴다.
// 마감은 /me/issues(dueFrom·dueTo) 응답으로 받으므로 그 응답을 긴 제목·짧은 제목 두 건으로 덮는다(auth.fixture 기본 스텁보다 나중에 등록해 우선).
// 칸 넘침·높이는 jsdom 이 잴 수 없어 @layout. 1024·1366 두 폭을 잰다.
test('데스크톱 목록 보기 — 띄어쓰기 없는 긴 제목의 이슈 마감 줄도 칸 안에서 줄바꿈된다 (WP-3540)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await stubCalendarEvents(page, [calendarEvent({ id: 1, title: '짧은 일정', startsAt: '2026-06-10T01:00:00Z', endsAt: '2026-06-10T02:00:00Z' })])
  const dues = [
    createIssue({ id: 1, projectKey: 'WP', number: 1, title: 'https://example.com/' + 'a'.repeat(200), dueDate: '2026-06-11' }),
    createIssue({ id: 2, projectKey: 'WP', number: 2, title: '로그인 버그', dueDate: '2026-06-11' }),
  ]
  await page.route(
    (url) => url.pathname === '/api/v1/me/issues' && url.searchParams.has('dueFrom'),
    (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createIssueSearchResponse(dues)) }),
  )

  for (const width of [1024, 1366]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/calendar')
    await page.getByTestId('calendar-view-agenda-btn').click()
    const agenda = page.getByTestId('calendar-view-agenda')
    const longRow = page.getByTestId('calendar-issue-due-1')
    const shortRow = page.getByTestId('calendar-issue-due-2')
    const eventRow = page.getByTestId('calendar-event-1')
    // 세 줄이 모두 보인 뒤에 잰다(마감·일정 조회가 끝나야 행 높이가 정해진다)
    await expect(longRow).toBeVisible()
    await expect(shortRow).toBeVisible()
    await expect(eventRow).toBeVisible()

    // 가로 스크롤이 생기지 않는다 — 긴 제목이 목록 칸 밖으로 넘치면 scrollWidth 가 clientWidth 를 넘는다
    expect(await agenda.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px 목록 가로 넘침`).toBeLessThanOrEqual(0)
    // 행 버튼은 넘쳐도 목록 폭 그대로라 제목 글이 든 칸을 잰다
    await expectInside(longRow.getByText('https://example.com/'), agenda)
    // 줄바꿈됐다 — 긴 제목 줄이 짧은 제목 줄보다 높다
    expect((await boxOf(longRow)).height).toBeGreaterThan((await boxOf(shortRow)).height)
    // 짧은 제목 줄은 한 줄 그대로 — 일정 줄과 높이가 같다
    expect(Math.abs((await boxOf(shortRow)).height - (await boxOf(eventRow)).height)).toBeLessThanOrEqual(1)
    // 깃발은 찌그러지지 않는다(12px)
    expect((await boxOf(longRow.locator('svg'))).width).toBeCloseTo(12, 0)
  }
})

// WP-801 편집 폼은 상세(주최자 여부·참석자)가 오기 전엔 참석자 줄을 판정할 수 없다 — 숨겼다가 뒤늦게 끼워 넣으면 아래 칸이 밀렸다.
// 상세가 오기 전에도 같은 높이의 자리표시를 두어, 상세가 와 참석자 줄로 바뀌어도 아래 알림 칸이 제자리인지 본다.
test('편집 폼은 상세가 오기 전에도 참석자 줄 자리를 잡아 아래 칸이 밀리지 않는다 (WP-801)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  const ev = calendarEvent({ id: 1, title: '주간 회의', myRole: 'ORGANIZER', attendees: [attendee('ORGANIZER', 1)] })
  await stubCalendarEvents(page, [ev])
  // 상세 응답은 테스트가 풀어 줄 때까지 붙잡아 둔다(나중 등록 라우트가 먼저 잡는다)
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route(
    (url) => url.pathname === '/api/v1/calendar/events/1',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      await gate
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ev) })
    },
  )

  await page.goto('/calendar')
  await page.getByTestId('calendar-event-1').first().click()
  await expect(page.getByTestId('calendar-form-attendees-loading')).toBeVisible()
  const before = await page.getByTestId('calendar-form-reminder').boundingBox()

  release()
  await expect(page.getByTestId('attendee-add-btn')).toBeVisible()
  await expect(page.getByTestId('calendar-form-attendees-loading')).toHaveCount(0)
  const after = await page.getByTestId('calendar-form-reminder').boundingBox()
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(1)
})

// 반드시 KST 로 고정한다 — UTC 호스트에서는 +9h 시프트 버그가 재현되지 않는다(종일 칸 배치).
// 다중일 종일이 걸친 날 칸마다 보이는지는 calendarPage.test.tsx 가 지키고, 여기선 칸 기하만 본다.
test.describe('주 보기 종일·시간 그리드 기하 (KST 고정)', { tag: '@layout' }, () => {
  test.use({ timezoneId: 'Asia/Seoul' })

  // WP-544: 날짜 열이 스크롤 영역의 보이는 높이로만 늘어나 그 아래(16시 이후)에서 세로 구분선(border-l)이 끊겼다 —
  // 날짜 열은 24시간 슬롯 전체 높이(24 × 48px)여야 한다. 같은 주 보기 로드에서 함께 본다.
  // WP-538: 종일 칸이 날짜 헤더 열과 같은 폭이어야 한다 — 줄바꿈 없는 긴 제목이 칸 최소 폭을 키워 칸이 어긋나면, 여러 날 일정이
  // 엉뚱한 날짜 열에 걸쳐 보였다(헤더 159px 인데 종일 칸 113/220px).
  test(
    '주 뷰 — 긴 제목이어도 종일 칸이 날짜 헤더 열과 같은 위치·폭이고, 날짜 열은 24시간 전체 높이다',
    async ({ authenticatedPage: page }) => {
      await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
      await stubCalendarEvents(page, [
        calendarEvent({
          id: 1, allDay: true,
          title: '제주 오프사이트 워크숍 — 2027 전략 수립 및 조직 개편안 최종 검토(전 팀장 참석)',
          startsAt: '2026-06-08T00:00:00+09:00', endsAt: '2026-06-11T00:00:00+09:00',
        }),
      ])

      await page.goto('/calendar')
      await page.getByTestId('calendar-view-week-btn').click()
      // 여러 날 종일 일정은 날마다 칩이 아니라 막대 하나다(WP-3024).
      await expect(page.getByTestId('calendar-event-1')).toHaveCount(1)

      const headers = page.getByTestId('calendar-day-header')
      const cells = page.getByTestId('calendar-allday-cell')
      await expect(cells).toHaveCount(7)
      for (let i = 0; i < 7; i++) {
        const h = await headers.nth(i).boundingBox()
        const c = await cells.nth(i).boundingBox()
        expect(Math.abs(c!.x - h!.x), `${i}번째 칸 x`).toBeLessThan(1)
        expect(Math.abs(c!.width - h!.width), `${i}번째 칸 폭`).toBeLessThan(1)
      }

      // 막대가 6/8(월)~6/10(수) 헤더 열(1~3번째)의 왼쪽·오른쪽 끝에 맞는다 — 겹층이 칸과 같은 열 격자를 쓰는지(WP-3024). 이어지지 않는 끝은 2px 안쪽 여백이 있어 허용 오차는 3px.
      const bar = (await page.getByTestId('calendar-event-1').boundingBox())!
      const first = (await headers.nth(1).boundingBox())!
      const last = (await headers.nth(3).boundingBox())!
      expect(Math.abs(bar.x - first.x), '막대 왼쪽 끝').toBeLessThan(3)
      expect(Math.abs(bar.x + bar.width - (last.x + last.width)), '막대 오른쪽 끝').toBeLessThan(3)

      const columns = page.getByTestId('calendar-day-column')
      await expect(columns).toHaveCount(7)
      for (let i = 0; i < 7; i++) {
        const box = await columns.nth(i).boundingBox()
        expect(box!.height, `${i}번째 열 높이`).toBeGreaterThanOrEqual(24 * 48)
      }
    },
  )

  // WP-1138: 시간이 겹치는 일정이 모두 같은 자리·폭(left/right 2px)으로 포개져 뒤 일정이 앞 일정을 덮었다 —
  // 겹치는 일정은 열을 나눠 나란히 그려, 서로 가리지 않고 각 블록 한가운데를 누르면 그 일정이 눌린다.
  test(
    '주 뷰 시간 그리드 — 겹치는 일정은 나란히 그려져 서로 가리지 않는다 (WP-1138)',
    async ({ authenticatedPage: page }) => {
      await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
      await stubCalendarEvents(page, [
        calendarEvent({ id: 5, title: '겹침A', startsAt: '2026-06-10T01:00:00+09:00', endsAt: '2026-06-10T02:00:00+09:00' }),
        calendarEvent({ id: 7, title: '겹침C', startsAt: '2026-06-10T01:15:00+09:00', endsAt: '2026-06-10T03:00:00+09:00' }),
        calendarEvent({ id: 6, title: '겹침B', startsAt: '2026-06-10T01:30:00+09:00', endsAt: '2026-06-10T02:30:00+09:00' }),
      ])

      await page.goto('/calendar')
      await page.getByTestId('calendar-view-week-btn').click()
      const blocks = [5, 7, 6].map((id) => page.getByTestId(`calendar-event-${id}`))
      for (const b of blocks) await expect(b).toBeVisible()
      // 주 보기는 처음에 지금 시각(12시) 근처로 내려가 열린다(WP-1557) — 새벽 1~3시 블록을 화면 안에 두려고 맨 위로 올린다.
      await page.getByTestId('calendar-view-week').locator('div.overflow-auto').evaluate((el) => {
        el.scrollTop = 0
      })

      const boxes = await Promise.all(blocks.map(async (b) => (await b.boundingBox())!))
      // 가로로 겹치지 않는다(왼쪽부터 A·C·B).
      expect(boxes[0].x + boxes[0].width).toBeLessThanOrEqual(boxes[1].x + 0.5)
      expect(boxes[1].x + boxes[1].width).toBeLessThanOrEqual(boxes[2].x + 0.5)
      // 각 블록 한가운데의 맨 위 요소가 그 블록 자신이다 — 다른 일정에 가려지지 않아 누를 수 있다.
      for (const [i, b] of blocks.entries()) {
        const { x, y, width, height } = boxes[i]
        const hit = await page.evaluate(
          ([cx, cy]) => document.elementFromPoint(cx, cy)?.closest('button')?.getAttribute('data-testid') ?? null,
          [x + width / 2, y + height / 2],
        )
        expect(hit).toBe(await b.getAttribute('data-testid'))
      }
    },
  )

  // WP-1154: 묶음 전체 열 수로 폭을 똑같이 나눠, 셋이 겹친 뒤 하나만 남은 시간의 짧은 일정이 오른쪽이 비어 있어도 1/3 폭으로 그려졌다 —
  // 그 시간에 비어 있는 오른쪽 열까지 넓혀 칸 오른쪽 끝까지 닿는다.
  test('주 뷰 — 오른쪽 열이 비어 있는 시간의 일정은 빈 열까지 넓게 그려진다 (WP-1154)', async ({ authenticatedPage: page }) => {
    await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
    await stubCalendarEvents(page, [
      calendarEvent({ id: 21, title: '긴 회의', startsAt: '2026-06-10T09:00:00+09:00', endsAt: '2026-06-10T12:00:00+09:00' }),
      calendarEvent({ id: 22, title: '짧은1', startsAt: '2026-06-10T09:00:00+09:00', endsAt: '2026-06-10T10:00:00+09:00' }),
      calendarEvent({ id: 23, title: '짧은2', startsAt: '2026-06-10T09:00:00+09:00', endsAt: '2026-06-10T10:00:00+09:00' }),
      calendarEvent({ id: 24, title: '뒤 일정', startsAt: '2026-06-10T11:00:00+09:00', endsAt: '2026-06-10T12:00:00+09:00' }),
    ])

    await page.goto('/calendar')
    await page.getByTestId('calendar-view-week-btn').click()
    const later = page.getByTestId('calendar-event-24')
    await expect(later).toHaveCount(1)

    const m = await later.evaluate((el) => {
      const c = (el.closest('[data-testid="calendar-day-column"]') as HTMLElement).getBoundingClientRect()
      const b = el.getBoundingClientRect()
      const lane = (document.querySelector('[data-testid="calendar-event-22"]') as HTMLElement).getBoundingClientRect()
      return { right: b.right, width: b.width, columnRight: c.right, laneWidth: lane.width }
    })
    // 1열(짧은1 자리)과 2열(짧은2 자리 — 11시엔 비어 있음) 두 열을 차지해 칸 오른쪽 2px 안쪽까지 닿는다.
    expect(m.width, '뒤 일정 폭이 한 열보다 넓다').toBeGreaterThan(m.laneWidth * 1.5)
    expect(Math.abs(m.columnRight - 2 - m.right), '칸 오른쪽 끝까지').toBeLessThan(1.5)
  })

  // WP-2927: 맞닿은(11:30) 두 시간 일정 사이에 배경이 보이는 2px 틈 — 레이아웃 top 을 그대로 두고 그리기 높이만 2px 줄여
  // 만든 틈이라, 첫 블록 아래 끝 + 2px 가 둘째 블록 위 끝과 같아야 한다. jsdom 은 실제 상자 기하를 잴 수 없어 @layout.
  // 태그는 위 describe 의 @layout 이 그대로 적용된다 — 테스트에 다시 주면 두 곳이 갱신 때 어긋난다.
  test('맞닿은 시간 일정 두 블록 사이에 2px 틈이 있다', async ({ authenticatedPage: page }) => {
    await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
    await stubCalendarEvents(page, [
      calendarEvent({ id: 1, title: '오전 회의', startsAt: '2026-06-10T10:00:00+09:00', endsAt: '2026-06-10T11:30:00+09:00' }),
      calendarEvent({ id: 2, title: '점심 전 회의', startsAt: '2026-06-10T11:30:00+09:00', endsAt: '2026-06-10T12:30:00+09:00' }),
    ])

    await page.goto('/calendar')
    await page.getByTestId('calendar-view-week-btn').click()
    await expect(page.getByTestId('calendar-event-1')).toBeVisible()
    await expect(page.getByTestId('calendar-event-2')).toBeVisible()

    // 10:00–11:30, 11:30–12:30 같은 날 일정 두 개 → 첫 블록 아래 끝 + 2px === 둘째 블록 위 끝
    const a = (await page.getByTestId('calendar-event-1').boundingBox())!
    const b = (await page.getByTestId('calendar-event-2').boundingBox())!
    expect(Math.round(b.y - (a.y + a.height)), '첫 블록 아래 끝 + 2px = 둘째 블록 위 끝').toBe(2)
  })
})

// WP-1154: 모바일 주 보기 넘침 — 뷰포트를 처음부터 휴대폰 폭으로 띄운다(앱을 이어 쓰면 데스크톱 폭으로 그린 앱이 남아 보기 셀렉트가 늦게 나왔다).
test.describe('모바일 주 보기 시간 그리드 기하 (KST 고정)', { tag: '@layout' }, () => {
  test.use({ timezoneId: 'Asia/Seoul', viewport: { width: 390, height: 844 } })

  // WP-1154: 폭에 최소 4px 를 두고 left 는 열 비율 그대로라, 좁은 모바일 날짜 칸(약 44px)에 10개 넘게 겹치면 마지막 블록들이
  // 옆 날짜 칸으로 넘쳤다 — 모든 블록이 자기 날짜 칸 안에 있고 폭이 0 이 아니어야 한다.
  test('모바일 주 뷰 — 좁은 날짜 칸에 12개가 겹쳐도 블록이 옆 날짜로 넘치지 않는다 (WP-1154)', async ({ authenticatedPage: page }) => {
    await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
    const ids = Array.from({ length: 12 }, (_, i) => 100 + i)
    await stubCalendarEvents(
      page,
      ids.map((id) =>
        calendarEvent({ id, title: `겹침${id}`, startsAt: '2026-06-10T01:00:00+09:00', endsAt: '2026-06-10T02:00:00+09:00' }),
      ),
    )

    await page.goto('/calendar')
    await page.getByTestId('calendar-view-select').selectOption('week')
    await expect(page.getByTestId(`calendar-event-${ids[11]}`)).toHaveCount(1)

    const m = await page.getByTestId(`calendar-event-${ids[0]}`).evaluate((el) => {
      const column = el.closest('[data-testid="calendar-day-column"]') as HTMLElement
      const c = column.getBoundingClientRect()
      const blocks = [...column.querySelectorAll('button[data-testid^="calendar-event-"]')].map((b) => b.getBoundingClientRect())
      return { columnLeft: c.left, columnRight: c.right, lefts: blocks.map((b) => b.left), rights: blocks.map((b) => b.right), widths: blocks.map((b) => b.width) }
    })
    expect(m.rights.length).toBe(12)
    expect(Math.max(...m.rights), '가장 오른쪽 블록의 오른쪽 끝').toBeLessThanOrEqual(m.columnRight + 0.5)
    expect(Math.min(...m.lefts), '가장 왼쪽 블록의 왼쪽 끝').toBeGreaterThanOrEqual(m.columnLeft - 0.5)
    // 블록은 사라지지 않는다 — 열 몫((칸 폭 - 4px) / 12)이 4px 보다 작으면 열 몫 전부를 차지한다.
    const share = (m.columnRight - m.columnLeft - 4) / 12
    expect(Math.min(...m.widths), '가장 좁은 블록 폭').toBeGreaterThanOrEqual(Math.min(4, share) - 0.5)
  })
})

// WP-556: 모바일 주 보기의 좁은 날짜 열에서 오늘 배지가 고정 높이(h-7)라 두 줄로 접힌 「6.16 (화)」 위아래가 잘렸다 —
// 배지가 글자 높이만큼 늘어나 넘치지 않고, 열 폭 안에 들어와야 한다.
test('모바일 주 보기 — 오늘 날짜 배지가 좁은 열에서 잘리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-06-16T03:00:00Z'))
  await stubCalendarEvents(page, [])
  await page.setViewportSize({ width: 390, height: 844 })

  await page.goto('/calendar')
  // 모바일은 보기 전환이 셀렉트다.
  await page.getByTestId('calendar-view-select').selectOption('week')
  const badge = page.getByTestId('calendar-view-week').getByTestId('calendar-today-badge')
  await expect(badge).toHaveText('6.16 (화)')

  const m = await badge.evaluate((el) => {
    const cell = el.closest('[data-testid="calendar-day-header"]') as HTMLElement
    const b = el.getBoundingClientRect()
    const c = cell.getBoundingClientRect()
    return { overflowY: el.scrollHeight - el.clientHeight, overflowX: el.scrollWidth - el.clientWidth, inCell: b.left >= c.left - 0.5 && b.right <= c.right + 0.5 }
  })
  expect(m.overflowY, '배지 세로 넘침').toBeLessThanOrEqual(0)
  expect(m.overflowX, '배지 가로 넘침').toBeLessThanOrEqual(0)
  expect(m.inCell, '배지가 날짜 열 안').toBe(true)
})

// WP-2928: 목록 보기에서 표시 형식 이름이 시간 칸 안에 들어가, 이름이 있는 행과 없는 행의 색 점·제목이 같은 열에 선다.
// 열 정렬은 jsdom 이 잴 수 없어 @layout.
test('데스크톱 목록 보기 — 표시 형식 이름이 있는 행과 없는 행의 제목 x 위치가 같다 (WP-2928)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await stubCalendarEvents(page, [
    calendarEvent({ id: 1, title: '보통 회의', showAs: 'busy', startsAt: '2026-06-10T01:00:00Z', endsAt: '2026-06-10T02:00:00Z' }),
    calendarEvent({ id: 2, title: '가제 회의', showAs: 'workingElsewhere', startsAt: '2026-06-10T05:00:00Z', endsAt: '2026-06-10T06:00:00Z' }),
  ])

  await page.goto('/calendar')
  await page.getByTestId('calendar-view-agenda-btn').click()
  const busyRow = page.getByTestId('calendar-event-1')
  const otherRow = page.getByTestId('calendar-event-2')
  await expect(otherRow.getByTestId('agenda-show-as')).toHaveText('다른 곳에서 작업 중')
  await expect(busyRow.getByTestId('agenda-show-as')).toHaveCount(0)
  const busyX = (await busyRow.getByText('보통 회의').boundingBox())!.x
  const otherX = (await otherRow.getByText('가제 회의').boundingBox())!.x
  expect(Math.abs(otherX - busyX), '제목 x 차이').toBeLessThan(1)
  // 긴 이름이 칸 밖으로 넘치지 않는다
  const label = (await otherRow.getByTestId('agenda-show-as').boundingBox())!
  const title = (await otherRow.getByText('가제 회의').boundingBox())!
  expect(label.x + label.width, '이름 오른쪽 끝이 제목 앞').toBeLessThanOrEqual(title.x)
})

// WP-2928: 모바일(390px) 새 일정 창의 「표시 형식」 선택 — 펼친 옵션 다섯 개가 뷰포트 안에 보이고(잘리지 않고) 「부재 중」을 고를 수 있다.
// 옵션 목록의 위치·넘침은 jsdom 이 잴 수 없어 @layout.
test('모바일 새 일정 창 — 표시 형식 옵션이 화면 안에 다 보이고 「부재 중」을 고를 수 있다 (WP-2928)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-06-16T03:00:00Z'))
  await stubCalendarEvents(page, [])
  await page.setViewportSize({ width: 390, height: 844 })

  await page.goto('/calendar')
  await page.getByTestId('mobile-sidebar-trigger').click()
  await page.getByTestId('mobile-sidebar-sheet').getByTestId('calendar-new-event').click()
  await expect(page.getByTestId('calendar-event-dialog')).toBeVisible()

  const select = page.getByTestId('calendar-form-show-as')
  await select.scrollIntoViewIfNeeded()
  await expect(select).toHaveText('다른 용무 중')
  await select.click()
  const options = page.getByRole('option')
  await expect(options).toHaveCount(5)
  const viewport = page.viewportSize()!
  for (let i = 0; i < 5; i++) {
    const box = (await options.nth(i).boundingBox())!
    expect(box.x, `옵션 ${i} 왼쪽`).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, `옵션 ${i} 오른쪽`).toBeLessThanOrEqual(viewport.width)
    expect(box.y, `옵션 ${i} 위`).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height, `옵션 ${i} 아래`).toBeLessThanOrEqual(viewport.height)
  }
  await page.getByRole('option', { name: '부재 중' }).click()
  await expect(select).toHaveText('부재 중')
})

// WP-949 — 주·일 보기에서 시간 구간을 끌면 그 구간을 하이라이트하고, 놓으면 시작·종료가 채워진 만들기 창이 열린다(30분 단위).
// 끌지 않고 한 칸만 누르면 지금처럼 정각 + 1시간으로 연다. 날짜를 넘기는 끌기는 시작한 날 안으로 자른다.
test.describe('시간 구간 끌어 일정 만들기 (WP-949)', { tag: '@input' }, () => {
  // 날짜 열의 y(그날 0시 기준 px)를 화면 좌표로 — 시간 그리드를 9시쯤으로 스크롤해 둔 뒤 잰다.
  async function columnPoint(page: Page, index: number, y: number) {
    const column = page.getByTestId('calendar-day-column').nth(index)
    const box = (await column.boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + y }
  }
  async function openWeekAt9(page: Page) {
    await page.goto('/calendar')
    await page.getByTestId('calendar-view-week-btn').click()
    await page.getByTestId('calendar-day-column').first().evaluate((el) => {
      el.parentElement!.scrollTop = 9 * 48
    })
  }

  // 끌기·한 칸 누르기 세 시나리오를 한 로드에서 이어 본다 — 만들기 창은 Escape 로 닫고 다음으로 넘어간다(각자 goto·주 보기·9시 스크롤을 반복하던 것을 한 번으로).
  // 저장(POST) 은 목 저장소를 바꾸므로 맨 끝에 둔다.
  test('끌면 그 구간이 채워진 창이 열리고(위로·다른 요일로 끌어도 시작한 날 안), 한 칸만 누르면 정각부터 1시간이며, 끈 시간으로 저장된다', async ({ authenticatedPage: page }) => {
    await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
    await stubCalendarEvents(page, [])
    await openWeekAt9(page)
    const dialog = page.getByTestId('calendar-event-dialog')
    /** 만들기 창을 Escape 로 닫고 사라진 것까지 확인한다. */
    const closeDialog = async () => {
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
    }
    /** from 에서 눌러 to 까지 끌고 놓는다. whileDragging 은 놓기 전(끄는 중)에 볼 것이 있을 때 쓴다. */
    const dragSelect = async (from: { x: number; y: number }, to: { x: number; y: number }, whileDragging?: () => Promise<void>) => {
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, to.y, { steps: 6 })
      await whileDragging?.()
      await page.mouse.up()
    }

    // 1) 아래에서 위로 끌어도 되고, 다른 요일로 넘어가도 시작한 날 안의 구간이다.
    const upFrom = await columnPoint(page, 3, 12 * 48 + 30) // 12:30~13:00 칸
    const upTo = await columnPoint(page, 4, 10 * 48 + 30) // 옆 요일(목) 10:30 쯤
    await dragSelect(upFrom, upTo)
    await expect(page.getByTestId('calendar-form-start')).toHaveValue('2026-06-10T10:30')
    await expect(page.getByTestId('calendar-form-end')).toHaveValue('2026-06-10T13:00')
    await closeDialog()

    // 2) 끌지 않고 한 칸만 누르면 지금처럼 정각부터 1시간으로 연다.
    const at = await columnPoint(page, 3, 14 * 48 + 30)
    await page.mouse.click(at.x, at.y)
    await expect(page.getByTestId('calendar-form-start')).toHaveValue('2026-06-10T14:00')
    await expect(page.getByTestId('calendar-form-end')).toHaveValue('2026-06-10T15:00')
    await closeDialog()

    // 3) 수요일(6/10) 열 — 10:05 쯤에서 11:25 쯤까지 끌면 하이라이트가 보이고 놓으면 그 시간이 채워진 창이 열려 그 시간으로 저장된다.
    const from = await columnPoint(page, 3, 10 * 48 + 4)
    const to = await columnPoint(page, 3, 11 * 48 + 20)
    const selection = page.getByTestId('calendar-drag-selection')
    await dragSelect(from, to, () => expect(selection).toHaveText('10:00 – 11:30'))
    await expect(selection).toHaveCount(0)

    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('calendar-form-start')).toHaveValue('2026-06-10T10:00')
    await expect(page.getByTestId('calendar-form-end')).toHaveValue('2026-06-10T11:30')
    await page.getByTestId('calendar-form-title').fill('설계 리뷰')
    const post = page.waitForRequest((req) => req.method() === 'POST' && req.url().includes('/api/v1/calendar/events'))
    await page.getByTestId('calendar-form-submit').click()
    const body = (await post).postDataJSON() as { title: string; startsAt: string; endsAt: string; allDay: boolean }
    expect(body.title).toBe('설계 리뷰')
    expect(body.allDay).toBe(false)
    expect(new Date(body.endsAt).getTime() - new Date(body.startsAt).getTime()).toBe(90 * 60_000)
  })
})

// WP-1472: lg(1024px) 경계를 넘을 때 MobileSidebarSheet 본문과 주·월 그리드(GridView)가 다시 마운트되면 스크롤 위치 등 화면 상태가 사라졌다.
// 실제 폭 전환(matchMedia)으로만 셸·분기가 바뀌므로 브라우저(@layout)로 본다 — 그리드 DOM 에 표식을 달아 같은 요소가 남는지 확인한다.
test('폭이 lg 경계를 넘어도 주 보기 그리드가 다시 마운트되지 않는다 (WP-1472)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const DESKTOP = { width: 1440, height: 900 }
  const MOBILE = { width: 390, height: 844 }
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await stubCalendarEvents(page, [])
  await page.setViewportSize(DESKTOP)
  await page.goto('/calendar')
  await page.getByTestId('calendar-view-week-btn').click()
  const grid = page.getByTestId('calendar-view-week')
  await expect(grid).toBeVisible()
  // React 가 관리하지 않는 속성이라 다시 그려도 남고, 다시 마운트되면(새 요소) 사라진다.
  await grid.evaluate((el) => el.setAttribute('data-e2e-mounted', 'first'))

  await resizeAndSettle(page, MOBILE)
  await expect(grid).toBeVisible()
  await expect(page.getByTestId('calendar-swipe-area')).toBeVisible()
  await expect(grid).toHaveAttribute('data-e2e-mounted', 'first')

  await resizeAndSettle(page, DESKTOP)
  await expect(grid).toBeVisible()
  await expect(page.getByTestId('calendar-swipe-area')).toHaveCount(0)
  await expect(grid).toHaveAttribute('data-e2e-mounted', 'first')
})

// WP-3142: 헤더 ‹ › 가 데스크톱에서 폭 29.6px 로 모자라던 것 — 폭·높이 모두 32px 이상. 모바일 44px 는 기존 테스트가 지킨다.
test('헤더 ‹ › 단추는 32×32px 이상 (WP-3142)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await stubCalendarEvents(page, [])
  await page.goto('/calendar')
  for (const id of ['calendar-prev', 'calendar-next']) {
    const btn = page.getByTestId(id)
    await expect(btn).toBeVisible()
    await expect(async () => {
      const box = await measureBox(btn)
      expect(box.width).toBeGreaterThanOrEqual(32)
      expect(box.height).toBeGreaterThanOrEqual(32)
    }).toPass()
  }
})
