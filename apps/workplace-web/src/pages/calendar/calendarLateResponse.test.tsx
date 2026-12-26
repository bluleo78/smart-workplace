// @vitest-environment jsdom
// happy-dom(화면 테스트 기본, WP-1002)과 포커스 이동 처리가 달라 이 파일은 jsdom 에서 돈다.
// 캘린더 창의 늦은 응답(WP-3493) — 앞 요청이 끝나기 전에 다른 일정·태그·캘린더 창을 열었을 때, 늦게 온 앞 응답이
// 지금 열린 창을 닫거나 되돌리지 않는지, 닫히는 창의 글이 열었을 때 그대로인지 CalendarPage 째로 띄워 본다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { createGate, expectClosingWith, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { goBack, settleHistory } from '@/test/history'
import { fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'
import { drag } from '@/test/kits/calendar/dragEvent'
import type { CalendarEvent, CalendarTag } from '@/types/calendar'

import { calendar, calendarEvent, recurringCalendarEvent } from '../../../e2e/factories/calendar.factory'

fixClock()

const MASTER_ID = 5
const OCC_DATES = ['2026-06-08T01:00:00Z', '2026-06-15T01:00:00Z']
const occTestId = (occ: string) => `calendar-event-${MASTER_ID}-${occ}`
const A = calendarEvent({ id: 1, title: '팀 회의' })
const B = calendarEvent({ id: 2, title: '점심 약속', startsAt: '2026-06-17T03:00:00Z', endsAt: '2026-06-17T04:00:00Z' })
const EVENTS = [A, B, ...recurringCalendarEvent(MASTER_ID, OCC_DATES)]

/** 붙들어 둔 쓰기 응답 — release 하면 respond 를 돌려주고, 응답이 화면에 반영될 때까지 기다린다. */
function heldWrite(method: 'post' | 'patch' | 'put' | 'delete', path: string, respond: () => Response) {
  const gate = createGate()
  let sent = 0
  let done = false
  const handler = http[method](`/api/v1${path}`, async () => {
    sent++
    await gate.opened
    done = true
    return respond()
  })
  return {
    handler,
    count: () => sent,
    sent: () => waitFor(() => expect(sent).toBe(1)),
    release: async () => {
      await gate.release()
      await waitFor(() => expect(done).toBe(true))
      await settle()
    },
  }
}
const noContent = () => new HttpResponse(null, { status: 204 })
const serverError = () => HttpResponse.json({ message: 'boom' }, { status: 500 })
const conflict = () => HttpResponse.json({ message: '먼저 고침', errors: { code: 'EVENT_CONFLICT' } }, { status: 409 })

/** 일정 칩을 눌러 창을 연다. */
async function openEvent(user: UserEvent, testId: string) {
  await user.click((await screen.findAllByTestId(testId))[0])
  return screen.findByTestId('calendar-event-dialog')
}
/** 열린 일정 창의 제목 칸 값. */
const openTitle = () => (screen.getByTestId('calendar-form-title') as HTMLInputElement).value
/** 열린 일정 창에 쓰던 제목을 남긴다 — 창이 다시 마운트되면 사라진다. */
async function typeTitle(user: UserEvent, title: string) {
  const input = screen.getByTestId('calendar-form-title')
  await user.clear(input)
  await user.paste(title)
}
/** 열린 단일 일정을 삭제까지 확인한다. */
async function confirmDelete(user: UserEvent) {
  await user.click(screen.getByTestId('calendar-form-delete'))
  await user.click(await screen.findByTestId('calendar-confirm-delete-confirm'))
}

describe('일정 — 앞 요청의 늦은 응답(WP-3493)', () => {
  test.each([
    { label: '삭제가 성공해도', respond: noContent },
    { label: '삭제가 실패해도', respond: serverError },
  ])('일정 A $label 그사이 연 B 창과 쓰던 내용이 남는다', async ({ respond }) => {
    const del = heldWrite('delete', '/calendar/events/1', respond)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await del.sent()
    await openEvent(user, 'calendar-event-2')
    await typeTitle(user, '쓰던 B')
    await del.release()
    expect(openTitle()).toBe('쓰던 B')
  })

  // 같은 회차를 다시 열면 주소도 히스토리 항목도 그대로다 — 「몇 번째로 연 창인가」로만 가른다.
  test.each([
    { label: '성공해도', respond: () => HttpResponse.json(EVENTS[2]) },
    { label: '충돌로 막혀도', respond: conflict },
  ])('범위 수정이 늦게 $label 그사이 다시 연 같은 회차 창과 쓰던 내용이 남는다', async ({ respond }) => {
    const patch = heldWrite('patch', `/calendar/events/${MASTER_ID}`, respond)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [patch.handler] })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '고친 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    await patch.sent()
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '다시 쓰던 회차')
    await patch.release()
    expect(openTitle()).toBe('다시 쓰던 회차')
  })

  test('A 삭제 중에 다시 열어 삭제 확인을 띄운 뒤 앞 삭제가 실패하면 확인 창만 남는다', async () => {
    const del = heldWrite('delete', '/calendar/events/1', serverError)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await del.sent()
    await openEvent(user, 'calendar-event-1')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await screen.findByTestId('calendar-confirm-delete-dialog')
    await del.release()
    expect(screen.getByTestId('calendar-confirm-delete-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
  })

  test.each([
    { label: '삭제 확인', eventId: 1, testId: 'calendar-event-1', first: 'calendar-confirm-delete-confirm', second: 'calendar-confirm-delete-dialog' },
    {
      label: '범위 선택',
      eventId: MASTER_ID,
      testId: occTestId(OCC_DATES[0]),
      first: 'calendar-recurrence-scope-this',
      second: 'calendar-recurrence-scope-this',
    },
  ])('삭제 중에 다시 열어 $label 창을 띄운 뒤 앞 삭제가 성공하면 창이 모두 닫힌다', async ({ eventId, testId, first, second }) => {
    const del = heldWrite('delete', `/calendar/events/${eventId}`, noContent)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, testId)
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId(first))
    await del.sent()
    await openEvent(user, testId)
    await user.click(screen.getByTestId('calendar-form-delete'))
    await screen.findByTestId(second)
    await del.release()
    await waitFor(() => expect(screen.queryByTestId(second)).not.toBeInTheDocument())
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    expect(del.count()).toBe(1)
  })

  // 뒤로 간 뒤 다시 열면 새 히스토리 항목이다 — 보낼 때의 닫기 함수로는 안 닫힌다.
  test('삭제 중에 뒤로 가서 다시 연 일정 창도 삭제가 성공하면 닫힌다', async () => {
    const del = heldWrite('delete', '/calendar/events/1', noContent)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await del.sent()
    await goBack()
    await openEvent(user, 'calendar-event-1')
    await del.release()
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })

  test.each([
    { label: '전체 일정', scope: 'all', from: 0, open: 1, closes: true },
    { label: '이후 모든 일정', scope: 'following', from: 0, open: 1, closes: true },
    { label: '이후 모든 일정(앞 회차를 연 경우)', scope: 'following', from: 1, open: 0, closes: false },
  ])('같은 시리즈 — $label 삭제가 성공하면 지워진 회차의 창만 닫힌다', async ({ scope, from, open, closes }) => {
    const del = heldWrite('delete', `/calendar/events/${MASTER_ID}`, noContent)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, occTestId(OCC_DATES[from]))
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId(`calendar-recurrence-scope-${scope}`))
    await del.sent()
    await openEvent(user, occTestId(OCC_DATES[open]))
    await typeTitle(user, '쓰던 회차')
    await del.release()
    if (closes) await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    else expect(openTitle()).toBe('쓰던 회차')
  })

  // 닫고 다시 연 창은 새 히스토리 항목이다 — 앞 저장의 늦은 성공이 닫으면 다시 쓰던 내용을 잃는다.
  test('앞 저장 중에 닫고 다시 연 같은 일정 창은 저장이 성공해도 쓰던 내용과 함께 남는다', async () => {
    const patch = heldWrite('patch', '/calendar/events/1', () => HttpResponse.json(A))
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [patch.handler] })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '고친 A')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await patch.sent()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await settleHistory()
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '다시 쓰던 A')
    await patch.release()
    expect(openTitle()).toBe('다시 쓰던 A')
  })

  test('A 삭제가 늦게 실패해도 B 의 삭제 확인 뒤로 B 창이 다시 나오지 않는다', async () => {
    const del = heldWrite('delete', '/calendar/events/1', serverError)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await del.sent()
    await openEvent(user, 'calendar-event-2')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await screen.findByTestId('calendar-confirm-delete-dialog')
    await del.release()
    expect(screen.getByTestId('calendar-confirm-delete-dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
  })

  test.each([
    { label: '성공해도', respond: () => HttpResponse.json(EVENTS[2]) },
    { label: '충돌로 막혀도', respond: conflict },
    { label: '실패해도', respond: serverError },
  ])('반복 회차의 범위 수정이 늦게 $label 그사이 연 다른 일정 창이 남는다', async ({ respond }) => {
    const patch = heldWrite('patch', `/calendar/events/${MASTER_ID}`, respond)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [patch.handler] })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '고친 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    await patch.sent()
    await openEvent(user, 'calendar-event-2')
    await typeTitle(user, '쓰던 B')
    await patch.release()
    expect(openTitle()).toBe('쓰던 B')
  })

  test.each([
    { label: '성공해도', respond: noContent },
    { label: '실패해도', respond: serverError },
  ])('같은 시리즈 — 앞 회차 삭제가 늦게 $label 그사이 연 다른 회차 창이 남는다', async ({ respond }) => {
    const del = heldWrite('delete', `/calendar/events/${MASTER_ID}`, respond)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    await del.sent()
    await openEvent(user, occTestId(OCC_DATES[1]))
    await typeTitle(user, '쓰던 회차')
    await del.release()
    expect(openTitle()).toBe('쓰던 회차')
  })

  test.each([
    { label: '성공해도', respond: () => HttpResponse.json(A) },
    { label: '충돌로 막혀도', respond: conflict },
  ])('단일 일정 저장이 늦게 $label 그사이 닫고 연 다른 일정 창이 남는다', async ({ respond }) => {
    const patch = heldWrite('patch', '/calendar/events/1', respond)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [patch.handler] })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '고친 A')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await patch.sent()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await settleHistory()
    await openEvent(user, 'calendar-event-2')
    await typeTitle(user, '쓰던 B')
    await patch.release()
    expect(openTitle()).toBe('쓰던 B')
  })
})

