// 홈 대시보드 위젯 본문·합성·카탈로그 편집 — 화면 컴포넌트 테스트(WP-971, WP-995).
// 오늘 일정·내 작업·알림·메일·대화·AI 우선순위 위젯 본문, 합성(요약 KPI·먼저 볼 일·메일 분류 CTA), 카탈로그 위젯 추가·설정·삭제·
// 테두리 숨김 저장 payload 는 API 응답 → 화면, 클릭 → 요청·이동 주소로 판정되므로 e2e/pages/home.spec.ts 에서 옮겼다.
// 남은 E2E: 홈 배선(@wiring)·다른 화면을 오가는 캐시 갱신(@flow)·그리드 폭·KPI 한 줄(@layout)·터치 태블릿 오터치(@input).
// 앱 셸 없이 대시보드(Dashboard)만 renderScreen 으로 띄운다 — 알림 인박스는 AppRail 이 그리므로 열림 여부는 InboxContext 로 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, type HttpHandler, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import type { PriorityItemsResponse } from '@/api/priorityItems'
import { Dashboard } from '@/components/home/Dashboard'
import { NotificationGroupRow } from '@/components/home/widgets/dashboard/NotificationGroupRow'
import { InboxProvider, useInboxPanel } from '@/components/layout/InboxContext'
import { formatRelativeTime } from '@/lib/formatters'
import { groupNotifications } from '@/lib/notifGrouping'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { Calendar, CalendarEvent } from '@/types/calendar'
import type { DashboardLayout, DashboardWidgetConfig, MailSummary, MessagingSummary } from '@/types/dashboard'
import type { NotificationResponse } from '@/types/notification'

import { calendar, calendarEvent } from '../../../e2e/factories/calendar.factory'
import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createMeDaySummary } from '../../../e2e/factories/meOverview.factory'

const API = '/api/v1'

afterEach(() => {
  vi.useRealTimers()
})

/** 레이아웃 — 문자열은 {type, count 5, 보임} 으로 정규화(E2E home.spec 의 layout 과 같음). */
function layout(widgets: (string | DashboardWidgetConfig)[]): DashboardLayout {
  return { widgets: widgets.map((w) => (typeof w === 'string' ? { id: w, type: w, count: 5, hidden: false } : w)), version: 0 }
}

/** 알림 한 건 — 이슈 알림 기본값에 필요한 칸만 덮어쓴다. */
function notif(over: Partial<NotificationResponse> & { id: number }): NotificationResponse {
  return {
    type: 'ASSIGNED', actorId: 2, actorName: '양동희', actorKind: 'HUMAN', issueId: 1, projectKey: 'WP', issueNumber: 7,
    issueTitle: '리뷰 요청 이슈', commentId: null, eventId: null, eventTitle: null, eventStartsAt: null, read: false,
    createdAt: '2026-06-16T00:00:00Z', ...over,
  }
}

/** 메일 요약 한 줄. */
function mailItem(over: Partial<MailSummary['recent'][number]> & { id: number; subject: string }): MailSummary['recent'][number] {
  return {
    accountId: 1, fromAddress: 'boss@example.com', fromName: '김부장', snippet: null, receivedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    seen: false, hasAttachment: false, aiCategory: null, aiNeedsReply: null, ...over,
  }
}

const baseMail: MailSummary = { unreadCount: 2, needsReplyCount: 0, classificationActive: false, recent: [mailItem({ id: 100, subject: '월간 보고서' })] }
const emptyMessaging: MessagingSummary = { unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount: 0, recent: [] }

type Data = {
  events?: CalendarEvent[]
  /** 캘린더 목록 — 기본은 id 1 하나(팩토리 일정의 calendarId 가 목록에 들어 있게). */
  calendars?: Calendar[]
  /** 알림 — 함수면 지금까지 읽음 요청한 id(reads)를 받아 서버처럼 읽음 상태를 반영해 돌려준다(WP-2781). */
  notifications?: NotificationResponse[] | ((reads: string[]) => NotificationResponse[])
  mail?: MailSummary | (() => MailSummary)
  messaging?: MessagingSummary
  priority?: PriorityItemsResponse
  issues?: ReturnType<typeof createIssue>[]
}

/**
 * 위젯이 부르는 조회 전부(E2E mockWidgets 와 같은 기본값) + /me/dashboard 를 서버처럼 — GET 은 저장본, PUT 은 저장 후 에코(puts 에 모음).
 * 알림 읽음 요청은 reads 에 모은다.
 */
