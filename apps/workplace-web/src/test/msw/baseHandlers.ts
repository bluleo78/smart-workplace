// 페이지 테스트(MSW) 기본 응답 — 앱 셸이 어느 화면에서나 부르는 부가 조회를 빈 성공 응답으로 깐다(WP-971).
// E2E 의 setupAuthMocks(e2e/fixtures/auth.fixture.ts)와 같은 기본값이다. 화면을 검증하는 테스트는
// server.use(...) 로 같은 경로를 다시 등록하면 그쪽이 우선한다(MSW 는 나중에 등록한 핸들러가 먼저).
// 여기 없는 요청은 setup.ts 가 테스트 실패로 처리한다 — 모킹 누락이 조용히 지나가지 않게.
import { http, HttpResponse } from 'msw'

import type { TokenResponse, UserResponse } from '@/types/auth'
import type { RoleResponse } from '@/types/role'

import { createTokenResponse, createUser } from '../../../e2e/factories/auth.factory'
import { NOT_CONNECTED_DEVELOPMENT } from '../../../e2e/factories/issueDevelopment.factory'
import { defaultRelationTypes } from '../../../e2e/factories/issueRelation.factory'
import { createMailSettings } from '../../../e2e/factories/mailSettings.factory'
import { createMailSignature } from '../../../e2e/factories/mailSignature.factory'
import { defaultNotificationSettings } from '../../../e2e/factories/notificationSettings.factory'
import { NOT_CONNECTED_DEV_SYNC } from '../../../e2e/factories/projectDevSync.factory'
import { seedStatuses } from '../../../e2e/factories/projectStatus.factory'
import { createEmptyWorkProfile } from '../../../e2e/factories/workProfile.factory'

/** 이슈 워크플로우 실행 없음 응답(WP-1989) — 셸 기본 핸들러와 행 미리 받기 기본 핸들러(issuePrefetchDefaults, WP-2816)가 같은 모양을 쓴다. */
export const NO_ISSUE_WORKFLOW_RUN = { runId: null, status: null, revision: 0, workflowId: null, versionNo: null, currentNode: null, outcomes: [], path: [], remainingNodeKeys: [], context: {} }

export const MOCK_USER_ROLE: RoleResponse = { id: 2, name: 'USER', description: '일반 사용자', isSystem: true }
export const MOCK_ADMIN_ROLE: RoleResponse = { id: 1, name: 'ADMIN', description: '시스템 관리자', isSystem: true }

const API = '/api/v1'
const emptyPage = { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }
const emptyCursor = { items: [], nextCursor: null, hasMore: false }

/** 인증 — refresh·login 은 토큰을, /users/me 는 사용자+역할을 준다. */
export function authHandlers(
  user: UserResponse = createUser({ aiAvailable: true }),
  roles: RoleResponse[] = [MOCK_USER_ROLE],
  token: TokenResponse = createTokenResponse(),
) {
  return [
    http.post(`${API}/auth/refresh`, () => HttpResponse.json(token)),
    http.post(`${API}/auth/login`, () => HttpResponse.json(token)),
    http.get(`${API}/users/me`, () => HttpResponse.json({ ...user, roles })),
  ]
}

/**
 * 통합 SSE(/api/v1/events) — 열린 채 유지되는 스트림. 유한 본문이면 클라이언트가 곧 재연결하며
 * 활성 쿼리를 다시 불러 요청 횟수 단언을 흔든다(E2E 의 SSE hold 와 같은 이유). 요청이 끊기면 스트림도 닫는다.
 */
const holdEventStream = http.get(`${API}/events`, ({ request }) => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      request.signal.addEventListener('abort', () => {
        try {
          controller.close()
        } catch {
          // 이미 닫혔으면 무시
        }
      })
    },
  })
  return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } })
})

/** 이슈 상세의 「AI 에게 맡기기」 칸(WP-1314) 기본 — 실행 일정 없음(204)과 담당 AI 후보 없음. */
export const recurrenceBaseHandlers = [
  http.get(`${API}/projects/:key/issues/:n/recurrence`, () => new HttpResponse(null, { status: 204 })),
  http.get(`${API}/projects/:key/issues/:n/recurrence/agents`, () => HttpResponse.json([])),
]

/**
 * 도움말 열기·검색 0건 기록(WP-1512) 기본 204 — 도움말을 여는 모든 테스트가 부른다(renderScreen 도 깐다).
 * 기록 본문을 보려는 테스트는 helpMetricHandlers 를 앞에 건다.
 */
