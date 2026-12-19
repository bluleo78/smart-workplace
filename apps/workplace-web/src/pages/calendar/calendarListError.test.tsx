// 캘린더 사이드바 「내 캘린더」 목록 조회 실패 — 빈 목록처럼 보이지 않고 실패 안내와 다시 시도를 보인다(WP-3053).
import { screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { calendarApi, fixClock } from '@/test/kits/calendar/calendarPageKit'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { calendar } from '../../../e2e/factories/calendar.factory'

fixClock()

const worksCalendar = calendar({ id: 1, name: 'Works 캘린더', color: 'blue', isDefault: true })

describe('캘린더 목록 실패 안내', () => {
  test('캘린더 목록이 500 이면 내 캘린더 아래에 실패 안내와 다시 시도가 보인다', async () => {
    const api = calendarApi()
    renderPage('/calendar', {
      handlers: [http.get('*/api/v1/calendars', () => new HttpResponse(null, { status: 500 })), ...api.handlers],
    })
    const box = await screen.findByTestId('calendar-list-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(within(box).getByText('캘린더를 불러오지 못했습니다')).toBeInTheDocument()
    expect(within(box).getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
    expect(screen.queryByText('Works 캘린더')).toBeNull()
  })

  test('다시 시도가 성공하면 안내가 사라지고 캘린더가 보인다', async () => {
    const api = calendarApi()
    let calls = 0
    const { user } = renderPage('/calendar', {
      handlers: [
        http.get('*/api/v1/calendars', () => {
          calls++
          return calls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([worksCalendar])
        }),
        ...api.handlers,
      ],
    })
    const box = await screen.findByTestId('calendar-list-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(within(box).getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('Works 캘린더')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-list-error')).toBeNull()
  })

  test('정상 응답이면 실패 안내가 없다', async () => {
    const api = calendarApi()
    renderPage('/calendar', { handlers: api.handlers })
    expect(await screen.findByText('Works 캘린더', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-list-error')).toBeNull()
  })
})
