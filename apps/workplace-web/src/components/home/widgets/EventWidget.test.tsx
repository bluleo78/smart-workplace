// 홈 일정 위젯 — 다시 열 때 서버 상태를 따른다(WP-2791).
// 같은 QueryClient(staleTime 30초, 앱 기본과 동일)에서 위젯을 언마운트·재마운트해, 캐시를 쓰지 않고 다시 조회하는지 본다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import EventWidget from './EventWidget'

const URL = '/api/v1/calendar/events/5'

const event = (title: string) => ({
  id: 5, title, startsAt: '2026-12-14T01:00:00Z', endsAt: '2026-12-14T02:00:00Z', allDay: false, location: null, description: null,
})

/** 위젯을 껐다 켜는 단추가 달린 틀 — 같은 QueryClient 로 재마운트한다. */
function Harness() {
  const [shown, setShown] = useState(true)
  return (
    <>
      <button onClick={() => setShown((s) => !s)}>토글</button>
      {shown && <EventWidget params={{ eventId: 5 }} />}
    </>
  )
}

/** 응답을 바꿔 가며 쓰는 핸들러 — calls 로 GET 횟수를 센다. */
function setup() {
  const state = { calls: 0, respond: () => HttpResponse.json(event('주간 회의')) as Response }
  const handler = http.get(URL, () => {
    state.calls += 1
    return state.respond()
  })
  return { state, handler }
}

async function remount(user: ReturnType<typeof renderScreen>['user']) {
  await user.click(screen.getByRole('button', { name: '토글' }))
  await user.click(screen.getByRole('button', { name: '토글' }))
}

test.each([404, 403])('다시 열었을 때 %i 면 옛 내용 대신 사라짐 안내만 보이고 다시 시도는 없다', async (status) => {
  const { state, handler } = setup()
  const { user } = renderScreen(<Harness />, { handlers: [handler] })
  expect(await screen.findByText('주간 회의')).toBeInTheDocument()

  state.respond = () => HttpResponse.json({ message: 'x' }, { status })
  await remount(user)

  expect(await screen.findByTestId('event-gone')).toBeInTheDocument()
  expect(screen.getByText('일정을 찾을 수 없습니다')).toBeInTheDocument()
  expect(screen.queryByText('주간 회의')).toBeNull()
  expect(screen.queryByRole('button', { name: /다시 시도/ })).toBeNull()
})

test('다시 열었을 때 200 으로 바뀐 내용이면 새 내용이 보인다', async () => {
  const { state, handler } = setup()
  const { user } = renderScreen(<Harness />, { handlers: [handler] })
  expect(await screen.findByText('주간 회의')).toBeInTheDocument()

  state.respond = () => HttpResponse.json(event('바뀐 회의'))
  await remount(user)

  expect(await screen.findByText('바뀐 회의')).toBeInTheDocument()
  expect(state.calls).toBe(2)
})

test('500 이면 기존대로 다시 시도가 있는 오류 안내', async () => {
  renderScreen(<EventWidget params={{ eventId: 5 }} />, {
    handlers: [http.get(URL, () => HttpResponse.json({ message: 'x' }, { status: 500 }))],
  })
  const err = await screen.findByTestId('event-error')
  expect(err).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  expect(screen.queryByTestId('event-gone')).toBeNull()
})
