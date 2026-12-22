// 모바일 홈 대시보드(WP-142) — 페이지 테스트(WP-981).
// 접기 저장의 직렬화·실패 롤백·실패 뒤 마지막 의도 보존, 접기 저장 중 편집 진입 막기, 타일 탭 이동, 저장본 정규화(collapsed 없음·미등록 위젯),
// 위젯 추가 안내·count 3 저장, 배지 건수(전체 안 읽음·다음 페이지 +), 타일 요약 축소 조회는 요청·조건부 렌더라
// e2e/pages/mobile/home-dashboard.spec.ts 에서 옮겼다. 터치 대상 크기·말줄임·격자·드래그·키보드 포커스·lg 경계 리사이즈는 그 E2E 가 지킨다.
// 앱 셸을 보지 않으므로 홈 화면만 renderScreen 으로 띄운다 — 타일 탭 뒤 도착 화면은 그리지 않고 이동 주소만 본다(WP-1002).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { useEffect } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

import type { PriorityItemsResponse } from '@/api/priorityItems'
import { SORTABLE_ROLE_DESCRIPTION } from '@/lib/dnd/useSortableItem'
import { renderMobileRoute } from '@/test/kits/mobile/mobileScreen'
import { mockViewport } from '@/test/viewport'
import type { DashboardLayout, DashboardWidgetConfig, MailSummary } from '@/types/dashboard'
import type { NotificationResponse } from '@/types/notification'

import { member, page as contactPage } from '../../../e2e/factories/contacts.factory'
import { createSpace } from '../../../e2e/factories/drive.factory'
import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { mailAccount, summary as mailRow } from '../../../e2e/factories/mail.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { createBoardPostRow, createPostPage } from '../../test/kits/board/factories'
import HomePage from '../HomePage'

mockViewport()

// 마운트된 본문 수 — 문서에서 떨어져 있어도(카드 없이 호스트에만 살아 있어도) 센다(WP-2077: 안 보이는 본문을 그리지 않는다).
// 실제 본문을 그대로 그리되 마운트·해제만 센다.
const bodyMounts = vi.hoisted(() => ({ myTasks: 0, priority: 0 }))
vi.mock('@/components/home/widgets/dashboard/MyTasksBody', async (importOriginal) => {
  const Original = (await importOriginal<typeof import('@/components/home/widgets/dashboard/MyTasksBody')>()).default
  return {
    default: function MountCountedBody(props: React.ComponentProps<typeof Original>) {
      useEffect(() => {
        bodyMounts.myTasks += 1
        return () => {
          bodyMounts.myTasks -= 1
        }
      }, [])
      return <Original {...props} />
    },
  }
})
vi.mock('@/components/home/widgets/dashboard/PriorityQuadrantBody', async (importOriginal) => {
  const Original = (await importOriginal<typeof import('@/components/home/widgets/dashboard/PriorityQuadrantBody')>()).default
  return {
    default: function MountCountedBody(props: React.ComponentProps<typeof Original>) {
      useEffect(() => {
        bodyMounts.priority += 1
        return () => {
          bodyMounts.priority -= 1
        }
      }, [])
      return <Original {...props} />
    },
  }
})

// 편집 진입 전환 중(entering)을 테스트가 켠다(WP-2929 리뷰 후속) — 실제 훅 결과에 겹쳐 쓴다. 전환은 jsdom 에서 곧바로 끝나
// 「반영 전」 순간을 붙잡을 수 없어, 그 상태의 단추·접기 동작을 고정하려고 값만 덮는다.
const enter = vi.hoisted(() => ({ forced: false }))
vi.mock('@/components/home/dashboard/useDashboardEditDraft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/home/dashboard/useDashboardEditDraft')>()
  return {
    ...actual,
    useDashboardEditDraft: (...args: Parameters<typeof actual.useDashboardEditDraft>) => {
      const edit = actual.useDashboardEditDraft(...args)
      return enter.forced ? { ...edit, entering: true, collapseLocked: true } : edit
    },
  }
})

afterEach(() => {
  enter.forced = false
})

