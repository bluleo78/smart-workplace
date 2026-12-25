// 캘린더 삭제(WP-1140) — 편집 창의 「삭제」는 바로 지우지 않고, 소속 일정이 기본 캘린더로 옮겨진다는 확인 창을 거친다.
// 삭제하면 결과를, 실패하면 오류를 토스트로 알린다. 사이드바 ⋯ → 편집 → 삭제 흐름을 CalendarPage 째로 띄워 본다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createGate, expectBusyButton, expectClosingWith, expectReadyButton, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { calendarHandlers, capture, pinNow, renderCalendarPage } from '@/test/kits/calendar/testkit-b8'

import { calendar } from '../../../e2e/factories/calendar.factory'

beforeEach(pinNow)
afterEach(() => vi.useRealTimers())

type User = ReturnType<typeof renderCalendarPage>['user']

const CALENDARS = [
  calendar({ id: 1, name: '내 캘린더', isDefault: true }),
  calendar({ id: 5, name: '업무85b', color: 'green', isDefault: false }),
]

/** 사이드바 ⋯ → 편집 → 삭제까지 눌러 확인 창을 연다. */
async function openDeleteConfirm(user: ReturnType<typeof renderCalendarPage>['user']) {
  await user.click(await screen.findByTestId('calendar-menu-5'))
  await user.click(await screen.findByTestId('calendar-edit-5'))
  await user.click(await screen.findByRole('button', { name: '삭제' }))
  return screen.findByTestId('calendar-delete-confirm')
}

describe('캘린더 삭제 확인(WP-1140)', () => {
  test('편집 창의 삭제는 바로 지우지 않고, 일정이 기본 캘린더로 옮겨진다는 확인 창을 띄운다 — 취소하면 지우지 않는다', async () => {
    const del = capture('delete', '/calendars/5')
    const { user } = renderCalendarPage('/calendar', [del.handler, ...calendarHandlers({ calendars: CALENDARS })])

    const confirm = await openDeleteConfirm(user)
    expect(confirm).toHaveTextContent('「업무85b」 캘린더를 삭제할까요?')
    expect(confirm).toHaveTextContent('이 캘린더의 일정은 기본 캘린더(내 캘린더)로 옮겨집니다')
    expect(del.urls).toHaveLength(0)

    await user.click(within(confirm).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('calendar-delete-confirm')).not.toBeInTheDocument())
    expect(del.urls).toHaveLength(0)
  })

  test('확인하면 DELETE 하고 결과를 토스트로 알린 뒤 확인 창을 닫는다', async () => {
    const del = capture('delete', '/calendars/5')
    const { user } = renderCalendarPage('/calendar', [del.handler, ...calendarHandlers({ calendars: CALENDARS })])

    const confirm = await openDeleteConfirm(user)
    await user.click(within(confirm).getByTestId('calendar-delete-confirm-submit'))

    await waitFor(() => expect(del.urls).toHaveLength(1))
    expect(await screen.findByText('캘린더를 삭제했습니다. 일정은 Works 캘린더로 옮겼습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('calendar-delete-confirm')).not.toBeInTheDocument())
  })

  test('삭제에 실패하면 오류를 토스트로 알리고 확인 창을 남긴다', async () => {
    const del = capture('delete', '/calendars/5', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))
    const { user } = renderCalendarPage('/calendar', [del.handler, ...calendarHandlers({ calendars: CALENDARS })])

    const confirm = await openDeleteConfirm(user)
    await user.click(within(confirm).getByTestId('calendar-delete-confirm-submit'))

    await waitFor(() => expect(del.urls).toHaveLength(1))
    expect(await screen.findByText(/캘린더 삭제에 실패했습니다|서버 오류/)).toBeInTheDocument()
    expect(screen.getByTestId('calendar-delete-confirm')).toBeInTheDocument()
  })
})

