import type { Locator, Page } from '@playwright/test'

import { expect, test } from '../fixtures/auth.fixture'
import { mockApi } from '../fixtures/api-mock'
import { measureWords } from '../fixtures/layout'
import { expectSelectedRow } from '../fixtures/selection'
import { dropDnd, expectStays, measureBox, resizeAndSettle, startKeyboardDrag } from '../fixtures/wait'
import { trackRequests } from '../fixtures/requests'
import { createIssue, createIssueSearchResponse } from '../factories/issue.factory'
import type { CalendarEvent } from '../../src/types/calendar'
import type {
  DashboardLayout,
  DashboardWidgetConfig,
  MailSummary,
  MessagingSummary,
} from '../../src/types/dashboard'
import type { ChannelResponse, DmResponse } from '../../src/types/messaging'
import type { NotificationResponse } from '../../src/types/notification'
import type { PriorityItemsResponse } from '../../src/api/priorityItems'

// 홈 고정 대시보드 E2E — 브라우저가 있어야 판정되는 것만 남긴다(WP-971): 대표 배선(@wiring), 실제 드래그·키보드·포커스(@input),
// 기하·계산된 스타일·뷰포트 경계(@layout), 다른 화면을 거쳐 홈이 갱신되는 흐름(@flow).
// 백엔드 없이 /me/dashboard·위젯별 엔드포인트를 모킹해 검증한다.
// 옮긴 판정(화면 컴포넌트 테스트, WP-982·WP-2419):
//  - 위젯 삭제·이동 뒤 포커스 복원(WP-842·I2) → src/pages/home/dashboardEdit.test.tsx
//  - 동기화·메일 읽음 뒤 홈 위젯·KPI 갱신(#444·#474) → src/pages/home/homeFreshness.test.tsx, 채널 읽음 뒤 messaging-summary 무효화(#476) → src/hooks/queries/useMarkMessageRead.test.tsx
//  - 오늘 일정 빈 상태 CTA → 캘린더 새 일정(#653), 메일 위젯 행 → 메일 상세 열림(#447)은 homeFreshness.test.tsx(행 클릭 → /mail/1?messageId= → mail-detail 렌더)·homeWidgetDashboard.test.tsx(링크 주소)가, 새 일정 창(?new=true)은 calendarAttendeeDeepLink.test.tsx 가 지킨다
//  - 위젯 헤더·행 딥링크, 카탈로그 params, 합성 카운트·주의 필요, 새로 만들기, 실패 격리 → src/pages/home/dashboardView.test.tsx
//  - 편집 이동·숨김·항목 수·취소·되돌리기·위젯 추가 모달·저장 막힘 → src/pages/home/dashboardEdit.test.tsx
//  - 모바일 빈 상태 → src/pages/mobile/homeDashboard.test.tsx
//  - 오늘 일정·내 작업·알림·메일·대화·AI 우선순위 위젯 본문, 합성 정렬·멘션 묶음, 카탈로그 위젯 추가·삭제·테두리 숨김
//    → src/pages/home/homeWidgetDashboard.test.tsx

// 대시보드 저장(PUT /me/dashboard) 요청 본문.
type DashboardPut = { widgets: DashboardWidgetConfig[] }

// 레이아웃 응답 헬퍼 — 객체-배열 컨트랙트. 위젯 순서가 곧 렌더 순서.
// bare 문자열은 {type, count:5, hidden:false} 로 정규화(기존 호출부 호환).
function layout(widgets: (string | DashboardWidgetConfig)[]): DashboardLayout {
  return {
    widgets: widgets.map((w) =>
      typeof w === 'string' ? { id: w, type: w, count: 5, hidden: false } : w,
    ),
    version: 0,
  }
}

// 내 작업 위젯용 이슈 1건.
function issues() {
  return createIssueSearchResponse([
    createIssue({ id: 1, projectKey: 'WP', number: 7, title: '로그인 버그', status: 'IN_PROGRESS' }),
  ])
}

/** 오늘 로컬 h 시(분 m)의 ISO — 홈 「오늘」 표면이 오늘 일정만 남기므로(WP-2198) 고정 날짜 대신 오늘로 만든다. */
function todayIso(h: number, m = 0): string {
  const n = new Date()
  return new Date(n.getFullYear(), n.getMonth(), n.getDate(), h, m).toISOString()
}

// 오늘 일정 1건.
function events(): CalendarEvent[] {
  return [
    {
      id: 1,
      title: '스탠드업 미팅',
      description: null,
      startsAt: todayIso(10),
      endsAt: todayIso(10, 30),
      allDay: false,
      location: null,
      color: null,
      reminderMinutes: null,
      recurrenceRule: null,
      calendarId: 1,
      calendarName: '내 캘린더',
      effectiveColor: '#3b82f6',
      showAs: 'busy',
      createdAt: '2026-06-15T00:00:00Z',
      updatedAt: '2026-06-15T00:00:00Z',
    },
  ]
}

// 알림 1건(안 읽음).
function notifications(): NotificationResponse[] {
  return [
    {
      id: 1,
      type: 'ASSIGNED',
      actorId: 2,
      actorName: '양동희',
      actorKind: 'HUMAN',
      issueId: 1,
      projectKey: 'WP',
      issueNumber: 7,
      issueTitle: '리뷰 요청 이슈',
      commentId: null,
      eventId: null,
      eventTitle: null,
      eventStartsAt: null,
      read: false,
      createdAt: '2026-06-16T00:00:00Z',
    },
  ]
}

// 멘션 1건 — 「먼저 볼 일」에 행이 하나 생긴다(기본 알림은 할당이라 행이 없다).
function mentionNotifications(): NotificationResponse[] {
  return [{ ...notifications()[0], type: 'ISSUE_COMMENT_MENTION', commentId: 1 }]
}

// 안 읽은 메시지가 있는 채널 1건.
function channels(): ChannelResponse[] {
  return [
    {
      id: 10,
      kind: 'CHANNEL',
      name: 'general',
      visibility: 'PUBLIC',
      member: true,
      role: 'MEMBER',
      archived: false,
      memberCount: 5,
      unreadCount: 3,
      hasUnreadThreads: false,
      lastReadMessageId: null,
      createdAt: '2026-06-01T00:00:00Z',
    },
  ]
}

const emptyDms: DmResponse[] = []

// 메일 요약(안 읽음 2 + 최근 1건).
// needsReplyCount/classificationActive 기본값: 기존 "안 읽음" 폴백 테스트 호환.
function mail(): MailSummary {
  return {
    unreadCount: 2,
    needsReplyCount: 0,
    classificationActive: false,
    recent: [
      {
        id: 100,
        accountId: 1,
        subject: '월간 보고서',
        fromAddress: 'boss@example.com',
        fromName: '김부장',
        snippet: null,
        receivedAt: '2026-06-16T00:00:00Z',
        seen: false,
        hasAttachment: false,
        aiCategory: null,
        aiNeedsReply: null,
      },
    ],
  }
}

// 대화 요약 기본 mock — 빈 recent, 카운트 0.
function messagingSummary(): MessagingSummary {
  return { unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount: 0, recent: [] } satisfies MessagingSummary
}

// 5종 위젯 데이터 전부 정상 모킹.
async function mockWidgets(page: Page) {
  await mockApi(page, 'GET', '/api/v1/me/issues', issues())
  await mockApi(page, 'GET', '/api/v1/me/watched-issues', issues())
  await mockApi(page, 'GET', '/api/v1/calendar/events', events())
  await mockApi(page, 'GET', '/api/v1/notifications', notifications())
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 1 })
  await mockApi(page, 'GET', '/api/v1/messaging/channels', channels())
  await mockApi(page, 'GET', '/api/v1/messaging/dms', emptyDms)
  await mockApi(page, 'GET', '/api/v1/me/mail-summary', mail())
  await mockApi(page, 'GET', '/api/v1/me/messaging-summary', messagingSummary())
}

/**
 * 끌기 좌표를 재기 전에 위젯 본문이 mockWidgets 데이터로 다 채워질 때까지 기다린다(회귀 안정화, WP-55).
 * 위젯 본문은 지연 로드 + 각자 조회라 스켈레톤 높이로 먼저 그려진다 — 부하에서 카드 좌표를 잰 뒤에 응답이 도착하면
 * 카드 높이가 바뀌어 미리 잰 놓을 자리가 다른 카드 위가 되고, 순서가 한 칸 어긋난 채 놓였다.
 */
async function expectWidgetBodiesLoaded(page: Page, types: string[]) {
  const loaded: Record<string, () => Promise<void>> = {
    priority_quadrant: () => expect(page.getByTestId('priority-quadrant-empty')).toBeVisible(),
    quick_actions: () => expect(page.getByTestId('dashboard-quickactions')).toBeVisible(),
    my_tasks: () => expect(page.getByTestId('dash-mytasks')).toBeVisible(),
    calendar_today: () => expect(page.getByTestId('dash-calendar')).toBeVisible(),
    notifications: () => expect(page.getByTestId('dash-notif')).toContainText('리뷰 요청 이슈'),
    recent_chats: () => expect(page.getByTestId('dash-chat-empty')).toBeVisible(),
    unread_mail: () => expect(page.getByTestId('dash-mail')).toContainText('월간 보고서'),
  }
  for (const type of types) await loaded[type]()
}

/**
 * 화면의 배치를 위에서부터 읽는다(WP-3327) — 전체 폭 카드는 타입 문자열, 열 묶음은 열마다의 타입 목록.
 * 카드가 열 상자 안에 들어가 DOM 순서가 저장 순서와 다르므로, 순서 단언은 이 모양으로 한다.
 */
function readLayout(page: Page) {
  return page.getByTestId('dashboard').evaluate((root) => {
    const types = (el: Element) => Array.from(el.children, (c) => c.getAttribute('data-widget'))
    // 편집 중에는 dnd-kit 의 숨은 안내 상자도 자식으로 들어오므로 카드와 열 묶음만 읽는다.
    const blocks = Array.from(root.children).filter((c) => c.matches('[data-widget], :has(> [data-testid="dashboard-column"])'))
    return blocks.map((child) =>
      child.hasAttribute('data-widget')
        ? child.getAttribute('data-widget')
        : Array.from(child.querySelectorAll(':scope > [data-testid="dashboard-column"]'), types),
    )
  })
}

