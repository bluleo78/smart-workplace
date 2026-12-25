// @vitest-environment jsdom
// happy-dom(화면 테스트 기본, WP-1002)과 포커스 이동 처리가 달라 이 파일은 jsdom 에서 돈다.
// 캘린더 창의 늦은 응답(WP-3493) — 앞 요청이 끝나기 전에 다른 일정·태그·캘린더 창을 열었을 때, 늦게 온 앞 응답이
// 지금 열린 창을 닫거나 되돌리지 않는지, 닫히는 창의 글이 열었을 때 그대로인지 CalendarPage 째로 띄워 본다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { createGate, expectClosingWith, keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { settleHistory } from '@/test/history'
import { fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'
import type { CalendarTag } from '@/types/calendar'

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
    window.history.back()
    await settleHistory()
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
