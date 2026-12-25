// 설정 › 휴무일(HolidaySettingsPage, WP-3037) — 화면 컴포넌트 테스트.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { expectBusyButton, expectHeldEnterIgnored, expectReadyButton } from '@/test/dialogSubmit'
import { renderScreen } from '@/test/renderScreen'
import { testAuthValue } from '@/test/renderWithProviders'

import { withAssistant } from '../settings/testkit-b7'
import HolidaySettingsPage from './HolidaySettingsPage'

const BASE = {
  publicHolidayCount: 15,
  publicHolidayRefreshedAt: '2026-12-01T03:00:00Z',
  companyHolidays: [{ id: 7, date: '2027-02-04', name: '창립기념일', yearly: true }],
}

/** 화면을 띄운다 — POST 본문은 posts, DELETE 한 id 는 deletes, GET 횟수는 gets.n 에 쌓인다. */
async function openHolidays(over: Record<string, unknown> = {}, postStatus = 201, deleteStatus = 204) {
  const posts: unknown[] = []
  const deletes: string[] = []
  const gets = { n: 0 }
  const view = renderScreen(withAssistant(<HolidaySettingsPage />), {
    path: '/settings/holidays',
    auth: { user: { ...testAuthValue.user!, aiAvailable: true } },
    handlers: [
      http.get('/api/v1/admin/holidays', () => {
        gets.n++
        return HttpResponse.json({ ...BASE, ...over })
      }),
      http.post('/api/v1/admin/holidays', async ({ request }) => {
        posts.push(await request.json())
        return postStatus === 201
          ? HttpResponse.json({ id: 8, date: '2027-02-04', name: '창립기념일', yearly: true }, { status: 201 })
          : HttpResponse.json({ message: '이미 있는 휴무일입니다' }, { status: postStatus })
      }),
      http.delete('/api/v1/admin/holidays/:id', ({ params }) => {
        deletes.push(String(params.id))
        return deleteStatus === 204
          ? new HttpResponse(null, { status: 204 })
          : HttpResponse.json({ message: '휴무일을 찾을 수 없습니다' }, { status: deleteStatus })
      }),
    ],
  })
  await screen.findByText('창립기념일')
  return { ...view, posts, deletes, gets }
}

async function fill(user: Awaited<ReturnType<typeof openHolidays>>['user']) {
  fireEvent.change(screen.getByLabelText('날짜'), { target: { value: '2027-02-04' } })
  await user.type(screen.getByLabelText('이름'), '창립기념일')
  await user.click(screen.getByRole('checkbox', { name: '매년 반복' }))
}

test('공휴일 자동 반영 안내와 올해 공휴일 수·마지막 갱신 시각을 보인다', async () => {
  await openHolidays()
  expect(screen.getByText('공휴일·대체공휴일은 자동으로 반영됩니다. 따로 등록하지 않아도 됩니다.')).toBeInTheDocument()
  expect(screen.getByText(/올해 공휴일 15일/)).toBeInTheDocument()
  expect(screen.getByText(/마지막 갱신 2026-12-01 \d\d:\d\d/)).toBeInTheDocument()
})

test('갱신 기록이 없으면 「기본 표」를 보인다', async () => {
  await openHolidays({ publicHolidayRefreshedAt: null })
  expect(screen.getByText(/마지막 갱신 기본 표/)).toBeInTheDocument()
})

test('회사 휴무일 목록에 날짜·이름·매년 반복을 보인다', async () => {
  await openHolidays({
    companyHolidays: [
      { id: 7, date: '2027-02-04', name: '창립기념일', yearly: true },
      { id: 9, date: '2027-05-03', name: '임시 휴무', yearly: false },
    ],
  })
  // 매년 반복 행은 월·일만, 일회 행은 날짜와 요일.
  expect(screen.getByText('2월 4일')).toBeInTheDocument()
  expect(screen.queryByText(/2027-02-04/)).not.toBeInTheDocument()
  expect(screen.getByText('2027-05-03 (월)')).toBeInTheDocument()
  expect(screen.getAllByText('매년')).toHaveLength(1)
})