/** 레이아웃 헬퍼 — 문자열은 모바일 기본 모양(count 3·펼침)으로 정규화. */
function layout(widgets: (string | DashboardWidgetConfig)[]): DashboardLayout {
  return {
    widgets: widgets.map((w) => (typeof w === 'string' ? { id: w, type: w, count: 3, hidden: false, collapsed: false } : w)),
    version: 0,
  }
}

type Put = { device: string | null; widgets: DashboardWidgetConfig[] }

/**
 * /me/dashboard 를 서버처럼 흉내 낸다 — GET 은 저장본, PUT 은 저장 후 에코. PUT 은 puts 에 모은다.
 * hold 가 있으면 첫 PUT 응답을 그 Promise 가 풀릴 때까지 붙잡는다(직렬화 검증). failFirst 면 첫 PUT 만 500, putStatus 면 늘 그 상태.
 */
function dashboard(initial: DashboardLayout, opts: { hold?: Promise<void>; failFirst?: boolean; putStatus?: number } = {}) {
  const state = { stored: initial, puts: [] as Put[], devices: [] as (string | null)[] }
  const handler = [
    http.get('/api/v1/me/dashboard', ({ request }) => {
      state.devices.push(new URL(request.url).searchParams.get('device'))
      return HttpResponse.json(state.stored)
    }),
    http.put('/api/v1/me/dashboard', async ({ request }) => {
      const body = (await request.json()) as DashboardLayout
      state.puts.push({ device: new URL(request.url).searchParams.get('device'), widgets: body.widgets })
      const n = state.puts.length
      if (n === 1 && opts.hold) await opts.hold
      if (opts.putStatus) return HttpResponse.json({}, { status: opts.putStatus })
      if (opts.failFirst && n === 1) return HttpResponse.json({}, { status: 500 })
      state.stored = body
      return HttpResponse.json(body)
    }),
  ]
  return { state, handler }
}

/** 위젯 본문·요약 최소 데이터 — 내 작업 1건 + 메일 요약(분류 꺼짐). */
function widgetData(items = [createIssue({ id: 7, projectKey: 'WP', number: 7, title: '로그인 버그 재현', status: 'IN_PROGRESS' })], next: string | null = null) {
  const mail: MailSummary = { unreadCount: 2, needsReplyCount: 0, classificationActive: false, recent: [] }
  return [
    http.get('/api/v1/me/issues', () => HttpResponse.json(createIssueSearchResponse(items, next))),
    http.get('/api/v1/me/mail-summary', () => HttpResponse.json(mail)),
  ]
}

const widget = (type: string) => document.querySelector<HTMLElement>(`[data-testid="dashboard-widget"][data-widget="${type}"]`)
const widgetById = (id: string) => document.querySelector<HTMLElement>(`[data-testid="dashboard-widget"][data-widget-id="${id}"]`)

/** 홈을 띄우고 첫 위젯이 그려질 때까지 기다린다. */
async function openHome(handlers: RequestHandler[]) {
  const view = renderMobileRoute('/', <HomePage />, { handlers })
  await screen.findAllByTestId('dashboard-widget')
  return view
}

test('⌃ 연타 — 첫 PUT 응답 전엔 둘째 PUT 이 나가지 않고(직렬), 마지막 상태(펼침)가 화면·서버에 남는다', async () => {
  let release!: () => void
  const hold = new Promise<void>((r) => (release = r))
  const dash = dashboard(layout(['my_tasks']), { hold })
  const { user } = await openHome([...widgetData(), ...dash.handler])
  const toggle = () => within(widget('my_tasks')!).getByTestId('mobile-widget-collapse')
  await user.click(toggle())
  await waitFor(() => expect(toggle()).toHaveAttribute('aria-expanded', 'false'))
  await user.click(toggle())
  // 화면은 즉시(낙관) 펼침, PUT 은 앞 PUT 뒤로 줄 선다.
  expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  await new Promise((r) => setTimeout(r, 200))
  expect(dash.state.puts).toHaveLength(1)
  release()
  await waitFor(() => expect(dash.state.puts).toHaveLength(2))
  expect(dash.state.puts.map((p) => p.widgets[0].collapsed)).toEqual([true, false])
  // 늦게 온 첫 응답이 최종 상태를 덮어쓰지 않는다.
  await waitFor(() => expect(dash.state.stored.widgets[0].collapsed).toBe(false))
  expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  expect(within(widget('my_tasks')!).getByTestId('dash-mytasks')).toBeInTheDocument()
})