test('대시보드 — 저장 레이아웃 순서로 5종 위젯이 렌더된다', { tag: ['@wiring', '@smoke'] }, async ({
  authenticatedPage: page,
}) => {
  await mockWidgets(page)
  await mockApi(
    page,
    'GET',
    '/api/v1/me/dashboard',
    layout(['my_tasks', 'calendar_today', 'notifications', 'recent_chats', 'unread_mail']),
  )
  await page.goto('/')

  // 위젯 카드 5개 렌더.
  await expect(page.getByTestId('dashboard-widget')).toHaveCount(5)

  // 각 위젯 본문이 데이터로 채워졌는지(요소 존재가 아니라 내용 검증).
  await expect(page.getByTestId('dash-calendar')).toContainText('스탠드업 미팅')
  await expect(page.getByTestId('dash-notif')).toContainText('리뷰 요청 이슈')
  // 대화 위젯: messaging-summary 빈 recent → 빈 상태 렌더 확인.
  await expect(page.getByTestId('dash-chat-empty')).toBeVisible()
  await expect(page.getByTestId('dash-mail')).toContainText('월간 보고서')

  // 홈에 하단 AI 챗 입력이 없어야 한다(대시보드 전환 핵심 요건).
  await expect(page.getByTestId('chat-input')).toHaveCount(0)
})

// ── 카탈로그 위젯 헤더 딥링크 (#807) ─────────────────────────────────────────
// 카탈로그 위젯 헤더도 시스템 위젯처럼 링크여야 하며, 위젯 params 가 대상 화면 URL 쿼리로 반영된다.
// 대상 화면에 대응 쿼리가 없는 params(unreadOnly/range/query 등)는 폐기하고 모듈 루트로 폴백한다.

/** 위젯 id 로 카드를 찾는다 — 같은 타입의 위젯이 여럿일 때(타입으로 찾는 것은 아래 widgetCard). */
function widgetCardById(page: Page, id: string) {
  return page.locator(`[data-testid="dashboard-widget"][data-widget-id="${id}"]`)
}

/** 카탈로그 위젯 카드의 헤더 링크(본문 내부 링크와 구분하기 위해 카드 직속 헤더만 조회). */
function catalogHeaderLink(page: Page, id: string) {
  return widgetCardById(page, id).locator('> [data-slot="card-header"] a')
}

// 표시 이름 입력 40자 상한은 화면 테스트 src/pages/home/dashboardEdit.test.tsx 가 지킨다 — 여기는 실제 폭에서 아이콘 크기만 잰다.
test('카탈로그 위젯 — 긴 표시 이름에도 헤더 아이콘은 16px 을 유지한다 (WP-519)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  const longLabel = '마케팅본부 디지털전략팀 2026년 하반기 핵심 과제 및 신제품 출시 준비'
  expect(longLabel.length).toBeLessThanOrEqual(40)
  await mockWidgets(page)
  await mockApi(
    page,
    'GET',
    '/api/v1/me/dashboard',
    layout([{ id: 'w-long', type: 'issue_list', count: 0, hidden: false, params: { assignee: 'me' }, label: longLabel }]),
  )
  await page.goto('/')

  // 1/3 폭 카드에서 표시 이름이 두 줄로 감겨도 아이콘은 flex 축소되지 않는다.
  const header = catalogHeaderLink(page, 'w-long')
  await expect(header).toContainText(longLabel)
  const icon = await header.locator('svg').first().boundingBox()
  expect(icon?.width).toBe(16)
  expect(icon?.height).toBe(16)
})

// 줄을 바꿀 자리(띄어쓰기)가 없는 표시 이름 40자 — 입력 상한을 꽉 채운다(WP-3529).
const UNBROKEN_LABEL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMN'

/** 요소 안 글자가 실제로 차지하는 영역 — 요소 상자는 넘친 글자를 세지 않아 Range 로 잰다. */
function textRect(locator: Locator) {
  return locator.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const { left, right, top, bottom, height } = range.getBoundingClientRect()
    return { left, right, top, bottom, height }
  })
}

test('카탈로그 위젯 — 공백 없는 긴 표시 이름도 1024px 에서 카드 안에서 줄바꿈된다 (WP-3529)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await mockWidgets(page)
  await mockApi(
    page,
    'GET',
    '/api/v1/me/dashboard',
    layout([
      { id: 'w-long', type: 'issue_list', count: 0, hidden: false, params: { assignee: 'me' }, label: UNBROKEN_LABEL },
      'unread_mail',
    ]),
  )
  await page.goto('/')

  const header = catalogHeaderLink(page, 'w-long')
  await expect(header).toContainText(UNBROKEN_LABEL)
  const card = await measureBox(widgetCardById(page, 'w-long'), '카드')
  const title = await textRect(header.locator('[data-slot="card-title"]'))
  // 글자가 카드 안 여백(16px) 안쪽에서 끝나고, 한 줄(20px)보다 높다 — 곧 두 줄 이상이다.
  expect(title.right).toBeLessThanOrEqual(card.x + card.width - 16)
  expect(title.height).toBeGreaterThan(20)
  const icon = await header.locator('svg').first().boundingBox()
  expect(icon?.width).toBe(16)
})

/** 편집 카드의 제목 글자와 머리 단추가 모두 카드 안(오른쪽은 안 여백 16px 안쪽)에 있는지 본다(WP-3529). */
async function expectHeaderInsideCard(card: Locator, label: string, buttonCount: number) {
  await expect(card.getByTestId('widget-remove')).toBeVisible()
  // 선택자가 어긋나 빈 배열이면 아래 반복이 단언 없이 지나가므로 개수부터 본다.
  const buttons = card.locator('[data-slot="card-header"] button')
  await expect(buttons, `${label} 머리 단추 수`).toHaveCount(buttonCount)
  const box = await measureBox(card, `${label} 카드`)
  const limit = box.x + box.width - 16
  const title = await textRect(card.locator('h2[data-slot="card-title"]'))
  expect(title.left, `${label} 제목 왼쪽`).toBeGreaterThanOrEqual(box.x)
  expect(title.right, `${label} 제목 오른쪽`).toBeLessThanOrEqual(limit)
  for (const button of await buttons.all()) {
    const name = `${label} ${await button.getAttribute('data-testid')}`
    const b = await measureBox(button, name)
    expect(b.x, `${name} 왼쪽`).toBeGreaterThanOrEqual(box.x)
    expect(b.x + b.width, `${name} 오른쪽`).toBeLessThanOrEqual(limit)
    // 드래그 핸들은 제목 왼쪽에 붙어 있어 뺀다 — 나머지 단추가 제목 글자 위에 겹쳐 그려지면 안 된다.
    if (name.endsWith('widget-drag-handle')) continue
    const overlaps = b.x < title.right && b.x + b.width > title.left && b.y < title.bottom && b.y + b.height > title.top
    expect(overlaps, `${name} 이 제목 글자와 겹침`).toBe(false)
  }
}

// 긴 이름·짧은 이름이 섞인 편집 화면 — 머리 단추는 시스템 카드 6개, 설정이 있는 카탈로그 카드 7개.
const EDIT_CARDS = [
  ['w-long', 7],
  ['unread_mail', 6],
  ['w-plain', 7],
] as const

/** 위 세 카드를 띄우고 편집을 켠다. */
async function openLongLabelEdit(page: Page) {
  await mockWidgets(page)
  await mockApi(
    page,
    'GET',
    '/api/v1/me/dashboard',
    layout([
      { id: 'w-long', type: 'issue_list', count: 0, hidden: false, params: { assignee: 'me' }, label: UNBROKEN_LABEL },
      'unread_mail',
      { id: 'w-plain', type: 'issue_list', count: 0, hidden: false, params: { assignee: 'me' } },
    ]),
  )
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  await expectWidgetBodiesLoaded(page, ['unread_mail'])
}

test('편집 — 긴 표시 이름에도 제목과 단추가 모두 카드 안에 있다 (WP-3529)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await openLongLabelEdit(page)

  for (const [id, buttonCount] of EDIT_CARDS) {
    const card = widgetCardById(page, id)
    await expectHeaderInsideCard(card, id, buttonCount)
    // 긴 제목에 눌려 핸들·아이콘이 찌그러지지 않는다.
    expect((await measureBox(card.getByTestId('widget-drag-handle'), `${id} 핸들`)).width).toBe(24)
    const icon = card.locator('h2[data-slot="card-title"]').locator('xpath=preceding-sibling::*[local-name()="svg"]')
    expect((await measureBox(icon, `${id} 아이콘`)).width).toBe(16)
  }
  // 짧은 이름은 한 줄(20px)이다 — 「메/일」로 꺾이지 않는다.
  expect((await textRect(widgetCardById(page, 'unread_mail').locator('h2'))).height).toBeLessThanOrEqual(20)

  // 넓은 창의 보통 길이 이름은 전처럼 제목과 단추가 한 줄이다(세로 가운데가 같다).
  await resizeAndSettle(page, { width: 1440, height: 900 })
  const plain = widgetCardById(page, 'w-plain')
  await expect
    .poll(async () => {
      const h = (await plain.locator('h2').boundingBox())!
      const r = (await plain.getByTestId('widget-remove').boundingBox())!
      return Math.abs(h.y + h.height / 2 - (r.y + r.height / 2))
    })
    .toBeLessThanOrEqual(2)

  // 긴 이름 카드의 삭제 단추는 실제로 눌린다.
  await resizeAndSettle(page, { width: 1024, height: 900 })
  await widgetCardById(page, 'w-long').getByTestId('widget-remove').click()
  await expect(widgetCardById(page, 'w-long')).toHaveCount(0)
})