const SEEN = '2026-06-10T01:00:00Z'
const SAVED = '2026-06-10T03:00:01Z'
const SAVED_AGAIN = '2026-06-10T03:00:02Z'
const STAMPED = EVENTS.map((e) => ({ ...e, updatedAt: SEEN }))

/** 태그 하나를 고른다. */
async function pickTag(user: UserEvent, id: number) {
  await user.click(await screen.findByTestId('calendar-form-tag-add'))
  await user.click(within(await screen.findByTestId('calendar-tag-picker')).getByTestId(`calendar-tag-option-${id}`))
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('calendar-tag-picker')).not.toBeInTheDocument())
}

/** 첫 저장은 붙들어 두고 둘째부터는 바로 답한다 — 보낸 본문과 expectedUpdatedAt 을 차례로 모은다. */
function heldFirstPatch(id: number, first: (body: Record<string, unknown>) => Response) {
  const gate = createGate()
  const versions: (string | null)[] = []
  const bodies: Record<string, unknown>[] = []
  const handler = http.patch(`/api/v1/calendar/events/${id}`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>
    bodies.push(body)
    versions.push(new URL(request.url).searchParams.get('expectedUpdatedAt'))
    if (versions.length > 1) return HttpResponse.json({ ...A, id, updatedAt: SAVED_AGAIN })
    await gate.opened
    return first(body)
  })
  return {
    handler,
    versions,
    bodies,
    release: async () => {
      await gate.release()
      await settle()
    },
  }
}