test('날짜나 이름이 비면 추가 단추가 잠긴다', async () => {
  const { user } = await openHolidays()
  const addBtn = screen.getByRole('button', { name: '추가' })
  expect(addBtn).toBeDisabled()
  await user.type(screen.getByLabelText('이름'), '휴무')
  expect(addBtn).toBeDisabled()
  fireEvent.change(screen.getByLabelText('날짜'), { target: { value: '2027-02-04' } })
  expect(addBtn).toBeEnabled()
})

test('추가하면 POST 를 보내고 목록을 다시 읽고 폼을 비운다', async () => {
  const { user, posts, gets } = await openHolidays()
  await fill(user)
  await user.click(screen.getByRole('button', { name: '추가' }))
  await waitFor(() => expect(posts).toEqual([{ date: '2027-02-04', name: '창립기념일', yearly: true }]))
  await waitFor(() => expect(gets.n).toBe(2))
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(''))
})

test('409 면 「이미 있는 휴무일입니다」를 보인다', async () => {
  const { user } = await openHolidays({}, 409)
  await fill(user)
  await user.click(screen.getByRole('button', { name: '추가' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('이미 있는 휴무일입니다')
})

test('목록을 못 불러오면 오류 안내를 보이고 추가 폼은 숨긴다', async () => {
  renderScreen(withAssistant(<HolidaySettingsPage />), {
    path: '/settings/holidays',
    auth: { user: { ...testAuthValue.user!, aiAvailable: true } },
    handlers: [http.get('/api/v1/admin/holidays', () => HttpResponse.json({ message: 'boom' }, { status: 500 }))],
  })
  expect(await screen.findByText('휴무일을 불러오지 못했습니다')).toBeInTheDocument()
  expect(screen.queryByLabelText('날짜')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '추가' })).not.toBeInTheDocument()
})

test('삭제 단추가 DELETE 를 보낸다', async () => {
  const { user, deletes } = await openHolidays()
  await user.click(screen.getByRole('button', { name: '창립기념일 삭제' }))
  await waitFor(() => expect(deletes).toEqual(['7']))
})

// 다른 관리자가 먼저 지워 404 가 나도 목록을 다시 읽어 지워진 행이 남지 않게 한다.
test('삭제가 404 여도 목록을 다시 읽고 실패 토스트는 내지 않는다', async () => {
  const { user, deletes, gets } = await openHolidays({}, 201, 404)
  await user.click(screen.getByRole('button', { name: '창립기념일 삭제' }))
  await waitFor(() => expect(deletes).toEqual(['7']))
  await waitFor(() => expect(gets.n).toBe(2))
  expect(screen.queryByText('휴무일을 찾을 수 없습니다')).not.toBeInTheDocument()
})

// 추가 실패 안내는 입력을 고치면 사라진다(고친 값에 대한 안내가 아니므로).
test('추가 실패 안내는 입력을 바꾸면 사라진다', async () => {
  const { user } = await openHolidays({}, 409)
  await fill(user)
  await user.click(screen.getByRole('button', { name: '추가' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('이미 있는 휴무일입니다')
  await user.type(screen.getByLabelText('이름'), '2')
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
})

// 첫 조회 중·실패 때 공휴일 절이 빈 채로 남지 않는다.
test('공휴일 절도 불러오는 중·실패 상태를 보인다', async () => {
  // 응답을 붙잡아 두었다가 풀어 「불러오는 중」을 확실히 본 뒤 실패 응답을 보낸다.
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  renderScreen(withAssistant(<HolidaySettingsPage />), {
    path: '/settings/holidays',
    auth: { user: { ...testAuthValue.user!, aiAvailable: true } },
    handlers: [
      http.get('/api/v1/admin/holidays', async () => {
        await held
        return HttpResponse.json({ message: 'boom' }, { status: 500 })
      }),
    ],
  })
  expect(await screen.findByTestId('public-holiday-loading')).toHaveTextContent('불러오는 중…')
  release()
  expect(await screen.findByTestId('public-holiday-error')).toHaveTextContent('공휴일 정보를 불러오지 못했습니다')
})

// WP-3570 — 추가·삭제 뒤 포커스. 목록이 실제로 바뀌어야 하므로 POST·DELETE 를 반영하는 상태형 핸들러를 쓴다.
const ROWS = [
  { id: 7, date: '2027-02-04', name: '창립기념일', yearly: true },
  { id: 9, date: '2027-05-03', name: '임시 휴무', yearly: false },
  { id: 11, date: '2027-06-01', name: '워크숍', yearly: false },
]

/**
 * 상태형 화면 — hold 가 true 면 POST·DELETE 응답을 release() 까지 붙잡는다.
 * postStatus·deleteStatus 로 실패 응답을 흉내 낸다.
 */
async function openStateful({ rows = ROWS, hold = false, postStatus = 201, deleteStatus = 204 } = {}) {
  let list = [...rows]
  const posts: unknown[] = []
  const deletes: string[] = []
  let release: () => void = () => {}
  const held = hold ? new Promise<void>((r) => (release = r)) : Promise.resolve()
  const view = renderScreen(withAssistant(<HolidaySettingsPage />), {
    path: '/settings/holidays',
    auth: { user: { ...testAuthValue.user!, aiAvailable: true } },
    handlers: [
      http.get('/api/v1/admin/holidays', () => HttpResponse.json({ ...BASE, companyHolidays: list })),
      http.post('/api/v1/admin/holidays', async ({ request }) => {
        const body = (await request.json()) as { date: string; name: string; yearly: boolean }
        posts.push(body)
        await held
        if (postStatus !== 201) return HttpResponse.json({ message: '이미 있는 휴무일입니다' }, { status: postStatus })
        const row = { id: 100 + posts.length, ...body }
        list = [...list, row]
        return HttpResponse.json(row, { status: 201 })
      }),
      http.delete('/api/v1/admin/holidays/:id', async ({ params }) => {
        deletes.push(String(params.id))
        await held
        if (deleteStatus !== 204) return HttpResponse.json({ message: '삭제 서버 오류' }, { status: deleteStatus })
        list = list.filter((h) => h.id !== Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  await screen.findByRole('button', { name: `${rows[0].name} 삭제` })
  return { ...view, posts, deletes, release: () => release() }
}

type User = Awaited<ReturnType<typeof openStateful>>['user']

const addButton = () => screen.getByRole('button', { name: '추가' })
const deleteButton = (name: string) => screen.getByRole('button', { name: `${name} 삭제` })

/** 요소에 포커스를 두고 키보드 Enter 로 누른다. */
async function pressEnter(user: User, el: HTMLElement) {
  act(() => el.focus())
  await user.keyboard('{Enter}')
}

async function fillNew(user: User) {
  fireEvent.change(screen.getByLabelText('날짜'), { target: { value: '2027-07-01' } })
  await user.type(screen.getByLabelText('이름'), '새 휴무')
}

test('추가하면 포커스가 날짜 칸으로 간다', async () => {
  const { user } = await openStateful()
  await fillNew(user)
  await pressEnter(user, addButton())
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(''))
  await waitFor(() => expect(screen.getByLabelText('날짜')).toHaveFocus())
})

test('이름 칸에서 Enter 로 추가해도 날짜 칸으로 간다', async () => {
  const { user } = await openStateful()
  await fillNew(user)
  await pressEnter(user, screen.getByLabelText('이름'))
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(''))
  await waitFor(() => expect(screen.getByLabelText('날짜')).toHaveFocus())
})

test('추가가 실패하면 포커스가 추가 단추에 남는다', async () => {
  const { user } = await openStateful({ postStatus: 409 })
  await fillNew(user)
  await pressEnter(user, addButton())
  await screen.findByRole('alert')
  expect(addButton()).toHaveFocus()
  // 누르고 있는 Enter 가 실패할 때마다 다시 요청하지 않는 것까지 본다
  expectReadyButton(addButton())
})

test('추가를 기다리는 동안 폼 밖으로 옮긴 포커스는 빼앗지 않는다', async () => {
  const { user, posts, release } = await openStateful({ hold: true })
  await fillNew(user)
  await pressEnter(user, addButton())
  await waitFor(() => expect(posts).toHaveLength(1))
  act(() => deleteButton('창립기념일').focus())
  release()
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(''))
  expect(deleteButton('창립기념일')).toHaveFocus()
})

test('추가를 기다리는 동안 다시 누르면 요청을 또 보내지 않는다', async () => {
  const { user, posts, release } = await openStateful({ hold: true })
  await fillNew(user)
  await pressEnter(user, addButton())
  await waitFor(() => expect(addButton()).toHaveAttribute('aria-disabled', 'true'))
  expectBusyButton(addButton())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(posts).toHaveLength(1))
  release()
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(''))
  expect(posts).toHaveLength(1)
})

test('다시 그려지기 전에 두 번 제출해도 요청은 한 번이고, 끝나면 다시 추가할 수 있다', async () => {
  const { user, posts } = await openStateful({ postStatus: 409 })
  await fillNew(user)
  const form = screen.getByLabelText('이름').closest('form')!
  // 같은 틱의 두 제출 — fireEvent 는 매번 다시 그려 경합이 생기지 않는다.
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await screen.findByRole('alert')
  expect(posts).toHaveLength(1)
  // 실패로 끝나도 막기가 풀린다
  await user.click(addButton())
  await waitFor(() => expect(posts).toHaveLength(2))
})

test('다시 시도한 직후 입력이 바뀌어도 추가가 막힌 채로 남지 않는다', async () => {
  const { user, posts } = await openStateful({ postStatus: 409 })
  await fillNew(user)
  await user.click(addButton())
  await screen.findByRole('alert')
  // 요청 중 모습이 그려지기 전에 입력이 바뀐다 — 이때 앞 실패를 지우면(reset) 끝났다는 알림을 받지 못한다.
  act(() => {
    screen.getByLabelText('이름').closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: '새 휴무 2' } })
  })
  await waitFor(() => expect(posts).toHaveLength(2))
  await screen.findByRole('alert')
  await user.click(addButton())
  await waitFor(() => expect(posts).toHaveLength(3))
})

test.each(['날짜', '이름'])('%s 칸에서 누르고 있는 Enter 의 반복은 제출하지 않는다', async (label) => {
  await openStateful()
  expectHeldEnterIgnored(screen.getByLabelText(label))
})

test('추가를 기다리는 동안 빈 곳을 눌러 폼을 떠났으면 날짜 칸으로 끌어오지 않는다', async () => {
  const { user, posts, release } = await openStateful({ hold: true })
  await fillNew(user)
  await pressEnter(user, screen.getByLabelText('이름'))
  await waitFor(() => expect(posts).toHaveLength(1))
  act(() => screen.getByLabelText('이름').blur())
  release()
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(''))
  expect(document.body).toHaveFocus()
})

// Safari 는 마우스로 누른 단추 대신 초점을 받는 조상(앱에서는 main)에 초점을 준다 — 누를 때부터 거기였으면 떠난 것이 아니다.
test('누를 때 포커스가 폼 밖 조상에 있었으면 추가 뒤 날짜 칸으로 간다', async () => {
  const { user } = await openStateful()
  await fillNew(user)
  const ancestor = screen.getByTestId('page-body')
  ancestor.tabIndex = -1
  act(() => ancestor.focus())
  fireEvent.click(addButton())
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(''))
  expect(screen.getByLabelText('날짜')).toHaveFocus()
})