test('카탈로그 위젯 — 띄어쓰기가 있는 긴 한글 이름은 보기·편집 모두 낱말 가운데서 줄이 바뀌지 않는다 (WP-3529)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await mockWidgets(page)
  // 낱말 길이가 달라 줄 끝이 서로 다른 자리에 오는 이름들 — 어느 것도 낱말 가운데서 끊기면 안 된다.
  const labels = {
    'w-ko-1': '마케팅본부 디지털전략팀 2026년 하반기 핵심 과제 및 신제품 출시 준비',
    'w-ko-2': '우리 팀이 이번 분기에 진행하는 프로젝트별 진행 이슈 모음',
    'w-ko-3': '고객지원센터 접수 문의사항 처리현황 주간보고 정리',
  }
  await mockApi(
    page,
    'GET',
    '/api/v1/me/dashboard',
    layout(
      Object.entries(labels).map(([id, label]) => ({ id, type: 'issue_list', count: 0, hidden: false, params: { assignee: 'me' }, label })),
    ),
  )
  await page.goto('/')

  /** 세 카드의 제목이 두 줄 이상이면서 끊긴 낱말이 없는지 본다. */
  const expectWholeWords = async (mode: string) => {
    for (const [id, label] of Object.entries(labels)) {
      // 위젯 본문의 안쪽 제목도 card-title 이라 맨 앞(카드 제목)만 고른다.
      const title = widgetCardById(page, id).locator('[data-slot="card-title"]').first()
      await expect(title).toHaveText(label)
      expect((await textRect(title)).height, `${mode} ${id} 제목 높이`).toBeGreaterThan(20)
      const words = (await title.evaluate(measureWords)).flatMap((t) => t.words)
      expect(words.filter((w) => w.lines > 1), `${mode} ${id} 끊긴 낱말`).toEqual([])
    }
  }
  await expectWholeWords('보기')
  await page.getByTestId('dashboard-edit-toggle').click()
  await expect(widgetCardById(page, 'w-ko-1').getByTestId('widget-remove')).toBeVisible()
  await expectWholeWords('편집')
})

test('편집 — AI 패널을 연 1024px 의 두 열 카드에서도 제목과 단추가 카드 안에 있다 (WP-3529)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await mockApi(page, 'GET', '/api/v1/home/sessions', { items: [], nextCursor: null })
  await openLongLabelEdit(page)
  await page.getByTestId('chat-launcher').click()
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()

  // 패널이 본문을 밀어 두 열(WP-3647, 카드 248px 이상)이 된 뒤에 잰다 — 겹쳐 뜨면 여기서 실패한다.
  await expect(page.getByTestId('dashboard-column')).toHaveCount(2)
  for (const [id] of EDIT_CARDS) {
    await expect.poll(async () => (await widgetCardById(page, id).boundingBox())!.width, { message: `${id} 카드 폭` }).toBeLessThan(280)
  }
  for (const [id, buttonCount] of EDIT_CARDS) await expectHeaderInsideCard(widgetCardById(page, id), id, buttonCount)
})

test('편집 — 레일을 펼치고 AI 패널을 끝까지 넓힌 1024px 의 한 열 카드에서도 제목과 단추가 카드 안에 있다 (WP-3647)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  // 한 열에는 최소 폭이 없다 — 카드가 단추 6개 한 줄(212px + 좌우 여백 32px)보다 좁아지는 화면은 이 조합뿐이다.
  await page.addInitScript(() => {
    window.localStorage.setItem('app-rail-expanded', 'true')
    window.localStorage.setItem('ai-side-width', '600')
  })
  await page.setViewportSize({ width: 1024, height: 900 })
  await mockApi(page, 'GET', '/api/v1/home/sessions', { items: [], nextCursor: null })
  await openLongLabelEdit(page)
  await page.getByTestId('chat-launcher').click()
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()

  await expect(page.getByTestId('dashboard-column')).toHaveCount(1)
  for (const [id] of EDIT_CARDS) {
    await expect.poll(async () => (await widgetCardById(page, id).boundingBox())!.width, { message: `${id} 카드 폭` }).toBeLessThan(244)
  }
  for (const [id, buttonCount] of EDIT_CARDS) await expectHeaderInsideCard(widgetCardById(page, id), id, buttonCount)
})

// ── 최소 터치 타겟 24px (WP-2735) ─────────────────────────────────────────
// 디자인 시스템 §I(WCAG 2.5.8) — 아이콘만 있는 단추도 박스가 24×24 이상이어야 한다. jsdom 은 박스 크기를 못 재므로 E2E.

test('편집 — 드래그 핸들은 최소 터치 타겟 24×24 이상이다 (WP-2735)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['my_tasks']))
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  await expectWidgetBodiesLoaded(page, ['my_tasks'])

  const handle = page.getByTestId('widget-drag-handle')
  await expect(handle).toBeVisible()
  const box = (await handle.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(24)
  expect(box.height).toBeGreaterThanOrEqual(24)
  // 단추 박스만 키우고 안의 격자 아이콘은 16px 그대로.
  const icon = (await handle.locator('svg').boundingBox())!
  expect(icon.width).toBe(16)
  expect(icon.height).toBe(16)
})

test('메일 CTA 닫기 단추는 24×24 이상이고 CTA 줄 높이는 그대로다 (WP-2735)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // 메일 분류가 꺼져 있고(mail() 의 classificationActive=false) dismiss 한 적 없는 새 컨텍스트 — 일반 모드에서 CTA 가 보인다.
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['synthesis']))
  await page.goto('/')

  const cta = page.getByTestId('dashboard-mail-cta')
  await expect(cta).toBeVisible()
  const close = cta.getByRole('button', { name: '닫기' })
  const box = (await close.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(24)
  expect(box.height).toBeGreaterThanOrEqual(24)
  // 닫기 단추가 커져도 CTA 줄이 늘지 않는다(-my-1 로 상하 여백 상쇄) — 줄 높이는 py-2(8+8) + 문구 줄 높이(16) + 테두리(1+1) = 34px
  // (-my-1 가 없으면 단추 24px 때문에 42px 로 늘어난다) — 렌더 차이를 감안해 36px 이하로 본다.
  const ctaBox = (await cta.boundingBox())!
  expect(ctaBox.height).toBeLessThanOrEqual(36)
  const icon = (await close.locator('svg').boundingBox())!
  expect(icon.width).toBe(14)
  expect(icon.height).toBe(14)
})

test('합성 — 메일 안내를 키보드로 닫으면 「먼저 볼 일」 제목에 초점 링이 보이고 다음 Tab 은 첫 할 일로 간다 (WP-3549)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/notifications', mentionNotifications())
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['synthesis']))
  await page.goto('/')

  const cta = page.getByTestId('dashboard-mail-cta')
  await expect(cta).toBeVisible()
  // 안내와 목록은 따로 도착한다 — 목록까지 온 뒤 눌러야 마지막 Tab 이 갈 곳이 있다.
  await expect(page.getByTestId('dashboard-attention-focus')).toBeVisible()
  await cta.getByRole('link', { name: '켜기' }).focus()
  await page.keyboard.press('Tab')
  await expect(cta.getByRole('button', { name: '닫기' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(cta).toHaveCount(0)

  const heading = page.getByRole('heading', { name: /^먼저 볼 일/ })
  await expect(heading).toBeFocused()
  // 키보드 초점이라 HOME_FOCUS_RING 의 링(box-shadow)이 보인다.
  await expect(heading).not.toHaveCSS('box-shadow', 'none')

  await page.keyboard.press('Tab')
  await expect(page.getByTestId('dashboard-attention-focus')).toBeFocused()
})

test('합성 — 낮은 창에서 메일 안내를 키보드로 닫아도 초점을 받은 「먼저 볼 일」 제목이 화면 안에 보인다 (WP-3549)', { tag: ['@input', '@layout'] }, async ({
  authenticatedPage: page,
}) => {
  // 높이 480px — 안내까지 내려오면 제목은 화면 위로 벗어난다.
  await page.setViewportSize({ width: 1280, height: 480 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/notifications', mentionNotifications())
  // 아래 위젯이 있어야 안내를 화면 맨 위까지 굴릴 수 있다.
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['synthesis', 'my_tasks', 'notifications', 'recent_chats']))
  await page.goto('/')

  const heading = page.getByRole('heading', { name: /^먼저 볼 일/ })
  const close = page.getByTestId('dashboard-mail-cta').getByRole('button', { name: '닫기' })
  await expect(page.getByTestId('dashboard-attention-focus')).toBeVisible()
  // 안내를 화면 맨 위로 굴려 제목이 확실히 벗어난 상태에서 시작한다.
  await page.getByTestId('dashboard-mail-cta').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await close.focus()
  await expect(heading).not.toBeInViewport()
  await page.keyboard.press('Enter')

  await expect(heading).toBeFocused()
  await expect(heading).toBeInViewport({ ratio: 1 })
})

test('합성 — 낮은 창에서 메일 안내를 마우스로 닫으면 「먼저 볼 일」 제목에 초점은 가도 화면이 굴러가지 않고 키보드 초점 링은 보이지 않는다 (WP-3549)', { tag: ['@input', '@layout'] }, async ({
  authenticatedPage: page,
}) => {
  // 제목이 이미 보이는 큰 창이면 굴려도 차이가 없다 — 제목이 화면 위로 벗어난 낮은 창에서 본다.
  await page.setViewportSize({ width: 1280, height: 480 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/notifications', mentionNotifications())
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['synthesis', 'my_tasks', 'notifications', 'recent_chats']))
  await page.goto('/')

  const heading = page.getByRole('heading', { name: /^먼저 볼 일/ })
  const cta = page.getByTestId('dashboard-mail-cta')
  await expect(page.getByTestId('dashboard-attention-focus')).toBeVisible()
  await cta.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await expect(heading).not.toBeInViewport()
  await cta.getByRole('button', { name: '닫기' }).click()
  await expect(cta).toHaveCount(0)

  await expect(heading).toBeFocused()
  await expect(heading).not.toBeInViewport()
  // 마우스로 누른 뒤의 초점은 :focus-visible 이 아니어야 한다 — 링이 그려지지 않는다.
  expect(await heading.evaluate((el) => el.matches(':focus-visible'))).toBe(false)
})

// ── 편집 모드 — 아이콘 버튼 호버 툴팁 (WP-3133) ─────────────────────────────

test('편집 — 아이콘 전용 위젯 조작 버튼에 마우스를 올리면 호버 툴팁이 뜬다 (WP-3133)', {
  tag: '@input',
}, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['my_tasks']))
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  await expectWidgetBodiesLoaded(page, ['my_tasks'])

  // 테두리·제목 숨김 토글 버튼에 마우스를 올리면 호버 툴팁이 표시된다.
  await page.getByTestId('widget-chromeless-toggle').hover()
  await expect(page.locator('[role="tooltip"]').first()).toBeVisible()
  await expect(page.locator('[role="tooltip"]').first()).toContainText('테두리·제목 숨김:')

  // 숨김 토글 버튼에 마우스를 올리면 호버 툴팁이 표시된다.
  await page.getByTestId('widget-hide-toggle').hover()
  await expect(page.locator('[role="tooltip"]').first()).toBeVisible()
  await expect(page.locator('[role="tooltip"]').first()).toContainText('숨김:')
})