describe('저장 중에 다시 연 같은 일정의 두 번째 저장(WP-3493 리뷰 후속)', () => {
  /** 단일 일정 A 를 저장하고, 응답 전에 닫았다 다시 연다. */
  async function saveAndReopen(user: UserEvent, bodies: unknown[]) {
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await settleHistory()
    await openEvent(user, 'calendar-event-1')
    await screen.findByTestId('calendar-form-start')
  }

  test.each([
    { label: '성공하면 앞 저장이 올린 버전으로', first: () => HttpResponse.json({ ...A, updatedAt: SAVED }), expected: SAVED },
    { label: '충돌로 막히면(남이 고침) 연 때의 버전 그대로', first: conflict, expected: SEEN },
  ])('앞 저장이 $label 보내고, 다시 쓴 내용이 남아 있다', async ({ first, expected }) => {
    const patch = heldFirstPatch(1, first)
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: [patch.handler] })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '고친 A')
    await saveAndReopen(user, patch.versions)
    await typeTitle(user, '다시 쓴 A')
    await patch.release()
    expect(openTitle()).toBe('다시 쓴 A')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(patch.versions).toEqual([SEEN, expected]))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })

  // 버전만 올리면 저장 전 값이 남은 칸이 앞 저장을 되돌린다.
  test.each([
    { label: '단일 일정', id: 1, testId: 'calendar-event-1', scoped: false, response: {} },
    { label: '반복 회차(이 일정만)', id: MASTER_ID, testId: occTestId(OCC_DATES[0]), scoped: true, response: { id: 77, recurrenceRule: null } },
  ])('$label — 손대지 않은 칸은 앞 저장의 값으로 바뀌어 다음 저장이 되돌리지 않는다', async ({ id, testId, scoped, response }) => {
    const patch = heldFirstPatch(id, (body) => HttpResponse.json({ ...STAMPED.find((e) => e.id === id), ...body, updatedAt: SAVED, ...response }))
    const { bodies } = patch
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: [patch.handler] })
    const save = async () => {
      await user.click(screen.getByTestId('calendar-form-submit'))
      if (scoped) await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    }
    await openEvent(user, testId)
    await typeTitle(user, '앞 저장의 제목')
    await save()
    await waitFor(() => expect(bodies).toHaveLength(1))
    if (!scoped) {
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
      await settleHistory()
    }
    await openEvent(user, testId)
    fireEvent.change(await screen.findByTestId('calendar-form-location'), { target: { value: '3층' } })
    await patch.release()
    await waitFor(() => expect(openTitle()).toBe('앞 저장의 제목'))
    await save()
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toMatchObject({ title: '앞 저장의 제목', location: '3층' })
    expect(bodies[1].startsAt).toBe(bodies[0].startsAt)
  })

  // 「이 일정만」의 응답은 따로 떨어져 나온 일정(다른 id)이지만, 서버는 그 회차의 다음 저장을 이 버전과 견준다.
  // 「전체」로 시각을 옮겼으면 열어 둔 회차 자체가 낡아, 버전을 올리지 않고 충돌로 막히게 둔다.
  test.each([
    { label: '이 일정만', scope: 'this', response: { id: 77, masterEventId: MASTER_ID }, expected: SAVED },
    { label: '전체 일정', scope: 'all', response: {}, expected: SAVED },
    { label: '전체 일정(규칙의 표기만 바뀜)', scope: 'all', response: { recurrenceRule: 'FREQ=WEEKLY;INTERVAL=1' }, expected: SAVED },
    { label: '전체 일정(반복 규칙이 바뀜)', scope: 'all', response: { recurrenceRule: 'FREQ=DAILY' }, expected: SEEN },
    { label: '이후 모든 일정', scope: 'following', response: { id: 78 }, expected: SEEN },
  ])('반복 회차 — $label 저장 뒤 다시 연 같은 회차의 저장', async ({ scope, response, expected }) => {
    const patch = heldFirstPatch(MASTER_ID, () => HttpResponse.json({ ...STAMPED[2], updatedAt: SAVED, ...response }))
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: [patch.handler] })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '고친 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId(`calendar-recurrence-scope-${scope}`))
    await waitFor(() => expect(patch.versions).toEqual([SEEN]))
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '다시 쓴 회차')
    await patch.release()
    expect(openTitle()).toBe('다시 쓴 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    await waitFor(() => expect(patch.versions).toEqual([SEEN, expected]))
  })

  const echo = (body: Record<string, unknown>) => HttpResponse.json({ ...STAMPED[0], ...body, updatedAt: SAVED })
  /** 표시 형식을 고른다. */
  async function pickShowAs(user: UserEvent, name: string) {
    screen.getByTestId('calendar-form-show-as').focus()
    await user.keyboard('{Enter}')
    fireEvent.click(await screen.findByRole('option', { name }))
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
  }

  // 태그를 바꾼 앞 저장은 다시 연 창에 이어 주지 않는다 — 그 창의 태그 줄에는 앞 저장의 태그가 옮겨지지 않았다.
  test('앞 저장이 태그를 바꿨으면 버전을 잇지 않아 다음 저장이 충돌로 막힌다', async () => {
    const patch = heldFirstPatch(1, echo)
    const events = STAMPED.map((e) => ({ ...e, tags: [], tagsEditable: true }))
    const { user } = await renderCalendar({ events }, { handlers: [patch.handler, tagList] })
    await openEvent(user, 'calendar-event-1')
    await pickTag(user, 1)
    await saveAndReopen(user, patch.bodies)
    await pickTag(user, 2)
    await patch.release()
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(patch.versions).toEqual([SEEN, SEEN]))
    expect(patch.bodies[0]).toMatchObject({ tagIds: [1] })
  })

  // 시작·종료·종일은 한 묶음이다 — 손댄 칸만 남기고 나머지를 앞 저장의 값으로 바꾸면 아무도 정하지 않은 시간이 된다.
  test.each([
    { label: '하나라도 손댔으면 셋 다 사용자의 값을 둔다', touched: true },
    { label: '손대지 않았으면 셋 다 앞 저장의 값으로 바뀐다', touched: false },
  ])('앞 저장이 시간을 옮겼을 때 — $label', async ({ touched }) => {
    const patch = heldFirstPatch(1, echo)
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: [patch.handler] })
    const value = (name: 'start' | 'end') => (screen.getByTestId(`calendar-form-${name}`) as HTMLInputElement).value
    const set = (name: 'start' | 'end', next: string) =>
      fireEvent.change(screen.getByTestId(`calendar-form-${name}`), { target: { value: next } })
    await openEvent(user, 'calendar-event-1')
    await screen.findByTestId('calendar-form-start')
    const before = { start: value('start'), end: value('end') }
    const day = before.start.slice(0, 10)
    // 시작을 고치면 종료가 따라가므로(WP-3688) 시작부터 넣는다.
    set('start', `${day}T14:00`)
    set('end', `${day}T15:00`)
    await saveAndReopen(user, patch.bodies)
    expect(value('start')).toBe(before.start)
    const halfPast = `${before.start.slice(0, 13)}:30`
    if (touched) {
      set('start', halfPast)
      // 따라 옮겨진 종료를 되돌려 시작 한 칸만 손댄 상태를 만든다(WP-3688).
      set('end', before.end)
    } else await typeTitle(user, '제목만 고침')
    await patch.release()
    const expected = touched ? { start: halfPast, end: before.end } : { start: `${day}T14:00`, end: `${day}T15:00` }
    await waitFor(() => expect({ start: value('start'), end: value('end') }).toEqual(expected))
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(patch.versions).toEqual([SEEN, SAVED]))
    expect(patch.bodies[1]).toMatchObject({
      startsAt: new Date(expected.start).toISOString(),
      endsAt: new Date(expected.end).toISOString(),
    })
  })

  test('앞 저장이 바꾼 표시 형식을 처음 값으로 되돌리면 그 값이 저장에 실린다', async () => {
    const patch = heldFirstPatch(1, echo)
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: [patch.handler] })
    await openEvent(user, 'calendar-event-1')
    await screen.findByTestId('calendar-form-show-as')
    await pickShowAs(user, '약속 없음')
    await saveAndReopen(user, patch.bodies)
    await patch.release()
    await waitFor(() => expect(screen.getByTestId('calendar-form-show-as')).toHaveTextContent('약속 없음'))
    await pickShowAs(user, '다른 용무 중')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(patch.versions).toEqual([SEEN, SAVED]))
    expect(patch.bodies[0]).toMatchObject({ showAs: 'free' })
    expect(patch.bodies[1]).toMatchObject({ showAs: 'busy' })
  })

  test('회의록 만들기의 제목은 폼에 보이는 앞 저장의 제목으로 채워진다', async () => {
    const patch = heldFirstPatch(1, echo)
    const spaces = http.get('/api/v1/wiki/spaces', () => HttpResponse.json([]))
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: [patch.handler, spaces] })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '고친 A')
    await saveAndReopen(user, patch.bodies)
    await patch.release()
    await waitFor(() => expect(openTitle()).toBe('고친 A'))
    await user.click(await screen.findByTestId('event-note-create'))
    expect(await screen.findByTestId('meeting-note-title')).toHaveValue('6/10 고친 A 회의록')
  })
})