function home(initial: DashboardLayout, data: Data = {}) {
  const state = { stored: initial, puts: [] as DashboardLayout[], reads: [] as string[] }
  const issues = createIssueSearchResponse(data.issues ?? [createIssue({ id: 1, projectKey: 'WP', number: 7, title: '로그인 버그', status: 'IN_PROGRESS' })])
  const handlers = [
    http.get(`${API}/me/dashboard`, () => HttpResponse.json(state.stored)),
    http.put(`${API}/me/dashboard`, async ({ request }) => {
      const body = (await request.json()) as DashboardLayout
      state.puts.push(body)
      state.stored = body
      return HttpResponse.json(body)
    }),
    http.get(`${API}/me/issues`, () => HttpResponse.json(issues)),
    http.get(`${API}/me/watched-issues`, () => HttpResponse.json(issues)),
    // 「이슈 목록」 위젯 설정 팝오버가 저장한 뷰 선택지를 위해 부른다(WP-2319).
    http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json([])),
    http.get(`${API}/me/overview/today`, () => HttpResponse.json(createMeDaySummary())),
    // 홈 오늘 일정이 캘린더 표시 설정으로 거르려 목록을 함께 조회한다(WP-2199)
    http.get(`${API}/calendars`, () => HttpResponse.json(data.calendars ?? [calendar({ id: 1 })])),
    http.get(`${API}/calendar/events`, () => HttpResponse.json(data.events ?? [calendarEvent({ id: 1, title: '스탠드업 미팅' })])),
    http.get(`${API}/notifications`, () => {
      const n = data.notifications ?? [notif({ id: 1 })]
      return HttpResponse.json(typeof n === 'function' ? n(state.reads) : n)
    }),
    http.get(`${API}/notifications/unread-count`, () => HttpResponse.json({ count: 1 })),
    http.post(`${API}/notifications/:id/read`, ({ params }) => {
      state.reads.push(String(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
    http.post(`${API}/notifications/read-all`, () => {
      state.reads.push('all')
      return new HttpResponse(null, { status: 204 })
    }),
    http.get(`${API}/me/mail-summary`, () => HttpResponse.json(typeof data.mail === 'function' ? data.mail() : (data.mail ?? baseMail))),
    http.get(`${API}/me/messaging-summary`, () => HttpResponse.json(data.messaging ?? emptyMessaging)),
    http.get(`${API}/me/priority-items`, () => HttpResponse.json(data.priority ?? { items: [] })),
  ]
  return { state, handlers }
}

/** 읽음 요청(reads)을 반영해 read 를 돌려주는 알림 목록 — 읽음 처리 뒤 재조회에서 행이 빠지게 한다(WP-2781). */
function readAware(list: NotificationResponse[]) {
  return (reads: string[]) => list.map((n) => ({ ...n, read: reads.includes(String(n.id)) || reads.includes('all') }))
}

/** 인박스 패널 열림 상태를 드러내는 탐침 — 실제 패널(AppRail)은 이 화면 밖이다. */
function InboxProbe() {
  const { open } = useInboxPanel()
  return <span data-testid="inbox-probe" data-open={String(open)} />
}

/** 대시보드를 띄운다. overrides 는 기본 응답보다 먼저 걸리는 핸들러(늦은 응답·실패). */
function renderHome(initial: DashboardLayout, data: Data = {}, overrides: HttpHandler[] = []) {
  const h = home(initial, data)
  const view = renderScreen(
    <InboxProvider>
      <Dashboard />
      <InboxProbe />
    </InboxProvider>,
    { handlers: [...overrides, ...h.handlers] },
  )
  return { ...view, state: h.state }
}

// ── 오늘 일정 ─────────────────────────────────────────────────────────────

/** 오늘 로컬 h 시(분 m)의 ISO — 홈 「오늘」 표면이 오늘 일정만 남기므로(WP-2198) 고정 날짜 대신 오늘로 만든다. */
function todayIso(h: number, m = 0): string {
  const n = new Date()
  return new Date(n.getFullYear(), n.getMonth(), n.getDate(), h, m).toISOString()
}

test('오늘 일정 — 종일·시각·미정 혼재 시 미정은 맨 뒤로, 헤더에 「오늘 3건 · 미정 1」, 미정 시간 칸은 「미정」', async () => {
  // 입력 순서를 일부러 섞는다(미정 → 종일 → 시각). 정렬 규칙 자체는 bodyRules 단위 테스트(WP-412).
  const mixed = [
    calendarEvent({ id: 1, title: '미정 일정', startsAt: null as unknown as string, endsAt: null as unknown as string }),
    calendarEvent({ id: 2, title: '종일 일정', startsAt: todayIso(0), endsAt: todayIso(23, 59), allDay: true }),
    calendarEvent({ id: 3, title: '오후 회의', startsAt: todayIso(14), endsAt: todayIso(15) }),
  ]
  renderHome(layout(['calendar_today']), { events: mixed })
  const widget = await screen.findByTestId('dash-calendar')
  await waitFor(() => expect(widget).toHaveTextContent('오늘 3건 · 미정 1'))
  const links = within(widget).getAllByRole('link')
  expect(links.map((l) => l.textContent)).toEqual([
    expect.stringContaining('종일 일정'),
    expect.stringContaining('오후 회의'),
    expect.stringContaining('미정 일정'),
  ])
  expect(within(links[2]).getByTestId('cal-time')).toHaveTextContent('미정')
})

test('오늘 일정 — 빈 상태는 제목·설명·「새 일정」 CTA(/calendar?new=true)를 보인다 (#653)', async () => {
  renderHome(layout(['calendar_today']), { events: [] })
  const empty = await screen.findByTestId('dash-calendar-empty')
  expect(empty).toHaveTextContent('오늘 일정이 없습니다')
  expect(empty).toHaveTextContent('일정을 추가하면 여기에 표시됩니다')
  expect(within(empty).getByRole('link', { name: /새 일정/ })).toHaveAttribute('href', '/calendar?new=true')
})

// ── 내 작업 ───────────────────────────────────────────────────────────────

test('내 작업 — 진행 중 이슈 행이 상세 링크로 그려지고 헤더 부제 「할 일 N건」이 붙는다 (#282)', async () => {
  renderHome(layout(['my_tasks']))
  const widget = await screen.findByTestId('dash-mytasks')
  const row = await within(widget).findByRole('link', { name: '이슈 열기: 로그인 버그' })
  expect(row).toHaveAttribute('href', expect.stringContaining('/projects/WP/issues/7'))
  expect(widget).toHaveTextContent('할 일 1건')
})

// ── 알림 위젯 ─────────────────────────────────────────────────────────────

test('알림 위젯 — 같은 이슈 알림 3건을 한 그룹 행으로 묶고 「코멘트 2건 · 상태 변경」으로 집계한다', async () => {
  const base = { issueNumber: 9, issueTitle: '배포 점검' }
  renderHome(layout(['notifications']), {
    notifications: [
      notif({ ...base, id: 11, type: 'COMMENTED', createdAt: '2026-06-16T01:00:00Z' }),
      notif({ ...base, id: 12, type: 'COMMENTED', createdAt: '2026-06-16T02:00:00Z' }),
      notif({ ...base, id: 13, type: 'STATUS_CHANGED', createdAt: '2026-06-16T03:00:00Z' }),
    ],
  })
  const updates = await screen.findByTestId('dash-notif-updates')
  const rows = await within(updates).findAllByTestId('dash-notif-row')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toHaveTextContent('WP-9 · 배포 점검')
  expect(rows[0]).toHaveTextContent('코멘트 2건 · 상태 변경')
})

test('알림 위젯 — 일정 초대·응답 알림(#585)도 크래시 없이 그리고 누르면 /calendar?eventId= 로 간다', async () => {
  const cal = { issueId: 0, projectKey: '', issueNumber: 0, issueTitle: '' }
  const { user, location } = renderHome(layout(['notifications']), {
    notifications: [
      notif({ ...cal, id: 31, type: 'CALENDAR_INVITED', eventId: 100, eventTitle: '분기 킥오프', eventStartsAt: '2026-07-10T01:00:00Z', createdAt: '2026-06-16T07:00:00Z' }),
      notif({ ...cal, id: 32, type: 'CALENDAR_RSVP_CHANGED', actorId: 3, actorName: '김개발', eventId: 101, eventTitle: '주간 회의', eventStartsAt: '2026-07-11T01:00:00Z', createdAt: '2026-06-16T08:00:00Z' }),
    ],
  })
  const updates = await screen.findByTestId('dash-notif-updates')
  await waitFor(() => expect(updates).toHaveTextContent('분기 킥오프'))
  expect(updates).toHaveTextContent('주간 회의')
  await user.click(within(updates).getByRole('link', { name: '읽지 않음, 알림 열기: 분기 킥오프' }))
  await waitFor(() => expect(location()).toMatch(/^\/calendar\?eventId=\d+$/))
})

test('알림 위젯 행 — 미읽음·섞인 그룹 링크 이름은 「읽지 않음, 」으로 시작하고 읽음 그룹은 접두가 없다 (WP-1887)', () => {
  // 위젯은 미읽음 그룹만 그려 읽음 분기를 볼 수 없으므로, 실제 그룹핑(groupNotifications) 결과를 행 컴포넌트에 직접 넣는다.
  // (기본 type ASSIGNED 는 mine 섹션.) 위젯을 거친 미읽음 이름은 위 「일정 초대·응답」 테스트가 본다.
  const n = (id: number, issueNumber: number, issueTitle: string, read: boolean) =>
    notif({ id, issueNumber, issueId: issueNumber, issueTitle, read })
  const groupOf = (...ns: NotificationResponse[]) => groupNotifications(ns).mine[0]
  renderScreen(
    <ul>
      <NotificationGroupRow group={groupOf(n(41, 41, '안 읽은 알림', false))} onAck={() => {}} />
      <NotificationGroupRow group={groupOf(n(42, 42, '읽은 알림', true))} onAck={() => {}} />
      <NotificationGroupRow group={groupOf(n(43, 43, '섞인 알림', true), n(44, 43, '섞인 알림', false))} onAck={() => {}} />
    </ul>,
  )
  expect(screen.getByRole('link', { name: '읽지 않음, 알림 열기: 안 읽은 알림' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '알림 열기: 읽은 알림' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '읽지 않음, 알림 열기: 섞인 알림' })).toBeInTheDocument()
})

test('알림 위젯 행 — 이슈 필드가 null 로 온 알림도 「null」 없이 「알림」으로 읽는다 (WP-2782)', () => {
  const bad = notif({ id: 61, projectKey: null, issueNumber: null, issueTitle: null } as unknown as Partial<NotificationResponse> & { id: number })
  renderScreen(
    <ul>
      <NotificationGroupRow group={groupNotifications([bad]).mine[0]} onAck={() => {}} />
    </ul>,
  )
  expect(screen.getByRole('listitem').textContent).not.toMatch(/null/)
  expect(screen.getByRole('link', { name: '읽지 않음, 알림 열기: 알림' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '읽음 처리: 알림' })).toBeInTheDocument()
})

test('알림 위젯 행 — 모르는 새 종류라 요약이 비면 둘째 줄이 구분점으로 시작하지 않는다 (WP-2782)', () => {
  const unknown = notif({ id: 62, type: 'FOO_NEW' as NotificationResponse['type'], projectKey: null, issueNumber: null, issueTitle: null } as unknown as Partial<NotificationResponse> & { id: number })
  const g = groupNotifications([unknown])
  renderScreen(
    <ul>
      <NotificationGroupRow group={[...g.mine, ...g.updates][0]} onAck={() => {}} />
    </ul>,
  )
  expect(screen.getByTestId('dash-notif-meta').textContent).toBe(formatRelativeTime(unknown.createdAt))
})

test('알림 위젯 행 — 둘째 줄(행위자·에이전트·변경 요약·시간)을 접근 설명으로 읽는다 (WP-1891)', () => {
  // 링크 이름(aria-label)은 짧게 두고, 시각적 둘째 줄은 aria-describedby 설명으로 이어져야 한다.
  const groupOf = (n: NotificationResponse) => groupNotifications([n]).mine[0]
  const human = groupOf(notif({ id: 51, issueNumber: 51, issueId: 51, issueTitle: '사람 알림', actorId: 3, actorName: '홍길동', read: false }))
  const agent = groupOf(notif({ id: 52, issueNumber: 52, issueId: 52, issueTitle: '에이전트 알림', actorId: 4, actorName: 'AI 팀장', actorKind: 'AGENT', read: false }))
  const nobody = groupOf(notif({ id: 53, issueNumber: 53, issueId: 53, issueTitle: '행위자 없음', actorId: null, actorName: null, read: false }))
  renderScreen(
    <ul>
      <NotificationGroupRow group={human} onAck={() => {}} />
      <NotificationGroupRow group={agent} onAck={() => {}} />
      <NotificationGroupRow group={nobody} onAck={() => {}} />
    </ul>,
  )
  const humanLink = screen.getByRole('link', { name: '읽지 않음, 알림 열기: 사람 알림' })
  // 행위자 뒤에 공백이 있어 「홍길동변경 요약」처럼 붙지 않는다.
  expect(humanLink).toHaveAccessibleDescription(/^홍길동 /)
  // jsdom 은 flex 자식 사이에 공백을 보태 계산하므로, 공백을 넣지 않는 보조기기를 위해 DOM 텍스트에도 공백이 있는지 직접 본다.
  const descEl = document.getElementById(humanLink.getAttribute('aria-describedby') ?? '')
  expect(descEl?.textContent).toMatch(/^홍길동 /)
  expect(humanLink).toHaveAccessibleDescription(expect.stringContaining(human.deltaSummary))
  expect(humanLink).toHaveAccessibleDescription(expect.stringContaining(formatRelativeTime(human.latestAt)))
  // 에이전트 사례 — 행위자 이름과 「에이전트」 배지 사이, 배지와 요약 사이에 공백.
  expect(screen.getByRole('link', { name: '읽지 않음, 알림 열기: 에이전트 알림' })).toHaveAccessibleDescription(/AI 팀장 에이전트 /)
  const nobodyLink = screen.getByRole('link', { name: '읽지 않음, 알림 열기: 행위자 없음' })
  // 행위자·배지가 없으면 앞 공백은 접근 설명 계산에서 잘려 요약으로 시작한다.
  expect(nobodyLink).toHaveAccessibleDescription(new RegExp(`^${nobody.deltaSummary}`))
  expect(nobodyLink).toHaveAccessibleDescription(expect.stringContaining(formatRelativeTime(nobody.latestAt)))
})

test('알림 위젯 — 행 ✓ 는 그 알림을, 「모두 읽음」은 read-all 을 요청한다', async () => {
  // WP-2802: 읽음 성공은 재조회 없이 캐시에서 그 행만 읽음으로 고친다 — 안 읽은 알림이 하나뿐이면 ✓ 뒤에 위젯이 빈 상태가 되어
  // 「모두 읽음」이 사라진다. 첫 ✓ 뒤에도 안 읽은 행이 남도록 2건을 둔다(서버 모킹은 읽음을 반영하지 않는다).
  const { user, state } = renderHome(layout(['notifications']), { notifications: assignedNotifs(2) })
  await user.click((await screen.findAllByTestId('dash-notif-ack'))[0])
  await waitFor(() => expect(state.reads).toEqual(['41']))
  // InboxPanel 헤더와 같은 카피(#665).
  const all = screen.getByTestId('dash-notif-ack-all')
  expect(all).toHaveTextContent('모두 읽음')
  await user.click(all)
  await waitFor(() => expect(state.reads).toContain('all'))
})

/** 「내 차례」 알림 n건(3건까지) — id·이슈 번호 41부터, 제목 첫째·둘째·셋째 알림(WP-2781). */
function assignedNotifs(n: number) {
  const titles = ['첫째 알림', '둘째 알림', '셋째 알림']
  return titles.slice(0, n).map((issueTitle, i) => notif({ id: 41 + i, issueId: 41 + i, issueNumber: 41 + i, issueTitle }))
}

/** 대상 단추에 키보드 포커스를 두고 Enter 로 누른다. */
async function pressByKeyboard(user: ReturnType<typeof renderHome>['user'], el: HTMLElement) {
  act(() => el.focus())
  await user.keyboard('{Enter}')
}

test('알림 위젯 — 가운데 행을 키보드로 읽음 처리하면 포커스가 같은 자리에 온 다음 행 링크로 옮겨 간다 (WP-2781)', async () => {
  const { user } = renderHome(layout(['notifications']), { notifications: readAware(assignedNotifs(3)) })
  const acks = await screen.findAllByTestId('dash-notif-ack')
  await pressByKeyboard(user, acks[1])
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: /알림 열기: .*셋째 알림/ })))
})