// ── 편집 모드 — 실제 드래그·키보드 조작 ───────────────────────────────────

test('편집 — 드래그로 위젯 순서 변경 → 저장 시 PUT payload 순서 반영', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const puts = trackRequests(page, 'PUT', '/api/v1/me/dashboard')
  await page.route(
    (url) => url.pathname === '/api/v1/me/dashboard',
    (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(layout(['my_tasks', 'unread_mail'])),
        })
      }
      if (route.request().method() !== 'PUT') return route.continue()
      const body: unknown = route.request().postDataJSON()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    },
  )
  await mockWidgets(page)
  await page.goto('/')

  await page.getByTestId('dashboard-edit-toggle').click()
  await expect(page.getByTestId('dashboard-edit-banner')).toBeVisible()

  const myTasksCard = page.locator('[data-testid="dashboard-widget"][data-widget="my_tasks"]')
  const unreadMailCard = page.locator('[data-testid="dashboard-widget"][data-widget="unread_mail"]')

  // my_tasks 드래그 핸들을 unread_mail 카드 중앙으로 드래그 → 순서 반전.
  // dnd-kit PointerSensor(distance:8) 활성화를 위해 hover → down → move(0,0) → move(target, steps) → up.
  const handle = myTasksCard.getByTestId('widget-drag-handle')
  await expectWidgetBodiesLoaded(page, ['my_tasks', 'unread_mail'])
  const targetBox = await unreadMailCard.boundingBox()
  if (!targetBox) throw new Error('unread_mail 카드 bounding box 없음')
  await handle.hover()
  await page.mouse.down()
  await page.mouse.move(0, 0)
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, {
    steps: 12,
  })
  await dropDnd(page)

  // 드래그 직후 DOM 순서에 실시간 재배치가 반영될 때까지 대기.
  const cardsAfterDrag = page.getByTestId('dashboard-widget')
  await expect(cardsAfterDrag.nth(0)).toHaveAttribute('data-widget', 'unread_mail')
  await expect(cardsAfterDrag.nth(1)).toHaveAttribute('data-widget', 'my_tasks')

  // dnd-kit PointerSensor 는 드래그 종료(detach) 후 document 캡처 단계 click 리스너로 다음 클릭들을
  // setTimeout(removeAll, 50) 만큼(내부 고정 50ms, 앱 코드로 관측 불가) 전부 삼킨다. 그 창 안에서
  // 저장 버튼을 클릭하면 이벤트가 도달하지 못해 클릭이 무효화된다. 더미 클릭으로 미리 소비하는 방식은
  // 그 더미 클릭 자체가 창 안에 들지 않으면(부하로 인한 타이밍 변동) 무의미하고 뒤이은 실제 클릭도
  // 여전히 창에 걸릴 수 있어 근본적으로 레이스 — 목표 상태(배너 소멸 = onSuccess 완료)가 나타날
  // 때까지 클릭을 재시도해 결정론적으로 만든다. (저장 버튼 disabled 전환을 신호로 쓰지 않는 이유:
  // 목 응답이 동기적으로 즉시 resolve 돼 편집모드가 disabled 관측 전에 이미 종료·버튼이 사라질 수 있음)
  const saveButton = page.getByTestId('dashboard-edit-save')
  const banner = page.getByTestId('dashboard-edit-banner')
  await expect(async () => {
    if ((await saveButton.count()) > 0) {
      await saveButton.click({ timeout: 200 }).catch(() => {})
    }
    await expect(banner).toHaveCount(0, { timeout: 200 })
  }).toPass({ timeout: 3000 })

  // 배너가 사라지면 PUT 이 resolve 되어 onSuccess 가 끝난 것.
  await expect(banner).toHaveCount(0)
  expect(puts.lastBody<DashboardPut>()!.widgets.map((w) => w.type)).toEqual(['unread_mail', 'my_tasks'])
})

test('편집 — 드래그 핸들에서 Space·→·Space 로 키보드만으로 순서를 바꾼다 (WP-641)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const puts = trackRequests(page, 'PUT', '/api/v1/me/dashboard')
  await page.route(
    (url) => url.pathname === '/api/v1/me/dashboard',
    (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: layout(['my_tasks', 'unread_mail']) })
      if (route.request().method() !== 'PUT') return route.continue()
      return route.fulfill({ json: route.request().postDataJSON() as unknown })
    },
  )
  await mockWidgets(page)
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  await expectWidgetBodiesLoaded(page, ['my_tasks', 'unread_mail'])

  const handle = page.locator('[data-testid="dashboard-widget"][data-widget="my_tasks"]').getByTestId('widget-drag-handle')
  const liveRegion = page.locator('[id^="DndLiveRegion"]')
  // 집은 뒤 센서가 방향키 리스너를 붙일 때까지 기다린다(부하에서 바로 누른 방향키가 버려지지 않게).
  await startKeyboardDrag(handle, () => expect(liveRegion).toContainText('집었습니다'))
  await page.keyboard.press('ArrowRight')
  // 방향키 뒤 놓을 자리(over)는 다음 프레임에 잡힌다 — 그 안내가 나온 뒤 놓는다(사람의 키 입력 간격과 같은 순서).
  await expect(liveRegion).toContainText('2번째 자리 위에')
  await page.keyboard.press('Space')
  await expect(liveRegion).toContainText('2번째 자리에 놓았습니다')
  await expect.poll(() => readLayout(page)).toEqual([[['unread_mail'], ['my_tasks'], []]])
  // 열을 옮긴 카드는 새로 만들어진다 — 초점은 그 위젯의 끌기 손잡이에 남는다(WP-3327).
  await expect(handle).toBeFocused()

  await page.getByTestId('dashboard-edit-save').click()
  await expect(page.getByTestId('dashboard-edit-banner')).toHaveCount(0)
  expect(puts.lastBody<DashboardPut>()!.widgets.map((w) => w.type)).toEqual(['unread_mail', 'my_tasks'])
})

test('편집 — 첫 전폭 위젯(priority_quadrant)도 Space·↓·Space 로 키보드만으로 다음 자리로 옮긴다 (WP-2734)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  // WP-2734: 첫 전폭 카드는 ↓ 를 눌러도 충돌 판정의 over 가 자기 자신이라 제자리에 놓였다.
  // 실제 브라우저에서 키보드(집기 → ↓ → 놓기)만으로 다음 자리(2번째)로 옮겨지는지 본다.
  await mockWidgets(page)
  // 4분면에 항목을 채워 실제 화면처럼 요약 카드를 키 큰 전폭 카드로 만든다 — 빈 응답이면 카드가 낮아
  // 옮긴 사각형이 자기 자신과 거의 안 겹쳐 결함이 재현되지 않는다(WP-2734).
  const quadrantItems: PriorityItemsResponse['items'] = [
    [80, 80],
    [80, 20],
    [20, 20],
    [20, 80],
  ].flatMap(([importanceScore, urgencyScore], q) =>
    [1, 2, 3].map((n) => ({
      sourceType: 'ISSUE_DUE',
      sourceId: `${q}-${n}`,
      title: `우선순위 항목 ${q}-${n}`,
      deepLink: '/issues',
      importanceScore,
      urgencyScore,
      reason: '마감이 가깝습니다',
    })),
  )
  await mockApi(page, 'GET', '/api/v1/me/priority-items', { items: quadrantItems } satisfies PriorityItemsResponse)
  await mockApi(
    page,
    'GET',
    '/api/v1/me/dashboard',
    layout(['priority_quadrant', 'quick_actions', 'my_tasks', 'notifications', 'recent_chats', 'unread_mail']),
  )
  const puts = trackRequests(page, 'PUT', '/api/v1/me/dashboard')
  await page.route(
    (url) => url.pathname === '/api/v1/me/dashboard',
    (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      const body: unknown = route.request().postDataJSON()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    },
  )
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  await expect(page.getByTestId('priority-quadrant')).toBeVisible()
  await expectWidgetBodiesLoaded(page, ['quick_actions', 'my_tasks', 'notifications', 'recent_chats', 'unread_mail'])

  const handle = page.locator('[data-testid="dashboard-widget"][data-widget="priority_quadrant"]').getByTestId('widget-drag-handle')
  const liveRegion = page.locator('[id^="DndLiveRegion"]')
  // 집은 뒤 센서가 방향키 리스너를 붙일 때까지 기다린다(부하에서 바로 누른 방향키가 버려지지 않게).
  await startKeyboardDrag(handle, () => expect(liveRegion).toContainText('집었습니다'))
  await page.keyboard.press('ArrowDown')
  // 수정 전에는 over 가 자기 자신(1번째)이라 이 안내가 나오지 않는다 — 놓을 자리가 잡힌 뒤에 놓는다.
  await expect(liveRegion).toContainText('2번째 자리 위에')
  await page.keyboard.press('Space')
  await expect(liveRegion).toContainText('2번째 자리에 놓았습니다')

  const order = ['quick_actions', 'priority_quadrant', 'my_tasks', 'notifications', 'recent_chats', 'unread_mail']
  await expect
    .poll(() => readLayout(page))
    .toEqual(['quick_actions', 'priority_quadrant', [['my_tasks', 'unread_mail'], ['notifications'], ['recent_chats']]])

  // 드래그 종료 직후 문서 캡처 단계 click 삼킴 창 회피 — 기존 드래그 테스트와 같은 저장 재시도 패턴.
  const saveButton = page.getByTestId('dashboard-edit-save')
  const banner = page.getByTestId('dashboard-edit-banner')
  await expect(async () => {
    if ((await saveButton.count()) > 0) {
      await saveButton.click({ timeout: 200 }).catch(() => {})
    }
    await expect(banner).toHaveCount(0, { timeout: 200 })
  }).toPass({ timeout: 3000 })

  await expect(banner).toHaveCount(0)
  expect(puts.lastBody<DashboardPut>()!.widgets.map((w) => w.type)).toEqual(order)
})