describe('겹친 요청(WP-3493 리뷰 후속)', () => {
  test.each([
    { label: '성공하면 지워진 일정의 창이 되살아나지 않는다', respond: noContent, reopened: 0 },
    { label: '실패하면 다시 연 창으로 돌아온다', respond: serverError, reopened: 1 },
  ])('삭제 중에 다시 열어 또 삭제해도 요청은 하나이고, $label', async ({ respond, reopened }) => {
    const del = heldWrite('delete', '/calendar/events/1', respond)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await del.sent()
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await settle()
    expect(del.count()).toBe(1)
    await del.release()
    await waitFor(() => expect(screen.queryAllByTestId('calendar-event-dialog')).toHaveLength(reopened))
    expect(new URLSearchParams(window.location.search).has('eventId')).toBe(reopened === 1)
    expect(window.location.pathname).toBe('/calendar')
  })

  test('실패한 삭제는 다시 보낼 수 있다', async () => {
    let sent = 0
    const handler = http.delete('/api/v1/calendar/events/1', () => (++sent === 1 ? serverError() : noContent()))
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await screen.findByTestId('calendar-event-dialog')
    await confirmDelete(user)
    await waitFor(() => expect(sent).toBe(2))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })

  // 다른 일정의 삭제를 이어 보내도 앞 삭제의 끝 처리가 남아야 한다 — 빠지면 A 로 돌아온 창이 지워진 채 남는다.
  test('A 삭제 중에 B 를 삭제하고 A 를 다시 열어도, A 삭제가 성공하면 A 창이 닫힌다', async () => {
    const del = heldWrite('delete', '/calendar/events/1', noContent)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await del.sent()
    await openEvent(user, 'calendar-event-2')
    await confirmDelete(user)
    await waitFor(() => expect(screen.queryByTestId('calendar-event-2')).not.toBeInTheDocument())
    await settleHistory()
    await openEvent(user, 'calendar-event-1')
    await del.release()
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  })

  test('삭제 중에 캘린더를 떠나면 늦은 성공이 화면 이동을 일으키지 않는다', async () => {
    const del = heldWrite('delete', '/calendar/events/1', noContent)
    const { user, unmount } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await del.sent()
    unmount()
    const before = window.location.href
    await del.release()
    await settleHistory()
    expect(window.location.href).toBe(before)
  })

  test('범위 선택을 취소하면 쓰던 내용이 남는다', async () => {
    const { user } = await renderCalendar({ events: EVENTS })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '고친 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(within(await screen.findByTestId('calendar-recurrence-scope-dialog')).getByText('취소'))
    await screen.findByTestId('calendar-event-dialog')
    expect(openTitle()).toBe('고친 회차')
  })

  test('삭제 중에 같은 일정을 다시 누르면 저장하지 않은 앞 내용이 아니라 처음 값으로 열린다', async () => {
    const del = heldWrite('delete', '/calendar/events/1', serverError)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '저장하지 않은 제목')
    await confirmDelete(user)
    await del.sent()
    await openEvent(user, 'calendar-event-1')
    expect(openTitle()).toBe('팀 회의')
    await del.release()
    expect(openTitle()).toBe('팀 회의')
  })

  // 숨긴 동안 뒤로 가 닫았으면 다시 연 창은 새로 연 창이다 — 앞 창에 쓰던 내용이 섞이지 않는다.
  test('범위 수정 중에 뒤로 가서 다시 연 회차 창은 처음 값으로 열린다', async () => {
    const patch = heldWrite('patch', `/calendar/events/${MASTER_ID}`, serverError)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [patch.handler] })
    await openEvent(user, occTestId(OCC_DATES[0]))
    const original = openTitle()
    await typeTitle(user, '고친 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    await patch.sent()
    await goBack()
    await openEvent(user, occTestId(OCC_DATES[0]))
    expect(openTitle()).toBe(original)
    await patch.release()
    expect(openTitle()).toBe(original)
  })

  test.each([
    { label: '성공하면 일정 창이 닫힌다', respond: () => HttpResponse.json(EVENTS[2]), reopened: false },
    { label: '실패하면 쓰던 내용이 돌아온다', respond: serverError, reopened: true },
  ])('범위 수정 중에 다른 일정을 끌어 옮겨도 앞 수정이 $label', async ({ respond, reopened }) => {
    const patch = heldWrite('patch', `/calendar/events/${MASTER_ID}`, respond)
    const { user, requests } = await renderCalendar({ events: EVENTS }, { handlers: [patch.handler] })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '고친 회차')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    await patch.sent()
    drag(await screen.findByTestId('calendar-event-2'), screen.getByTestId('calendar-cell-2026-06-18'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    await patch.release()
    if (reopened) {
      await screen.findByTestId('calendar-event-dialog')
      expect(openTitle()).toBe('고친 회차')
    } else {
      await waitFor(() => expect(window.location.search).not.toContain('eventId'))
      expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
    }
  })

  test('끌어 옮기기가 도는 동안에는 일정 창의 저장이 막힌다', async () => {
    const patch = heldWrite('patch', '/calendar/events/2', () => HttpResponse.json(B))
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [patch.handler] })
    drag(await screen.findByTestId('calendar-event-2'), screen.getByTestId('calendar-cell-2026-06-18'))
    await patch.sent()
    await openEvent(user, 'calendar-event-2')
    expect(screen.getByTestId('calendar-form-submit')).toBeDisabled()
    await patch.release()
    await waitFor(() => expect(screen.getByTestId('calendar-form-submit')).toBeEnabled())
  })
})

const TAGS: CalendarTag[] = [
  { id: 1, name: '사내 공유', color: 'violet', eventCount: 12, hasFeed: true, fromOutlook: false },
  { id: 2, name: '운영', color: 'amber', eventCount: 5, hasFeed: false, fromOutlook: false },
]
const CALENDARS = [
  calendar({ id: 1, name: '내 캘린더', isDefault: true }),
  calendar({ id: 5, name: '업무', color: 'green', isDefault: false }),
  calendar({ id: 6, name: '개인', color: 'blue', isDefault: false }),
]
const tagList = http.get('/api/v1/calendar/tags', () => HttpResponse.json(TAGS))
const feedOne = http.get('/api/v1/calendar/tags/1/feed', () =>
  HttpResponse.json({ url: 'https://example.test/feed.ics', eventCount: 12, createdAt: '2026-06-01T00:00:00Z' }),
)