test('첫 접기 저장이 실패해도 그 사이 다시 누른 마지막 상태(접힘)가 화면·서버에 남는다', async () => {
  let release!: () => void
  const hold = new Promise<void>((r) => (release = r))
  const dash = dashboard(layout(['my_tasks']), { hold, failFirst: true })
  const { user } = await openHome([...widgetData(), ...dash.handler])
  const toggle = () => within(widget('my_tasks')!).getByTestId('mobile-widget-collapse')
  await user.click(toggle()) // 접기 — 첫 PUT 은 붙잡혔다가 500
  await user.click(toggle()) // 펼치기(대기열)
  await user.click(toggle()) // 다시 접기(대기열) — 마지막 의도
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  release()
  expect(await screen.findByText('위젯 접기 상태를 저장하지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(dash.state.puts).toHaveLength(3))
  // 앞선 실패의 롤백이 뒤에 누른 상태를 덮어쓰지 않는다 — 뒤 PUT 들은 접힘을 보낸다.
  expect(dash.state.puts.slice(1).map((p) => p.widgets[0].collapsed)).toEqual([true, true])
  await waitFor(() => expect(dash.state.stored.widgets[0].collapsed).toBe(true))
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  expect(within(widget('my_tasks')!).getByTestId('mobile-widget-summary-text')).toHaveTextContent('로그인 버그 재현')
})

test('접기 저장 실패 → 펼침으로 롤백 + 오류 토스트', async () => {
  const dash = dashboard(layout(['my_tasks']), { putStatus: 500 })
  const { user } = await openHome([...widgetData(), ...dash.handler])
  await user.click(within(widget('my_tasks')!).getByTestId('mobile-widget-collapse'))
  expect(await screen.findByText('위젯 접기 상태를 저장하지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(within(widget('my_tasks')!).getByTestId('mobile-widget-collapse')).toHaveAttribute('aria-expanded', 'true'))
  expect(within(widget('my_tasks')!).getByTestId('dash-mytasks')).toBeInTheDocument()
  expect(dash.state.puts[0].device).toBe('mobile')
})

test('접기 저장이 진행 중인 동안 편집 진입이 막혀 접기 PUT 이 편집 저장을 덮어쓰지 않는다', async () => {
  let release!: () => void
  const hold = new Promise<void>((r) => (release = r))
  const dash = dashboard(layout(['my_tasks']), { hold })
  const { user } = await openHome([...widgetData(), ...dash.handler])
  const editToggle = screen.getByTestId('dashboard-edit-toggle')
  expect(editToggle).not.toHaveAttribute('aria-disabled')
  // 진입 전환 중이 아니면 aria-busy 가 없다(WP-2929).
  expect(editToggle).not.toHaveAttribute('aria-busy')
  await user.click(within(widget('my_tasks')!).getByTestId('mobile-widget-collapse'))
  // 잠그되 초점은 받게 aria-disabled(WP-2594 리뷰 후속) — 눌러도 편집 모드로 들어가지 않는다.
  await waitFor(() => expect(editToggle).toHaveAttribute('aria-disabled', 'true'))
  await user.click(editToggle)
  expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument()
  release()
  await waitFor(() => expect(dash.state.puts).toHaveLength(1))
  await waitFor(() => expect(screen.getByTestId('dashboard-edit-toggle')).not.toHaveAttribute('aria-disabled'))
})

test('타일 — 드라이브 타일은 요약 한 줄·접기 없음, 누르면 /drive 로 간다', async () => {
  const dash = dashboard(
    layout([{ id: 'drv-1', type: 'drive', count: 0, hidden: false, params: {}, label: null }]),
  )
  const { user, location } = await openHome([
    ...widgetData(),
    ...dash.handler,
    http.get('/api/v1/drive/spaces', () => HttpResponse.json([createSpace({ id: 1, name: '디자인팀 공유 자료' })])),
  ])
  const drive = () => widget('drive')!
  expect(drive()).toHaveAttribute('data-mobile-kind', 'tile')
  await waitFor(() => expect(within(drive()).getByTestId('mobile-widget-summary-text')).toHaveTextContent('디자인팀 공유 자료'))
  expect(within(drive()).queryByTestId('mobile-widget-collapse')).not.toBeInTheDocument()
  await user.click(drive())
  await waitFor(() => expect(location()).toBe('/drive'))
})

test('타일 — AI 우선순위 타일은 건수·「긴급·중요」 요약을 보이고, 누르면 최상위 항목으로 간다', async () => {
  const priority = {
    items: [
      { sourceType: 'ISSUE_DUE', sourceId: '7', title: '결제 모듈 환불 API 타임아웃', deepLink: '/projects/WP/issues/7', importanceScore: 90, urgencyScore: 80, reason: '마감 임박' },
      { sourceType: 'MENTION', sourceId: '3', title: '시안 리뷰 요청', deepLink: '/me/tasks/assigned', importanceScore: 20, urgencyScore: 10, reason: '' },
    ],
  } as PriorityItemsResponse
  const dash = dashboard(layout([{ id: 'priority_quadrant', type: 'priority_quadrant', count: 3, hidden: false }]))
  const { user, location } = await openHome([
    ...widgetData(),
    ...dash.handler,
    http.get('/api/v1/me/priority-items', () => HttpResponse.json(priority)),
  ])
  // 카드는 저장본이 바뀌면 다시 그려지므로 매번 새로 찾는다.
  const prio = () => widget('priority_quadrant')!
  await waitFor(() => expect(within(prio()).getByTestId('mobile-widget-count')).toHaveTextContent('2'))
  expect(within(prio()).getByTestId('mobile-widget-summary')).toHaveTextContent('긴급·중요')
  await user.click(prio())
  await waitFor(() => expect(location()).toBe('/projects/WP/issues/7'))
})

test('collapsed 필드 없는 저장본은 펼침으로, 미등록 위젯은 건너뛰고 렌더된다', async () => {
  const dash = dashboard({
    widgets: [
      { id: 'unknown_x', type: 'unknown_x', count: 3, hidden: false },
      { id: 'my_tasks', type: 'my_tasks', count: 3, hidden: false },
    ],
    version: 0,
  })
  await openHome([...widgetData(), ...dash.handler])
  expect(screen.getAllByTestId('dashboard-widget')).toHaveLength(1)
  expect(widget('my_tasks')).toHaveAttribute('data-collapsed', 'false')
  expect(await within(widget('my_tasks')!).findByTestId('dash-mytasks')).toBeInTheDocument()
  // 홈 조회는 모바일 레이아웃(device=mobile)만 — 데스크톱 레이아웃 요청이 섞이지 않는다.
  expect(dash.state.devices.every((d) => d === 'mobile')).toBe(true)
})

test('모바일 위젯 추가 — 타일형에는 한 줄 타일 안내가 붙고, 추가는 모바일 레이아웃(count 3)에만 저장된다', async () => {
  const dash = dashboard(layout(['my_tasks']))
  const { user } = await openHome([...widgetData(), ...dash.handler])
  await user.click(screen.getByTestId('dashboard-edit-toggle'))
  // 모바일 편집 카드 드래그 핸들의 스크린리더 설명도 한국어(WP-1549 — dnd-kit 기본은 영어 「sortable」).
  expect(await screen.findByTestId('widget-drag-handle')).toHaveAttribute('aria-roledescription', SORTABLE_ROLE_DESCRIPTION)
  await user.click(await screen.findByTestId('dashboard-add-widget-open'))
  const modal = await screen.findByTestId('add-widget-modal')
  const card = (type: string) => modal.querySelector<HTMLElement>(`[data-testid="add-widget-card"][data-widget-type="${type}"]`)!
  expect(within(card('drive')).getByTestId('add-widget-mobile-tile-note')).toHaveTextContent('모바일에서는 한 줄 타일로 표시')
  expect(within(card('priority_quadrant')).getByTestId('add-widget-mobile-tile-note')).toBeInTheDocument()
  expect(within(card('calendar_today')).queryByTestId('add-widget-mobile-tile-note')).not.toBeInTheDocument()
  await user.click(card('calendar_today'))
  await user.click(within(modal).getByTestId('add-widget-confirm'))
  await user.click(screen.getByTestId('dashboard-edit-save'))
  await waitFor(() => expect(dash.state.puts).toHaveLength(1))
  expect(dash.state.puts[0].device).toBe('mobile')
  expect(dash.state.puts[0].widgets.find((w) => w.type === 'calendar_today')?.count).toBe(3)
})

test('알림 배지는 첫 페이지가 아닌 전체 안 읽음 수(unread-count)를 보인다', async () => {
  const notif: NotificationResponse = {
    id: 1, type: 'ASSIGNED', actorId: 2, actorName: '양동희', actorKind: 'HUMAN', issueId: 1, projectKey: 'WP', issueNumber: 7,
    issueTitle: '리뷰 요청 이슈', commentId: null, eventId: null, eventTitle: null, eventStartsAt: null, read: false, createdAt: '2026-06-16T00:00:00Z',
  }
  const dash = dashboard(layout([{ id: 'notifications', type: 'notifications', count: 3, hidden: false, collapsed: true }]))
  await openHome([
    ...widgetData(),
    ...dash.handler,
    http.get('/api/v1/notifications', () => HttpResponse.json([notif])),
    http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 37 })),
  ])
  await waitFor(() => expect(within(widget('notifications')!).getByTestId('mobile-widget-count')).toHaveTextContent('37'))
})

test('필독 위젯은 펼쳐도 접어도 머리에 전체 건수 배지를 보인다 (WP-3167)', async () => {
  const dash = dashboard(layout(['must_read_posts']))
  const { user } = await openHome([
    ...widgetData(),
    ...dash.handler,
    http.get('/api/v1/board-posts/must-read', () =>
      HttpResponse.json(createPostPage([createBoardPostRow({ mustRead: true })], { totalElements: 4 })),
    ),
  ])
  const card = () => within(widget('must_read_posts')!)
  await waitFor(() => expect(card().getByTestId('dash-must-read-count')).toHaveTextContent('4'))
  await user.click(card().getByRole('button', { name: '확인하지 않은 필독 접기' }))
  expect(await card().findByTestId('mobile-widget-summary')).toHaveTextContent('신규 입사자 소개')
  expect(card().getByTestId('dash-must-read-count')).toHaveTextContent('4')
  expect(card().queryByTestId('mobile-widget-count')).not.toBeInTheDocument()
})

test('이슈 목록 타일 — 다음 페이지가 있으면 건수 배지에 + 를 붙인다', async () => {
  const items = [1, 2].map((n) => createIssue({ id: n, projectKey: 'WP', number: n, title: `이슈 ${n}` }))
  const dash = dashboard(layout([{ id: 'il-1', type: 'issue_list', count: 0, hidden: false, params: { assignee: 'me' }, label: null }]))
  await openHome([...widgetData(items, 'next-cursor'), ...dash.handler])
  await waitFor(() => expect(within(widgetById('il-1')!).getByTestId('mobile-widget-count')).toHaveTextContent('2+'))
})

test('내 작업 타일 — 서버 담당 열린 이슈 총수가 있으면 목록(50) 대신 그 수를 배지에 보인다(WP-2930)', async () => {
  const items = Array.from({ length: 50 }, (_, i) => createIssue({ id: i + 1, projectKey: 'WP', number: i + 1, title: `이슈 ${i + 1}`, status: 'IN_PROGRESS' }))
  const dash = dashboard(layout([{ id: 'mt-1', type: 'my_tasks', count: 0, hidden: false, collapsed: true, params: {}, label: null }]))
  const today = {
    yesterday: '2026-11-10', yesterdayCompleted: 0, yesterdayCompletedWithAi: 0, yesterdayCompletedOnTime: 0, yesterdayCreated: 0,
    today: '2026-11-11', overdue: 0, oldestOverdueDays: null, dueToday: 0, waiting: 0, assignedOpen: 202,
  }
  await openHome([...widgetData(items, 'next-cursor'), ...dash.handler, http.get('/api/v1/me/overview/today', () => HttpResponse.json(today))])
  await waitFor(() => expect(within(widgetById('mt-1')!).getByTestId('mobile-widget-count')).toHaveTextContent('202'))
  expect(within(widgetById('mt-1')!).getByTestId('mobile-widget-count')).not.toHaveTextContent('+')
})

test('타일 요약은 필요한 만큼만 조회한다 — 프로젝트 size·연락처 limit 5, 메일 limit 1, 요약 문구는 그대로 (WP-160)', async () => {
  const projectNames = ['플랫폼 인프라 현대화', '고객 콘솔 리디자인', '모바일 앱 v2']
  const seen = { projects: [] as URLSearchParams[], contacts: [] as URLSearchParams[], mail: [] as URLSearchParams[] }
  const dash = dashboard(
    layout([
      { id: 'pj-1', type: 'projects', count: 0, hidden: false, params: {}, label: null },
      { id: 'ct-1', type: 'contacts', count: 0, hidden: false, params: {}, label: null },
      { id: 'ml-1', type: 'mail_list', count: 0, hidden: false, params: {}, label: null },
    ]),
  )
  await openHome([
    ...widgetData(),
    ...dash.handler,
    http.get('/api/v1/projects', ({ request }) => {
      seen.projects.push(new URL(request.url).searchParams)
      return HttpResponse.json({
        content: projectNames.map((name, i) => createProject({ id: i + 1, key: `P${i + 1}`, name })),
        page: 0, size: 5, totalElements: projectNames.length, totalPages: 1,
      })
    }),
    http.get('/api/v1/contacts', ({ request }) => {
      seen.contacts.push(new URL(request.url).searchParams)
      return HttpResponse.json(contactPage([member({ name: '김철수' }), member({ id: 2, name: '이영희' })]))
    }),
    http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount({ id: 1 })])),
    http.get('/api/v1/mail/accounts/1/messages', ({ request }) => {
      seen.mail.push(new URL(request.url).searchParams)
      return HttpResponse.json([mailRow({ id: 11, fromName: '홍길동', subject: '분기 보고서 검토 요청' })])
    }),
  ])
  const summaryOf = (id: string) => within(widgetById(id)!).getByTestId('mobile-widget-summary-text')
  await waitFor(() => expect(summaryOf('pj-1')).toHaveTextContent(projectNames.join(' · ')))
  await waitFor(() => expect(summaryOf('ct-1')).toHaveTextContent('김철수 · 이영희'))
  await waitFor(() => expect(summaryOf('ml-1')).toHaveTextContent('홍길동 · 분기 보고서 검토 요청'))
  expect(seen.projects.length).toBeGreaterThan(0)
  expect(seen.projects.every((q) => q.get('size') === '5')).toBe(true)
  expect(seen.contacts.length).toBeGreaterThan(0)
  expect(seen.contacts.every((q) => q.get('limit') === '5')).toBe(true)
  expect(seen.mail.length).toBeGreaterThan(0)
  expect(seen.mail.every((q) => q.get('limit') === '1' && q.get('folder') === 'INBOX')).toBe(true)
})