test('편집 — 전폭(wide) 위젯을 좁은 위젯 바로 다음으로 드래그하면 건너뛰지 않고 정확히 그 자리로 이동한다 (#645)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  // 재현 조건: wide 위젯(quick_actions)과 일반 위젯(my_tasks/notifications/recent_chats)이
  // 3열 그리드에 혼재된 상태에서, quick_actions 를 my_tasks 카드 하단(바로 다음 자리)까지 드래그.
  // closestCenter 는 드래그 중인 quick_actions 오버레이가 원래 폭(3컬럼 전체)을 그대로 유지해 중심
  // x 좌표가 그리드 가운데에 고정되므로, 실제 포인터가 my_tasks(1번째 컬럼) 위에 있어도 다른 카드가
  // 더 가깝게 계산되어 엉뚱한 위치로 건너뛴다. pointerWithin 기반 판정으로 교체하면 포인터가 실제로
  // 위치한 카드가 그대로 over 로 잡혀 my_tasks 바로 다음 자리에 정확히 삽입된다.
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/priority-items', { items: [] } satisfies PriorityItemsResponse)
  await mockApi(
    page,
    'GET',
    '/api/v1/me/dashboard',
    layout(['priority_quadrant', 'quick_actions', 'my_tasks', 'notifications', 'recent_chats', 'unread_mail']),
  )
  const puts = trackRequests(page, 'PUT', '/api/v1/me/dashboard')
  await page.route(
    (url) => url.pathname === '/api/v1/me/dashboard',
    (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      const body: unknown = route.request().postDataJSON()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      })
    },
  )
  await page.goto('/')

  await page.getByTestId('dashboard-edit-toggle').click()
  await expect(page.getByTestId('dashboard-edit-banner')).toBeVisible()

  const quickActionsCard = page.locator('[data-testid="dashboard-widget"][data-widget="quick_actions"]')
  const myTasksCard = page.locator('[data-testid="dashboard-widget"][data-widget="my_tasks"]')

  const handle = quickActionsCard.getByTestId('widget-drag-handle')
  await expectWidgetBodiesLoaded(page, ['priority_quadrant', 'quick_actions', 'my_tasks', 'notifications', 'recent_chats', 'unread_mail'])
  const targetBox = await myTasksCard.boundingBox()
  if (!targetBox) throw new Error('my_tasks 카드 bounding box 없음')
  // my_tasks 카드 중앙으로 드래그 — 포인터가 my_tasks 컬럼(1번째 컬럼) 위에 있음.
  const targetX = targetBox.x + targetBox.width / 2
  const targetY = targetBox.y + targetBox.height / 2
  await handle.hover()
  await page.mouse.down()
  await page.mouse.move(0, 0)
  await page.mouse.move(targetX, targetY, { steps: 12 })
  await dropDnd(page)

  // 드래그 직후 DOM 순서 — quick_actions 가 my_tasks 바로 다음 자리로 이동(다른 카드를 건너뛰지 않음).
  await expect
    .poll(() => readLayout(page))
    .toEqual(['priority_quadrant', [['my_tasks'], [], []], 'quick_actions', [['notifications'], ['recent_chats'], ['unread_mail']]])

  // dnd-kit PointerSensor 드래그 종료 후 문서 캡처 단계 click 삼킴 창 회피 — 기존 드래그 테스트와 동일 패턴.
  const saveButton = page.getByTestId('dashboard-edit-save')
  const banner = page.getByTestId('dashboard-edit-banner')
  await expect(async () => {
    if ((await saveButton.count()) > 0) {
      await saveButton.click({ timeout: 200 }).catch(() => {})
    }
    await expect(banner).toHaveCount(0, { timeout: 200 })
  }).toPass({ timeout: 3000 })

  await expect(banner).toHaveCount(0)
  expect(puts.lastBody<DashboardPut>()!.widgets.map((w) => w.type)).toEqual([
    'priority_quadrant',
    'my_tasks',
    'quick_actions',
    'notifications',
    'recent_chats',
    'unread_mail',
  ])
})

test('편집 — 편집 중 lg 경계를 넘었다 돌아오면 미저장 초안과 편집 모드가 복원되고 저장은 데스크톱 레이아웃으로 간다 (WP-162)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['my_tasks', 'unread_mail']))
  const puts = trackRequests(page, 'PUT', '/api/v1/me/dashboard')
  await page.route(
    (url) => url.pathname === '/api/v1/me/dashboard',
    (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      return route.fulfill({ json: route.request().postDataJSON() })
    },
  )
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  const myTasksCard = page.locator('[data-testid="dashboard-widget"][data-widget="my_tasks"]')
  await myTasksCard.getByTestId('widget-hide-toggle').click()
  await expect(myTasksCard).toHaveAttribute('data-hidden', 'true')

  // 1023px — 모바일 셸로 바뀌며 Dashboard 가 다시 마운트된다. 데스크톱 초안은 모바일 화면에 보이지 않고(편집 아님) 저장도 없다.
  await resizeAndSettle(page, { width: 1023, height: 800 })
  await expect(page.getByTestId('dashboard-edit-banner')).toHaveCount(0)
  await expect(page.getByTestId('dashboard-edit-toggle')).toBeVisible()
  expect(puts.requests()).toHaveLength(0)

  // 1280px 복귀 — 셸이 다시 바뀌어도 초안(my_tasks 숨김)·편집 모드·되돌리기가 그대로 살아 있다.
  await resizeAndSettle(page, { width: 1280, height: 800 })
  await expect(page.getByTestId('dashboard-edit-banner')).toBeVisible()
  await expect(myTasksCard).toHaveAttribute('data-hidden', 'true')
  await expect(page.getByTestId('dashboard-edit-undo')).toBeEnabled()
  expect(puts.requests()).toHaveLength(0)

  // 저장 — 데스크톱 레이아웃(device=mobile 아님)에 숨김이 반영된다.
  await page.getByTestId('dashboard-edit-save').click()
  await expect(page.getByTestId('dashboard-edit-banner')).toHaveCount(0)
  expect(puts.requests()).toHaveLength(1)
  expect(new URL(puts.requests()[0].url()).searchParams.get('device')).not.toBe('mobile')
  expect(puts.lastBody<DashboardPut>()!.widgets.find((w) => w.type === 'my_tasks')?.hidden).toBe(true)
  await expect(page.getByTestId('dashboard-widget')).toHaveCount(1)
})

test('편집 — 저장 중 lg 경계를 넘어 모바일에서 새로 편집을 시작하면 늦게 끝난 데스크톱 저장이 그 편집을 닫지 않는다 (WP-162)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['my_tasks', 'unread_mail']))
  // 데스크톱 저장 PUT 을 붙잡아 두었다가 모바일 편집 시작 뒤에 응답한다.
  let releasePut!: () => void
  const putHeld = new Promise<void>((resolve) => (releasePut = resolve))
  const puts = trackRequests(page, 'PUT', '/api/v1/me/dashboard')
  await page.route(
    (url) => url.pathname === '/api/v1/me/dashboard',
    async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      await putHeld
      return route.fulfill({ json: route.request().postDataJSON() })
    },
  )
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  await page.getByTestId('dashboard-edit-save').click()
  await expect.poll(() => puts.requests().length).toBe(1)

  // 1023px — 모바일 셸에서 새 편집 시작(데스크톱 저장은 아직 진행 중이라 모바일 저장 버튼은 비활성).
  await resizeAndSettle(page, { width: 1023, height: 800 })
  await page.getByTestId('dashboard-edit-toggle').click()
  await expect(page.getByTestId('dashboard-edit-banner')).toBeVisible()
  await expect(page.getByTestId('dashboard-edit-save')).toBeDisabled()

  // 데스크톱 저장 완료 — 모바일 편집은 그대로 남고, 저장 버튼이 다시 살아난다.
  releasePut()
  await expect(page.getByTestId('dashboard-edit-save')).toBeEnabled()
  await expectStays(page, () => page.getByTestId('dashboard-edit-banner').isVisible(), true)
  expect(new URL(puts.requests()[0].url()).searchParams.get('device')).not.toBe('mobile')
})

// ── 위젯 추가 모달 — 선택→프리뷰→확인 플로우 ──────────────────────────────

// 모달을 열기까지의 공통 준비(편집 모드 진입 + 모달 오픈).
async function openAddWidgetModal(page: Page) {
  await page.getByTestId('dashboard-edit-toggle').click()
  await page.getByTestId('dashboard-add-widget-open').click()
}

// WP-3334 — 낮은 화면(570px)에서 고정한 행 높이가 창 최대 높이를 넘으면 컬럼 안 스크롤에 창 바깥 스크롤이 겹친다.
test('위젯 추가 모달 — 낮은 화면에서도 창 바깥 스크롤이 생기지 않는다 (WP-3334)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1280, height: 570 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['my_tasks']))
  await page.goto('/')
  await openAddWidgetModal(page)

  const modal = page.getByTestId('add-widget-modal')
  await expect(modal.getByTestId('add-widget-grid')).toBeVisible()
  expect(await modal.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
})

// WP-368 — 현재 고른 카테고리 탭만 선택 표시(막대 + bg-selected), 다른 탭엔 없다. 바꾸면 따라 옮겨 간다.
test('위젯 추가 모달 — 현재 카테고리 탭만 bg-selected·selection-bar 를 갖는다 (WP-368)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['my_tasks']))
  await page.goto('/')
  await openAddWidgetModal(page)

  const modal = page.getByTestId('add-widget-modal')
  const cal = modal.locator('[data-testid="add-widget-category"][data-category="캘린더"]')
  const currentTab = modal.locator('[data-testid="add-widget-category"][aria-pressed="true"]')
  await expect(currentTab).toHaveCount(1)
  // 고정 로커 — aria-pressed 로 찾은 로커는 선택이 옮겨 가면 다른 탭을 가리킨다.
  const current = modal.locator(`[data-testid="add-widget-category"][data-category="${await currentTab.getAttribute('data-category')}"]`)
  await expectSelectedRow(current, cal)
  await cal.click()
  await expect(cal).toHaveAttribute('aria-pressed', 'true')
  await expectSelectedRow(cal, current)
  await expect(modal.locator('[data-testid="add-widget-category"].bg-selected')).toHaveCount(1)
})