/** 태그 창과 캘린더 창은 같은 짜임이라 한 표로 본다. */
const KINDS = [
  {
    kind: '태그',
    dialog: 'calendar-tag-edit-dialog',
    name: 'calendar-tag-edit-name',
    submit: 'calendar-tag-edit-submit',
    add: 'calendar-tag-add',
    menu: (id: number) => [`calendar-tag-menu-${id}`, `calendar-tag-edit-${id}`],
    ids: [1, 2],
    path: '/calendar/tags',
    method: 'patch' as const,
    saved: () => HttpResponse.json(TAGS[0]),
  },
  {
    kind: '캘린더',
    dialog: 'calendar-edit-dialog',
    name: 'calendar-edit-name',
    submit: 'calendar-edit-submit',
    add: 'calendar-add',
    menu: (id: number) => [`calendar-menu-${id}`, `calendar-edit-${id}`],
    ids: [5, 6],
    path: '/calendars',
    method: 'patch' as const,
    saved: () => HttpResponse.json(CALENDARS[1]),
  },
]
type Kind = (typeof KINDS)[number]

/** id 가 있으면 그 항목의 편집 창, 없으면 만들기 창을 연다. */
async function openForm(user: UserEvent, k: Kind, id: number | null) {
  for (const testId of id == null ? [k.add] : k.menu(id)) await user.click(await screen.findByTestId(testId))
  return screen.findByTestId(k.dialog)
}
/** 이름을 바꿔 저장을 누르고, 응답 전에 창을 닫는다. */
async function saveAndClose(user: UserEvent, k: Kind, sent: () => Promise<void>) {
  await rename(user, k, '앞 이름')
  await user.click(screen.getByTestId(k.submit))
  await sent()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId(k.dialog)).not.toBeInTheDocument())
}
async function rename(user: UserEvent, k: Kind, name: string) {
  const input = screen.getByTestId(k.name)
  await user.clear(input)
  await user.paste(name)
}

describe('태그·캘린더 창 — 앞 저장의 늦은 응답(WP-3493)', () => {
  test.each(KINDS)('$kind — 앞 항목 저장이 늦게 성공해도 그사이 연 다른 항목 창이 남는다', async (k) => {
    const held = heldWrite(k.method, `${k.path}/${k.ids[0]}`, k.saved)
    const { user } = await renderCalendar({ calendars: CALENDARS }, { handlers: [held.handler, tagList] })
    await openForm(user, k, k.ids[0])
    await saveAndClose(user, k, held.sent)
    await openForm(user, k, k.ids[1])
    await rename(user, k, '쓰던 이름')
    await held.release()
    expect(screen.getByTestId(k.name)).toHaveValue('쓰던 이름')
  })

  test.each(KINDS)('$kind — 만들기가 늦게 성공해도 그사이 다시 연 만들기 창이 남는다', async (k) => {
    const held = heldWrite('post', k.path, k.saved)
    const { user } = await renderCalendar({ calendars: CALENDARS }, { handlers: [held.handler, tagList] })
    await openForm(user, k, null)
    await saveAndClose(user, k, held.sent)
    await openForm(user, k, null)
    await rename(user, k, '쓰던 이름')
    await held.release()
    expect(screen.getByTestId(k.name)).toHaveValue('쓰던 이름')
  })

  test.each(KINDS)('$kind — 열어 둔 채 저장이 성공하면 창이 닫힌다', async (k) => {
    const held = heldWrite(k.method, `${k.path}/${k.ids[0]}`, k.saved)
    const { user } = await renderCalendar({ calendars: CALENDARS }, { handlers: [held.handler, tagList] })
    await openForm(user, k, k.ids[0])
    await rename(user, k, '새 이름')
    await user.click(screen.getByTestId(k.submit))
    await held.release()
    await waitFor(() => expect(screen.queryByTestId(k.dialog)).not.toBeInTheDocument())
  })
})

describe('닫히는 동안의 태그 창(WP-3493)', () => {
  test.each(KINDS)('$kind — 취소한 뒤 닫히는 창의 저장은 요청을 보내지 않는다', async (k) => {
    let sent = 0
    const handler = http[k.method](`/api/v1${k.path}/${k.ids[0]}`, () => {
      sent++
      return k.saved()
    })
    const { user } = await renderCalendar({ calendars: CALENDARS }, { handlers: [handler, tagList] })
    const dialog = await openForm(user, k, k.ids[0])
    keepClosingDialogContent()
    await rename(user, k, '닫기 전 이름')
    fireEvent.click(within(dialog).getByText('취소'))
    fireEvent.click(within(dialog).getByTestId(k.submit))
    await settle()
    expect(sent).toBe(0)
  })

  test('태그 이름·색 바꾸기 — 취소해도 제목과 단추가 「새 태그」로 바뀌지 않는다', async () => {
    const { user } = await renderCalendar({}, { handlers: [tagList] })
    const dialog = await openForm(user, KINDS[0], 1)
    keepClosingDialogContent()
    fireEvent.click(within(dialog).getByText('취소'))
    expectClosingWith(dialog, ['태그 이름·색 바꾸기', '저장'])
  })

  test('구독 주소 창 — 닫아도 태그 이름과 주소 내용이 남는다', async () => {
    const { user } = await renderCalendar({}, { handlers: [tagList, feedOne] })
    await user.click(await screen.findByTestId('calendar-tag-menu-1'))
    await user.click(await screen.findByTestId('calendar-tag-feed-1'))
    const dialog = await screen.findByTestId('calendar-tag-feed-dialog')
    await within(dialog).findByTestId('calendar-tag-feed-url')
    keepClosingDialogContent()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expectClosingWith(dialog, ['「사내 공유」 구독 주소', '지금 이 태그를 붙인 일정 12개'])
  })
})

/**
 * 서버처럼 버전을 견주는 PATCH 와, 첫 저장에 답한 뒤의 재조회를 붙드는 GET — 화면에는 저장 응답이 캐시에 합친 것만 남는다.
 * respond 는 저장된 일정 위에 덮을 응답 필드다. 보낸 본문·버전·주소와 막은 충돌 수를 모은다.
 */
