// AI 비서 챗 도크 위젯(#460·#465) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 위젯 지시(type·params) → 레지스트리 → 위젯 자체 조회 → 목록·상세·빈 상태·오류·파라미터 누락 안내는 브라우저 없이 판정되므로
// e2e/pages/home-widget-{calendar,issue-detail,projects,wiki}.spec.ts 에서 옮겼다.
// compose SSE → 챗 도크 → 위젯 배선은 home-widget-calendar.spec.ts 의 @wiring 1건이 지킨다.
// 챗 도크와 같은 경로(getChatWidget(type) → lazy 위젯)로 위젯 하나만 renderScreen 으로 띄운다 — 타입 키 매핑도 함께 지킨다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Suspense } from 'react'
import { describe, expect, test } from 'vitest'

import { saveLayers } from '@/lib/calendar'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'

import { calendar, calendarEvent } from '../../../../e2e/factories/calendar.factory'
import { createIssue, createIssueDetail } from '../../../../e2e/factories/issue.factory'
import { createMember, createProject } from '../../../../e2e/factories/project.factory'
import { wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../../e2e/factories/wiki.factory'
import { getChatWidget } from './chatWidgetRegistry'
import { WidgetHeadingLevelProvider } from './WidgetFrame'

/** 챗 도크(AIChatPanel)처럼 type 으로 위젯을 찾아 params 를 넘겨 그린다. */
function renderChatWidget(type: string, params: Record<string, unknown>, handlers: RequestHandler[] = []) {
  const Widget = getChatWidget(type)
  if (!Widget) throw new Error(`미등록 위젯: ${type}`)
  return renderScreen(
    <Suspense fallback={null}>
      <Widget params={params} />
    </Suspense>,
    { handlers },
  )
}

const pageOf = <T,>(items: T[]) => ({ content: items, page: 0, size: 20, totalElements: items.length, totalPages: 1 })

// ── 캘린더 ──

test('calendar 위젯 — date-only params 를 ISO 범위로 바꿔 조회하고 일정 목록을 그린다', async () => {
  const urls: URL[] = []
  renderChatWidget('calendar', { from: '2026-06-22', to: '2026-06-22' }, [
    http.get('/api/v1/calendar/events', ({ request }) => {
      urls.push(new URL(request.url))
      return HttpResponse.json([
        calendarEvent({ id: 1, title: '팀 미팅', startsAt: '2026-06-22T02:00:00Z', endsAt: '2026-06-22T03:00:00Z' }),
        calendarEvent({ id: 2, title: '점심 약속', startsAt: '2026-06-22T04:00:00Z', endsAt: '2026-06-22T05:00:00Z' }),
      ])
    }),
  ])
  const items = await screen.findByTestId('calendar-items', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(items).toHaveTextContent('팀 미팅')
  expect(items).toHaveTextContent('점심 약속')
  // 처리: 하루짜리 date-only 범위도 from≠to 인 ISO datetime 으로 실린다(정규화 규칙 자체는 calendarRange.test.ts).
  const sp = urls.at(-1)!.searchParams
  expect(sp.get('from')).toMatch(/^2026-06-2\dT/)
  expect(sp.get('from')).not.toBe(sp.get('to'))
})

test('calendar 위젯 — 일정 열기 링크가 그 일정 상세(/calendar?eventId=)로 간다 (WP-2682)', async () => {
  renderChatWidget('calendar', { from: '2026-06-22', to: '2026-06-22' }, [
    http.get('/api/v1/calendar/events', () =>
      HttpResponse.json([
        calendarEvent({ id: 1, title: '팀 미팅', startsAt: '2026-06-22T02:00:00Z', endsAt: '2026-06-22T03:00:00Z' }),
        calendarEvent({ id: 2, title: '점심 약속', startsAt: '2026-06-22T04:00:00Z', endsAt: '2026-06-22T05:00:00Z' }),
      ]),
    ),
  ])
  expect(await screen.findByRole('link', { name: '일정 열기: 팀 미팅' }, { timeout: PAGE_LOAD_TIMEOUT })).toHaveAttribute('href', '/calendar?eventId=1')
  expect(screen.getByRole('link', { name: '일정 열기: 점심 약속' })).toHaveAttribute('href', '/calendar?eventId=2')
})

test('calendar 위젯 — 반복 회차 행은 그 회차를 연다 (WP-2682)', async () => {
  renderChatWidget('calendar', { from: '2026-06-22', to: '2026-06-22' }, [
    http.get('/api/v1/calendar/events', () =>
      HttpResponse.json([
        calendarEvent({ id: 7, title: '주간 점검', masterEventId: 7, occurrenceDate: '2026-06-22T02:00:00Z', startsAt: '2026-06-22T02:00:00Z', endsAt: '2026-06-22T03:00:00Z' }),
      ]),
    ),
  ])
  expect(await screen.findByRole('link', { name: '일정 열기: 주간 점검' }, { timeout: PAGE_LOAD_TIMEOUT })).toHaveAttribute(
    'href',
    '/calendar?eventId=7&occurrence=2026-06-22T02%3A00%3A00Z',
  )
})

test('calendar 위젯 — 조회 범위 밖 어제 종일 일정은 보이지 않는다 (WP-2200)', async () => {
  renderChatWidget('calendar', { from: '2026-11-30' }, [
    http.get('/api/v1/calendar/events', () =>
      HttpResponse.json([
        calendarEvent({ id: 1, title: '어제 종일', allDay: true, startsAt: '2026-11-29T00:00:00Z', endsAt: '2026-11-30T00:00:00Z' }),
        calendarEvent({ id: 2, title: '오늘 종일', allDay: true, startsAt: '2026-11-30T00:00:00Z', endsAt: '2026-12-01T00:00:00Z' }),
      ]),
    ),
  ])
  const items = await screen.findByTestId('calendar-items', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(items).toHaveTextContent('오늘 종일')
  expect(items).not.toHaveTextContent('어제 종일')
})

test('calendar 위젯 — 일정이 없으면 빈 상태를 보인다', async () => {
  renderChatWidget('calendar', {}, [http.get('/api/v1/calendar/events', () => HttpResponse.json([]))])
  const empty = await screen.findByTestId('calendar-empty', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(empty).toHaveTextContent('일정이 없습니다')
  // 빈 상태 규격(WP-1939): 아이콘 40px muted, 제목은 semibold 가 아니라 medium.
  expect(empty.querySelector('svg')).toHaveClass('h-10', 'w-10', 'text-muted-foreground')
  expect(screen.getByText('일정이 없습니다')).toHaveClass('text-sm', 'font-medium')
  expect(screen.getByText('일정이 없습니다')).not.toHaveClass('font-semibold')
})

// 캘린더 표시 설정(WP-2199) — 같은 위젯이 홈 카드(followCalendarLayers)에서는 끈 캘린더의 일정을 빼고, AI 채팅에서는 AI 가 말한 일정을 그대로 보인다.
describe('calendar 위젯 — 캘린더 표시 설정', () => {
  const OWNER = { userId: 1, tenantId: 1 }
  const handlers = [
    http.get('/api/v1/calendars', () => HttpResponse.json([calendar({ id: 1 }), calendar({ id: 2, isDefault: false })])),
    http.get('/api/v1/calendar/events', () =>
      HttpResponse.json([
        calendarEvent({ id: 1, calendarId: 1, title: '켜 둔 캘린더 일정' }),
        calendarEvent({ id: 2, calendarId: 2, title: '끈 캘린더 일정' }),
      ]),
    ),
  ]
  function renderCalendarWidget(followCalendarLayers: boolean) {
    saveLayers(OWNER, { hiddenCalendarIds: [2], issueDues: true, invited: true })
    const Widget = getChatWidget('calendar')!
    return renderScreen(
      <Suspense fallback={null}>
        <Widget params={{ from: '2026-06-10' }} followCalendarLayers={followCalendarLayers} />
      </Suspense>,
      { handlers },
    )
  }

  test('홈 카드(followCalendarLayers)는 끈 캘린더의 일정을 뺀다', async () => {
    renderCalendarWidget(true)
    const items = await screen.findByTestId('calendar-items', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(items).toHaveTextContent('켜 둔 캘린더 일정')
    expect(items).not.toHaveTextContent('끈 캘린더 일정')
  })

  test('AI 채팅(기본)은 끈 캘린더의 일정도 그대로 보인다', async () => {
    renderCalendarWidget(false)
    const items = await screen.findByTestId('calendar-items', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(items).toHaveTextContent('켜 둔 캘린더 일정')
    expect(items).toHaveTextContent('끈 캘린더 일정')
  })
})

test('event 위젯 — 단일 일정의 제목·장소·설명을 그린다', async () => {
  renderChatWidget('event', { eventId: 5 }, [
    http.get('/api/v1/calendar/events/5', () =>
      HttpResponse.json(
        calendarEvent({
          id: 5,
          title: '기획 발표',
          location: '3층 회의실',
          description: '분기 기획 발표 자료 리뷰',
          startsAt: '2026-06-22T06:00:00Z',
          endsAt: '2026-06-22T07:00:00Z',
        }),
      ),
    ),
  ])
  const detail = await screen.findByTestId('event-detail', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(detail).toHaveTextContent('기획 발표')
  expect(detail).toHaveTextContent('3층 회의실')
  expect(detail).toHaveTextContent('분기 기획 발표 자료 리뷰')
})

test('event 위젯 — 다음 날 0시에 끝나는 일정은 끝 시각을 24:00 으로 보인다(WP-1909)', async () => {
  // 로컬 22:00 ~ 다음 날 로컬 00:00 — 타임존과 무관하게 로컬 기준으로 만든다.
  const start = new Date(2026, 5, 22, 22, 0)
  const end = new Date(2026, 5, 23, 0, 0)
  renderChatWidget('event', { eventId: 6 }, [
    http.get('/api/v1/calendar/events/6', () =>
      HttpResponse.json(calendarEvent({ id: 6, title: '야간 작업', startsAt: start.toISOString(), endsAt: end.toISOString() })),
    ),
  ])
  const detail = await screen.findByTestId('event-detail', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(detail).toHaveTextContent('22:00 – 24:00')
})

// ── 이슈 상세 ──

test('issue_detail 위젯 — 우선순위를 원시 enum 이 아니라 한글 라벨로 보인다(WP-886)', async () => {
  renderChatWidget('issue_detail', { number: 1, projectKey: 'WP' }, [
    http.get('/api/v1/projects/WP/issues/1', () =>
      HttpResponse.json(createIssueDetail({ summary: createIssue({ priority: 'HIGHEST' }) })),
    ),
  ])
  const detail = await screen.findByTestId('issuedetail', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(detail).toHaveTextContent('매우 높음')
  expect(detail).not.toHaveTextContent('HIGHEST')
})

test('issue_detail 위젯 — 조회가 실패하면 무한 스켈레톤이 아니라 재시도 가능한 오류를 보인다(#465)', async () => {
  renderChatWidget('issue_detail', { number: 9, projectKey: 'WP' }, [
    http.get('/api/v1/projects/WP/issues/9', () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
  ])
  const error = await screen.findByTestId('issuedetail-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(error).toBeInTheDocument()
  expect(screen.queryByTestId('issuedetail')).not.toBeInTheDocument()
})

// ── 프로젝트 ──

test('projects 위젯 — 프로젝트 이름과 키를 목록으로 그린다', async () => {
  renderChatWidget('projects', {}, [
    http.get('/api/v1/projects', () =>
      HttpResponse.json(
        pageOf([createProject({ id: 1, key: 'ALPHA', name: '알파 프로젝트' }), createProject({ id: 2, key: 'BETA', name: '베타 프로젝트' })]),
      ),
    ),
  ])
  const items = await screen.findByTestId('projects-items', {}, { timeout: PAGE_LOAD_TIMEOUT })
  for (const text of ['알파 프로젝트', '베타 프로젝트', 'ALPHA', 'BETA']) expect(items).toHaveTextContent(text)
})

test('projects 위젯 — 결과가 없으면 빈 상태를 보인다', async () => {
  renderChatWidget('projects', {}, [http.get('/api/v1/projects', () => HttpResponse.json(pageOf([])))])
  expect(await screen.findByTestId('projects-empty', {}, { timeout: PAGE_LOAD_TIMEOUT })).toHaveTextContent('프로젝트가 없습니다')
})

test('project 위젯 — 프로젝트 상세(이름·설명)와 멤버를 그린다', async () => {
  renderChatWidget('project', { projectKey: 'ALPHA' }, [
    http.get('/api/v1/projects/ALPHA', () =>
      HttpResponse.json(createProject({ id: 1, key: 'ALPHA', name: '알파 프로젝트', description: '알파 팀 메인 프로젝트' })),
    ),
    http.get('/api/v1/projects/ALPHA/members', () =>
      HttpResponse.json([
        createMember({ userId: 1, username: 'kim', name: '김멤버', role: 'OWNER' }),
        createMember({ userId: 2, username: 'park', name: '박개발', role: 'MEMBER' }),
      ]),
    ),
  ])
  const detail = await screen.findByTestId('project-detail', {}, { timeout: PAGE_LOAD_TIMEOUT })
  for (const text of ['알파 프로젝트', '알파 팀 메인 프로젝트']) expect(detail).toHaveTextContent(text)
  // 멤버는 별도 조회라 늦게 올 수 있다.
  await waitFor(() => {
    expect(detail).toHaveTextContent('김멤버')
    expect(detail).toHaveTextContent('박개발')
  })
})

test('project 위젯 — projectKey 가 없으면 조회 없이 안내를 보인다', async () => {
  // 핸들러 없음 — 조회가 나가면 미처리 요청으로 테스트가 실패한다.
  renderChatWidget('project', {})
  expect(await screen.findByTestId('project-error', {}, { timeout: PAGE_LOAD_TIMEOUT })).toHaveTextContent('프로젝트 키가 없습니다')
})

// ── 노트(위키) ──

test('wiki 위젯 — spaceId 가 없으면 스페이스 목록을 그린다', async () => {
  renderChatWidget('wiki', {}, [
    http.get('/api/v1/wiki/spaces', () =>
      HttpResponse.json([wikiSpace({ id: 1, name: '팀 위키' }), wikiSpace({ id: 2, name: '개인 노트', type: 'PERSONAL' })]),
    ),
  ])
  const items = await screen.findByTestId('wiki-items', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(items).toHaveTextContent('팀 위키')
  expect(items).toHaveTextContent('개인 노트')
})

test('wiki 위젯 — spaceId 가 있으면 그 스페이스의 페이지 목록을 그린다', async () => {
  renderChatWidget('wiki', { spaceId: 1 }, [
    // 스페이스 이름 표시용으로 목록도 함께 부른다.
    http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: 1, name: '팀 위키' })])),
    http.get('/api/v1/wiki/spaces/1/pages', () =>
      HttpResponse.json([wikiPageSummary({ id: 101, title: '온보딩 가이드' }), wikiPageSummary({ id: 102, title: '개발 환경 설정' })]),
    ),
  ])
  const items = await screen.findByTestId('wiki-items', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(items).toHaveTextContent('온보딩 가이드')
  expect(items).toHaveTextContent('개발 환경 설정')
})

test('wiki 위젯 — 스페이스가 없으면 빈 상태를 보인다', async () => {
  renderChatWidget('wiki', {}, [http.get('/api/v1/wiki/spaces', () => HttpResponse.json([]))])
  expect(await screen.findByTestId('wiki-empty', {}, { timeout: PAGE_LOAD_TIMEOUT })).toHaveTextContent('노트가 없습니다')
})

test('wiki_page 위젯 — 페이지 제목과 본문을 그린다', async () => {
  renderChatWidget('wiki_page', { pageId: 101 }, [
    http.get('/api/v1/wiki/pages/101', () =>
      HttpResponse.json(wikiPageDetail({ id: 101, title: '온보딩 가이드', body: '# 온보딩\n신규 입사자를 위한 안내 문서입니다.' })),
    ),
  ])
  const detail = await screen.findByTestId('wiki_page-detail', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(detail).toHaveTextContent('온보딩 가이드')
  await waitFor(() => expect(detail).toHaveTextContent('신규 입사자를 위한 안내'))
})

test('wiki_page 위젯 — pageId 가 없으면 조회 없이 안내를 보인다', async () => {
  renderChatWidget('wiki_page', {})
  expect(await screen.findByTestId('wiki_page-error', {}, { timeout: PAGE_LOAD_TIMEOUT })).toHaveTextContent('페이지 ID가 없습니다')
})

// ── 제목 헤딩(WP-1888) ──

// 문맥 없는 기본(h2)은 오류 분기에서 본다 — 정상·오류 분기 모두 같은 WidgetFrame 을 거친다.
test('챗 위젯 제목은 문맥이 없으면 h2 헤딩이다 — contacts 조회 실패 분기', async () => {
  renderChatWidget('contacts', {}, [
    http.get('/api/v1/contacts', () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
  ])
  await screen.findByTestId('contacts-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
  expect(screen.getByRole('heading', { level: 2, name: '연락처' })).toBeInTheDocument()
  // WP-3327 — 왼쪽 보라 선을 빼는 것은 데스크톱 홈뿐이라 문맥 없는 AI 챗 위젯에는 남는다.
  expect(screen.getByTestId('home-widget')).toHaveClass('border-l-2', 'border-l-ai-accent')
})

test('WidgetHeadingLevelProvider level=3 안에서는 h3 — issue_detail 동적 제목', async () => {
  const Widget = getChatWidget('issue_detail')!
  renderScreen(
    <Suspense fallback={null}>
      <WidgetHeadingLevelProvider level={3}>
        <Widget params={{ number: 1, projectKey: 'WP' }} />
      </WidgetHeadingLevelProvider>
    </Suspense>,
    {
      handlers: [
        http.get('/api/v1/projects/WP/issues/1', () => HttpResponse.json(createIssueDetail({ summary: createIssue({ priority: 'HIGHEST' }) }))),
      ],
    },
  )
  expect(await screen.findByRole('heading', { level: 3, name: 'WP-1' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
  expect(document.querySelector('h2')).toBeNull()
})
