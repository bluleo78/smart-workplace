// @vitest-environment jsdom
// 캘린더 「새 일정」 창 분리(WP-2544) — 창을 열고 글자를 넣는 동안 월 보기(MonthView)가 다시 그려지지 않아야 한다.
// 창 상태가 CalendarPage 에 있으면 열기·키 입력마다 페이지 전체(월 그리드)가 다시 그려져 INP 가 424ms 였다.
// 동작(생성 POST·닫힘·이후 수정은 PATCH)이 그대로인지도 함께 지킨다. 딥링크 참석자(늦은 결과·닫은 뒤 결과)는 calendarAttendeeDeepLink.test.tsx 가 지킨다.
// 기존 일정(칩) 열기도 같은 기준으로 지킨다(WP-2799) — 전환(startTransition) 합치기 전에는 월 보기를 한 번 더 그렸다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createElement, memo, type ReactNode } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { CalendarPage } from '@/pages/calendar/CalendarPage'
import { settleHistory } from '@/test/history'
import { currentScreenContext, ScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { withAppProviders } from '@/test/kits/appProviders'
import { fixClock, NOW, renderCalendar } from '@/test/kits/calendar/calendarPageKit'

import { calendarEvent } from '../../../e2e/factories/calendar.factory'

fixClock()

/** 6월 안의 일정 하나(id 1) — 월 보기에 칩으로 보인다. */
const calendarEventAt = () => calendarEvent({ id: 1, title: '팀 회의' })

// 월 보기 함수 실행 횟수 — production memo 가 빠지면 페이지 갱신도 다시 세도록 실제 memo 유무를 따른다.
const monthRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/components/calendar/views/MonthView', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/calendar/views/MonthView')>()
  const isMemoized = actual.MonthView.$$typeof === Symbol.for('react.memo')
  const renderMonthView = isMemoized
    ? (actual.MonthView as unknown as { type: (props: Parameters<typeof actual.MonthView>[0]) => ReactNode }).type
    : actual.MonthView
  const TrackedMonthView = (props: Parameters<typeof actual.MonthView>[0]) => {
    monthRenders.count++
    return renderMonthView(props)
  }
  return {
    ...actual,
    MonthView: isMemoized ? memo(TrackedMonthView) : TrackedMonthView,
  }
})

// 늦은 마운트 훅을 붙들 수 있게 감싼다 — hold 가 켜진 동안은 칸이 붙지 않는다(rAF·200ms 폴백 둘 다 무시).
// rAF 만 붙들면 느린 러너에서 폴백 setTimeout 이 먼저 칸을 붙여 「칸이 붙기 전 저장」 단언이 깨졌다(WP-2544 리뷰).
const mountHold = vi.hoisted(() => ({ on: false }))
vi.mock('@/hooks/useMountAfterPaint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useMountAfterPaint')>()
  return {
    ...actual,
    useMountAfterPaint: (active: boolean) => {
      const ready = actual.useMountAfterPaint(active)
      return mountHold.on ? false : ready
    },
  }
})

afterEach(() => {
  monthRenders.count = 0
  mountHold.on = false
})