test('알림 위젯 — 마지막 행을 읽음 처리하면 포커스가 바로 앞 행 링크로 옮겨 간다 (WP-2781)', async () => {
  const { user } = renderHome(layout(['notifications']), { notifications: readAware(assignedNotifs(3)) })
  const acks = await screen.findAllByTestId('dash-notif-ack')
  await pressByKeyboard(user, acks[2])
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: /알림 열기: .*둘째 알림/ })))
})

test('알림 위젯 — 하나뿐인 행을 읽음 처리해 빈 상태가 되면 「알림 설정」 링크로 옮겨 간다 (WP-2781)', async () => {
  const { user } = renderHome(layout(['notifications']), { notifications: readAware(assignedNotifs(1)) })
  await pressByKeyboard(user, await screen.findByTestId('dash-notif-ack'))
  const empty = await screen.findByTestId('dash-notif-empty')
  await waitFor(() => expect(document.activeElement).toBe(within(empty).getByRole('link', { name: /알림 설정/ })))
})

test('알림 위젯 — 「모두 읽음」으로 빈 상태가 되면 「알림 설정」 링크로 옮겨 간다 (WP-2781)', async () => {
  const { user } = renderHome(layout(['notifications']), { notifications: readAware(assignedNotifs(3)) })
  await pressByKeyboard(user, await screen.findByTestId('dash-notif-ack-all'))
  const empty = await screen.findByTestId('dash-notif-empty')
  await waitFor(() => expect(document.activeElement).toBe(within(empty).getByRole('link', { name: /알림 설정/ })))
})

test('알림 위젯 — 위젯 밖에서 읽어 재조회로 행이 빠질 때는 포커스를 끌어오지 않는다 (WP-2781 코드 리뷰)', async () => {
  const { user, state, queryClient } = renderHome(layout(['notifications']), { notifications: readAware(assignedNotifs(3)) })
  const acks = await screen.findAllByTestId('dash-notif-ack')
  // 위젯에서 첫 행을 읽음 처리 — 복구가 둘째 알림 링크로 옮긴다(복구 훅이 그 링크를 기억한다).
  await pressByKeyboard(user, acks[0])
  const second = screen.getByRole('link', { name: /알림 열기: .*둘째 알림/ })
  await waitFor(() => expect(document.activeElement).toBe(second))
  // 사용자가 빈 곳을 눌러 포커스를 놓는다(body).
  act(() => second.blur())
  expect(document.activeElement).toBe(document.body)
  // 다른 기기·인박스에서 둘째 알림을 읽어 재조회로 그 행이 빠진다.
  state.reads.push('42')
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(screen.queryByRole('link', { name: /알림 열기: .*둘째 알림/ })).not.toBeInTheDocument())
  expect(document.activeElement).toBe(document.body)
})

test('알림 위젯 — 읽음 처리가 실패하면 복구 대기를 끄고, 나중의 재조회로 행이 빠져도 포커스를 끌어오지 않는다 (WP-2781 리뷰 후속)', async () => {
  const { user, state, queryClient } = renderHome(layout(['notifications']), { notifications: readAware(assignedNotifs(3)) })
  server.use(http.post(`${API}/notifications/:id/read`, () => new HttpResponse(null, { status: 500 })))
  const acks = await screen.findAllByTestId('dash-notif-ack')
  // 첫 행 읽음이 실패한다 — 행은 그대로라 포커스는 단추에 남는다. 실패 뒤 재조회가 끝나면 복구 대기가 꺼져야 한다.
  await pressByKeyboard(user, acks[0])
  // 요청이 끝난 뒤 그 재조회가 끝나기를 기다린다 — 순서를 바꾸면 요청 중의 isFetching 0 을 먼저 보고 재조회 도중에 넘어간다(코드 리뷰).
  await waitFor(() => expect(queryClient.isMutating()).toBe(0))
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  // 사용자가 빈 곳을 눌러 포커스를 놓는다(body).
  act(() => (document.activeElement as HTMLElement | null)?.blur())
  expect(document.activeElement).toBe(document.body)
  // 다른 기기에서 첫 알림을 읽어 재조회로 그 행(기억된 단추가 있던 행)이 빠진다 — 위젯으로 포커스를 끌어오면 안 된다.
  state.reads.push('41')
  await act(() => queryClient.invalidateQueries())
  await waitFor(() => expect(screen.queryByRole('link', { name: /알림 열기: .*첫째 알림/ })).not.toBeInTheDocument())
  expect(document.activeElement).toBe(document.body)
})