// WP-520 — 모바일 홈도 위젯을 모두 숨기면 빈 캔버스 대신 안내 + 「홈 편집」, 누르면 편집 모드(헤더가 「위젯 추가」 아이콘)로 들어간다.
// e2e/pages/home.spec.ts 에서 옮겼다(조건부 렌더라 브라우저가 필요 없다).
test('위젯을 모두 숨기면 빈 상태 안내가 보이고 「홈 편집」으로 편집에 들어간다 (WP-520)', async () => {
  const dash = dashboard(layout([{ id: 'my_tasks', type: 'my_tasks', count: 3, hidden: true, collapsed: false }]))
  const { user } = renderMobileRoute('/', <HomePage />, { handlers: [...widgetData(), ...dash.handler] })
  const empty = await screen.findByTestId('dashboard-empty')
  expect(empty).toHaveTextContent('보이는 위젯이 없습니다')
  await user.click(within(empty).getByTestId('dashboard-empty-action'))
  expect(await screen.findByTestId('dashboard-add-widget-open')).toBeInTheDocument()
})

test('모바일 홈 위젯 제목은 h2 이고 접기 단추는 헤딩 밖이다(WP-1885)', async () => {
  const dash = dashboard(
    layout(['my_tasks', { id: 'drv-1', type: 'drive', count: 0, hidden: false, params: {}, label: null }]),
  )
  await openHome([
    ...widgetData(),
    ...dash.handler,
    http.get('/api/v1/drive/spaces', () => HttpResponse.json([createSpace({ id: 1, name: '디자인팀 공유 자료' })])),
  ])
  // 본문형 — 링크 머리는 h2 안, 접기 단추는 h2 밖.
  const bodyH2 = within(widget('my_tasks')!).getByRole('heading', { level: 2 })
  expect(within(bodyH2).getByRole('link')).toBeInTheDocument()
  expect(within(bodyH2).queryByTestId('mobile-widget-collapse')).toBeNull()
  expect(within(widget('my_tasks')!).getByTestId('mobile-widget-collapse')).toBeInTheDocument()
  // 타일 — 카드 전체가 링크, 그 안에 h2. 링크 이름에 제목이 그대로 들어 있다.
  const tileH2 = within(widget('drive')!).getByRole('heading', { level: 2 })
  expect(widget('drive')!.tagName).toBe('A')
  expect(widget('drive')).toHaveAccessibleName(expect.stringContaining(tileH2.textContent ?? ''))
})