export const helpMetricBaseHandlers = [
  http.post(`${API}/help/metrics/open`, () => new HttpResponse(null, { status: 204 })),
  http.post(`${API}/help/metrics/search-miss`, () => new HttpResponse(null, { status: 204 })),
]

/**
 * 메일 작성 방식 기본값(WP-1744) 기본 응답(DOCK) — 작성 상태 공급자(MailComposeProvider)가 마운트되면 늘 부른다.
 * 그 공급자는 앱 셸뿐 아니라 여러 화면 테스트 키트(appProviders·testkit-b4)에도 들어 있어 renderScreen 도 맨 뒤에 깐다(도움말 기록과 같은 방식).
 * 기본값별 열기를 보려는 테스트는 같은 경로를 앞에 건다.
 */
export const mailSettingsBaseHandlers = [http.get(`${API}/mail/settings`, () => HttpResponse.json(createMailSettings()))]

/**
 * 본문 글자 크기 기본 응답(WP-2269, 보통) — 앱 셸의 적용기뿐 아니라 메일 화면(HTML 본문 iframe 기본 크기)도 부르므로
 * renderScreen 도 맨 뒤에 깐다(메일 작성 방식 기본값과 같은 방식). 크기별 동작을 보려는 테스트는 같은 경로를 앞에 건다.
 */
export const displayPreferencesBaseHandlers = [
  http.get(`${API}/users/me/display-preferences`, () => HttpResponse.json({ bodyFontSize: 'MEDIUM' })),
]

/**
 * 새 일정 기본 캘린더 설정(WP-2169) — 캘린더 사이드바·일정 창이 부른다. GET 기본은 null(웹이 목록의 isDefault 캘린더로 폴백 —
 * 목록은 테스트마다 달라 고정 id 를 줄 수 없다). PUT 은 받은 id 를 실효값으로 돌려준다. 지정을 검증하는 테스트는 자기 핸들러를 앞에 건다.
 */
export const calendarSettingsBaseHandlers = [
  // outlookPrompted: true — 이미 물은 것으로 깔아 Outlook 기본 캘린더 확인 창(WP-2171)이 다른 화면 테스트에 뜨지 않게 한다
  http.get(`${API}/calendar/settings`, () => HttpResponse.json({ defaultCalendarId: null, outlookPrompted: true })),
  http.put(`${API}/calendar/settings`, async ({ request }) => {
    const body = (await request.json()) as { calendarId: number }
    return HttpResponse.json({ defaultCalendarId: body.calendarId, outlookPrompted: true })
  }),
  http.post(`${API}/calendar/settings/outlook-prompted`, () => new HttpResponse(null, { status: 204 })),
]

/** 노트를 열면 나가는 「최근」 기록(WP-1764) — 기본은 204. 호출을 검증하는 테스트는 자기 핸들러를 앞에 건다. shellHandlers 가 포함하며, 셸을 깔지 않는 화면 테스트는 이것만 펼친다. */
export const wikiOpenHandlers = [http.post(`${API}/wiki/pages/:id/open`, () => new HttpResponse(null, { status: 204 }))]

// 노트 즐겨찾기(WP-1765) — 머리줄·트리·최근 행의 별 단추가 id 집합을 부른다. 기본은 즐겨찾기 없음.
// 별 단추·목록을 검증하는 테스트는 자기 응답을 앞에 건다. 노트 화면을 shellHandlers 없이 띄우는 테스트는 이걸 펼쳐 넣는다.
export const wikiStarHandlers = [
  http.get(`${API}/wiki/starred/ids`, () => HttpResponse.json({ pageIds: [] })),
  http.get(`${API}/wiki/starred`, () => HttpResponse.json({ items: [], nextCursor: null })),
]

/**
 * 일정 창 참석자 빈 시간(WP-3171) 기본 — 참석자를 가진 일정 창이 free-busy·회사 휴무일을 부르므로 빈 성공으로 깔아
 * 기존 페이지 테스트가 모킹 누락으로 깨지지 않게 한다. 구간·휴무일을 보려는 테스트는 같은 경로를 앞에 건다.
 */
export const attendeeFreeBusyBaseHandlers = [
  http.get(`${API}/calendar/free-busy`, () => HttpResponse.json({ users: [] })),
  http.get(`${API}/calendar/company-holidays`, () => HttpResponse.json([])),
]

