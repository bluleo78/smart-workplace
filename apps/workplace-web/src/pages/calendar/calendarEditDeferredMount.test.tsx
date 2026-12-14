// @vitest-environment jsdom
// 기존 일정 창은 제목과 저장 단추를 먼저 표시하고 나머지 칸을 첫 페인트 뒤에 붙인다(WP-2799).
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'

import { calendarEvent } from '../../../e2e/factories/calendar.factory'

fixClock()

/** 고정 시계와 같은 달에 표시할 일정. */
const calendarEventAt = () => calendarEvent({ id: 1, title: '팀 회의' })

// calendarCreateRerender.test.tsx 와 같이 rAF와 타이머가 실행돼도 폼이 마운트되는 시점을 제어한다.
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
  mountHold.on = false
})

describe('캘린더 기존 일정 창 — 제목 아래 칸 늦은 마운트(WP-2799)', () => {
  test('첫 페인트 뒤에 제목 아래 칸이 붙고 제목을 바꿔 저장할 수 있다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEventAt()] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    mountHold.on = true
    // 프레임이 지나기 전에 hold 를 풀 수 있도록 동기로 클릭한다.
    fireEvent.click(chip)
    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-title')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-submit')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-form-reminder')).not.toBeInTheDocument()

    mountHold.on = false
    expect(await screen.findByTestId('calendar-form-reminder')).toBeInTheDocument()

    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('수정된 회의')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(requests.patches[0].body).toMatchObject({ title: '수정된 회의' })
  })

  test('칸이 붙기 전 저장해도 고친 제목으로 PATCH 된다', async () => {
    const { user, requests } = await renderCalendar({ events: [calendarEventAt()] })
    const chip = (await screen.findAllByTestId('calendar-event-1'))[0]
    mountHold.on = true
    fireEvent.click(chip)

    const title = screen.getByTestId('calendar-form-title')
    await user.clear(title)
    await user.paste('빠른 수정')
    // rAF가 실행됐더라도 제목 아래 칸이 붙기 전에 제출한다.
    expect(screen.queryByTestId('calendar-form-reminder')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    // 아직 입력 칸이 없는 시작·종료 시각은 열 때 채운 기존 일정 값으로 보낸다.
    const { body } = requests.patches[0]
    expect(body.title).toBe('빠른 수정')
    expect(new Date(String(body.startsAt)).toISOString()).toBe('2026-06-10T01:00:00.000Z')
    expect(new Date(String(body.endsAt)).toISOString()).toBe('2026-06-10T02:00:00.000Z')
  })
})