test('모바일 편집 모드에서도 위젯 제목은 h2 이고 드래그 핸들·단추는 헤딩 밖이다(WP-1885)', async () => {
  const dash = dashboard(layout(['my_tasks', 'unread_mail']))
  const { user } = await openHome([...widgetData(), ...dash.handler])
  await user.click(screen.getByTestId('dashboard-edit-toggle'))
  // 편집 카드(MobileEditableWidgetCard)가 그려질 때까지 — 드래그 핸들이 위젯 수만큼 생긴다.
  await waitFor(() => expect(screen.getAllByTestId('widget-drag-handle')).toHaveLength(2))
  const headings = screen.getAllByRole('heading', { level: 2 })
  expect(headings.length).toBeGreaterThanOrEqual(2)
  for (const h of headings) {
    expect(within(h).queryByTestId('widget-drag-handle')).toBeNull()
    // 이동·숨김·접기 등 어떤 단추도 헤딩 이름에 섞이지 않는다.
    expect(within(h).queryAllByRole('button')).toHaveLength(0)
  }
})

// ── WP-2077 — 모바일에서도 보기↔편집·접기↔펴기에 위젯 본문 DOM 을 다시 만들지 않는다 ─────────────
// 본문은 호스트가 한 번만 그리고 카드가 DOM 자리만 가져다 붙인다 — 첫 요소가 같은 노드(toBe)여야 한다.