test('알림 위젯 — 앞서 누른 읽음 요청이 늦게 끝나 행이 빠져도 포커스를 잇는다 (WP-2781 리뷰 후속)', async () => {
  const { user, state } = renderHome(layout(['notifications']), { notifications: readAware(assignedNotifs(3)) })
  // 셋째 알림 읽음 요청만 붙잡아 두었다가 나중에 풀어 준다.
  let release: () => void = () => {}
  const held = new Promise<void>((r) => { release = r })
  server.use(
    http.post(`${API}/notifications/43/read`, async () => {
      await held
      state.reads.push('43')
      return new HttpResponse(null, { status: 204 })
    }),
  )
  const acks = await screen.findAllByTestId('dash-notif-ack')
  // 셋째 행 「읽음」(늦게 끝남) → 둘째 행 「읽음」(바로 끝남) — 둘째 행이 빠지면 같은 자리인 셋째 행 링크로 간다.
  await pressByKeyboard(user, acks[2])
  await pressByKeyboard(user, acks[1])
  const third = screen.getByRole('link', { name: /알림 열기: .*셋째 알림/ })
  await waitFor(() => expect(screen.queryByRole('link', { name: /알림 열기: .*둘째 알림/ })).not.toBeInTheDocument())
  await waitFor(() => expect(document.activeElement).toBe(third))
  // 이제 셋째 요청이 끝나 그 행이 빠진다 — 포커스가 body 로 떨어지지 않고 남은 첫째 행 링크로 간다.
  release()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: /알림 열기: .*첫째 알림/ })))
})

test('알림 위젯 — 클릭이 포커스를 주지 않는 브라우저에서도 누른 행 자리로 포커스를 잇는다 (WP-2781 리뷰 후속)', async () => {
  renderHome(layout(['notifications']), { notifications: readAware(assignedNotifs(3)) })
  const acks = await screen.findAllByTestId('dash-notif-ack')
  // 앞서 첫 행 링크에 포커스가 있었고(복구 훅이 그 링크를 기억), 단추를 눌러도 포커스가 body 로만 간다(Safari 의 마우스 클릭).
  const first = screen.getByRole('link', { name: /알림 열기: .*첫째 알림/ })
  act(() => first.focus())
  act(() => first.blur())
  // jsdom 의 click 은 포커스를 옮기지 않는다 — Safari 처럼 포커스 없이 둘째 행 「읽음」을 누른다.
  act(() => acks[1].click())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('link', { name: /알림 열기: .*셋째 알림/ })))
})

test('알림 위젯 — 빈 상태는 제목·설명·「알림 설정」 CTA(/settings/notifications) 하나와 primary 아이콘을 보인다 (WP-1853·1939)', async () => {
  renderHome(layout(['notifications']), { notifications: [notif({ id: 31, type: 'COMMENTED', read: true })] })
  const empty = await screen.findByTestId('dash-notif-empty')
  expect(empty).toHaveTextContent('새 알림이 없습니다')
  expect(empty).toHaveTextContent('새 알림이 오면 여기에 표시됩니다')
  expect(within(empty).getAllByRole('link')).toHaveLength(1)
  expect(within(empty).getByRole('link', { name: /알림 설정/ })).toHaveAttribute('href', '/settings/notifications')
  // 다 읽음은 긍정 빈 상태라 아이콘이 primary 다(06 §B 예외, WP-1939).
  const icon = empty.querySelector('svg')
  expect(icon).toHaveClass('h-10', 'w-10', 'text-primary')
  expect(icon).not.toHaveClass('text-muted-foreground')
})

test('대화 위젯 — 빈 상태는 제목·설명·「새 대화」 CTA(/chat/new) 하나를 보인다 (WP-1853)', async () => {
  renderHome(layout(['recent_chats']))
  const empty = await screen.findByTestId('dash-chat-empty')
  expect(empty).toHaveTextContent('새 대화가 없습니다')
  expect(empty).not.toHaveTextContent('조용합니다')
  expect(empty).toHaveTextContent('새 메시지가 오면 여기에 표시됩니다')
  expect(within(empty).getAllByRole('link')).toHaveLength(1)
  expect(within(empty).getByRole('link', { name: /새 대화/ })).toHaveAttribute('href', '/chat/new')
})

test('메일 위젯 — 빈 상태는 제목·설명·「메일함 열기」 CTA(/mail) 하나를 보인다 (WP-1853)', async () => {
  renderHome(layout(['unread_mail']), {
    mail: { unreadCount: 0, needsReplyCount: 0, classificationActive: false, recent: [] },
  })
  const empty = await screen.findByTestId('dash-mail-empty')
  expect(empty).toHaveTextContent('새 메일이 없습니다')
  expect(empty).toHaveTextContent('읽지 않은 메일이 오면 여기에 표시됩니다')
  expect(within(empty).getAllByRole('link')).toHaveLength(1)
  expect(within(empty).getByRole('link', { name: /메일함 열기/ })).toHaveAttribute('href', '/mail')
})

test('알림 위젯 — AI(AGENT) 행위자에는 이름에 「AI」가 있어도 에이전트 배지(ai-accent)를 달고 「AI」 칩은 없다 (#637, WP-935)', async () => {
  renderHome(layout(['notifications']), {
    notifications: [notif({ id: 42, actorId: 9, actorName: 'My AI', actorKind: 'AGENT', createdAt: '2026-06-16T07:00:00Z' })],
  })
  const mine = await screen.findByTestId('dash-notif-mine')
  const row = await within(mine).findByTestId('dash-notif-row')
  expect(row).toHaveTextContent('My AI')
  const badge = within(row).getByTestId('agent-badge')
  expect(badge).toHaveTextContent('에이전트')
  expect(badge.className).toMatch(/bg-ai-accent-subtle/)
  expect(within(row).queryByText('AI', { exact: true })).toBeNull()
})

test('알림 위젯 — 업데이트가 5건을 넘으면 헤더는 전체 6, 5행 + 「1건 더 보기」, 누르면 인박스 패널을 연다 (#680)', async () => {
  const many = Array.from({ length: 6 }, (_, i) =>
    notif({ id: 50 + i, type: 'COMMENTED', issueId: 100 + i, issueNumber: 100 + i, issueTitle: `이슈 ${100 + i}`, createdAt: `2026-06-16T0${i}:00:00Z` }),
  )
  const { user } = renderHome(layout(['notifications']), { notifications: many })
  const header = await screen.findByTestId('dash-notif-updates-header')
  await waitFor(() => expect(header).toHaveTextContent('업데이트 6'))
  expect(within(screen.getByTestId('dash-notif-updates')).getAllByTestId('dash-notif-row')).toHaveLength(5)
  const overflow = screen.getByTestId('dash-notif-overflow')
  expect(overflow).toHaveTextContent('1건 더 보기')
  expect(screen.getByTestId('inbox-probe')).toHaveAttribute('data-open', 'false')
  await user.click(overflow)
  expect(screen.getByTestId('inbox-probe')).toHaveAttribute('data-open', 'true')
})

// ── 안 읽은 메일 위젯 ─────────────────────────────────────────────────────

test('메일 위젯 — 발신자·제목·미리보기·회신 필요 배지(AI action 스타일, 빨강 아님)·「회신 필요 1」 힌트, 행은 메일 상세로 딥링크', async () => {
  renderHome(layout(['unread_mail']), {
    mail: {
      unreadCount: 3, needsReplyCount: 1, classificationActive: true,
      recent: [mailItem({ id: 1, subject: 'Q3 예산안', fromName: '김팀장', snippet: '내일까지 의견', hasAttachment: true, aiCategory: 'ACTION', aiNeedsReply: true })],
    },
  })
  const row = (await screen.findAllByTestId('dash-mail-row'))[0]
  for (const text of ['김팀장', 'Q3 예산안', '내일까지 의견']) expect(row).toHaveTextContent(text)
  expect(row).toHaveAttribute('href', '/mail/1?messageId=1')
  const badge = within(row).getByTestId('dash-mail-badge-reply')
  expect(badge).toHaveTextContent('회신 필요')
  expect(badge.className).not.toContain('bg-red')
  // action = 솔리드 ai-accent(옅은 ai-accent-subtle 이 아님).
  expect(badge.classList.contains('bg-ai-accent')).toBe(true)
  expect(screen.getByTestId('dash-mail-hint')).toHaveTextContent('회신 필요 1')
})