function serverWithoutRefetch(events: CalendarEvent[], respond: (body: Record<string, unknown>) => Partial<CalendarEvent> = () => ({})) {
  const gate = createGate()
  const sent: { path: string; version: string | null; occurrenceDate: string | null; body: Record<string, unknown> }[] = []
  const saved = new Map<number, CalendarEvent>()
  let version = SEEN
  let conflicts = 0
  const holdRefetch = async () => {
    if (version !== SEEN) await gate.opened
  }
  const handlers = [
    http.patch('/api/v1/calendar/events/:id', async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>
      const url = new URL(request.url)
      const expected = url.searchParams.get('expectedUpdatedAt')
      sent.push({ path: url.pathname, version: expected, occurrenceDate: url.searchParams.get('occurrenceDate'), body })
      if (expected !== version) {
        conflicts++
        return conflict()
      }
      version = version === SEEN ? SAVED : SAVED_AGAIN
      const id = Number(params.id)
      const next = { ...(saved.get(id) ?? events.find((e) => e.id === id)), ...body, ...respond(body), updatedAt: version } as CalendarEvent
      saved.set(next.id, next)
      return HttpResponse.json(next)
    }),
    http.get('/api/v1/calendar/events', async () => {
      await holdRefetch()
      return HttpResponse.json(events)
    }),
    http.get('/api/v1/calendar/events/:id', async ({ params }) => {
      // 이미 받은 일정의 상세 재조회도 붙든다 — 답하면 캐시에 합친 결과를 덮어 합치기를 못 지킨다.
      // 떼어 낸 일정(새 id)의 상세는 처음 받는 조회라 답한다 — 상세가 없으면 저장 단추가 잠긴다.
      const id = Number(params.id)
      const known = events.find((e) => e.id === id)
      if (known) await holdRefetch()
      return HttpResponse.json(known ?? saved.get(id))
    }),
  ]
  return {
    handlers,
    sent,
    conflicts: () => conflicts,
    release: async () => {
      await gate.release()
      await settle()
    },
  }
}

describe('저장 뒤 목록 재조회 전에 다시 연 일정(WP-3511)', () => {
  /** 저장을 누르고(반복이면 범위를 고르고) 창이 닫힐 때까지 기다린다. */
  async function save(user: UserEvent, scope?: 'this' | 'all') {
    await user.click(screen.getByTestId('calendar-form-submit'))
    if (scope) await user.click(await screen.findByTestId(`calendar-recurrence-scope-${scope}`))
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await settleHistory()
  }
  async function typeLocation(location: string) {
    fireEvent.change(await screen.findByTestId('calendar-form-location'), { target: { value: location } })
  }
  const instant = (value: unknown) => new Date(value as string).getTime()

  test('단일 — 제목을 저장하고 바로 다시 열어 장소만 고쳐 저장해도 제목이 남는다', async () => {
    const server = serverWithoutRefetch(STAMPED)
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: server.handlers })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '새 제목')
    await save(user)
    await openEvent(user, 'calendar-event-1')
    expect(openTitle()).toBe('새 제목')
    await typeLocation('3층')
    await save(user)
    expect(server.sent[1].body).toMatchObject({ title: '새 제목', location: '3층' })
    expect(server.sent[1].version).toBe(SAVED)
    expect(server.conflicts()).toBe(0)
    await server.release()
  })

  test('태그를 바꾼 저장 뒤 다시 열면 새 태그가 붙어 있다', async () => {
    const events = STAMPED.map((e) => ({ ...e, tags: [], tagsEditable: true }))
    const server = serverWithoutRefetch(events, (body) => ({
      tags: TAGS.filter((t) => (body.tagIds as number[]).includes(t.id)),
    }))
    const { user } = await renderCalendar({ events }, { handlers: [...server.handlers, tagList] })
    await openEvent(user, 'calendar-event-1')
    await pickTag(user, 1)
    await save(user)
    await openEvent(user, 'calendar-event-1')
    // 제목 아래 줄들은 창보다 늦게 그려진다.
    expect(within(await screen.findByTestId('calendar-form-tags')).getByText('사내 공유')).toBeInTheDocument()
    await server.release()
  })

  test('전체 — 제목을 저장하고 다른 회차를 열어 장소만 고쳐 전체로 저장해도 제목이 남고 그 회차의 시각 그대로 보낸다', async () => {
    // 「전체」의 응답은 마스터라 시각이 첫 회차의 것이다.
    const server = serverWithoutRefetch(STAMPED.slice(2), () => ({ masterEventId: null, occurrenceDate: null }))
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: server.handlers })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '새 제목')
    await save(user, 'all')
    await openEvent(user, occTestId(OCC_DATES[1]))
    expect(openTitle()).toBe('새 제목')
    await typeLocation('3층')
    await save(user, 'all')
    expect(server.sent[1].body).toMatchObject({ title: '새 제목', location: '3층' })
    expect(instant(server.sent[1].body.startsAt)).toBe(instant(OCC_DATES[1]))
    expect(instant(server.sent[1].occurrenceDate)).toBe(instant(OCC_DATES[1]))
    expect(server.conflicts()).toBe(0)
    await server.release()
  })

  test('단일을 반복으로 바꾼 뒤 바로 다시 열어 지우면 범위를 묻고 그 회차만 지운다', async () => {
    const server = serverWithoutRefetch(STAMPED, () => ({ recurrenceRule: 'FREQ=DAILY' }))
    const deleted: URL[] = []
    const del = http.delete('/api/v1/calendar/events/1', ({ request }) => {
      deleted.push(new URL(request.url))
      return noContent()
    })
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: [...server.handlers, del] })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '매일 회의')
    await save(user)
    await openEvent(user, 'calendar-event-1-2026-06-10T01:00Z')
    await user.click(screen.getByTestId('calendar-form-delete'))
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    await waitFor(() => expect(deleted).toHaveLength(1))
    expect(deleted[0].searchParams.get('scope')).toBe('THIS')
    expect(instant(deleted[0].searchParams.get('occurrenceDate'))).toBe(instant(A.startsAt))
    await server.release()
  })

  test('단일을 반복으로 바꾼 뒤 바로 끌어 옮기면 범위를 묻는다', async () => {
    const server = serverWithoutRefetch(STAMPED, () => ({ recurrenceRule: 'FREQ=DAILY' }))
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: server.handlers })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '매일 회의')
    await save(user)
    drag(await screen.findByTestId('calendar-event-1-2026-06-10T01:00Z'), screen.getByTestId('calendar-cell-2026-06-18'))
    expect(await screen.findByTestId('calendar-recurrence-scope-this')).toBeInTheDocument()
    expect(server.sent).toHaveLength(1)
    await server.release()
  })

  test('이 일정만 — 저장 뒤 같은 날 일정을 다시 열면 떼어 낸 일정(id 77)으로 저장된다', async () => {
    const server = serverWithoutRefetch(STAMPED.slice(2), () => ({
      id: 77,
      masterEventId: null,
      occurrenceDate: null,
      recurrenceRule: null,
    }))
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: server.handlers })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await typeTitle(user, '새 제목')
    await save(user, 'this')
    await openEvent(user, 'calendar-event-77')
    expect(openTitle()).toBe('새 제목')
    await typeLocation('3층')
    // 반복이 아니므로 범위 선택 창 없이 바로 닫힌다.
    await save(user)
    expect(server.sent[1].path).toBe('/api/v1/calendar/events/77')
    expect(server.sent[1].body).toMatchObject({ title: '새 제목', location: '3층' })
    expect(screen.queryByTestId('calendar-recurrence-scope-dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId(occTestId(OCC_DATES[1]))).toBeInTheDocument()
    await server.release()
  })

  test('전체로 시작을 옮긴 뒤 재조회 전에 다른 회차를 저장하면 충돌로 막힌다', async () => {
    const server = serverWithoutRefetch(STAMPED.slice(2), () => ({ masterEventId: null, occurrenceDate: null }))
    const { user } = await renderCalendar({ events: STAMPED }, { handlers: server.handlers })
    await openEvent(user, occTestId(OCC_DATES[0]))
    const day = ((await screen.findByTestId('calendar-form-start')) as HTMLInputElement).value.slice(0, 10)
    fireEvent.change(screen.getByTestId('calendar-form-start'), { target: { value: `${day}T14:00` } })
    fireEvent.change(screen.getByTestId('calendar-form-end'), { target: { value: `${day}T15:00` } })
    await save(user, 'all')
    await openEvent(user, occTestId(OCC_DATES[1]))
    await typeLocation('3층')
    await save(user, 'all')
    expect(server.sent[1].version).toBe(SEEN)
    expect(server.conflicts()).toBe(1)
    expect(await screen.findByText('먼저 고침')).toBeInTheDocument()
    await server.release()
  })
})