/** 카드 안 본문 노드(`[data-portal-node]`)의 첫 요소 — 없으면 테스트 실패. */
function bodyRoot(c: HTMLElement | null): HTMLElement {
  const root = c?.querySelector('[data-portal-node]')?.firstElementChild
  if (!root) throw new Error('카드 안에 위젯 본문 노드가 없다')
  return root as HTMLElement
}

test('모바일 편집 진입·취소에도 위젯 본문 DOM 이 그대로다(WP-2077)', async () => {
  const dash = dashboard(layout(['my_tasks', 'unread_mail']))
  const { user } = await openHome([...widgetData(), ...dash.handler])
  await within(widget('my_tasks')!).findByText('로그인 버그 재현')
  const body = bodyRoot(widget('my_tasks'))

  await user.click(screen.getByTestId('dashboard-edit-toggle'))
  await waitFor(() => expect(screen.getAllByTestId('widget-drag-handle')).toHaveLength(2))
  expect(bodyRoot(widget('my_tasks'))).toBe(body)

  await user.click(screen.getByTestId('dashboard-edit-cancel'))
  await waitFor(() => expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument())
  expect(bodyRoot(widget('my_tasks'))).toBe(body)
})

test('타일·접힌 위젯은 본문을 어디에도 그리지 않고, 펼치면 본문이 생긴다(WP-2077)', async () => {
  const dash = dashboard(
    layout([
      { id: 'my_tasks', type: 'my_tasks', count: 3, hidden: false, collapsed: true },
      { id: 'priority_quadrant', type: 'priority_quadrant', count: 3, hidden: false },
      'unread_mail',
    ]),
  )
  const { user } = await openHome([
    ...widgetData(),
    ...dash.handler,
    http.get('/api/v1/me/priority-items', () => HttpResponse.json({ items: [] })),
  ])
  // 펼친 본문형(메일)이 자리 잡은 뒤 — 이 시점에 접힌 본문·타일 본문이 마운트됐다면(문서에 붙지 않았어도) 센다.
  await waitFor(() => expect(widget('unread_mail')!.querySelector('[data-portal-node]')).not.toBeNull())
  expect(bodyMounts.myTasks).toBe(0)
  expect(bodyMounts.priority).toBe(0)
  expect(document.querySelectorAll('[data-portal-node]')).toHaveLength(1)

  // 접힌 내 작업을 펴면 그 본문이 새로 생겨 카드 안에 붙는다.
  await user.click(within(widget('my_tasks')!).getByTestId('mobile-widget-collapse'))
  await waitFor(() => expect(widget('my_tasks')!.querySelector('[data-portal-node]')).not.toBeNull())
  expect(bodyMounts.myTasks).toBe(1)
  expect(bodyMounts.priority).toBe(0)
})