test('메일 위젯 — 「회신 필요」 칩을 켜면 회신 필요 메일만, 끄면 전체로 돌아온다', async () => {
  const { user } = renderHome(layout(['unread_mail']), {
    mail: {
      unreadCount: 3, needsReplyCount: 2, classificationActive: true,
      recent: [
        mailItem({ id: 1, subject: 'Q3 예산안', aiCategory: 'ACTION', aiNeedsReply: true }),
        mailItem({ id: 2, subject: '시안 컨펌', aiCategory: 'ACTION', aiNeedsReply: true }),
        mailItem({ id: 3, subject: '주간 회의록', aiCategory: 'FYI', aiNeedsReply: false }),
      ],
    },
  })
  expect(await screen.findAllByTestId('dash-mail-row')).toHaveLength(3)
  const filter = screen.getByTestId('dash-mail-filter')
  expect(filter).toHaveAttribute('aria-pressed', 'false')
  await user.click(filter)
  expect(filter).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getAllByTestId('dash-mail-row')).toHaveLength(2)
  expect(screen.queryByText('주간 회의록')).toBeNull()
  await user.click(filter)
  expect(filter).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getAllByTestId('dash-mail-row')).toHaveLength(3)
})

test('메일 위젯 — 수동 동기화 없이 60초 폴링으로 새 메일이 반영된다 (#445)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let arrived = false
  renderHome(layout(['unread_mail']), {
    mail: () =>
      arrived
        ? { ...baseMail, unreadCount: 3, recent: [mailItem({ id: 200, subject: '긴급 공지', fromName: '대표' }), ...baseMail.recent] }
        : baseMail,
  })
  const widget = await screen.findByTestId('dash-mail')
  await waitFor(() => expect(widget).toHaveTextContent('안 읽음 2'))
  // 백그라운드 자동 동기화로 서버에 새 메일이 쌓였다 — 사용자는 아무것도 하지 않는다.
  arrived = true
  await act(async () => {
    await vi.advanceTimersByTimeAsync(61_000)
  })
  await waitFor(() => expect(widget).toHaveTextContent('안 읽음 3'))
  expect(widget).toHaveTextContent('긴급 공지')
})

// ── 대화 위젯 ─────────────────────────────────────────────────────────────

test('대화 위젯 — DM 회신 대기·채널 멘션 배지·미리보기·딥링크와 「회신 대기 3 · 안 읽음 3」 힌트', async () => {
  const now = Date.now()
  renderHome(layout(['recent_chats']), {
    messaging: {
      unreadConversationCount: 3, needsReplyCount: 3, aiAttentionCount: 0, attentionCount: 3,
      recent: [
        { kind: 'DM', conversationId: 7, label: '홍길동', lastAuthorName: '홍길동', lastMessagePreview: '네 그렇게 진행할게요', lastMessageAt: new Date(now - 2 * 60_000).toISOString(), unreadCount: 1, mentioned: false, needsReply: true, newThreadReplyCount: 0, aiReason: null },
        { kind: 'CHANNEL', conversationId: 3, label: '프로덕트', lastAuthorName: '박서연', lastMessagePreview: '@나 확인 부탁', lastMessageAt: new Date(now - 10 * 60_000).toISOString(), unreadCount: 2, mentioned: true, needsReply: false, newThreadReplyCount: 0, aiReason: null },
      ],
    },
  })
  const [dm, ch] = await screen.findAllByTestId('dash-chat-row')
  expect(dm).toHaveTextContent('홍길동')
  expect(dm).toHaveTextContent('네 그렇게 진행할게요')
  expect(within(dm).getByTestId('dash-chat-badge-reply')).toBeInTheDocument()
  expect(dm).toHaveAttribute('href', '/chat/dms/7')
  expect(within(ch).getByTestId('dash-chat-badge-mention')).toBeInTheDocument()
  expect(ch).toHaveAttribute('href', '/chat/channels/3')
  expect(screen.getByTestId('dash-chat-hint')).toHaveTextContent('회신 대기 3 · 안 읽음 3')
})

// ── 합성(요약 KPI·먼저 볼 일) ─────────────────────────────────────────

test('합성 — 메시징 「확인 필요」 KPI 는 합산(3)이 아니라 dedup 된 attentionCount(2)다', async () => {
  renderHome(layout(['synthesis']), { messaging: { ...emptyMessaging, needsReplyCount: 2, aiAttentionCount: 1, attentionCount: 2 } })
  const kpi = await screen.findByTestId('kpi-messaging')
  await waitFor(() => expect(kpi).toHaveTextContent('2'))
  expect(kpi).toHaveTextContent('확인 필요')
  expect(kpi).not.toHaveTextContent('3')
})