// 확인 창은 닫힘 애니메이션 동안 남아 있다(WP-3479) — 대상 상태가 비어도 글은 열었을 때 그대로이고, 닫히는 창의 확인은 아무것도 보내지 않는다.
describe('닫히는 동안의 확인 창(WP-3479)', () => {
  const CASES = [
    {
      label: '캘린더 삭제',
      testId: 'calendar-delete-confirm',
      open: openDeleteConfirm,
      text: '「업무85b」 캘린더를 삭제할까요?',
      method: 'delete' as const,
      path: '/calendars/5',
    },
    {
      label: '모든 일정 삭제',
      testId: 'calendar-reset-confirm',
      open: async (user: ReturnType<typeof renderCalendarPage>['user']) => {
        await user.click(await screen.findByTestId('calendar-menu-5'))
        await user.click(await screen.findByTestId('calendar-reset-5'))
        return screen.findByTestId('calendar-reset-confirm')
      },
      text: '업무85b의 모든 일정을 영구 삭제합니다',
      method: 'post' as const,
      path: '/calendars/5/reset',
    },
  ]

  /** 확인 창을 열고, 그 뒤부터 닫히는 창이 DOM 에 남게 한다. */
  async function openConfirm({ testId, open, method, path }: (typeof CASES)[number]) {
    const write = capture(method, path)
    const { user } = renderCalendarPage('/calendar', [write.handler, ...calendarHandlers({ calendars: CALENDARS })])
    const dialog = await open(user)
    keepClosingDialogContent()
    return { dialog, submit: within(dialog).getByTestId(`${testId}-submit`), urls: write.urls }
  }

  test.each(CASES)('$label — 취소하면 글이 그대로이고, 닫히는 창의 확인을 눌러도 요청이 없다', async (c) => {
    const { dialog, submit, urls } = await openConfirm(c)
    fireEvent.click(within(dialog).getByText('취소'))
    expectClosingWith(dialog, [c.text])
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    await settle()
    expect(urls).toHaveLength(0)
  })

  test.each(CASES)('$label — 확인해서 닫아도 글이 그대로이고, 다시 눌러도 요청은 1번이다', async (c) => {
    const { dialog, submit, urls } = await openConfirm(c)
    fireEvent.click(submit)
    // 캘린더 삭제는 성공한 뒤에야 닫힌다.
    await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'closed'))
    expect(dialog).toHaveTextContent(c.text)
    await waitFor(() => expect(urls).toHaveLength(1))
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    await settle()
    expect(urls).toHaveLength(1)
    expect(dialog).toHaveTextContent(c.text)
  })
})

describe('캘린더 삭제·모든 일정 삭제의 늦은 응답과 실패(WP-3479 리뷰 후속)', () => {
  const TWO = [...CALENDARS, calendar({ id: 6, name: '개인', color: 'blue', isDefault: false })]
  const openReset = async (user: ReturnType<typeof renderCalendarPage>['user'], id: number) => {
    await user.click(await screen.findByTestId(`calendar-menu-${id}`))
    await user.click(await screen.findByTestId(`calendar-reset-${id}`))
    return screen.findByTestId('calendar-reset-confirm')
  }
  const openDelete = async (user: ReturnType<typeof renderCalendarPage>['user'], id: number) => {
    await user.click(await screen.findByTestId(`calendar-menu-${id}`))
    await user.click(await screen.findByTestId(`calendar-edit-${id}`))
    await user.click(await screen.findByRole('button', { name: '삭제' }))
    return screen.findByTestId('calendar-delete-confirm')
  }

  test.each([
    { label: '캘린더 삭제', testId: 'calendar-delete-confirm', method: 'delete' as const, path: '/calendars/5', open: openDelete, next: '「개인」 캘린더를' },
    { label: '모든 일정 삭제', testId: 'calendar-reset-confirm', method: 'post' as const, path: '/calendars/5/reset', open: openReset, next: '개인의 모든 일정' },
  ])('$label — 앞 요청이 성공해도 그사이 연 다른 캘린더의 확인 창은 남는다', async ({ testId, method, path, open, next }) => {
    const gate = createGate()
    let done = false
    const slow = http[method](`/api/v1${path}`, async () => {
      await gate.opened
      done = true
      return new HttpResponse(null, { status: 204 })
    })
    const { user } = renderCalendarPage('/calendar', [slow, ...calendarHandlers({ calendars: TWO })])
    const first = await open(user, 5)
    await user.click(within(first).getByTestId(`${testId}-submit`))
    if (screen.queryByTestId(testId)) await user.click(screen.getByRole('button', { name: '취소' }))
    await open(user, 6)
    await gate.release()
    await waitFor(() => expect(done).toBe(true))
    await settle()
    expect(screen.getByTestId(testId)).toHaveTextContent(next)
  })

  test('모든 일정 삭제가 실패하면 오류를 토스트로 알린다', async () => {
    const reset = capture('post', '/calendars/5/reset', () => HttpResponse.json({}, { status: 500 }))
    const { user } = renderCalendarPage('/calendar', [reset.handler, ...calendarHandlers({ calendars: CALENDARS })])
    const dialog = await openReset(user, 5)
    await user.click(within(dialog).getByTestId('calendar-reset-confirm-submit'))
    expect(await screen.findByText(/일정을 삭제하지 못했습니다/)).toBeInTheDocument()
  })
})