test('위젯 추가 모달은 좁은 뷰포트에서 프리뷰 패널이 카드 목록 아래로 스택된다', { tag: ['@layout', '@smoke'] }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 640, height: 900 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['my_tasks']))
  await page.goto('/')
  await openAddWidgetModal(page)

  const modal = page.getByTestId('add-widget-modal')
  const grid = modal.getByTestId('add-widget-grid')
  const preview = modal.getByTestId('add-widget-preview')
  // 모달이 열리며 자리 잡는 중 옛 배치를 잴 수 있어 측정+단언을 한 단위로 재시도한다 (WP-225).
  await expect(async () => {
    const gridBox = await measureBox(grid, 'add-widget-grid')
    const previewBox = await measureBox(preview, 'add-widget-preview')
    // lg 미만에서는 flex-col 이라 프리뷰의 y좌표가 카드 목록의 y좌표+높이보다 아래(세로 스택)여야 한다.
    expect(previewBox.y).toBeGreaterThanOrEqual(gridBox.y + gridBox.height - 1)
  }).toPass()
})

// ── 편집 모드 — 열 사이 이동·초점 (WP-3327) ──────────────────────────────

/** 데스크톱(1440px) 홈을 주어진 위젯으로 열고 편집 모드로 들어간다. */
async function openDesktopEdit(page: Page, types: string[]) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(types))
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  // 편집 카드로 바뀐 뒤에 좌표·초점을 본다 — 본문 조건만으로는 전환 전 보기 카드에서도 통과한다.
  await expect(page.getByTestId('widget-drag-handle')).toHaveCount(types.length)
  await expectWidgetBodiesLoaded(page, types)
}

const widgetCard = (page: Page, type: string) => page.locator(`[data-testid="dashboard-widget"][data-widget="${type}"]`)

test('편집 — 포인터로 다른 열 카드에 끌면 놓을 카드만 표시되고 나머지는 움직이지 않는다 (WP-3327)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const types = ['my_tasks', 'notifications', 'unread_mail', 'recent_chats']
  const puts = trackRequests(page, 'PUT', '/api/v1/me/dashboard')
  await page.route(
    (url) => url.pathname === '/api/v1/me/dashboard',
    (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      return route.fulfill({ json: route.request().postDataJSON() as unknown })
    },
  )
  await openDesktopEdit(page, types)

  // 왼쪽 열의 my_tasks 를 오른쪽 열의 unread_mail 위로 끈다.
  const others = ['notifications', 'unread_mail', 'recent_chats']
  const boxes = () => Promise.all(others.map((t) => measureBox(widgetCard(page, t), t)))
  const before = await boxes()
  const target = before[1]
  await widgetCard(page, 'my_tasks').getByTestId('widget-drag-handle').hover()
  await page.mouse.down()
  await page.mouse.move(0, 0)
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 })
  const over = widgetCard(page, 'unread_mail')
  await expect(over).toHaveAttribute('data-drop-over', 'true')
  await expect(over).toHaveCSS('outline-style', 'solid')
  await expectStays(page, boxes, before)
  await dropDnd(page)

  await expect.poll(() => readLayout(page)).toEqual([[['notifications', 'recent_chats'], ['unread_mail'], ['my_tasks']]])
  await page.getByTestId('dashboard-edit-save').click()
  await expect(page.getByTestId('dashboard-edit-banner')).toHaveCount(0)
  expect(puts.lastBody<DashboardPut>()!.widgets.map((w) => w.type)).toEqual([
    'notifications',
    'unread_mail',
    'my_tasks',
    'recent_chats',
  ])
})

test('편집 — 「아래로 이동」으로 다른 열에 가도 초점이 그 위젯의 같은 단추에 남는다 (WP-3327)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await openDesktopEdit(page, ['my_tasks', 'notifications', 'unread_mail'])
  const down = widgetCard(page, 'my_tasks').getByTestId('widget-move-down')
  await down.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => readLayout(page)).toEqual([[['notifications'], ['my_tasks'], ['unread_mail']]])
  await expect(down).toBeFocused()
})

test('편집 — Tab 순서는 한 열을 위에서 아래로 지난 뒤 다음 열이다 (WP-3327)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const types = ['my_tasks', 'notifications', 'unread_mail', 'recent_chats', 'calendar_today', 'approval_pending']
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(types))
  await page.goto('/')
  await page.getByTestId('dashboard-edit-toggle').click()
  await expect(page.getByTestId('widget-drag-handle')).toHaveCount(types.length)
  // 본문의 링크·단추가 다 그려진 뒤에 Tab 을 센다.
  await expectWidgetBodiesLoaded(page, ['my_tasks', 'notifications', 'unread_mail', 'recent_chats'])

  await widgetCard(page, 'my_tasks').getByTestId('widget-drag-handle').focus()
  // 초점이 거쳐 간 카드를 순서대로 모은다(카드마다 단추·링크 수가 달라 넉넉한 상한까지 누른다).
  const visited: string[] = []
  for (let i = 0; i < 100 && visited.length < types.length; i++) {
    const type = await page.evaluate(
      () => document.activeElement?.closest('[data-testid="dashboard-widget"]')?.getAttribute('data-widget') ?? null,
    )
    if (type && visited.at(-1) !== type) visited.push(type)
    await page.keyboard.press('Tab')
  }
  // 열 구성: [1, 4번째] · [2, 5번째] · [3, 6번째]
  expect(visited).toEqual([types[0], types[3], types[1], types[4], types[2], types[5]])
})

test('편집 — 키보드 끌기에서 화살표를 거듭 누르면 지금 겹친 카드에서 이어 간다 (WP-3327)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await openDesktopEdit(page, ['my_tasks', 'notifications', 'unread_mail', 'recent_chats'])
  const handle = widgetCard(page, 'my_tasks').getByTestId('widget-drag-handle')
  const liveRegion = page.locator('[id^="DndLiveRegion"]')
  await startKeyboardDrag(handle, () => expect(liveRegion).toContainText('집었습니다'))
  await page.keyboard.press('ArrowRight')
  await expect(liveRegion).toContainText('2번째 자리 위에')
  // 처음 집은 카드에서 다시 계산하면 2번째에 머문다 — 지금 겹친 카드에서 이어 가야 3번째다.
  await page.keyboard.press('ArrowRight')
  await expect(liveRegion).toContainText('3번째 자리 위에')
  await page.keyboard.press('Space')
  await expect(liveRegion).toContainText('3번째 자리에 놓았습니다')
  await expect.poll(() => readLayout(page)).toEqual([[['notifications', 'recent_chats'], ['unread_mail'], ['my_tasks']]])
})

/** 왼쪽 열 첫 카드(my_tasks)만 화면보다 길게 늘려 열 높이를 크게 벌린다 — 열은 [my_tasks, recent_chats]·[notifications]·[unread_mail]. */
async function openUnevenColumnsEdit(page: Page) {
  await openDesktopEdit(page, ['my_tasks', 'notifications', 'unread_mail', 'recent_chats'])
  await page.addStyleTag({ content: '[data-testid="dashboard-widget"][data-widget="my_tasks"] { min-height: 1400px }' })
}

test('편집 — 짧은 열 아래 빈 곳에 놓아도 그 열의 카드 자리로 간다 (WP-3327)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await openUnevenColumnsEdit(page)
  const target = await measureBox(widgetCard(page, 'notifications'), 'notifications')
  await widgetCard(page, 'unread_mail').getByTestId('widget-drag-handle').hover()
  await page.mouse.down()
  await page.mouse.move(0, 0)
  // 가운데 열에서 카드 아래로 한참 떨어진 빈 곳(자동 스크롤이 도는 아래 가장자리는 피한다).
  await page.mouse.move(target.x + 20, 650, { steps: 12 })
  expect(target.y + target.height).toBeLessThan(650)
  await expect(widgetCard(page, 'notifications')).toHaveAttribute('data-drop-over', 'true')
  await dropDnd(page)
  await expect.poll(() => readLayout(page)).toEqual([[['my_tasks', 'recent_chats'], ['unread_mail'], ['notifications']]])
})

test('편집 — 위 묶음의 빈 열에 놓으면 전체 폭 카드 너머가 아니라 같은 묶음의 카드 자리로 간다 (WP-3327)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await openDesktopEdit(page, ['my_tasks', 'calendar_today', 'quick_actions', 'notifications', 'recent_chats', 'unread_mail'])
  const calendar = await measureBox(widgetCard(page, 'calendar_today'), 'calendar_today')
  await widgetCard(page, 'my_tasks').getByTestId('widget-drag-handle').hover()
  await page.mouse.down()
  await page.mouse.move(0, 0)
  // 「일정」 오른쪽 빈 셋째 열 — 아래 묶음의 같은 열에는 「메일」이 있다.
  await page.mouse.move(calendar.x + calendar.width * 1.5, calendar.y + 60, { steps: 12 })
  await expect(widgetCard(page, 'calendar_today')).toHaveAttribute('data-drop-over', 'true')
  await dropDnd(page)
  await expect
    .poll(() => readLayout(page))
    .toEqual([[['calendar_today'], ['my_tasks'], []], 'quick_actions', [['notifications'], ['recent_chats'], ['unread_mail']]])
})

test('편집 — 키보드로 화면 밖 옆 열 카드에 가면 그 카드가 보이게 스크롤된다 (WP-3327)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await openUnevenColumnsEdit(page)
  const handle = widgetCard(page, 'recent_chats').getByTestId('widget-drag-handle')
  const liveRegion = page.locator('[id^="DndLiveRegion"]')
  await handle.scrollIntoViewIfNeeded()
  await expect(widgetCard(page, 'notifications')).not.toBeInViewport()
  await startKeyboardDrag(handle, () => expect(liveRegion).toContainText('집었습니다'))
  await page.keyboard.press('ArrowRight')
  await expect(liveRegion).toContainText('2번째 자리 위에')
  await expect(widgetCard(page, 'notifications')).toBeInViewport({ ratio: 1 })
  // 스크롤된 뒤에도 놓을 자리가 이어진다 — 한 번 더 누르면 바로 옆 열이다.
  await page.keyboard.press('ArrowRight')
  await expect(liveRegion).toContainText('3번째 자리 위에')
  await page.keyboard.press('Space')
  await expect(liveRegion).toContainText('3번째 자리에 놓았습니다')
  await expect.poll(() => readLayout(page)).toEqual([[['my_tasks', 'unread_mail'], ['notifications'], ['recent_chats']]])
})

// ── 홈 폭과 제목 줄 (WP-3327) — 양끝 맞춤은 스크롤바를 그려야 판정되므로 home-width.spec.ts 에 둔다. ──