test('추가를 기다리는 동안 입력 칸을 잠근다 — 끝나면 비워져 그동안 친 글이 사라지므로', async () => {
  const { user, posts, release } = await openStateful({ hold: true })
  await fillNew(user)
  await pressEnter(user, addButton())
  await waitFor(() => expect(posts).toHaveLength(1))
  expect(screen.getByLabelText('날짜')).toHaveAttribute('readonly')
  expect(screen.getByLabelText('이름')).toHaveAttribute('readonly')
  await user.click(screen.getByRole('checkbox', { name: '매년 반복' }))
  expect(screen.getByRole('checkbox', { name: '매년 반복' })).not.toBeChecked()
  release()
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(''))
  expect(screen.getByLabelText('날짜')).not.toHaveAttribute('readonly')
  expect(screen.getByLabelText('이름')).not.toHaveAttribute('readonly')
})

test('삭제를 기다리는 동안 빈 곳을 눌러 떠났으면 다른 행의 삭제 단추로 끌어오지 않는다', async () => {
  const { user, deletes, release } = await openStateful({ hold: true })
  await pressEnter(user, deleteButton('임시 휴무'))
  await waitFor(() => expect(deletes).toHaveLength(1))
  await act(async () => deleteButton('임시 휴무').blur())
  release()
  await waitFor(() => expect(screen.queryByRole('button', { name: '임시 휴무 삭제' })).not.toBeInTheDocument())
  expect(document.body).toHaveFocus()
})