test('합성 — AI 발굴 채널·DM 회신 대화가 「먼저 볼 일」에 들어오고 누르면 각 대화로 간다', async () => {
  const now = Date.now()
  const { user, location } = renderHome(layout(['synthesis']), {
    messaging: {
      unreadConversationCount: 2, needsReplyCount: 1, aiAttentionCount: 1, attentionCount: 2,
      recent: [
        { kind: 'CHANNEL', conversationId: 12, label: '#dev', lastAuthorName: '박서연', lastMessagePreview: '배포 여부 확인', lastMessageAt: new Date(now - 5 * 60_000).toISOString(), unreadCount: 1, mentioned: false, needsReply: false, newThreadReplyCount: 0, aiReason: '배포 여부 질문' },
        { kind: 'DM', conversationId: 7, label: '이대리', lastAuthorName: '이대리', lastMessagePreview: '확인해주세요', lastMessageAt: new Date(now - 3 * 60_000).toISOString(), unreadCount: 1, mentioned: false, needsReply: true, newThreadReplyCount: 0, aiReason: null },
      ],
    },
    notifications: [],
  })
  const attention = await screen.findByTestId('dashboard-attention')
  const channel = await within(attention).findByRole('link', { name: /대화 열기: #dev/ })
  expect(attention).toHaveTextContent('확인 필요')
  const dm = within(attention).getByRole('link', { name: /대화 열기: 이대리/ })
  await user.click(channel)
  await waitFor(() => expect(location()).toBe('/chat/channels/12'))
  await user.click(dm)
  await waitFor(() => expect(location()).toBe('/chat/dms/7'))
})

test('합성 — AI 발굴 행은 링크 설명에 「AI 발굴」이 읽히고 리스트 행은 AI 아이콘을 갖는다 (WP-1938)', async () => {
  const now = Date.now()
  renderHome(layout(['synthesis']), {
    messaging: {
      unreadConversationCount: 3, needsReplyCount: 1, aiAttentionCount: 2, attentionCount: 3,
      recent: [
        { kind: 'CHANNEL', conversationId: 12, label: '#dev', lastAuthorName: '박서연', lastMessagePreview: '배포 여부 확인', lastMessageAt: new Date(now - 5 * 60_000).toISOString(), unreadCount: 1, mentioned: false, needsReply: false, newThreadReplyCount: 0, aiReason: '배포 여부 질문' },
        { kind: 'CHANNEL', conversationId: 13, label: '#ops', lastAuthorName: '최운영', lastMessagePreview: '장애 문의', lastMessageAt: new Date(now - 9 * 60_000).toISOString(), unreadCount: 1, mentioned: false, needsReply: false, newThreadReplyCount: 0, aiReason: '장애 질문' },
        { kind: 'DM', conversationId: 7, label: '이대리', lastAuthorName: '이대리', lastMessagePreview: '확인해주세요', lastMessageAt: new Date(now - 20 * 60_000).toISOString(), unreadCount: 1, mentioned: false, needsReply: true, newThreadReplyCount: 0, aiReason: null },
      ],
    },
    notifications: [],
  })
  const attention = await screen.findByTestId('dashboard-attention')
  await waitFor(() => expect(within(attention).getAllByRole('link')).toHaveLength(3))
  // 정렬은 같은 urgency·점수 없음 → 최신순이라 가장 최근인 #dev(5분 전)가 포커스, #ops(9분 전)·DM(20분 전)이 리스트다.
  const focus = screen.getByTestId('dashboard-attention-focus')
  expect(focus).toHaveTextContent('#dev')
  // 포커스 카드(AI 행) — 설명이 「AI 발굴」로 시작하고 한 번만 읽힌다.
  expect(focus).toHaveAccessibleDescription(/^AI 발굴/)
  expect(focus).toHaveAccessibleDescription(expect.not.stringMatching(/AI 발굴.*AI 발굴/))
  // 리스트 AI 행(#ops) — 설명에 AI 발굴이 있고 링크 안에 AI 표식이 있다.
  const ops = within(attention).getByRole('link', { name: /대화 열기: #ops/ })
  expect(ops).toHaveAccessibleDescription(expect.stringContaining('AI 발굴'))
  expect(ops.querySelector('[data-testid="dashboard-attention-ai-mark"]')).not.toBeNull()
  // 비 AI 행(DM)은 설명에도 표식에도 AI 발굴이 없다.
  const dm = within(attention).getByRole('link', { name: /대화 열기: 이대리/ })
  expect(dm).toHaveAccessibleDescription(expect.not.stringContaining('AI 발굴'))
  expect(dm.querySelector('[data-testid="dashboard-attention-ai-mark"]')).toBeNull()
})

test('합성 — 이슈·메시지·메일 행이 AI 우선순위 점수 순서로 그려지고 최상위(메일)는 포커스 카드가 된다', async () => {
  renderHome(layout(['synthesis']), {
    notifications: [],
    issues: [createIssue({ id: 1, projectKey: 'WP', number: 7, title: '마감 지난 이슈', dueDate: '2020-01-01' })],
    mail: { unreadCount: 1, needsReplyCount: 1, classificationActive: true, recent: [mailItem({ id: 200, subject: '계약 검토 요청', fromName: '거래처', aiCategory: 'ACTION', aiNeedsReply: true })] },
    messaging: {
      unreadConversationCount: 1, needsReplyCount: 0, aiAttentionCount: 1, attentionCount: 1,
      recent: [{ kind: 'CHANNEL', conversationId: 5, label: '#dev', lastAuthorName: '박서연', lastMessagePreview: '배포 확인 부탁', lastMessageAt: new Date(Date.now() - 5 * 60_000).toISOString(), unreadCount: 1, mentioned: false, needsReply: false, newThreadReplyCount: 0, aiReason: '배포 여부 질문' }],
    },
    // 소스 고정 순위(이슈→메시지→메일)를 뒤집는 점수 — 정렬에 점수가 쓰이는지 본다.
    priority: {
      items: [
        { sourceType: 'MAIL_NEEDS_REPLY', sourceId: '200', title: '계약 검토 요청', deepLink: '/x', importanceScore: 90, urgencyScore: 90, reason: '높음' },
        { sourceType: 'ISSUE_DUE', sourceId: '1', title: '마감 지난 이슈', deepLink: '/y', importanceScore: 50, urgencyScore: 50, reason: '중간' },
        { sourceType: 'MESSAGE_ATTENTION', sourceId: '5', title: '#dev', deepLink: '/z', importanceScore: 10, urgencyScore: 10, reason: '낮음' },
      ],
    },
  })
  const attention = await screen.findByTestId('dashboard-attention')
  await waitFor(() => expect(within(attention).getAllByRole('link')).toHaveLength(3))
  const focus = screen.getByTestId('dashboard-attention-focus')
  expect(focus).toHaveTextContent('계약 검토 요청')
  expect(focus).toHaveTextContent('회신 필요')
  expect(focus).toHaveAttribute('href', '/mail/1?messageId=200')
  const links = within(attention).getAllByRole('link')
  expect(links[1]).toHaveTextContent('마감 지난 이슈')
  expect(links[2]).toHaveTextContent('#dev')
})

test('합성 — 같은 이슈 멘션 3건은 한 줄(멘션 3)로 묶이고 단건은 「멘션」, 카운트 셀은 전체 4건 그대로다 (WP-258)', async () => {
  const A = '결제 모듈 리팩터링 후 정산 배치가 이중 집계되는 문제 조사 및 재발 방지 대책 수립'
  const c = (id: number, issueNumber: number, issueTitle: string, createdAt: string) =>
    notif({ id, type: 'ISSUE_COMMENT_MENTION', actorId: 3, actorName: '홍길동', issueId: issueNumber, issueNumber, issueTitle, commentId: id, createdAt })
  renderHome(layout(['synthesis']), {
    notifications: [c(1, 7, A, '2026-06-16T01:00:00Z'), c(2, 7, A, '2026-06-16T03:00:00Z'), c(3, 7, A, '2026-06-16T02:00:00Z'), c(4, 8, '이슈 B', '2026-06-16T00:00:00Z')],
    issues: [],
    mail: { ...baseMail, recent: [] },
  })
  const attention = await screen.findByTestId('dashboard-attention')
  await waitFor(() => expect(attention).toHaveTextContent('먼저 볼 일 (2)'))
  expect(within(attention).getAllByRole('link')).toHaveLength(2)
  const focus = screen.getByTestId('dashboard-attention-focus')
  expect(focus).toHaveTextContent(A)
  expect(focus).toHaveTextContent(/멘션 3 · /)
  expect(focus).toHaveAttribute('href', '/projects/WP/issues/7')
  expect(focus).toHaveAccessibleName(`알림 열기: ${A} (멘션 3건)`)
  const rest = attention.querySelectorAll('ul a')
  expect(rest).toHaveLength(1)
  expect(rest[0]).toHaveTextContent('이슈 B')
  expect(rest[0].textContent).not.toMatch(/멘션 \d/)
  expect(rest[0].textContent).not.toContain(' · ')
  expect(rest[0]).toHaveAttribute('href', '/projects/WP/issues/8')
  expect(screen.getByRole('button', { name: '멘션 4건' })).toBeInTheDocument()
})

test('합성 — 「먼저 볼 일」 행은 출처 칩과 meta 를 접근 설명으로 읽는다 (WP-1891·WP-1902)', async () => {
  const A = '결제 모듈 리팩터링 후 정산 배치가 이중 집계되는 문제 조사 및 재발 방지 대책 수립'
  const c = (id: number, issueNumber: number, issueTitle: string, createdAt: string) =>
    notif({ id, type: 'ISSUE_COMMENT_MENTION', actorId: 3, actorName: '홍길동', issueId: issueNumber, issueNumber, issueTitle, commentId: id, createdAt })
  renderHome(layout(['synthesis']), {
    notifications: [c(1, 7, A, '2026-06-16T01:00:00Z'), c(2, 7, A, '2026-06-16T03:00:00Z'), c(3, 7, A, '2026-06-16T02:00:00Z'), c(4, 8, '이슈 B', '2026-06-16T00:00:00Z')],
    issues: [],
    mail: { ...baseMail, recent: [] },
  })
  const attention = await screen.findByTestId('dashboard-attention')
  await waitFor(() => expect(attention).toHaveTextContent('먼저 볼 일 (2)'))
  const focus = screen.getByTestId('dashboard-attention-focus')
  // 이름은 출처 칩 때문에 늘지 않는다(WP-1902) — 여전히 제목만.
  expect(focus).toHaveAccessibleName(`알림 열기: ${A} (멘션 3건)`)
  // meta 에 「멘션」이 이미 있어 칩은 설명에서 빠진다 — 「멘션」이 한 번만 읽힌다(WP-1902).
  expect(focus).toHaveAccessibleDescription(/^멘션 3 · /)
  const rest = attention.querySelectorAll('ul a')
  // WP-1902: 이 행도 meta(「멘션」)에 출처 낱말이 있어 칩 없이 meta 만 설명이 된다.
  expect(rest[0]).toHaveAccessibleDescription('멘션')
  // 행마다 id 가 고유해 설명이 서로 섞이지 않는다(WP-1891 유지).
  expect(focus.getAttribute('aria-describedby')).not.toBe(rest[0].getAttribute('aria-describedby'))
})

test('합성 — 「먼저 볼 일」 행은 출처 낱말이 이름·meta 에 없을 때만 칩을 접근 설명으로 읽는다 (WP-1902)', async () => {
  // 「이슈·메시지·메일 행이 AI 우선순위 점수 순서로…」 테스트와 같은 픽스처(issues 1건 · mail 1건 · messaging 1건 + priority)를 그대로 옮겨 쓴다.
  renderHome(layout(['synthesis']), {
    notifications: [],
    issues: [createIssue({ id: 1, projectKey: 'WP', number: 7, title: '마감 지난 이슈', dueDate: '2020-01-01' })],
    mail: { unreadCount: 1, needsReplyCount: 1, classificationActive: true, recent: [mailItem({ id: 200, subject: '계약 검토 요청', fromName: '거래처', aiCategory: 'ACTION', aiNeedsReply: true })] },
    messaging: {
      unreadConversationCount: 1, needsReplyCount: 0, aiAttentionCount: 1, attentionCount: 1,
      recent: [{ kind: 'CHANNEL', conversationId: 5, label: '#dev', lastAuthorName: '박서연', lastMessagePreview: '배포 확인 부탁', lastMessageAt: new Date(Date.now() - 5 * 60_000).toISOString(), unreadCount: 1, mentioned: false, needsReply: false, newThreadReplyCount: 0, aiReason: '배포 여부 질문' }],
    },
    priority: {
      items: [
        { sourceType: 'MAIL_NEEDS_REPLY', sourceId: '200', title: '계약 검토 요청', deepLink: '/x', importanceScore: 90, urgencyScore: 90, reason: '높음' },
        { sourceType: 'ISSUE_DUE', sourceId: '1', title: '마감 지난 이슈', deepLink: '/y', importanceScore: 50, urgencyScore: 50, reason: '중간' },
        { sourceType: 'MESSAGE_ATTENTION', sourceId: '5', title: '#dev', deepLink: '/z', importanceScore: 10, urgencyScore: 10, reason: '낮음' },
      ],
    },
  })
  const attention = await screen.findByTestId('dashboard-attention')
  await waitFor(() => expect(within(attention).getAllByRole('link')).toHaveLength(3))
  // DOM 순 출처 칩 = 포커스(메일) · 리스트1(이슈) · 리스트2(메시지) — 위 테스트의 정렬 결과와 같다.
  // 이름(「메일 열기」「이슈 열기」)에 출처 낱말이 있는 메일·이슈 행은 meta 만, 이름에 없는 메시지 행(「대화 열기」)만 칩+meta 가 설명이 된다.
  // 문구는 buildAttentionRows 규칙의 확정 문구를 그대로 적어 describedby 가 다른 행의 요소를 가리키면 실패하게 한다.
  // 메시지 행은 aiReason 이 있는 AI 발굴 행이라 칩과 meta 사이에 「AI 발굴」이 낀다(WP-1938).
  const descriptions = ['회신 필요', '마감 지남', '메시지 AI 발굴 확인 필요']
  within(attention).getAllByRole('link').forEach((link, i) => {
    expect(link).toHaveAccessibleDescription(descriptions[i])
  })
})

test('합성 — 메일 분류가 꺼져 있으면 회신 필요 CTA 가 뜨고, 닫으면 사라지며 다시 열어도(재마운트) 보이지 않는다', async () => {
  localStorage.removeItem('home.mailCta.dismissed')
  const first = renderHome(layout(['synthesis']))
  const cta = await screen.findByTestId('dashboard-mail-cta')
  expect(cta).toHaveTextContent('회신이 필요한 메일')
  await first.user.click(within(cta).getByRole('button', { name: '닫기' }))
  expect(screen.queryByTestId('dashboard-mail-cta')).toBeNull()
  // 새로고침 대신 새 화면으로 다시 띄운다 — dismiss 는 localStorage 로 남아야 한다.
  first.unmount()
  renderHome(layout(['synthesis']))
  // 메일 요약이 온 뒤에 본다 — 오기 전에는 닫지 않았어도 안내가 없다.
  await screen.findByRole('link', { name: /^안 읽음 2/ })
  expect(screen.queryByTestId('dashboard-mail-cta')).toBeNull()
})

test('합성 — 메일 안내를 키보드로 닫으면 초점이 「먼저 볼 일」 제목으로 간다 (WP-3549)', async () => {
  localStorage.removeItem('home.mailCta.dismissed')
  const first = renderHome(layout(['synthesis']))
  const close = within(await screen.findByTestId('dashboard-mail-cta')).getByRole('button', { name: '닫기' })
  await screen.findByTestId('dashboard-attention-empty')
  close.focus()
  await first.user.keyboard('{Enter}')
  expect(screen.queryByTestId('dashboard-mail-cta')).toBeNull()
  // 닫기 단추가 사라지므로 바로 위 「먼저 볼 일」 제목으로 옮긴다(목록이 비어 있어도 제목은 있다).
  expect(screen.getByRole('heading', { name: /^먼저 볼 일/ })).toHaveFocus()
  // 이미 닫은 상태로 다시 열면 초점을 건드리지 않는다.
  first.unmount()
  renderHome(layout(['synthesis']))
  await screen.findByRole('link', { name: /^안 읽음 2/ })
  expect(document.body).toHaveFocus()
})

test.each([
  { active: true, name: '분류가 켜져 있으면 응답 뒤에도 안내가 없다' },
  { active: false, name: '분류가 꺼져 있으면 응답 뒤에 안내가 뜬다' },
])('합성 — 메일 요약을 받기 전에는 안내가 없고, $name (WP-3549)', async ({ active }) => {
  localStorage.removeItem('home.mailCta.dismissed')
  const mailGate = gate()
  // 메일 요약 응답을 게이트로 늦춘다 — 도착 전에는 분류를 켰는지 알 수 없다.
  const gatedMail = http.get(`${API}/me/mail-summary`, async () => {
    await mailGate.promise
    return HttpResponse.json({ ...baseMail, needsReplyCount: 1, classificationActive: active })
  })
  renderHome(layout(['synthesis']), {}, [gatedMail])
  await screen.findByTestId('dashboard-attention')
  expect(screen.queryByTestId('dashboard-mail-cta')).toBeNull()
  mailGate.release()
  if (active) {
    await screen.findByRole('link', { name: /^회신 필요/ })
    expect(screen.queryByTestId('dashboard-mail-cta')).toBeNull()
  } else {
    expect(await screen.findByTestId('dashboard-mail-cta')).toBeInTheDocument()
  }
})

test('합성 — 메일 요약을 처음부터 받지 못하면 안내를 그리지 않는다 (WP-3549)', async () => {
  localStorage.removeItem('home.mailCta.dismissed')
  const failedMail = http.get(`${API}/me/mail-summary`, () => new HttpResponse(null, { status: 500 }))
  renderHome(layout(['synthesis']), {}, [failedMail])
  // 실패 안내가 보인 뒤에 봐야 「아직 받는 중」과 가려진다.
  expect(await within(await screen.findByTestId('dashboard-attention')).findByRole('button', { name: '다시 시도' })).toBeInTheDocument()
  expect(screen.queryByTestId('dashboard-mail-cta')).toBeNull()
})

/** 오늘 마감 이슈 count 건(id 1부터) — 「오늘」은 /me/overview/today 응답의 날짜다. */
function dueTodayIssues(count: number) {
  return Array.from({ length: count }, (_, i) =>
    createIssue({ id: i + 1, projectKey: 'WP', number: i + 1, title: `오늘 할 이슈 ${i + 1}`, dueDate: createMeDaySummary().today }),
  )
}

test('합성 — 「먼저 볼 일」이 5건을 넘으면 전체 건수와 「급한 5건만 표시」를 보이고 지난 이슈가 앞에 온다 (WP-3642)', async () => {
  renderHome(layout(['synthesis']), {
    notifications: [],
    mail: { ...baseMail, recent: [] },
    issues: [
      ...dueTodayIssues(5),
      createIssue({ id: 6, projectKey: 'WP', number: 6, title: '지난 이슈', dueDate: '2020-02-01' }),
      createIssue({ id: 7, projectKey: 'WP', number: 7, title: '가장 오래 지난 이슈', dueDate: '2020-01-01' }),
    ],
  })
  await screen.findByRole('heading', { name: '먼저 볼 일 (7) 급한 5건만 표시' })
  const links = within(screen.getByTestId('dashboard-attention')).getAllByRole('link')
  expect(links).toHaveLength(5)
  expect(links[0]).toHaveTextContent('가장 오래 지난 이슈')
  expect(links[1]).toHaveTextContent('지난 이슈')
  expect(links[2]).toHaveTextContent('오늘 마감')
})

test('합성 — 「먼저 볼 일」이 정확히 5건이면 「급한 5건만 표시」가 없다 (WP-3642)', async () => {
  renderHome(layout(['synthesis']), { notifications: [], mail: { ...baseMail, recent: [] }, issues: dueTodayIssues(5) })
  await screen.findByRole('heading', { name: '먼저 볼 일 (5)' })
  expect(screen.queryByText('급한 5건만 표시')).toBeNull()
})

test('합성 — 회신 필요 메일이 서버 합계로 더 있으면 받은 5건이 아니라 전체 건수를 보인다 (WP-3642)', async () => {
  renderHome(layout(['synthesis']), {
    notifications: [],
    issues: [],
    mail: { unreadCount: 12, needsReplyCount: 12, classificationActive: true, recent: [1, 2, 3, 4, 5].map((id) => mailItem({ id, subject: `회신 ${id}`, aiNeedsReply: true })) },
  })
  await screen.findByRole('heading', { name: '먼저 볼 일 (12) 5건만 표시' })
})

test('합성 — 자리가 남았는데 받지 못한 건이 있으면 「급한」 없이 몇 건만 보이는지 알린다 (WP-3642)', async () => {
  renderHome(layout(['synthesis']), {
    notifications: [],
    issues: dueTodayIssues(1),
    mail: { unreadCount: 3, needsReplyCount: 2, classificationActive: true, recent: [] },
  })
  await screen.findByRole('heading', { name: '먼저 볼 일 (3) 1건만 표시' })
})

test('합성 — AI 우선순위가 늦어도 행을 만드는 소스를 다 받았으면 전체 건수를 보인다 (WP-3642)', async () => {
  const priority = gate()
  renderHome(layout(['synthesis']), { notifications: [], mail: { ...baseMail, recent: [] }, issues: dueTodayIssues(7) }, [
    http.get(`${API}/me/priority-items`, async () => {
      await priority.promise
      return HttpResponse.json({ items: [] })
    }),
  ])
  await screen.findByRole('heading', { name: '먼저 볼 일 (7) 급한 5건만 표시' })
  priority.release()
})

test('합성 — 아직 받는 소스가 있으면 건수를 말하지 않고, 다 받은 뒤 전체 건수를 보인다 (WP-3642)', async () => {
  const mail = gate()
  renderHome(layout(['synthesis']), { notifications: [], issues: dueTodayIssues(7) }, [
    http.get(`${API}/me/mail-summary`, async () => {
      await mail.promise
      return HttpResponse.json({ ...baseMail, recent: [] })
    }),
  ])
  await screen.findByTestId('dashboard-attention-focus')
  expect(screen.getByRole('heading', { name: '먼저 볼 일' })).toBeInTheDocument()
  mail.release()
  await screen.findByRole('heading', { name: '먼저 볼 일 (7) 급한 5건만 표시' })
})

// ── AI 우선순위 위젯 ──────────────────────────────────────────────────────

test('AI 우선순위 — 4분면에 항목을 그리고 누르면 원본으로 간다, 0건 분면은 아이콘 + 「항목 없음」 (#650)', async () => {
  const { user, location } = renderHome(layout(['priority_quadrant']), {
    priority: { items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: '이슈 A', deepLink: '/projects/X/issues/1', importanceScore: 90, urgencyScore: 90, reason: '고객 마감' }] },
  })
  const link = await screen.findByRole('link', { name: '이슈 A' })
  expect(screen.getByTestId('priority-quadrant')).toBeInTheDocument()
  // '이슈 A' 는 긴급 + 중요 분면만 채운다 — 「긴급」 분면은 0건.
  const urgentEmpty = screen.getByTestId('priority-quadrant-urgent-empty')
  expect(urgentEmpty).toHaveTextContent('항목 없음')
  expect(urgentEmpty.querySelector('svg')).not.toBeNull()
  await user.click(link)
  await waitFor(() => expect(location()).toBe('/projects/X/issues/1'))
})

// ── 데스크톱 저장본 정규화 ────────────────────────────────────────────────

test('데스크톱 — 저장본에 collapsed 가 있어도 무시하고 본문을 그린다, 모바일 접기·타일은 없다 (WP-142)', async () => {
  renderHome(layout([{ id: 'my_tasks', type: 'my_tasks', count: 5, hidden: false, collapsed: true }]))
  expect(await screen.findByTestId('dash-mytasks')).toBeInTheDocument()
  expect(screen.queryByTestId('mobile-widget-collapse')).toBeNull()
  expect(document.querySelector('[data-testid="dashboard-widget"][data-mobile-kind]')).toBeNull()
})

// ── 편집 — 카탈로그·시스템 위젯 ────────────────────────────────────────────

/** 편집 모드로 들어간다. */
async function startEdit(user: ReturnType<typeof renderHome>['user']) {
  await user.click(await screen.findByTestId('dashboard-edit-toggle'))
}

/** 텍스트를 가진 위젯 카드. */
const card = (text: string) => screen.queryAllByTestId('dashboard-widget').find((el) => el.textContent?.includes(text))

test('편집 — 저장본에 없는 신규 시스템 위젯(AI 우선순위·요약·새로 만들기)이 위젯 추가 모달에 보인다', async () => {
  const { user } = renderHome(layout(['my_tasks']))
  await startEdit(user)
  await user.click(screen.getByTestId('dashboard-add-widget-open'))
  const modal = await screen.findByTestId('add-widget-modal')
  for (const name of ['AI 우선순위', '요약', '새로 만들기']) expect(within(modal).getAllByText(name).length).toBeGreaterThan(0)
})

test('편집 — 카탈로그 「이슈 목록」을 추가하고 이름·담당자(전체)를 설정해 저장하면 PUT 에 label·params 가 실린다', async () => {
  const { user, state } = renderHome(layout(['my_tasks']))
  await startEdit(user)
  await user.click(screen.getByTestId('dashboard-add-widget-open'))
  const modal = await screen.findByTestId('add-widget-modal')
  await user.click(within(modal).getAllByTestId('add-widget-category').find((el) => el.textContent?.includes('이슈'))!)
  await user.click(within(modal).getAllByTestId('add-widget-card').find((el) => el.textContent?.includes('이슈 목록'))!)
  await user.click(within(modal).getByTestId('add-widget-confirm'))
  await waitFor(() => expect(screen.queryByTestId('add-widget-modal')).toBeNull())
  await user.click(within(card('이슈 목록')!).getByTestId('widget-settings'))
  const label = await screen.findByTestId('widget-settings-label')
  await user.clear(label)
  await user.paste('보안팀 이슈')
  await user.click(screen.getByTestId('widget-settings-field-assignee'))
  await user.click(await screen.findByRole('option', { name: '전체' }))
  await user.click(screen.getByTestId('widget-settings-apply'))
  await waitFor(() => expect(card('보안팀 이슈')).toBeDefined())
  await user.click(screen.getByTestId('dashboard-edit-save'))
  await waitFor(() => expect(state.puts).toHaveLength(1))
  const issueWidget = state.puts[0].widgets.find((w) => w.type === 'issue_list')
  expect(issueWidget?.label).toBe('보안팀 이슈')
  expect(issueWidget?.params?.assignee).toBe('all')
})

test('편집 — 카탈로그·시스템 위젯 모두 삭제 버튼으로 그리드와 저장 payload 에서 완전히 빠진다(숨김 아님)', async () => {
  const { user, state } = renderHome(
    layout(['my_tasks', 'calendar_today', { id: 'sec-1', type: 'issue_list', count: 0, hidden: false, params: { assignee: 'me' }, label: '보안팀 이슈' }]),
  )
  await startEdit(user)
  await user.click(within(card('보안팀 이슈')!).getByTestId('widget-remove'))
  await user.click(within(card('내 작업')!).getByTestId('widget-remove'))
  expect(card('보안팀 이슈')).toBeUndefined()
  expect(card('내 작업')).toBeUndefined()
  await user.click(screen.getByTestId('dashboard-edit-save'))
  await waitFor(() => expect(state.puts).toHaveLength(1))
  expect(state.puts[0].widgets.map((w) => w.type)).toEqual(['calendar_today'])
})

test('편집 — 테두리·제목 숨김 토글이 저장 payload(chromeless) 에 실리고, 다시 열면 카드 프레임 없이 그린다', async () => {
  const first = renderHome(layout(['quick_actions']))
  await startEdit(first.user)
  const toggle = within(card('새로 만들기')!).getByTestId('widget-chromeless-toggle')
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await first.user.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await first.user.click(screen.getByTestId('dashboard-edit-save'))
  await waitFor(() => expect(first.state.puts).toHaveLength(1))
  expect(first.state.puts[0].widgets.find((w) => w.type === 'quick_actions')?.chromeless).toBe(true)
  // 저장본으로 다시 띄운다(새로고침과 같은 재조회).
  first.unmount()
  renderHome(first.state.puts[0])
  await waitFor(() => expect(card('새 이슈')).toHaveAttribute('data-chromeless', 'true'))
})