// 게시판 사이드바가 부르는 「확인할 필독」(WP-3167)·「AI 초안」(WP-3169) 배지 질의 — renderScreen 의 낮은 우선순위 기본(빈 목록).
export const boardBaseHandlers = [
  http.get(`${API}/board-post-drafts`, () =>
    HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }),
  ),
  http.get(`${API}/board-posts/must-read`, () =>
    HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }),
  ),
]

/** 앱 셸·공통 부가 조회 빈 기본값 — e2e/fixtures/auth.fixture.ts setupAuthMocks 와 같은 목록. */
export const shellHandlers = [
  holdEventStream,
  ...attendeeFreeBusyBaseHandlers,
  ...helpMetricBaseHandlers,
  http.get(`${API}/projects/:key/statuses`, () => HttpResponse.json(seedStatuses())),
  // 이슈 탭 결과 건수 안내(WP-1777) — 필터·검색이 바뀌면 총계(group-counts)를 한 번 더 부른다. 빈 합계로 깔아 필터를 바꾸는 기존 테스트가 모킹 누락으로 깨지지 않게 한다.
  // 보고자 필터 후보(WP-2493) — 이슈 목록·타임라인 필터가 부가로 부르므로 빈 목록이 기본.
  http.get(`${API}/projects/:key/issues/reporters`, () => HttpResponse.json([])),
  http.get(`${API}/projects/:key/issues/group-counts`, ({ request }) =>
    HttpResponse.json({ groupBy: new URL(request.url).searchParams.get('groupBy') ?? 'priority', groups: [] }),
  ),
  http.get(`${API}/projects/:key/issues/:n/chat/thread`, () =>
    HttpResponse.json({ threadId: 0, issueId: 0, archivedAt: null, members: [], recentMessages: [] }),
  ),
  http.get(`${API}/chat/threads/:id/messages`, () => HttpResponse.json(emptyCursor)),
  http.get(`${API}/me/issues`, () => HttpResponse.json(emptyCursor)),
  http.get(`${API}/me/watched-issues`, () => HttpResponse.json(emptyCursor)),
  // 내 작업 탭 줄의 「내 차례」 수 배지(WP-1991) — 기본은 빈 목록.
  http.get(`${API}/me/workflow-turns`, () => HttpResponse.json({ items: [] })),
  http.get(`${API}/me/activity`, () => HttpResponse.json({ items: [], nextCursor: null })),
  // 홈 「내 작업」 위젯의 어제/오늘 한 줄(WP-1484) — 0 요약.
  http.get(`${API}/me/overview/today`, () =>
    HttpResponse.json({ yesterday: '2026-01-01', yesterdayCompleted: 0, yesterdayCompletedWithAi: 0, yesterdayCompletedOnTime: 0, yesterdayCreated: 0, today: '2026-01-02', overdue: 0, oldestOverdueDays: null, dueToday: 0, waiting: 0 }),
  ),
  // 개요 탭 업무 프로파일 카드(WP-1485) — 끝낸 이슈 없음(NONE)으로 깔아 개요를 띄우는 다른 테스트가 모킹 누락으로 깨지지 않게 한다.
  http.get(`${API}/me/work-profile`, () => HttpResponse.json(createEmptyWorkProfile())),
  // 개인 보고(WP-1486) — 설정은 꺼짐 기본값(템플릿 없음·비서 있음, WP-1655 저장 위치 기본 「보고」·내 노트 공간 없음), 「일일 보고 보기」 조회는 보고 없음(204).
  http.get(`${API}/me/report-settings`, () =>
    HttpResponse.json({ dailyEnabled: false, timeOfDay: '09:00', skipEmpty: true, dailyTemplatePageId: null, weeklyTemplatePageId: null,
      dailyTemplatePath: null, weeklyTemplatePath: null, templateRootPageId: null, templateRecreatedAt: null,
      reportsPageId: null, reportLocationPath: ['보고'], spaceId: null, nextRunAt: null, assistantAvailable: true, lastError: null }),
  ),
  http.get(`${API}/me/reports`, () => new HttpResponse(null, { status: 204 })),
  http.get(`${API}/projects`, () => HttpResponse.json(emptyPage)),
  http.get(`${API}/members`, () => HttpResponse.json(emptyPage)),
  http.get(`${API}/drive/spaces`, () => HttpResponse.json([])),
  // 드라이브 사이드바 「공유받은 항목」 개수(WP-1539) — 빈 목록으로 깔아 사이드바를 띄우는 다른 테스트가 모킹 누락으로 깨지지 않게 한다.
  http.get(`${API}/drive/shared-with-me`, () => HttpResponse.json([])),
  // 드라이브 사이드바 「Microsoft 365」 묶음(WP-2992) — 미연결로 깔아 사이드바를 띄우는 테스트가 모킹 누락으로 깨지지 않게 한다.
  http.get(`${API}/drive/m365/libraries`, () => HttpResponse.json({ configured: false, connected: false, accounts: [] })),
  http.get(`${API}/calendars`, () => HttpResponse.json([])),
  ...calendarSettingsBaseHandlers,
  http.get(`${API}/messaging/threads/inbox/unread-count`, () => HttpResponse.json({ count: 0 })),
  http.get(`${API}/notification-settings`, () => HttpResponse.json(defaultNotificationSettings())),
  // 내 권한 코드(WP-3108) — 설정 관리 화면 가드(AdminRoute)와 사이드바가 ADMIN 이 아닌 사용자에게 부른다. 빈 목록(관리 권한 없음)이 기본이고 ADMIN 은 부르지 않는다.
  http.get(`${API}/auth/me/permissions`, () => HttpResponse.json([])),
  // versions(WP-888): 이슈 상세·목록 필터·타임라인이 늘 부른다 — 빈 목록이면 칸·필터·레인이 숨는다(E2E setupAuthMocks 와 같음).
  // issue-templates(WP-2310): 프로젝트 설정 「이슈 템플릿」 절이 늘 부른다 — 설정 화면을 띄우는 다른 테스트가 모킹 누락으로 깨지지 않게 빈 목록을 깐다.
  ...['cycles', 'cycles/progress', 'types', 'milestones', 'labels', 'members', 'saved-views', 'components', 'versions', 'issue-templates'].map((sub) =>
    http.get(`${API}/projects/:key/${sub}`, () => HttpResponse.json([])),
  ),
  // 사이클 완료 창의 완료 후보(WP-2497) — 창을 여는 다른 테스트가 모킹 누락으로 깨지지 않게 후보 없음을 깐다.
  http.get(`${API}/projects/:key/cycles/:id/complete-candidates`, () => HttpResponse.json({ total: 0, items: [] })),
  // 워크플로우 탭 가시성은 프로젝트 화면에서 확인한다 — 기본은 등록된 정의 없음.
  http.get(`${API}/projects/:id/workflows`, () => HttpResponse.json([])),
  // 이슈의 워크플로우 실행(WP-1989) — 이슈 상세 레일이 늘 부른다. 기본은 실행 없음(켜지지 않은 프로젝트 = 카드 없음).
  http.get(`${API}/issues/:id/workflow`, () => HttpResponse.json(NO_ISSUE_WORKFLOW_RUN)),
  // 프로젝트 설정 「리포트」의 정기 리포트 줄(WP-1483, WP-1654 위치 필드) — 서버 기본값(꺼짐·매주·월요일·09:00, 템플릿 없음, 기본 저장 위치 「리포트」, 읽기 전용).
  // 설정 화면을 띄우는 다른 테스트가 모킹 누락으로 깨지지 않게 깐다. 줄 자체의 판정은 ReportSettings.test.tsx.
  http.get(`${API}/projects/:key/report-settings`, () =>
    HttpResponse.json({ enabled: false, cadence: 'WEEKLY', weekday: 'MONDAY', timeOfDay: '09:00', templatePageId: null, nextRunAt: null, canManage: false,
      noteSpaceId: null, templateRootPageId: null, templatePath: [], templateRecreatedAt: null, reportLocationPageId: null, reportLocationPath: ['리포트'] }),
  ),
  http.get(`${API}/projects/:key/issues/:n/cycles`, () => HttpResponse.json([])),
  http.get(`${API}/projects/:key/issues/:n/drive-links`, () => HttpResponse.json([])),
  ...recurrenceBaseHandlers,
  // 이슈 상세 「시간」 절의 작업 기록(WP-2306) — 레일이 늘 부른다. 기본은 기록 없음.
  http.get(`${API}/projects/:key/issues/:n/worklogs`, () => HttpResponse.json([])),
  // 이슈 상세 「개발」 탭의 GitLab 개발 정보(WP-2341) — 활동 섹션이 늘 부른다. 기본은 연결 안 됨(탭 없음).
  http.get(`${API}/projects/:key/issues/:n/development`, () => HttpResponse.json(NOT_CONNECTED_DEVELOPMENT)),
  // 프로젝트 설정 「GitLab 연동」 영역(WP-2343) — 저장소 설정이 늘 부른다. 기본은 연결 안 됨(영역 없음).
  http.get(`${API}/projects/:key/dev-sync`, () => HttpResponse.json(NOT_CONNECTED_DEV_SYNC)),
  http.get(`${API}/mail/accounts/:id/folders`, () => HttpResponse.json([])),
  http.get(`${API}/me/dashboard`, () => HttpResponse.json({ widgets: [], version: 0 })),
  http.get(`${API}/me/mail-summary`, () => HttpResponse.json({ unreadCount: 0, recent: [] })),
  http.get(`${API}/me/messaging-summary`, () =>
    HttpResponse.json({ unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount: 0, recent: [] }),
  ),
  http.get(`${API}/me/priority-items`, () => HttpResponse.json({ items: [] })),
  http.get(`${API}/calendar/events`, () => HttpResponse.json([])),
  http.get(`${API}/calendar/tags`, () => HttpResponse.json([])),
  // 공휴일(WP-3033) — 캘린더 화면이 늘 부른다. 빈 표면 토·일 색만 보인다.
  http.get(`${API}/calendar/holidays`, () => HttpResponse.json([])),
  // 일정 창·상세의 회의록 줄 조회 — 연결 없음이 기본(WP-1701)
  http.get(`${API}/calendar/events/:id/note`, () => HttpResponse.json({ note: null })),
  http.get(`${API}/messaging/channels`, () => HttpResponse.json([])),
  http.get(`${API}/messaging/dms`, () => HttpResponse.json([])),
  http.get(`${API}/me/pinned-views`, () => HttpResponse.json([])),
  // 프로젝트 즐겨찾기(WP-1001) — 기본은 빈 목록. 추가·해제는 성공만 돌려주고, 이관은 받은 key 를 그대로 돌려준다.
  // 토글 뒤 재조회까지 보는 테스트는 상태를 가진 핸들러를 server.use 로 다시 건다.
  http.get(`${API}/me/project-favorites`, () => HttpResponse.json({ projectKeys: [] })),
  http.put(`${API}/me/project-favorites/:key`, () => new HttpResponse(null, { status: 204 })),
  http.delete(`${API}/me/project-favorites/:key`, () => new HttpResponse(null, { status: 204 })),
  http.post(`${API}/me/project-favorites/import`, async ({ request }) => {
    const body = (await request.json()) as { projectKeys: string[] }
    return HttpResponse.json({ projectKeys: [...new Set(body.projectKeys)] })
  }),
  http.get(`${API}/issue-relation-types`, () => HttpResponse.json(defaultRelationTypes())),
  http.get(`${API}/home/sessions`, () => HttpResponse.json({ items: [], nextCursor: null })),
  http.get(`${API}/home/sessions/:id/proposals`, () => HttpResponse.json([])),
  http.get(`${API}/ai/chat/active`, () => HttpResponse.json({ limit: 3, items: [] })),
  http.get(`${API}/users/me/ai-preferences`, () => HttpResponse.json({ suggestionsEnabled: true, memoryEnabled: true, webSearchEnabled: false, webSearchAllowed: true })),
  // WP-3175: 관리자 AI 설정(웹 검색 허용) — 기본은 허용(행이 없으면 허용).
  http.get(`${API}/admin/workspace-ai-settings`, () => HttpResponse.json({ webSearchAllowed: true })),
  // WP-2269: 본문 글자 크기 — 앱 셸의 적용기가 부른다. 기본 보통.
  ...displayPreferencesBaseHandlers,
  http.get(`${API}/users/me/ai-memories`, () => HttpResponse.json({ items: [], limit: 50 })),
  http.get(`${API}/users/me/ai-memories/changes`, () => HttpResponse.json({ items: [], nextCursor: null, count30d: 0 })),
  http.get(`${API}/shared-ai-memories/spaces`, () => HttpResponse.json({ items: [] })),
  // 프로젝트 설정의 「노트 공간」 영역(WP-1480, 소유자에게만) — 기본은 공간 없음(404). 영역을 검증하는 테스트는 자기 응답을 앞에 건다.
  http.get(`${API}/wiki/project-spaces/:key`, () => HttpResponse.json({ message: '노트 공간이 없습니다' }, { status: 404 })),
  http.post(`${API}/ai/suggestions`, () => HttpResponse.json({ items: [], enabled: true })),
  ...wikiOpenHandlers,
  ...wikiStarHandlers,
  http.get(`${API}/wiki/pages/:id/mentions`, () => HttpResponse.json([])),
  http.get(`${API}/wiki/pages/:id/summary`, () =>
    HttpResponse.json({ summary: null, status: 'TOO_SHORT', summaryVersion: null, pageVersion: 1, summarizedAt: null }),
  ),
  http.get(`${API}/wiki/pages/:id/backlinks`, () => HttpResponse.json({ items: [] })),
  // 노트 회의 녹음 칸(WP-3232) — 기본은 녹음 없음·올릴 수 없음
  http.get(`${API}/wiki/pages/:id/recordings`, () => HttpResponse.json({ usable: false, items: [] })),
  // 노트 하단 연결된 일정 패널(WP-1703) — 기본은 이어진 일정 없음
  http.get(`${API}/calendar/notes/:id/events`, () => HttpResponse.json({ items: [] })),
  http.get(`${API}/user-groups`, () => HttpResponse.json({ shared: [], personal: [] })),
  // 아바타 주소 표(WP-1222) — 앱 루트(AvatarsProvider)가 로그인하면 한 번 부른다. 기본은 아무도 아바타가 없다(모두 이니셜).
  http.get(`${API}/users/avatars`, () => HttpResponse.json([])),
  ...boardBaseHandlers,
  http.get(`${API}/notifications/unread-count`, () => HttpResponse.json({ count: 0 })),
  // 앱 링크 판정 설정(WP-1165) — 앱 셸이 한 번 부른다. 공개 호스트 없음(지금 호스트만 본다).
  http.get(`${API}/app-links/config`, () => HttpResponse.json({ appHost: null })),
  // 본문 이슈 키 링크 상태 일괄 조회(WP-2102) — 이슈 키가 있는 화면이 부른다. 기본은 모두 못 보는 키(응답이 비어 링크는 평소 모양).
  http.post(`${API}/app-links/issue-statuses`, () => HttpResponse.json({ items: [] })),
  // 드라이브 공유 링크 카드(WP-1474) — 본문에 /s/sl_… 주소가 있는 화면이 부른다. 기본은 아무것도 드러내지 않는 410(만료·없는 링크).
  http.get(`${API}/app-links/shares/:token`, () => HttpResponse.json({ message: '공유 링크가 만료되었거나 해제되었습니다' }, { status: 410 })),
  http.get(`${API}/notifications`, () => HttpResponse.json([])),
  http.get(`${API}/mail/unread-summary`, () => HttpResponse.json({ workUnread: 0 })),
  // E2E 기본 스텁에는 없어 503 으로 새던 조회(WP-971 에서 발견) — 메일 계정이 없는 사용자로 둔다.
  http.get(`${API}/mail/accounts`, () => HttpResponse.json([])),
  http.get(`${API}/mail/drafts/count`, () => HttpResponse.json({ count: 0 })),
  http.get(`${API}/mail/drafts`, () => HttpResponse.json([])),
  // 메일 서명(WP-1517) — 작성창이 열기 전에 이 조회를 기다린다. 기본은 서명 없음(자동 넣기 없음).
  http.get(`${API}/mail/signature`, () => HttpResponse.json(createMailSignature())),
  // 메일 작성 방식 기본값(WP-1744) — 앱 셸의 작성 상태(MailComposeProvider)가 늘 부른다. 기본은 우측 하단(DOCK).
  ...mailSettingsBaseHandlers,
  // 메일 할 일 제안 배지(WP-2392) — 메일 사이드바가 늘 부른다. 기본은 제안 없음.
  http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json({ items: [], suggestedCount: 0, acceptedCount: 0, doneCount: 0, defaultProjectKey: null })),
  http.post(`${API}/mail/messages/:id/read`, () => new HttpResponse(null, { status: 204 })),
  http.post(`${API}/mail/messages/:id/unread`, () => new HttpResponse(null, { status: 204 })),
]