test('범위를 고른 수정이 충돌로 막히면 창을 닫고 초점을 연 칩으로 돌려준다(WP-3558)', async () => {
  const patch = http.patch(`/api/v1/calendar/events/${MASTER_ID}`, conflict)
  const { user } = await renderCalendar({ events: EVENTS }, { handlers: [patch] })
  await openEvent(user, occTestId(OCC_DATES[1]))
  fireEvent.change(await screen.findByTestId('calendar-form-location'), { target: { value: '3층' } })
  await user.click(screen.getByTestId('calendar-form-submit'))
  await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
  expect(await screen.findByText('먼저 고침')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId(occTestId(OCC_DATES[1]))).toHaveFocus())
})

describe('반복이 바뀐 일정의 삭제(WP-3558)', () => {
  // 서버가 사유에 맞춰 주는 안내를 그대로 보여 준다.
  const NOTICE = '지금은 반복 일정이 아니어서 고른 회차만 지울 수 없습니다. 최신 내용을 확인한 뒤 다시 삭제해 주세요.'
  const conflict = () => HttpResponse.json({ message: NOTICE, errors: { code: 'EVENT_CONFLICT' } }, { status: 409 })
  const closed = () =>
    waitFor(() => {
      expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument()
      expect(screen.queryByTestId('calendar-confirm-delete-dialog')).not.toBeInTheDocument()
    })
  /** 삭제 요청의 주소를 모으고 respond 를 돌려주는 핸들러. */
  function recordedDelete(id: number, respond: () => Response) {
    const urls: URL[] = []
    const handler = http.delete(`/api/v1/calendar/events/${id}`, ({ request }) => {
      urls.push(new URL(request.url))
      return respond()
    })
    return { handler, urls }
  }

  test('반복을 켠 저장의 응답 전에 다시 연 창에서 지우면 막고 알린다', async () => {
    const patch = heldWrite('patch', '/calendar/events/1', () => HttpResponse.json({ ...A, recurrenceRule: 'FREQ=DAILY' }))
    const del = recordedDelete(1, conflict)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [patch.handler, del.handler] })
    await openEvent(user, 'calendar-event-1')
    await typeTitle(user, '매일 회의')
    await user.click(screen.getByTestId('calendar-form-submit'))
    await patch.sent()
    await goBack()
    await openEvent(user, 'calendar-event-1')
    await patch.release()
    await confirmDelete(user)
    expect(await screen.findByText(NOTICE)).toBeInTheDocument()
    expect(del.urls[0].searchParams.get('scope')).toBe('THIS')
    expect(del.urls[0].searchParams.has('occurrenceDate')).toBe(false)
    await closed()
    // 숨어 있던 창이 닫혀도 초점이 문서 처음으로 가지 않는다 — 연 칩으로 돌아온다.
    await waitFor(() => expect(screen.getByTestId('calendar-event-1')).toHaveFocus())
  })

  test('반복을 끈 뒤 남은 회차를 「이 일정만」으로 지우면 막고 알린다', async () => {
    const del = recordedDelete(MASTER_ID, conflict)
    const { user, requests } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, occTestId(OCC_DATES[0]))
    await user.click(screen.getByTestId('calendar-form-delete'))
    const lists = requests.eventLists
    await user.click(await screen.findByTestId('calendar-recurrence-scope-this'))
    expect(await screen.findByText(NOTICE)).toBeInTheDocument()
    // 서버는 이 두 값으로 어긋남을 가린다 — 회차 날짜가 빠지면 남은 단일 일정이 지워진다.
    expect(del.urls[0].searchParams.get('scope')).toBe('THIS')
    expect(new Date(del.urls[0].searchParams.get('occurrenceDate') ?? '').getTime()).toBe(new Date(OCC_DATES[0]).getTime())
    await closed()
    await waitFor(() => expect(requests.eventLists).toBeGreaterThan(lists))
  })

  test('충돌이 늦게 와도 그사이 연 다른 일정 창은 남는다', async () => {
    const del = heldWrite('delete', '/calendar/events/1', conflict)
    const { user } = await renderCalendar({ events: EVENTS }, { handlers: [del.handler] })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    await del.sent()
    await openEvent(user, 'calendar-event-2')
    await typeTitle(user, '쓰던 B')
    await del.release()
    expect(await screen.findByText(NOTICE)).toBeInTheDocument()
    expect(openTitle()).toBe('쓰던 B')
  })

  test('반복이 아닌 일정의 삭제는 그대로 지운다', async () => {
    const { user, requests } = await renderCalendar({ events: EVENTS })
    await openEvent(user, 'calendar-event-1')
    await confirmDelete(user)
    expect(await screen.findByText('일정을 삭제했습니다')).toBeInTheDocument()
    await closed()
    expect(requests.deletes).toHaveLength(1)
  })

  test('주소로 연 반복 일정(회차 없음)은 범위 없이 지운다', async () => {
    const master = calendarEvent({ id: MASTER_ID, title: '주간 회의', recurrenceRule: 'FREQ=WEEKLY' })
    const { user, requests } = await renderCalendar({ detail: () => master }, { path: `/calendar?eventId=${MASTER_ID}` })
    await screen.findByTestId('calendar-event-dialog')
    await confirmDelete(user)
    await waitFor(() => expect(requests.deletes).toHaveLength(1))
    expect(requests.deletes[0].searchParams.has('scope')).toBe(false)
  })
})

