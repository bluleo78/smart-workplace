// @vitest-environment jsdom
// 새 일정 저장 성공은 그 저장을 낸 창만 닫는다(WP-2558).
// 저장이 늦는 사이 창을 닫고 다시 열었을 때, 앞 저장의 성공이 새로 연 창(입력 중인 내용)을 닫아 버리면 안 된다.
import { screen, waitFor } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'

fixClock()

/**
 * 저장 응답을 붙든 채 새 일정 「첫 일정」을 저장하고 Esc 로 창을 닫는다.
 * 돌려준 finishSave 는 붙든 저장을 풀고, 성공 처리(목록 재조회)가 끝날 때까지 기다린다.
 */
async function saveAndCloseWhilePending() {
  let release!: () => void
  const hold = new Promise<void>((r) => {
    release = r
  })
  const view = await renderCalendar({ holdPost: () => hold })
  const { user, requests } = view
  await user.click(screen.getByTestId('calendar-new-event'))
  await user.click(screen.getByTestId('calendar-form-title'))
  await user.paste('첫 일정')
  await user.click(screen.getByTestId('calendar-form-submit'))
  await waitFor(() => expect(requests.posts).toHaveLength(1))

  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())

  const finishSave = async () => {
    const before = requests.eventLists
    release()
    await waitFor(() => expect(requests.eventLists).toBeGreaterThan(before))
  }
  return { ...view, finishSave }
}

describe('캘린더 새 일정 창 — 늦은 저장 성공과 다시 연 창', () => {
  test('저장이 늦는 사이 닫고 다시 연 창은 앞 저장이 성공해도 닫히지 않고 입력이 남는다', async () => {
    const { user, finishSave } = await saveAndCloseWhilePending()

    await user.click(screen.getByTestId('calendar-new-event'))
    await user.click(await screen.findByTestId('calendar-form-title'))
    await user.paste('두 번째')

    await finishSave()

    expect(screen.getByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-title')).toHaveValue('두 번째')
  })

  test('저장이 늦는 사이 닫기만 하면 성공 뒤에도 창은 닫힌 채고 다시 열 수 있다', async () => {
    const { user, finishSave } = await saveAndCloseWhilePending()

    await finishSave()
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('calendar-new-event'))
    expect(await screen.findByTestId('calendar-event-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-form-title')).toHaveValue('')
  })
})