// WP-2594 — 모바일 홈에서 편집을 저장·취소로 끝내면 배너 단추가 사라져 초점이 body 로 빠졌다 — 헤더에 돌아온 「홈 편집」 아이콘 단추로 돌려야 한다.
test.each([
  ['저장', 'dashboard-edit-save'],
  ['취소', 'dashboard-edit-cancel'],
])('모바일 편집을 끝내면(%s) 초점이 헤더의 「홈 편집」 아이콘 단추로 간다(WP-2594)', async (_name, buttonId) => {
  const dash = dashboard(layout(['my_tasks']))
  const { user } = await openHome([...widgetData(), ...dash.handler])
  await user.click(screen.getByTestId('dashboard-edit-toggle'))
  await screen.findByTestId('dashboard-edit-banner')
  await user.click(screen.getByTestId(buttonId))
  await waitFor(() => expect(screen.getByRole('button', { name: '홈 편집' })).toHaveFocus())
})

test('편집 진입이 반영되기 전(entering)에는 「홈 편집」이 aria-busy 이고 눌러도 들어가지 않으며, 접기도 저장하지 않는다(WP-2929)', async () => {
  enter.forced = true
  const dash = dashboard(layout(['my_tasks']))
  const { user } = await openHome([...widgetData(), ...dash.handler])
  const toggle = screen.getByTestId('dashboard-edit-toggle')
  expect(toggle).toHaveAttribute('aria-busy', 'true')
  await user.click(toggle)
  expect(screen.queryByTestId('dashboard-edit-banner')).not.toBeInTheDocument()

  // 접기는 무시된다 — 까닭은 useDashboardEditDraft 의 collapseLocked.
  const collapseToggle = within(widget('my_tasks')!).getByTestId('mobile-widget-collapse')
  await user.click(collapseToggle)
  expect(collapseToggle).toHaveAttribute('aria-expanded', 'true')
  expect(dash.state.puts).toHaveLength(0)
})