/** 저장 본문의 태그 두 칸만 뽑는다. */
const tagFields = ({ tagIds, baseTagIds }: Record<string, unknown>) => ({ tagIds, baseTagIds })
/** 태그를 받는 태그 없는 일정. */
const untagged = (e: CalendarEvent): CalendarEvent => ({ ...e, updatedAt: SEEN, tags: [], tagsEditable: true })

// 화면이 낡은 태그를 들고 있어도, 고르기 시작한 태그(baseTagIds)를 함께 보내면 서버는 사용자가 바꾼 것만 반영한다.
describe('재조회 전 태그 저장(WP-3527)', () => {
  // 「이 회차만」 고쳐 떼어 낸 일정 — 태그는 시리즈 마스터에 붙어 다른 회차와 함께 쓴다.
  const DETACHED = untagged(
    calendarEvent({ id: 77, masterEventId: MASTER_ID, title: '고친 회차', startsAt: '2026-06-18T01:00:00Z', endsAt: '2026-06-18T02:00:00Z' }),
  )
  const OCCURRENCE = untagged(recurringCalendarEvent(MASTER_ID, OCC_DATES.slice(0, 1))[0])
  const detached = { testId: 'calendar-event-77', scoped: false }
  const occurrence = { testId: occTestId(OCC_DATES[0]), scoped: true }

  test.each([
    { label: '고친 회차 → 다른 회차', first: detached, second: occurrence },
    { label: '다른 회차 → 고친 회차', first: occurrence, second: detached },
  ])('$label: 둘째 저장은 앞에서 붙인 태그를 모른 채 더한 것만 알린다', async ({ first, second }) => {
    const gate = createGate()
    const bodies: Record<string, unknown>[] = []
    const events = [OCCURRENCE, DETACHED]
    // 첫 저장 뒤의 재조회는 붙든다 — 화면에는 저장 전 태그가 남는다.
    const hold = async () => {
      if (bodies.length > 0) await gate.opened
    }
    const handlers = [
      tagList,
      http.patch('/api/v1/calendar/events/:id', async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>
        bodies.push(body)
        const saved = events.find((e) => e.id === Number(params.id))
        return HttpResponse.json({ ...saved, ...body, updatedAt: SAVED })
      }),
      http.get('/api/v1/calendar/events', async () => {
        await hold()
        return HttpResponse.json(events)
      }),
      http.get('/api/v1/calendar/events/:id', async ({ params }) => {
        await hold()
        return HttpResponse.json(events.find((e) => e.id === Number(params.id)))
      }),
    ]
    const { user } = await renderCalendar({ events }, { handlers })
    const close = async () => {
      await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
      await settleHistory()
    }
    // 두 창의 상세를 미리 받아 둔다 — 재조회를 붙든 동안에도 저장 단추가 풀려야 한다.
    for (const target of [second, first]) {
      await openEvent(user, target.testId)
      await screen.findByTestId('calendar-form-tags')
      await user.keyboard('{Escape}')
      await close()
    }
    const pickAndSave = async (target: typeof detached, tagId: number) => {
      await openEvent(user, target.testId)
      await pickTag(user, tagId)
      await user.click(screen.getByTestId('calendar-form-submit'))
      if (target.scoped) await user.click(await screen.findByTestId('calendar-recurrence-scope-all'))
      await close()
    }
    await pickAndSave(first, 1)
    await pickAndSave(second, 2)
    expect(bodies.map(tagFields)).toEqual([
      { tagIds: [1], baseTagIds: [] },
      { tagIds: [2], baseTagIds: [] },
    ])
    await gate.release()
    await settle()
  })

  // 고르기 전에 도착한 태그는 화면에 보이므로 「처음 본 태그」에 든다 — 그래야 그 태그를 푼 것도 서버에 전해진다.
  test.each([
    { label: '태그를 고른 뒤', checkFirst: true, toggle: 2, expected: { tagIds: [2], baseTagIds: [] } },
    // 고른 태그가 그대로 붙어 온 뒤 그 태그를 다시 풀면, 처음 태그와는 같아졌어도 지금 붙은 태그를 떼는 것이다.
    { label: '태그를 고른 뒤 다시 풀기 전에', checkFirst: true, toggle: 1, again: true, expected: { tagIds: [], baseTagIds: [1] } },
    { label: '팝오버를 열고 체크하기 전에', checkFirst: false, toggle: 2, expected: { tagIds: [1, 2], baseTagIds: [1] } },
    { label: '팝오버를 연 채 붙어 온 태그를 풀기 전에', checkFirst: false, toggle: 1, expected: { tagIds: [], baseTagIds: [1] } },
  ])('편집 폼에서 $label 재조회로 다른 태그가 붙어 와도 바꾼 것만 알린다', async ({ checkFirst, toggle, again, expected }) => {
    const gate = createGate()
    const event = untagged(A)
    let refetching = false
    // 붙들었던 재조회에 답한 횟수 — 태그 목록의 체크박스는 도착 전에도 있어 도착 확인이 되지 않는다.
    let delivered = 0
    const detail = http.get('/api/v1/calendar/events/1', async () => {
      if (!refetching) return HttpResponse.json(event)
      await gate.opened
      delivered++
      return HttpResponse.json({ ...event, tags: [TAGS[0]] })
    })
    const { user, requests } = await renderCalendar({ events: [event] }, { handlers: [detail, tagList] })
    await openEvent(user, 'calendar-event-1')
    await screen.findByTestId('calendar-form-tags')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
    await settleHistory()

    // 다시 열면 캐시의 상세(태그 없음)가 먼저 보이고 재조회가 뒤에 온다.
    refetching = true
    await openEvent(user, 'calendar-event-1')
    await user.click(await screen.findByTestId('calendar-form-tag-add'))
    const picker = await screen.findByTestId('calendar-tag-picker')
    const arrive = async () => {
      await gate.release()
      await waitFor(() => expect(delivered).toBeGreaterThan(0))
      await settle()
    }
    if (!checkFirst) {
      await arrive()
      expect(within(screen.getByTestId('calendar-form-tags')).getByText(TAGS[0].name)).toBeInTheDocument()
    }
    await user.click(within(picker).getByTestId(`calendar-tag-option-${toggle}`))
    if (checkFirst) await arrive()
    if (again) await user.click(within(picker).getByTestId(`calendar-tag-option-${toggle}`))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('calendar-tag-picker')).not.toBeInTheDocument())
    await user.click(screen.getByTestId('calendar-form-submit'))
    await waitFor(() => expect(requests.patches).toHaveLength(1))
    expect(tagFields(requests.patches[0].body)).toEqual(expected)
  })
})