for (const { width, aiPanel } of [
  { width: 1024, aiPanel: false },
  { width: 1440, aiPanel: true },
]) {
  test(`${width}px${aiPanel ? ' + AI 옆 패널' : ''} — 「홈」 제목·「편집」 단추가 상단 가운데 틀과 겹치지 않는다 (WP-3327)`, { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockWidgets(page)
    await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['notifications']))
    await page.goto('/')
    await expect(page.getByTestId('dash-notif')).toContainText('리뷰 요청 이슈')
    if (aiPanel) {
      await page.getByTestId('chat-launcher').click()
      await expect(page.getByTestId('ai-side-panel')).toBeVisible()
    }
    const header = page.getByTestId('canvas-header')
    await expect(async () => {
      const chip = await measureBox(page.locator('[data-ai-chip]'), '상단 가운데 틀')
      for (const [label, target] of [
        ['「홈」 제목', header.getByRole('heading', { name: '홈' })],
        ['「편집」 단추', page.getByTestId('dashboard-edit-toggle')],
      ] as const) {
        const box = await measureBox(target, label)
        const overlaps =
          box.x < chip.x + chip.width && chip.x < box.x + box.width && box.y < chip.y + chip.height && chip.y < box.y + box.height
        expect(overlaps, label).toBe(false)
      }
    }).toPass()
  })
}

// ── 배치 기하 회귀 ──────────────────────────────────────────────────────

// 열을 나누는 규칙은 columnLayout 단위 테스트가 맡고, 여기선 실제 화면에서 전체 폭·세 열로 그려지는지(기하) 본다.
test('wide 위젯(synthesis)은 전체 폭을, 일반 위젯은 세 열 중 하나를 차지한다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['synthesis', 'my_tasks']))
  await page.goto('/')

  const widgets = page.getByTestId('dashboard-widget')
  const wide = widgets.filter({ has: page.getByTestId('dashboard-synthesis') })
  const narrow = widgets.filter({ has: page.getByTestId('dash-mytasks') })
  await expect(wide).toBeVisible()
  await expect(narrow).toBeVisible()
  const root = await measureBox(page.getByTestId('dashboard'), 'dashboard')
  const wideBox = await measureBox(wide, 'synthesis 카드')
  const narrowBox = await measureBox(narrow, 'my_tasks 카드')
  expect(Math.abs(wideBox.width - root.width)).toBeLessThanOrEqual(1)
  // 세 열 + 간격 16px 두 개.
  expect(Math.abs(narrowBox.width - (root.width - 32) / 3)).toBeLessThanOrEqual(1)
})

test('열마다 위아래 카드 사이가 16px 이고 빈 알림 카드가 늘어나지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/notifications', [])
  // 내 작업을 여러 건으로 채워 첫 줄에 빈 알림 카드보다 확실히 큰 카드를 둔다.
  await mockApi(
    page,
    'GET',
    '/api/v1/me/issues',
    createIssueSearchResponse(
      Array.from({ length: 5 }, (_, i) =>
        createIssue({ id: i + 1, projectKey: 'WP', number: i + 1, title: `작업 ${i + 1}`, status: 'IN_PROGRESS' }),
      ),
    ),
  )
  await mockApi(
    page,
    'GET',
    '/api/v1/me/dashboard',
    layout(['my_tasks', 'notifications', 'unread_mail', 'calendar_today', 'recent_chats']),
  )
  await page.goto('/')
  await expect(page.getByTestId('dash-mytasks')).toBeVisible()
  await expect(page.getByTestId('dash-calendar')).toContainText('스탠드업 미팅')
  await expect(page.getByTestId('dash-mail')).toContainText('월간 보고서')
  await expect(page.getByTestId('dash-chat-empty')).toBeVisible()

  const box = (type: string) => measureBox(page.locator(`[data-testid="dashboard-widget"][data-widget="${type}"]`), type)
  // 열 구성: [my_tasks, calendar_today] · [notifications, recent_chats] · [unread_mail]
  await expect(async () => {
    for (const [above, below] of [
      ['my_tasks', 'calendar_today'],
      ['notifications', 'recent_chats'],
    ]) {
      const a = await box(above)
      const b = await box(below)
      expect(Math.abs(b.x - a.x)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(b.y - (a.y + a.height) - 16)).toBeLessThanOrEqual(0.5)
    }
    const heights = await Promise.all(['my_tasks', 'notifications', 'unread_mail'].map(async (t) => (await box(t)).height))
    expect(heights[1]).toBeLessThan(Math.max(...heights))
  }).toPass()
})

test('새로 만들기 카드는 제목과 단추가 한 줄에 놓인다 (WP-3327)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['quick_actions']))
  await page.goto('/')
  const card = widgetCard(page, 'quick_actions')
  const title = card.getByRole('heading', { level: 2 })
  const button = card.getByTestId('dashboard-quickactions').locator('a, button').first()
  await expect(button).toBeVisible()
  await expect(async () => {
    const a = await measureBox(title, '새로 만들기 제목')
    const b = await measureBox(button, '첫 단추')
    expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThanOrEqual(2)
  }).toPass()
})

test('데스크톱 — 요약 KPI 5칸 한 줄·카드 안 카드 없음(WP-142 반응형 회귀 가드·WP-3327)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['synthesis']))
  await page.goto('/')
  const cells = page.getByTestId('dashboard-counts').locator(':scope > *')
  await expect(cells).toHaveCount(5)
  const ys = await cells.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().y))
  expect(new Set(ys).size).toBe(1)
  await expect(page.getByTestId('dashboard-synthesis')).toHaveCSS('border-top-width', '0px')
})

// WP-2586: 둘째 줄 flex 에서 이름·메타가 함께 줄어 긴 행위자 이름이 「n건 · 시각」 메타를 ~53px 로 눌렀다.
// 이름이 먼저 양보(말줄임)하되 0px 로 사라지지 않고, 메타는 이름이 최소 폭에 닿은 뒤에야 말줄임으로 줄어야 한다.
// 에이전트 배지가 붙고 델타가 여러 갈래(긴 메타)인 행이 가장 빠듯하니 함께 본다. 폭 기하는 jsdom 이 못 재므로 E2E.
const notifCases = [
  { name: '사람', withAgent: false, longMeta: false },
  { name: '에이전트 배지', withAgent: true, longMeta: false },
  { name: '에이전트 배지 + 긴 델타', withAgent: true, longMeta: true },
]
for (const { name, withAgent, longMeta } of notifCases) {
  test(`알림 위젯 — 행위자 이름이 길어도 메타가 눌리지 않고 이름이 사라지지 않는다 (${name}) (WP-2586)`, { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await mockWidgets(page)
    const longName = '가나다라마바사아자차카타파하'.repeat(4).slice(0, 50)
    const base = { ...notifications()[0], actorName: longName, actorKind: withAgent ? ('AGENT' as const) : ('HUMAN' as const) }
    // 긴 델타: 같은 이슈의 여러 종류 알림이 한 그룹으로 묶여 「AI 질문 · 멘션 2건 · 배정 · 코멘트 1건 · 상태 변경 · 시각」이 된다.
    const list = longMeta
      ? (['AI_QUESTION', 'ISSUE_CHAT_MENTION', 'ISSUE_CHAT_MENTION', 'ASSIGNED', 'COMMENTED', 'STATUS_CHANGED'] as const).map((type, i) => ({
          ...base,
          id: i + 1,
          type,
          createdAt: `2026-06-16T00:00:0${6 - i}Z`,
        }))
      : [base]
    await mockApi(page, 'GET', '/api/v1/notifications', list)
    await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['notifications']))
    await page.goto('/')
    const meta = page.getByTestId('dash-notif-meta').first()
    const actor = page.getByTestId('dash-notif-actor').first()
    await expect(meta).toContainText('·')
    if (longMeta) await expect(meta).toContainText('AI 질문')
    // 말줄임된 이름 전체를 호버로 보게 title 이 이름과 같아야 한다(제목 줄 WP-2468 과 같음).
    await expect(actor).toHaveAttribute('title', longName)
    for (const width of [1440, 390, 360]) {
      await resizeAndSettle(page, { width, height: 900 })

      // 조건 대기 — 리사이즈 뒤 레이아웃이 안정될 때까지 폴링으로 판정한다.
      await expect
        .poll(() => meta.evaluate((el) => el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right + 0.5), { message: `${width}px 메타가 줄 안` })
        .toBe(true)
      // 이름은 말줄임표 한두 글자라도 남아야 한다 — 0px 로 사라지면 「누가」가 소멸한다.
      await expect
        .poll(() => actor.evaluate((el) => el.getBoundingClientRect().width), { message: `${width}px 이름 폭` })
        .toBeGreaterThan(8)
      await expect
        .poll(() => actor.evaluate((el) => el.scrollWidth > el.clientWidth), { message: `${width}px 이름 잘림` })
        .toBe(true)
      if (!longMeta) {
        // 글자 폭이 칸보다 0.05px 만 커도 truncate 는 말줄임표를 그린다. scrollWidth/clientWidth 는 정수로 반올림돼 이를 못 잡으므로
        // 글자 범위의 실제 폭을 소수점까지 칸 폭과 비교한다. (긴 델타는 줄에 정말 안 들어가 말줄임이 정상이라 위 right 판정만 본다.)
        await expect
          .poll(
            () =>
              meta.evaluate((el) => {
                const r = document.createRange()
                r.selectNodeContents(el)
                return r.getBoundingClientRect().width <= el.getBoundingClientRect().width + 0.01
              }),
            { message: `${width}px 메타 안 잘림` },
          )
          .toBe(true)
      }
    }
  })
}

// WP-237: ≥1024 터치 태블릿 — 숨은(opacity 0) 「읽음」 버튼은 탭이 닿지 않는다. 행 열기(=읽음)·「모두 읽음」이 대체 경로.
test.describe('알림 위젯 — 터치 태블릿(≥1024px) 오터치 방지', { tag: '@input' }, () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

  test('숨은 「읽음」 자리를 탭해도 read 요청이 없고, 행을 탭하면 열리며 읽음 처리된다', async ({
    authenticatedPage: page,
  }) => {
    await mockWidgets(page)
    await mockApi(page, 'GET', '/api/v1/notifications', notifications())
    const readCapture = await mockApi(page, 'POST', '/api/v1/notifications/1/read', {}, { status: 204, capture: true })
    await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['notifications']))
    await page.goto('/')
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)

    const ack = page.getByTestId('dash-notif-ack').first()
    await expect(ack).toHaveCSS('opacity', '0')
    await expect(ack).toHaveCSS('pointer-events', 'none')
    // pointer-events:none 이라 actionability 가 막히므로 같은 좌표를 터치스크린으로 직접 탭한다.
    const ab = (await ack.boundingBox())!
    await page.touchscreen.tap(ab.x + ab.width / 2, ab.y + ab.height / 2)
    await expectStays(page, () => readCapture.requests.length, 0)

    // 행 탭(열기) — 기본 동작 그대로: 이동하면서 읽음 처리.
    // 위젯은 미읽음 그룹만 그리므로 행 이름은 늘 「읽지 않음, 」으로 시작한다(WP-1887).
    const before = page.url()
    await page.getByRole('link', { name: /^읽지 않음, 알림 열기:/ }).first().tap()
    await expect(readCapture.waitForRequest()).resolves.toBeTruthy()
    await expect.poll(() => page.url()).not.toBe(before)
  })
})