describe('캘린더를 지운 뒤 초점(WP-3566)', () => {
  const OWN = calendar({ id: 6, name: '개인', color: 'blue', isDefault: false })

  /** 삭제하면 목록에서 빠지는 서버 — 확인 창까지 연다. */
  async function openWith(initial: typeof CALENDARS) {
    let list = initial
    const handlers = [
      http.get('/api/v1/calendars', () => HttpResponse.json(list)),
      http.delete('/api/v1/calendars/5', () => {
        list = list.filter((c) => c.id !== 5)
        return new HttpResponse(null, { status: 204 })
      }),
      ...calendarHandlers({ calendars: initial }),
    ]
    const { user } = renderCalendarPage('/calendar', handlers)
    return { user, confirm: await openDeleteConfirm(user) }
  }

  test.each([
    { label: '다음 행', calendars: [...CALENDARS, OWN], next: 'calendar-menu-6' },
    { label: '마지막 행이면 이전 행', calendars: CALENDARS, next: 'calendar-menu-1' },
  ])('키보드로 지우면 $label의 ⋯ 로 초점이 간다', async ({ calendars, next }) => {
    const { user, confirm } = await openWith(calendars)
    within(confirm).getByTestId('calendar-delete-confirm-submit').focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('calendar-list-item-5')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId(next)).toHaveFocus())
  })

  test.each([
    { how: '취소 단추', close: (user: User, confirm: HTMLElement) => user.click(within(confirm).getByRole('button', { name: '취소' })) },
    { how: 'Esc', close: (user: User) => user.keyboard('{Escape}') },
  ])('$how 로 취소하면 그 캘린더의 ⋯ 로 초점이 돌아온다', async ({ close }) => {
    const { user, confirm } = await openWith(CALENDARS)
    await close(user, confirm)
    await waitFor(() => expect(screen.queryByTestId('calendar-delete-confirm')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('calendar-menu-5')).toHaveFocus())
  })

  test('지우는 동안 「삭제」 단추는 꺼지지 않고 다시 눌러도 요청은 1번이다 — 실패하면 초점이 그 단추에 남는다', async () => {
    const gate = createGate()
    let sent = 0
    const slow = http.delete('/api/v1/calendars/5', async () => {
      sent += 1
      await gate.opened
      return HttpResponse.json({ message: '서버 오류' }, { status: 500 })
    })
    const { user } = renderCalendarPage('/calendar', [slow, ...calendarHandlers({ calendars: CALENDARS })])
    const submit = within(await openDeleteConfirm(user)).getByTestId('calendar-delete-confirm-submit')
    submit.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
    expectBusyButton(submit)
    fireEvent.click(submit)
    await settle()
    expect(sent).toBe(1)
    await gate.release()
    await waitFor(() => expect(submit).not.toHaveAttribute('aria-busy'))
    expectReadyButton(submit)
    expect(submit).toHaveFocus()
    // 실패한 뒤에는 다시 보낼 수 있다
    await user.keyboard('{Enter}')
    await waitFor(() => expect(sent).toBe(2))
  })
})