describe('캘린더 새 일정 창 — 월 보기 재렌더 없음', () => {
  test('「새 일정」을 눌러 창이 떠도 월 보기가 다시 그려지지 않는다', async () => {
    const { user } = await renderCalendar({ events: [calendarEventAt()] })
    await screen.findByTestId('calendar-event-1')
    const base = monthRenders.count
    await user.click(screen.getByTestId('calendar-new-event'))
    await screen.findByTestId('calendar-event-dialog')
    expect(monthRenders.count - base).toBe(0)

    await user.click(screen.getByTestId('calendar-form-title'))
    await user.paste('점심 약속')
    expect(screen.getByTestId('calendar-form-title')).toHaveValue('점심 약속')
    expect(monthRenders.count - base).toBe(0)
  })

  test('새 일정 저장은 POST 하고 창이 닫힌 뒤, 기존 일정을 열면 수정 창이고 저장은 PATCH 다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEventAt()] })
    await user.click(screen.getByTestId('calendar-new-event'))
    await screen.findByTestId('calendar-event-dialog')
    await user.click(screen.getByTestId('calendar-form-title'))
    await user.paste('점심 약속')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    expect(requests.posts).toHaveLength(1)
    expect(requests.posts[0]).toMatchObject({ title: '점심 약속' })

    // 닫은 뒤 기존 일정을 열면 새 일정 창이 아니라 수정 창이다
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    const dialog = await screen.findByTestId('calendar-event-dialog')
    expect(within(dialog).getByRole('heading', { name: '일정 수정' })).toBeInTheDocument()
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('수정된 회의')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].body).toMatchObject({ title: '수정된 회의' })
    expect(requests.posts).toHaveLength(1)
  })
  // 새 일정 창 열림은 페이지 상태가 아니라 별도 스토어로 AI 화면 컨텍스트에 실린다(WP-2544) — 열린 동안 focus, 닫으면 빠진다.
  test('새 일정 창이 열린 동안 AI 화면 컨텍스트 focus 가 「새 일정 작성 중」이고 닫으면 빠진다', async () => {
    const ui = withAppProviders(createElement('div', null, createElement(CalendarPage), createElement(ScreenContextProbe)))
    const { user } = await renderCalendar({ events: [calendarEventAt()] }, {}, ui)
    await screen.findByTestId('calendar-event-1')
    expect(currentScreenContext()?.focus).toBeUndefined()

    await user.click(screen.getByTestId('calendar-new-event'))
    const dialog = await screen.findByTestId('calendar-event-dialog')
    await waitFor(() => expect(currentScreenContext()?.focus).toMatchObject({ type: '일정', label: '새 일정 작성 중' }))

    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(currentScreenContext()?.focus).toBeUndefined())
  })
})

describe('캘린더 기존 일정(칩) 열기 — 월 보기를 한 번만 다시 그린다(WP-2799)', () => {
  test('오늘이 아닌 날짜의 칩에 포커스가 가도 창 열기는 월 보기를 한 번만 다시 그린다', async () => {
    const event = calendarEventAt()
    const { user } = await renderCalendar({
      events: [{ ...event, startsAt: '2026-06-12T01:00:00Z', endsAt: '2026-06-12T02:00:00Z' }],
    })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    const cell = screen.getByTestId('calendar-cell-2026-06-12')
    expect(cell).toHaveAttribute('tabindex', '-1')
    const base = monthRenders.count

    await user.click(chip)
    await screen.findByTestId('calendar-event-dialog')

    expect(monthRenders.count - base).toBe(1)
    expect(cell).toHaveAttribute('tabindex', '0')
  })

  test('부모가 다시 그려지면 오늘 표시와 기본 탭 정지점도 새 날짜를 따른다', async () => {
    const { user } = await renderCalendar({ events: [calendarEventAt()] })
    await screen.findByTestId('calendar-event-1')
    expect(screen.getByTestId('calendar-cell-2026-06-10')).toHaveAttribute('aria-label', expect.stringContaining('오늘'))
    expect(screen.getByTestId('calendar-cell-2026-06-10').querySelector('.rounded-full')).toHaveClass('bg-primary')

    vi.setSystemTime(new Date('2026-06-12T03:00:00Z'))
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    await screen.findByTestId('calendar-event-dialog')

    expect(screen.getByTestId('calendar-cell-2026-06-10').getAttribute('aria-label')).not.toContain('오늘')
    expect(screen.getByTestId('calendar-cell-2026-06-12').getAttribute('aria-label')).toContain('오늘')
    expect(screen.getByTestId('calendar-cell-2026-06-10').querySelector('.rounded-full')).not.toHaveClass('bg-primary')
    expect(screen.getByTestId('calendar-cell-2026-06-12').querySelector('.rounded-full')).toHaveClass('bg-primary')
    expect(screen.getByTestId('calendar-cell-2026-06-12')).toHaveAttribute('tabindex', '0')
  })

  test('월 뷰 안의 초점 이동만으로 다시 그려져도 오늘 표시가 날짜 경계를 따른다', async () => {
    await renderCalendar({ events: [calendarEventAt()] })
    await screen.findByTestId('calendar-event-1')
    vi.setSystemTime(new Date('2026-06-12T03:00:00Z'))

    act(() => screen.getByTestId('calendar-cell-2026-06-11').focus())

    await waitFor(() => {
      expect(screen.getByTestId('calendar-cell-2026-06-10').getAttribute('aria-label')).not.toContain('오늘')
      expect(screen.getByTestId('calendar-cell-2026-06-12').getAttribute('aria-label')).toContain('오늘')
    })
  })

  test('기존 일정 칩을 눌러 창이 떠도 월 보기는 한 번만 다시 그려지고 저장은 PATCH 다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEventAt()] })
    await screen.findByTestId('calendar-event-1')
    const base = monthRenders.count
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    await screen.findByTestId('calendar-event-dialog')
    // 칩 클릭의 스냅숏 동기 갱신(setEditing)과 주소 전이(라우터)가 각각 전체 페이지를 그리던 두 커밋을 한 번으로 합친다 —
    // 목표 1회 이하(수정 전에는 2회).
    expect(monthRenders.count - base).toBeLessThanOrEqual(1)

    // 기본 동작은 그대로 — 기존 일정을 열어 고치면 저장은 PATCH 다.
    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('수정된 회의')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].body).toMatchObject({ title: '수정된 회의' })
  })
})