test('가운데 행을 지우면 다음 행의 삭제 단추로 간다', async () => {
  const { user } = await openStateful()
  await pressEnter(user, deleteButton('임시 휴무'))
  await waitFor(() => expect(screen.queryByRole('button', { name: '임시 휴무 삭제' })).not.toBeInTheDocument())
  await waitFor(() => expect(deleteButton('워크숍')).toHaveFocus())
})

test('마지막 행을 지우면 앞 행의 삭제 단추로 간다', async () => {
  const { user } = await openStateful()
  await pressEnter(user, deleteButton('워크숍'))
  await waitFor(() => expect(screen.queryByRole('button', { name: '워크숍 삭제' })).not.toBeInTheDocument())
  await waitFor(() => expect(deleteButton('임시 휴무')).toHaveFocus())
})

test('하나뿐인 휴무일을 지우면 날짜 칸으로 간다', async () => {
  const { user } = await openStateful({ rows: [ROWS[0]] })
  await pressEnter(user, deleteButton('창립기념일'))
  await waitFor(() => expect(screen.queryByRole('button', { name: '창립기념일 삭제' })).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByLabelText('날짜')).toHaveFocus())
})

test('삭제를 기다리는 동안 다른 행을 지우지 않는다', async () => {
  const { user, deletes, release } = await openStateful({ hold: true })
  await user.click(deleteButton('창립기념일'))
  await waitFor(() => expect(deleteButton('워크숍')).toHaveAttribute('aria-disabled', 'true'))
  // 처리 중 표시는 지우는 행에만 단다
  expectBusyButton(deleteButton('창립기념일'))
  expect(deleteButton('워크숍')).not.toHaveAttribute('aria-busy')
  // 평소 색(기본 글자색)을 그대로 옅게 한다 — 흐린 글자색으로 바꾸지 않는다
  expect(deleteButton('워크숍')).toHaveClass('text-foreground/50', 'dark:hover:bg-transparent')
  await user.click(deleteButton('워크숍'))
  release()
  await waitFor(() => expect(screen.queryByRole('button', { name: '창립기념일 삭제' })).not.toBeInTheDocument())
  expect(deletes).toEqual(['7'])
})

test('삭제가 실패하면 포커스가 누른 단추에 남는다', async () => {
  const { user } = await openStateful({ deleteStatus: 500 })
  await pressEnter(user, deleteButton('임시 휴무'))
  await screen.findByText('삭제 서버 오류')
  expect(deleteButton('임시 휴무')).toHaveFocus()
})

test('삭제 단추에서 Enter 를 누르고 있어도 한 건만 지운다', async () => {
  await openStateful()
  expectHeldEnterIgnored(deleteButton('임시 휴무'))
})