// ── 알림 위젯 포커스 복구 (WP-2781) ───────────────────────────────────────────
// 실제 브라우저에서 키보드로 「읽음」을 눌러 행이 빠질 때 포커스가 body 로 떨어지지 않고 같은 자리 행 링크로 이어지는지 본다(@input).
// 세부 경우(마지막 행·빈 상태·실패·위젯 밖 재조회)는 src/pages/home/homeWidgetDashboard.test.tsx 가 지킨다.
test('알림 위젯 — 가운데 행 「읽음」을 키보드로 누르면 포커스가 다음 행 링크로 옮겨 간다 (WP-2781)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await mockWidgets(page)
  const reads = new Set<number>()
  const titles = ['첫째 알림', '둘째 알림', '셋째 알림']
  const list = (): NotificationResponse[] =>
    titles.map((issueTitle, i) => ({ ...notifications()[0], id: 41 + i, issueId: 41 + i, issueNumber: 41 + i, issueTitle, read: reads.has(41 + i) }))
  // 읽음 요청을 기억해 다음 목록 조회에서 그 알림을 읽음으로 돌려준다 — 서버처럼 재조회로 행이 빠진다.
  await page.route(
    (url) => url.pathname === '/api/v1/notifications',
    (route) => (route.request().method() === 'GET' ? route.fulfill({ json: list() }) : route.fallback()),
  )
  await page.route(
    (url) => /^\/api\/v1\/notifications\/\d+\/read$/.test(url.pathname),
    (route) => {
      reads.add(Number(new URL(route.request().url()).pathname.split('/')[4]))
      return route.fulfill({ status: 204 })
    },
  )
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['notifications']))
  await page.goto('/')
  const acks = page.getByTestId('dash-notif-ack')
  await expect(acks).toHaveCount(3)
  await acks.nth(1).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('link', { name: /알림 열기: .*둘째 알림/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /알림 열기: .*셋째 알림/ })).toBeFocused()
})

// ── 알림 창 초점 복귀 (WP-3550) ──────────────────────────────────────────────
// 실제 브라우저의 키보드 열기·Esc 닫기 뒤 초점 위치를 본다. 다른 여는 곳·닫는 방식은 src/pages/home/dashboardView.test.tsx 가 지킨다.
/** 멘션 1건이 있는 홈을 열고 「멘션」 칸과 알림 창 로케이터를 돌려준다. */
async function gotoHomeWithMention(page: Page, { widgets = ['synthesis'], list = mentionNotifications() } = {}) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockWidgets(page)
  await mockApi(page, 'GET', '/api/v1/notifications', list)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(widgets))
  await page.goto('/')

  const cell = page.getByTestId('dashboard-counts').getByRole('button', { name: '멘션 1건' })
  await expect(cell).toBeVisible()
  return { cell, panel: page.getByTestId('inbox-panel') }
}

test('합성 — 「멘션」 칸을 키보드로 눌러 연 알림 창을 Esc 로 닫으면 초점이 그 칸으로 돌아오고 종 툴팁이 뜨지 않는다 (WP-3550)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const { cell, panel } = await gotoHomeWithMention(page)
  await cell.focus()
  await page.keyboard.press('Enter')
  await expect(panel.getByTestId('inbox-item')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()

  await expect(cell).toBeFocused()
  await expect(page.getByRole('tooltip', { name: '알림' })).toHaveCount(0)
})

// 아래 셋은 퇴장 애니메이션 동안(창이 아직 마운트된 때) 이어지는 입력을 본다 — jsdom 에는 애니메이션이 없어 E2E 로만 판정된다.
test('합성 — 종으로 연 알림 창을 둔 채 「멘션」 칸을 눌러 다시 연 뒤 Esc 를 누르면 초점이 종으로 끌려가지 않고 그 칸에 남는다 (WP-3550)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const { cell, panel } = await gotoHomeWithMention(page)
  const box = (await cell.boundingBox())!
  await page.getByTestId('inbox-trigger').click()
  await expect(panel.getByTestId('inbox-item')).toHaveCount(1)
  // 누르는 순간 창이 닫히기 시작하고 곧바로 다시 열린다 — 좌표를 미리 재 두고 지연 없이 누른다.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(panel).toHaveAttribute('data-state', 'open')
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()

  await expect(cell).toBeFocused()
})

// 종으로 다시 여는 경우도 본다 — 창이 떠 있는 동안 종을 누르면 Radix 기본 동작이 종으로 돌려주지 않는다.
for (const [first, second] of [['「멘션」 칸', '알림 위젯 머리말'], ['종', '종']] as const) {
  test(`합성 — 알림 창을 열고(${first}) 닫히는 도중 다시 열어도(${second}) Esc 뒤 초점이 나중에 누른 단추로 간다 (WP-3550)`, { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const { cell, panel } = await gotoHomeWithMention(page, { widgets: ['synthesis', 'notifications'] })
    const bell = page.getByTestId('inbox-trigger')
    const opener = first === '종' ? bell : cell
    const reopener = second === '종' ? bell : page.locator('[data-widget="notifications"]').getByRole('button', { name: '알림', exact: true })
    const box = (await reopener.boundingBox())!
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(panel.getByTestId('inbox-item')).toHaveCount(1)
    // 닫힘을 기다리지 않고 바로 누른다 — 창이 사라지지 않은 채 다시 열린다.
    await page.keyboard.press('Escape')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(panel).toHaveAttribute('data-state', 'open')
    // 창 안으로 들어가 초점이 누른 단추를 떠난 뒤 닫는다.
    await panel.getByTestId('inbox-item').focus()
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()

    await expect(reopener).toBeFocused()
  })
}

/** 「멘션」 칸이나 종으로 알림 창을 열고 읽은 알림을 보관해 「되돌리기」 토스트를 띄운다(WP-3550). */
async function archiveFromInbox(page: Page, opener: '「멘션」 칸' | '종') {
  const [mention] = mentionNotifications()
  await mockApi(page, 'POST', '/api/v1/notifications/archive-read', { archivedIds: [mention.id + 1] })
  const { cell, panel } = await gotoHomeWithMention(page, { list: [mention, { ...mention, id: mention.id + 1, read: true }] })
  const button = opener === '종' ? page.getByTestId('inbox-trigger') : cell
  await button.focus()
  await page.keyboard.press('Enter')
  await panel.getByTestId('inbox-archive-read').click()
  const undo = page.getByRole('button', { name: '되돌리기' })
  await expect(undo).toBeVisible()
  return { button, panel, undo }
}

// 토스트는 스스로 초점을 되돌리는 동작이 있어(Sonner) 실제 브라우저에서 본다.
for (const opener of ['「멘션」 칸', '종'] as const) {
  test(`합성 — ${opener}으로 연 알림 창에서 보관한 뒤 토스트에 초점을 두고 Esc 로 닫으면 연 단추로 돌아온다 (WP-3550)`, { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const { button, panel, undo } = await archiveFromInbox(page, opener)
    await undo.focus()
    await expect(undo).toBeFocused()
    await expect(panel).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()

    await expect(button).toBeFocused()
  })
}

test('합성 — 알림 창을 Esc 로 닫은 뒤 토스트로 옮긴 초점은 빼앗지 않는다 (WP-3550)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const { panel, undo } = await archiveFromInbox(page, '「멘션」 칸')
  await panel.getByTestId('inbox-item').first().focus()
  // 창이 닫히기 시작한 바로 그때 옮긴다 — 명령을 따로 보내는 사이 퇴장 애니메이션이 끝나지 않게 화면 안에서 한다.
  await page.evaluate(() => {
    const panelEl = document.querySelector('[data-testid="inbox-panel"]')!
    new MutationObserver((_, observer) => {
      if (panelEl.getAttribute('data-state') !== 'closed') return
      observer.disconnect()
      document.querySelector<HTMLElement>('[data-sonner-toast] button[data-action]')!.focus()
    }).observe(panelEl, { attributes: true, attributeFilter: ['data-state'] })
  })
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()

  await expect(undo).toBeFocused()
})

test('합성 — 알림 창을 Esc 로 닫자마자 다른 입력 칸을 누르면 초점을 「멘션」 칸으로 빼앗지 않는다 (WP-3550)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const { cell, panel } = await gotoHomeWithMention(page)
  // 홈에는 화면을 바꾸지 않고 초점만 받는 요소가 마땅치 않아 입력 칸을 하나 얹는다.
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.setAttribute('aria-label', '다른 입력 칸')
    input.style.cssText = 'position:fixed;top:0;left:600px;width:120px;height:24px;z-index:100'
    document.body.append(input)
  })
  await cell.focus()
  await page.keyboard.press('Enter')
  await expect(panel.getByTestId('inbox-item')).toHaveCount(1)
  await page.keyboard.press('Escape')
  // 닫힘을 기다리지 않고 바로 누른다.
  await page.mouse.click(660, 12)
  await expect(panel).toBeHidden()

  await expect(page.getByRole('textbox', { name: '다른 입력 칸' })).toBeFocused()
})

test('합성 — 「멘션」 칸으로 연 알림 창에서 Esc 를 연달아 눌러도 초점이 그 칸으로 돌아온다 (WP-3550)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const { cell, panel } = await gotoHomeWithMention(page)
  await cell.focus()
  await page.keyboard.press('Enter')
  await expect(panel.getByTestId('inbox-item')).toHaveCount(1)
  // 둘째 Esc 는 퇴장 애니메이션 중(창이 아직 마운트된 때)에 온다.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()

  await expect(cell).toBeFocused()
})