describe('캘린더 새 일정 창 — 제목 아래 칸 늦은 마운트(WP-2544)', () => {
  test('새 일정 창은 제목·저장 단추가 먼저 보이고 나머지 칸은 첫 페인트 뒤 붙는다', async () => {
    await renderCalendar({ events: [calendarEventAt()] })
    await screen.findByTestId('calendar-event-1')
    // 동기 클릭 — await 사이에 rAF 두 프레임이 지나 칸이 붙어 버리는 일(느린 CI)이 없다.
    fireEvent.click(screen.getByTestId('calendar-new-event'))
    expect(screen.getByTestId('calendar-form-title')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-submit')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-form-reminder')).not.toBeInTheDocument()
    expect(await screen.findByTestId('calendar-form-reminder')).toBeInTheDocument()
  })

  test('기존 일정 수정 창은 모든 칸이 붙는다', async () => {
    const { user } = await renderCalendar({ events: [calendarEventAt()] })
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    await screen.findByTestId('calendar-event-dialog')
    // 제목 아래 칸은 편집 창도 첫 페인트 뒤에 붙는다(WP-2799) — 붙은 뒤 모든 칸이 있는지는 여기서, 지연 그 자체는 calendarEditDeferredMount.test.tsx 가 지킨다
    expect(await screen.findByTestId('calendar-form-reminder')).toBeInTheDocument()
  })

  test('칸이 붙기 전 저장해도 그 값으로 POST 된다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEventAt()] })
    await screen.findByTestId('calendar-event-1')
    // 늦은 마운트 훅을 붙들어 칸이 붙지 않은 채로 저장한다 — 시간(rAF·폴백 타이머)에 기대지 않는다.
    mountHold.on = true
    await user.click(screen.getByTestId('calendar-new-event'))
    await user.click(screen.getByTestId('calendar-form-title'))
    await user.paste('빠른 저장')
    // 제출 직전에도 칸이 아직 없다 — 정말 붙기 전에 저장한다
    expect(screen.queryByTestId('calendar-form-reminder')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.posts).toHaveLength(1))
    // 열 때 기본값 — 지금 시각(고정 시계) 기준 시작, 종료는 시작 + 1시간
    const body = requests.posts[0]
    expect(body).toMatchObject({ title: '빠른 저장' })
    expect(new Date(String(body.startsAt)).getTime()).toBe(NOW.getTime())
    expect(new Date(String(body.endsAt)).getTime() - new Date(String(body.startsAt)).getTime()).toBe(3600_000)
  })

  test('새 일정 창을 연 채 브라우저 앞으로 가기로 이전 일정이 열려도 대화상자는 수정 창 하나다', async () => {
    const { user } = await renderCalendar({ events: [calendarEventAt()] })
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    const edit = await screen.findByTestId('calendar-event-dialog')
    await user.click(within(edit).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await settleHistory()

    await user.click(screen.getByTestId('calendar-new-event'))
    await screen.findByTestId('calendar-event-dialog')
    act(() => window.history.forward())
    await settleHistory()

    // 수정 창이 뜨고 새 일정 창은 닫힌다 — 겹쳐 뜨지 않는다
    await screen.findByRole('heading', { name: '일정 수정' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: '새 일정' })).not.toBeInTheDocument())
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })
})
