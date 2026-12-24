import { type ComponentType, lazy, type ReactNode, Suspense, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'

import { AdminRoute } from './components/AdminRoute'
import { BodyFontSizeApplier } from './components/BodyFontSizeApplier'
import { DriveUploadProvider } from './components/drive/upload/DriveUploadProvider'
import { IssueModuleLayout } from './components/issue/IssueModuleLayout'
import { AppLayout } from './components/layout/AppLayout'
import { PageLoader } from './components/layout/PageLoader'
import { ProtectedRoute } from './components/ProtectedRoute'
import { RouteErrorBoundary } from './components/RouteErrorBoundary'
import { AvatarsProvider } from './components/users/AvatarsProvider'
import { WikiSharePublicViewContext } from './components/wiki/wikiSharePublicView'
import { useAuth } from './hooks/useAuth'
import { useRouteDocumentTitle } from './hooks/useDocumentTitle'
import { useIsMobile } from './hooks/useIsMobile'
import { AUTH_FLAG_KEY } from './lib/auth/sessionFlag'
import { afterInitialRefresh } from './lib/authBoot'
import { preloadableLazy } from './lib/preloadableLazy'
import { type Preload, type RoutePreloadKey, startInitialRoutePreloadsIfSignedIn } from './lib/routePreloads'
import { safeLocalStorage } from './lib/safeLocalStorage'

// 페이지는 라우트 진입 시점에만 로드해 초기 번들을 가볍게 유지한다.
const LoginPage = lazy(() => import('./pages/LoginPage'))
const SignupPage = lazy(() => import('./pages/SignupPage'))
const SsoCompletePage = lazy(() => import('./pages/SsoCompletePage'))
// WP-2104: 첫 주소 미리 받기 대상은 preloadableLazy 로 선언 — 미리 받은 모듈을 Suspense 멈춤 없이 그린다.
const [HomePage, loadHomePage] = preloadableLazy(() => import('./pages/HomePage'))
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'))
const [UserListPage, loadUserListPage] = preloadableLazy(() => import('./pages/admin/UserListPage'))
const UserDetailPage = lazy(() => import('./pages/admin/UserDetailPage'))
const [RoleListPage, loadRoleListPage] = preloadableLazy(() => import('./pages/admin/RoleListPage'))
const SsoSettingsPage = lazy(() => import('./pages/admin/SsoSettingsPage'))
const HolidaySettingsPage = lazy(() => import('./pages/admin/HolidaySettingsPage'))
const RoleDetailPage = lazy(() => import('./pages/admin/RoleDetailPage'))
const [AuditLogListPage, loadAuditLogListPage] = preloadableLazy(() => import('./pages/admin/AuditLogListPage'))
const HelpMetricsPage = lazy(() => import('./pages/admin/HelpMetricsPage'))
const AiStatusOverviewPage = lazy(() => import('./pages/admin/aiStatus/AiStatusOverviewPage'))
const AiStatusHistoryPage = lazy(() => import('./pages/admin/aiStatus/AiStatusHistoryPage'))
const [AgentManagementPage, loadAgentManagementPage] = preloadableLazy(() => import('./pages/admin/AgentManagementPage'))
const AgentDetailPage = lazy(() => import('./pages/admin/AgentDetailPage'))
const [ProjectListPage, loadProjectListPage] = preloadableLazy(() => import('./pages/projects/ProjectListPage'))
const [ProjectDetailPage, loadProjectIssuesPage] = preloadableLazy(() => import('./pages/projects/ProjectDetailPage'))
const [ProjectTabsLayout, loadProjectTabsLayout] = preloadableLazy(
  () => import('./pages/projects/tabs/ProjectTabsLayout'),
  'ProjectTabsLayout',
)
const ProjectOverviewTab = lazy(() => import('./pages/projects/tabs/ProjectOverviewTab'))
const ProjectNotesTab = lazy(() => import('./pages/projects/tabs/ProjectNotesTab'))
const ProjectSettingsPage = lazy(() => import('./pages/projects/ProjectSettingsPage'))
const CyclesPage = lazy(() => import('./pages/projects/CyclesPage'))
const [WorkflowTab, loadWorkflowTab] = preloadableLazy(() => import('./pages/projects/workflow/WorkflowTab'))
const TimelinePage = lazy(() => import('./pages/projects/timeline/TimelinePage'))
const VersionsPage = lazy(() => import('./pages/projects/versions/VersionsPage'))
const VersionDetailPage = lazy(() => import('./pages/projects/versions/VersionDetailPage'))
const CycleDetailPage = lazy(() => import('./pages/projects/cycles/CycleDetailPage'))
// 이슈 상세 — 화면과 첫 주소 미리 받기가 같은 로더를 써 모듈이 한 번만 받아진다(WP-2074)
const [IssueDetailPage, loadIssueDetailPage] = preloadableLazy(() => import('./pages/projects/IssueDetailPage'))
const MyTasksPage = lazy(() => import('./pages/me/MyTasksPage'))
const MyTasksIndexRedirect = lazy(() => import('./pages/me/MyTasksIndexRedirect'))
// WP-3218: 첫 주소 미리 받기 대상이라 preloadableLazy 로 선언
const [AiDelegatedTasksPage, loadAiDelegatedTasksPage] = preloadableLazy(() => import('./pages/me/AiDelegatedTasksPage'))
const [AllIssuesPage, loadAllIssuesPage] = preloadableLazy(() => import('./pages/issues/AllIssuesPage'))
const SavedViewOpenPage = lazy(() => import('./pages/views/SavedViewOpenPage'))
const [ChatModuleLayout, loadChatLayout] = preloadableLazy(
  () => import('./components/chat/ChatModuleLayout'),
  'ChatModuleLayout',
)
const [ChannelListPage, loadChatList] = preloadableLazy(() => import('./pages/chat/ChannelListPage'))
// 채널·DM 대화 화면 — 첫 주소 미리 받기 표(WP-3213)에 넣어 Suspense 멈춤 없이 바로 그리려 preloadableLazy 로 선언한다
const [ChannelPage, loadChatChannel] = preloadableLazy(() => import('./pages/chat/ChannelPage'))
const [DmPage, loadChatDm] = preloadableLazy(() => import('./pages/chat/DmPage'))
const NewMessagePage = lazy(() => import('./pages/chat/NewMessagePage'))
const SelfDmRedirect = lazy(() => import('./pages/chat/SelfDmRedirect'))
const ThreadsInboxPage = lazy(() => import('./pages/chat/ThreadsInboxPage'))
const [DriveModuleLayout, loadDriveLayout] = preloadableLazy(
  () => import('./components/drive/DriveModuleLayout'),
  'DriveModuleLayout',
)
// 파일 화면 — 드라이브 루트·공간 첫 주소에서 인증과 나란히 미리 받는다(WP-3211)
const [DrivePage, loadDrivePage] = preloadableLazy(() => import('./pages/drive/DrivePage'), 'DrivePage')
const [DriveIndexRedirect, loadDriveIndex] = preloadableLazy(
  () => import('./pages/drive/DriveIndexRedirect'),
  'DriveIndexRedirect',
)
// 공개 공유 링크 다운로드 랜딩 — 인증 없이 접근 가능.
const ShareLinkPage = lazy(() => import('./pages/drive/ShareLinkPage'))
// WP-1539: 드라이브 「공유받은 항목」 — 내가 연 사내 공유 링크 목록
const DriveSharedFolderView = lazy(() =>
  import('./pages/drive/DriveSharedFolderView').then((m) => ({ default: m.DriveSharedFolderView })),
)
const DriveSharedWithMeView = lazy(() =>
  import('./pages/drive/DriveSharedWithMeView').then((m) => ({ default: m.DriveSharedWithMeView })),
)
// WP-1698: 드라이브 「별표」 — 내가 별표한 파일·폴더 모아 보기
const DriveStarredView = lazy(() =>
  import('./pages/drive/DriveStarredView').then((m) => ({ default: m.DriveStarredView })),
)
// WP-2992: Microsoft 365 — SharePoint·Teams 문서 라이브러리 화면.
const DriveM365LibraryView = lazy(() =>
  import('./pages/drive/DriveM365LibraryView').then((m) => ({ default: m.DriveM365LibraryView })),
)
const DriveM365FileLink = lazy(() =>
  import('./pages/drive/DriveM365FileLink').then((m) => ({ default: m.DriveM365FileLink })),
)
// WP-1699: 최근 — 내가 열거나 올린 파일 목록.
const DriveRecentView = lazy(() =>
  import('./pages/drive/DriveRecentView').then((m) => ({ default: m.DriveRecentView })),
)
// #80: 가상 첨부 뷰 — 이슈/메시지 업로드 파일 크로스링크.
const DriveAttachmentsView = lazy(() =>
  import('./pages/drive/DriveAttachmentsView').then((m) => ({ default: m.DriveAttachmentsView })),
)

const [WikiModuleLayout, loadWikiLayout] = preloadableLazy(
  () => import('./components/wiki/WikiModuleLayout'),
  'WikiModuleLayout',
)
// WP-3208: 노트 첫 진입에서 화면 청크를 인증과 나란히 받도록 preloadableLazy 로 선언한다.
const [WikiPage, loadWikiPage] = preloadableLazy(() => import('./pages/wiki/WikiPage'), 'WikiPage')
// WP-579 공유 링크 화면 — 노트 사이드바 없이 링크로 볼 수 있는 페이지만. 외부 보기는 로그인 없이.
const WikiSharePage = lazy(() => import('./pages/wiki/WikiSharePage').then((m) => ({ default: m.WikiSharePage })))
const WikiRecentView = lazy(() => import('./pages/wiki/WikiRecentView').then((m) => ({ default: m.WikiRecentView })))
const WikiStarredView = lazy(() => import('./pages/wiki/WikiStarredView').then((m) => ({ default: m.WikiStarredView })))
// WP-579 노트 알림 입구 — 멤버면 노트로, 공유 대상이면 공유 화면으로 보낸다.
const WikiOpenPage = lazy(() => import('./pages/wiki/WikiOpenPage').then((m) => ({ default: m.WikiOpenPage })))
// 회의록 근거 주소 입구(WP-3234).
const WikiRecordingOpenPage = lazy(() =>
  import('./pages/wiki/WikiRecordingOpenPage').then((m) => ({ default: m.WikiRecordingOpenPage })),
)
const WikiPublicSharePage = lazy(() =>
  import('./pages/wiki/WikiPublicSharePage').then((m) => ({ default: m.WikiPublicSharePage })),
)

/**
 * 노트 공유 링크 입구(WP-579) — 로그인 상태면 앱 셸(AppLayout) 안에서 공유 화면을, 아니면 외부 보기를 그린다.
 * 로그인했어도 링크의 워크스페이스 멤버가 아니고 외부 링크면(공유 화면이 링크 열기 응답으로 알려 옴) 앱 셸 밖 외부 보기로 바꾼다.
 */
function WikiShareGate() {
  const { isLoading, isAuthenticated } = useAuth()
  const { token = '' } = useParams()
  // 외부 보기로 바꾼 토큰 — 같은 링크의 하위 페이지로 옮겨도 유지하고, 다른 링크(토큰)로 가면 다시 판정한다.
  const [publicToken, setPublicToken] = useState<string | null>(null)
  if (isLoading) return <PageLoader />
  if (!isAuthenticated || publicToken === token) return <WikiPublicSharePage />
  return (
    <WikiSharePublicViewContext.Provider value={setPublicToken}>
      <AppLayout />
    </WikiSharePublicViewContext.Provider>
  )
}
const [WikiIndexRedirect, loadWikiIndex] = preloadableLazy(
  () => import('./pages/wiki/WikiIndexRedirect'),
  'WikiIndexRedirect',
)
// 결재(WP-3194) — 첫 주소 미리 받기 없이 일반 lazy.
const ApprovalModuleLayout = lazy(() =>
  import('./components/approval-app/ApprovalModuleLayout').then((m) => ({ default: m.ApprovalModuleLayout })),
)
const ApprovalBoxPage = lazy(() => import('./pages/approval/ApprovalBoxPage').then((m) => ({ default: m.ApprovalBoxPage })))
const ApprovalComposePage = lazy(() =>
  import('./pages/approval/ApprovalComposePage').then((m) => ({ default: m.ApprovalComposePage })),
)
const ApprovalDocumentPage = lazy(() =>
  import('./pages/approval/ApprovalDocumentPage').then((m) => ({ default: m.ApprovalDocumentPage })),
)
// 게시판(WP-3158) — 화면은 모두 named export. 첫 주소 미리 받기 대상(레이아웃·글 목록)만 preloadableLazy.
const [BoardModuleLayout, loadBoardLayout] = preloadableLazy(
  () => import('./components/board-app/BoardModuleLayout'),
  'BoardModuleLayout',
)
const [BoardPostListPage, loadBoardList] = preloadableLazy(
  () => import('./pages/board/BoardPostListPage'),
  'BoardPostListPage',
)
const BoardHomePage = lazy(() => import('./pages/board/BoardHomePage').then((m) => ({ default: m.BoardHomePage })))
const BoardRecentPage = lazy(() => import('./pages/board/BoardRecentPage').then((m) => ({ default: m.BoardRecentPage })))
const BoardBookmarksPage = lazy(() =>
  import('./pages/board/BoardBookmarksPage').then((m) => ({ default: m.BoardBookmarksPage })),
)
const BoardMustReadPage = lazy(() =>
  import('./pages/board/BoardMustReadPage').then((m) => ({ default: m.BoardMustReadPage })),
)
const BoardCreatePage = lazy(() => import('./pages/board/BoardCreatePage').then((m) => ({ default: m.BoardCreatePage })))
const BoardSettingsPage = lazy(() =>
  import('./pages/board/BoardSettingsPage').then((m) => ({ default: m.BoardSettingsPage })),
)
// AI 초안 목록·글쓰기(WP-3169)
const BoardDraftsPage = lazy(() => import('./pages/board/BoardDraftsPage').then((m) => ({ default: m.BoardDraftsPage })))
const BoardDraftEditorPage = lazy(() =>
  import('./pages/board/BoardDraftEditorPage').then((m) => ({ default: m.BoardDraftEditorPage })),
)
const BoardPostPage = lazy(() => import('./pages/board/BoardPostPage').then((m) => ({ default: m.BoardPostPage })))
const BoardPostEditorPage = lazy(() =>
  import('./pages/board/BoardPostEditorPage').then((m) => ({ default: m.BoardPostEditorPage })),
)
// WP-3217: 연락처 화면은 첫 주소 미리 받기 표 대상이라 preloadableLazy 로 선언한다(인증과 나란히 받고 Suspense 멈춤 없이 그린다).
const [ContactModuleLayout, loadContactsLayout] = preloadableLazy(
  () => import('./components/contacts/ContactModuleLayout'),
  'ContactModuleLayout',
)
const [ContactsPage, loadContactsPage] = preloadableLazy(
  () => import('./pages/contacts/ContactsPage'),
  'ContactsPage',
)
// WP-3215: 캘린더도 첫 주소 미리 받기 대상 — 레이아웃 → 페이지 청크를 차례로 받느라 페이지 조회가 늦게 나가 LCP 가 6초를 넘었다.
const [CalendarModuleLayout, loadCalendarLayout] = preloadableLazy(
  () => import('./components/calendar/CalendarModuleLayout'),
  'CalendarModuleLayout',
)
const [CalendarPage, loadCalendarPage] = preloadableLazy(
  () => import('./pages/calendar/CalendarPage'),
  'CalendarPage',
)
const [MailModuleLayout, loadMailLayout] = preloadableLazy(
  () => import('./components/mail/MailModuleLayout'),
  'MailModuleLayout',
)
// 메일 작성 새 창(WP-1535) — 앱 셸 없이 작성창만 그리는 독립 창.
const MailComposeWindowPage = lazy(() => import('./pages/mail/MailComposeWindowPage'))
// Claude 앱 연결 동의 화면(WP-1686) — ProtectedRoute 안·AppLayout 밖.
const OAuthConsentPage = lazy(() => import('./pages/oauth/OAuthConsentPage'))
const [MailInboxPage, loadMailInbox] = preloadableLazy(() => import('./pages/mail/MailInboxPage'), 'MailInboxPage')
const M365CallbackPage = lazy(() => import('./pages/oauth/M365CallbackPage'))
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'))
const AppsPage = lazy(() => import('./pages/apps/AppsPage'))
const TabEditPage = lazy(() => import('./pages/apps/TabEditPage'))
// 알림 탭으로 새 창이 열릴 때의 진입점 — 미인증도 접근 가능(로그인 후 목적지로 복귀).
const PushOpenPage = lazy(() => import('./pages/PushOpenPage'))
const ProfileSettingsPage = lazy(() => import('./pages/settings/ProfileSettingsPage'))
const MailSettingsPage = lazy(() => import('./pages/settings/MailSettingsPage'))
const DisplaySettingsPage = lazy(() => import('./pages/settings/DisplaySettingsPage'))
const NotificationSettingsPage = lazy(() => import('./pages/settings/NotificationSettingsPage'))
const AssistantSettingsPage = lazy(() => import('./pages/settings/AssistantSettingsPage'))
const TokenSettingsPage = lazy(() => import('./pages/settings/TokenSettingsPage'))
const MySharesPage = lazy(() => import('./pages/settings/MySharesPage'))
const WikiSharingPage = lazy(() => import('./pages/admin/WikiSharingPage'))
const WorkAppSettingsPage = lazy(() => import('./pages/settings/apps/WorkAppSettingsPage'))
const ApprovalAppSettingsPage = lazy(() => import('./pages/settings/apps/ApprovalAppSettingsPage'))
const ApprovalFormEditPage = lazy(() => import('./pages/settings/apps/ApprovalFormEditPage'))
const [SettingsModuleLayout, loadSettingsLayout] = preloadableLazy(
  () => import('./components/layout/SettingsModuleLayout'),
  'SettingsModuleLayout',
)

// 모바일(<lg)에선 모듈 루트가 "사이드바 목록" 화면이므로 인덱스 리다이렉트를 건너뛴다(WP-124).
function DesktopOnly({ children }: { children: ReactNode }) {
  return useIsMobile() ? null : <>{children}</>
}

// 모바일 전용 화면(앱 목록·탭바 순서 편집) 가드 — 데스크톱엔 해당 화면이 없으므로 홈으로 되돌린다(WP-126).
function MobileOnly({ children }: { children: ReactNode }) {
  return useIsMobile() ? <>{children}</> : <Navigate to="/" replace />
}

// 구 /admin/* 딥링크를 /settings/* 로 치환 리다이렉트(하위경로·쿼리 보존).
function AdminRedirect() {
  const { pathname, search } = useLocation()
  const target = pathname.replace(/^\/admin/, '/settings') + search
  return <Navigate to={target} replace />
}

// 채널/DM 화면은 채널 id 마다 새로 마운트한다(WP-418). key 없이 재사용하면 AI 유령 버블·캐치업 카드 열림/닫힘·진입 시점 스냅샷 같은
// 채널별 상태가 다음 채널로 넘어가, 화면·훅마다 채널 전환 리셋을 손수 둬야 했다(하나라도 빠지면 이전 채널 상태가 샌다).
// 라우트 파라미터 값을 key 로 Page 를 그린다 — 채널·DM 라우트가 같은 래퍼를 쓴다.
function KeyedByParam({ component: Page, param }: { component: ComponentType; param: string }) {
  const params = useParams()
  return <Page key={params[param]} />
}

/** 주소별 기본 탭 제목(화면 이름)을 맞춘다 — 항목 화면은 useDocumentTitle 로 덮는다(WP-814). */
function RouteDocumentTitle() {
  useRouteDocumentTitle()
  return null
}

// 로그인 흔적(AUTH_FLAG_KEY)이 있는지 — 없으면 곧 로그인 화면이라 청크를 미리 받지 않는다.
// 흔적은 refresh 가 거절돼야 지워지므로 세션이 이미 만료된 사람도 한 번은 미리 받는다 — 로그인으로 가며 버리는 청크 몇 개라 감수한다.
function hasSessionHint(): boolean {
  try {
    return !!safeLocalStorage()?.getItem(AUTH_FLAG_KEY)
  } catch {
    // 읽기 자체의 예외(저장소 접근 오류)는 흔적 없음으로 본다
    return false
  }
}

/**
 * WP-2021: 첫 주소의 페이지 청크를 인증을 기다리지 않고 미리 받는다 — App 이 그려진 뒤 부르지만, 실제로 받기는 문서당 한 번뿐이다(startInitialRoutePreloads).
 * 로더는 위 preloadableLazy 선언이 돌려준 것이라 모듈이 한 번만 내려받아지고, 받은 화면은 Suspense 멈춤 없이 그려진다(WP-2104). 로그인 흔적이 없으면 아무것도 하지 않는다.
 * 관리자가 아닌 사용자가 관리 주소로 들어오면 청크만 받고 버린다 — 화면은 AdminRoute 가 막는다(WP-2080).
 */
function preloadInitialRoute(): (() => void) | undefined {
  if (!hasSessionHint()) return undefined
  const loaders: Record<RoutePreloadKey, Preload> = {
    projectTabs: loadProjectTabsLayout,
    projectWorkflow: loadWorkflowTab,
    projectIssues: loadProjectIssuesPage,
    projectList: loadProjectListPage,
    allIssues: loadAllIssuesPage,
    issueDetail: loadIssueDetailPage,
    aiTasks: loadAiDelegatedTasksPage,
    home: loadHomePage,
    // 연락처 화면 청크(WP-3217) — 첫 주소가 /contacts 면 목록 조회와 나란히 받는다.
    contactsLayout: loadContactsLayout,
    contactsPage: loadContactsPage,
    mailLayout: loadMailLayout,
    mailInbox: loadMailInbox,
    chatLayout: loadChatLayout,
    chatList: loadChatList,
    chatChannel: loadChatChannel,
    chatDm: loadChatDm,
    wikiLayout: loadWikiLayout,
    wikiIndex: loadWikiIndex,
    wikiPage: loadWikiPage,
    driveLayout: loadDriveLayout,
    driveIndex: loadDriveIndex,
    drivePage: loadDrivePage,
    calendarLayout: loadCalendarLayout,
    calendarPage: loadCalendarPage,
    settingsLayout: loadSettingsLayout,
    adminUsers: loadUserListPage,
    adminAuditLogs: loadAuditLogListPage,
    adminRoles: loadRoleListPage,
    adminAgents: loadAgentManagementPage,
    boardLayout: loadBoardLayout,
    boardList: loadBoardList,
  }
  // WP-2087: 첫 refresh 가 끝난 뒤에 시작한다(안전망 3초) — 취소 함수를 돌려준다.
  // 콜백이 돌 때 로그인 흔적·현재 주소를 다시 확인한다 — refresh 가 거절돼 로그인 화면으로 간 사람에게는 받지 않는다.
  return afterInitialRefresh(() => startInitialRoutePreloadsIfSignedIn(loaders, hasSessionHint))
}

export default function App() {
  // 첫 주소 청크 미리 받기는 첫 그리기 뒤로 미룬다 — 그리기 전에 부르면 청크가 먼저 도착해 실행되며 첫 long task 가 길어져
  // 첫 페인트·인증 요청이 밀렸다(운영 빌드 메일 LCP 360 → 428ms). 효과는 그린 뒤에 돌고, users/me 등이 오가는 동안 청크를 받는다.
  // WP-2087: 시작 시점은 거기에 더해 「첫 refresh 가 끝나고 그 동기 구간의 요청(상세 미리 요청·users/me)이 나간 다음 작업」이다
  // (authBoot 가 setTimeout 0 으로 미룬다) — HTTP/1.1 에서 183개 청크가 이 요청들을 줄 세워 상세 요청이 FCP 뒤 803ms 였다.
  useEffect(() => preloadInitialRoute(), [])

  return (
    <RouteErrorBoundary>
      {/* 아바타 주소 표(WP-1222) — 로그인한 동안 한 번 받아 모든 아바타가 userId 로 찾는다. */}
      <AvatarsProvider>
        {/* WP-1534: 드라이브 업로드 큐 — 공유 링크 입구(WikiShareGate)가 AppLayout 을 따로 마운트해도 업로드가 끊기지 않게 셸보다 한 단계 위. */}
        <DriveUploadProvider>
        <RouteDocumentTitle />
        {/* WP-2269: 개인 설정 본문 글자 크기를 html CSS 변수로 둔다 — 한 번만. */}
        <BodyFontSizeApplier />
        <Suspense fallback={<PageLoader />}>
          <Routes>
            {/* 공개 라우트 */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignupPage />} />
            {/* WP-48 SSO 완료 착지 — 토큰 없이 도착하므로 ProtectedRoute 밖 */}
            <Route path="/login/sso/complete" element={<SsoCompletePage />} />
            {/* 공유 링크 다운로드 랜딩 — 인증 불필요 */}
            <Route path="/s/:token" element={<ShareLinkPage />} />
            {/* M365 OAuth 팝업 콜백 — 토큰 없는 팝업이 착지하므로 ProtectedRoute 밖 공개 라우트 */}
            <Route path="/oauth/m365/callback" element={<M365CallbackPage />} />
            {/* 알림 탭 진입점 — 공개 라우트(미로그인이면 목적지를 저장하고 로그인으로) */}
            <Route path="/push-open" element={<PushOpenPage />} />
            {/* 노트 공유 링크(WP-579) — 로그인했으면 앱 셸 안 공유 화면, 아니면 외부 보기(외부 링크) 또는 로그인으로.
                스페이스 밖 사람이 여는 화면이라 노트 사이드바(모듈 레이아웃) 밖에 둔다. */}
            <Route path="/wiki/share/:token" element={<WikiShareGate />}>
              <Route index element={<WikiSharePage />} />
              <Route path="pages/:pageId" element={<WikiSharePage />} />
            </Route>
            {/* 인증 필요 — ProtectedRoute 가 미인증 시 /login 리다이렉트, 통과 시 AppLayout 렌더 */}
            <Route element={<ProtectedRoute />}>
              {/* 메일 작성 새 창(WP-1535) — 작성창 ↗ 가 여는 독립 브라우저 창. 앱 셸(AppLayout) 밖이라 작성창만 창 전체에 그린다.
                  정적 경로라 mail/:accountId 보다 먼저 맞는다. */}
              <Route path="mail/compose" element={<MailComposeWindowPage />} />
              {/* Claude 앱 연결 동의 화면(WP-1686) — 앱이 연 브라우저가 로그인 뒤 돌아오는 독립 화면이라 앱 셸(AppLayout) 밖에 둔다. */}
              <Route path="oauth/authorize" element={<OAuthConsentPage />} />
              <Route element={<AppLayout />}>
                <Route index element={<HomePage />} />
                {/* 모바일 전용 화면(WP-126) — 알림은 데스크톱 접근 시 홈 + 인박스 Popover 로(페이지 자체 처리), 앱 목록류는 MobileOnly 가 홈으로. */}
                <Route path="notifications" element={<NotificationsPage />} />
                <Route path="apps" element={<MobileOnly><AppsPage /></MobileOnly>} />
                <Route path="apps/tabs" element={<MobileOnly><TabEditPage /></MobileOnly>} />

                {/* 이슈 모듈 — 2차 사이드바(내 태스크 + 프로젝트 목록) 가 감싼다 */}
                <Route element={<IssueModuleLayout />}>
                  {/* 프로젝트 / 이슈 */}
                  {/* /tasks — 작업 모듈 허브. 데스크톱은 기존 진입점으로, 모바일은 IssueModuleLayout 이 rootPath 에서 사이드바 목록을 그려 본문 불필요. */}
                  <Route path="tasks" element={<DesktopOnly><Navigate to="/me/tasks" replace /></DesktopOnly>} />
                  <Route path="projects" element={<ProjectListPage />} />
                  {/* 프로젝트 화면 탭(WP-1477) — 머리줄·탭 줄을 함께 쓰는 개요·이슈(index)·타임라인·사이클·워크플로우·버전. */}
                  <Route path="projects/:key" element={<ProjectTabsLayout />}>
                    <Route index element={<ProjectDetailPage />} />
                    {/* 이슈 탭의 고정 주소(WP-2085) — index 와 같은 화면이되 마지막 탭 복원을 타지 않아 이슈 목록에 늘 머문다. */}
                    <Route path="issues" element={<ProjectDetailPage />} />
                    <Route path="overview" element={<ProjectOverviewTab />} />
                    <Route path="notes" element={<ProjectNotesTab />} />
                    <Route path="notes/:pageId" element={<ProjectNotesTab />} />
                    <Route path="timeline" element={<TimelinePage />} />
                    <Route path="cycles" element={<CyclesPage />} />
                    <Route path="workflow" element={<WorkflowTab />} />
                    <Route path="versions" element={<VersionsPage />} />
                  </Route>
                  {/* 탭이 아닌 프로젝트 하위 화면 — 자기 머리줄을 쓴다. */}
                  <Route path="projects/:key/settings" element={<ProjectSettingsPage />} />
                  <Route path="projects/:key/versions/:versionId" element={<VersionDetailPage />} />
                  <Route path="projects/:key/cycles/:cycleId" element={<CycleDetailPage />} />
                  <Route path="projects/:key/issues/:number" element={<IssueDetailPage />} />

                  {/* 하위호환 — 구버전 경로를 새 탭으로 리다이렉트 */}
                  <Route path="me/watched" element={<Navigate to="/me/tasks/watched" replace />} />

                  {/* 내 작업 — 개요/할당/내가 만든/구독 4탭. 탭 없는 주소는 마지막에 본 탭(없으면 개요)으로(WP-1484) */}
                  <Route path="me/tasks" element={<MyTasksIndexRedirect />} />
                  <Route path="me/tasks/:tab" element={<MyTasksPage />} />

                  {/* AI 위임 작업 — 내가 만든 이슈 중 AI 담당 */}
                  <Route path="me/ai-tasks" element={<AiDelegatedTasksPage />} />

                  {/* 모든 이슈 — 내가 멤버인 모든 프로젝트의 이슈를 한 목록으로(WP-2316) */}
                  <Route path="issues" element={<AllIssuesPage />} />

                  {/* 저장 뷰 열기 — id 만으로 프로젝트 뷰·모든 이슈 뷰의 실제 주소로 보낸다(홈 위젯 링크, WP-2319) */}
                  <Route path="saved-views/:id" element={<SavedViewOpenPage />} />
                </Route>

                {/* 채팅 모듈 — 2차 사이드바(채널 목록) 가 감싼다 */}
                <Route element={<ChatModuleLayout />}>
                  <Route path="chat" element={<ChannelListPage />} />
                  <Route path="chat/new" element={<NewMessagePage />} />
                  <Route path="chat/channels/:id" element={<KeyedByParam component={ChannelPage} param="id" />} />
                  <Route path="chat/threads/inbox" element={<ThreadsInboxPage />} />
                  <Route path="chat/dms/self" element={<SelfDmRedirect />} />
                  <Route path="chat/dms/:id" element={<KeyedByParam component={DmPage} param="id" />} />
                </Route>

                {/* 드라이브 모듈 — 2차 사이드바(공간 목록) 가 감싼다 */}
                <Route element={<DriveModuleLayout />}>
                  <Route path="drive" element={<DesktopOnly><DriveIndexRedirect /></DesktopOnly>} />
                  <Route path="drive/spaces/:spaceId" element={<DrivePage />} />
                  {/* #80: 가상 첨부 뷰 — 이슈/메시지 업로드 파일 크로스링크 */}
                  <Route path="drive/attachments" element={<DriveAttachmentsView />} />
                  {/* WP-1698: 별표 — 내가 별표한 파일·폴더를 공간과 상관없이 모아 본다 */}
                  <Route path="drive/starred" element={<DriveStarredView />} />
                  {/* WP-1699: 최근 — 내가 열거나 올린 파일을 공간을 가로질러 최근 순으로 */}
                  <Route path="drive/recent" element={<DriveRecentView />} />
                  {/* WP-1539: 공유받은 항목 — 사내 공유 링크로 연 파일을 다시 찾는다 */}
                  <Route path="drive/shared" element={<DriveSharedWithMeView />} />
                  <Route path="drive/shared/:shareLinkId" element={<DriveSharedFolderView />} />
                  {/* WP-2992: Microsoft 365 — SharePoint·Teams 문서 라이브러리를 읽기 전용으로 */}
                  <Route path="drive/m365/drives/:driveId" element={<DriveM365LibraryView />} />
                  <Route path="drive/m365/drives/:driveId/items/:itemId" element={<DriveM365LibraryView />} />
                  <Route path="drive/m365/drives/:driveId/files/:itemId" element={<DriveM365FileLink />} />
                </Route>

                {/* 노트 알림 입구(WP-579) — 갈 곳을 정해 바로 넘기므로 노트 사이드바(모듈 레이아웃) 밖에 둔다. */}
                <Route path="wiki/open/:pageId" element={<WikiOpenPage />} />
                <Route path="wiki/recordings/:recordingId" element={<WikiRecordingOpenPage />} />

                {/* 위키 모듈 — 2차 사이드바(스페이스/페이지 트리) 가 감싼다 */}
                <Route element={<WikiModuleLayout />}>
                  <Route path="wiki" element={<DesktopOnly><WikiIndexRedirect /></DesktopOnly>} />
                  {/* 노트 「최근」(WP-1764) — 모바일에서도 열려야 하니 DesktopOnly 로 감싸지 않는다. */}
                  <Route path="wiki/recent" element={<WikiRecentView />} />
                  <Route path="wiki/starred" element={<WikiStarredView />} />
                  <Route path="wiki/spaces/:spaceId" element={<WikiPage />} />
                  <Route path="wiki/spaces/:spaceId/pages/:pageId" element={<WikiPage />} />
                </Route>

                {/* 결재 모듈(WP-3194) — 고정 경로 new·documents/:id 가 :box 보다 먼저 맞는다. 새 기안과 고치기는 한 화면이다(WP-3193). */}
                <Route element={<ApprovalModuleLayout />}>
                  <Route path="approval" element={<Navigate to="/approval/pending" replace />} />
                  <Route path="approval/new" element={<ApprovalComposePage />} />
                  <Route path="approval/documents/:id/edit" element={<ApprovalComposePage />} />
                  <Route path="approval/documents/:id" element={<ApprovalDocumentPage />} />
                  <Route path="approval/:box" element={<ApprovalBoxPage />} />
                </Route>

                {/* 게시판 모듈(WP-3158) — 고정 경로(must-read·drafts·recent·bookmarks·new·posts)는 :boardId 보다 먼저 맞는다. */}
                <Route element={<BoardModuleLayout />}>
                  <Route path="board" element={<BoardHomePage />} />
                  <Route path="board/must-read" element={<BoardMustReadPage />} />
                  <Route path="board/drafts" element={<BoardDraftsPage />} />
                  <Route path="board/drafts/:draftId" element={<BoardDraftEditorPage />} />
                  <Route path="board/recent" element={<BoardRecentPage />} />
                  <Route path="board/bookmarks" element={<BoardBookmarksPage />} />
                  <Route path="board/new" element={<BoardCreatePage />} />
                  <Route path="board/:boardId" element={<BoardPostListPage />} />
                  <Route path="board/:boardId/settings" element={<BoardSettingsPage />} />
                  <Route path="board/:boardId/write" element={<BoardPostEditorPage />} />
                  <Route path="board/posts/:postId" element={<BoardPostPage />} />
                  <Route path="board/posts/:postId/edit" element={<BoardPostEditorPage />} />
                </Route>

                {/* 연락처 모듈 — 통합 디렉토리(읽기 전용) */}
                <Route element={<ContactModuleLayout />}>
                  <Route path="contacts" element={<ContactsPage />} />
                </Route>

                {/* 캘린더 모듈 */}
                <Route element={<CalendarModuleLayout />}>
                  <Route path="calendar" element={<CalendarPage />} />
                </Route>

                {/* 메일 모듈 — 받은편지함 동기화·읽기(읽기 전용). accountId 미지정 시 첫 계정으로 */}
                <Route element={<MailModuleLayout />}>
                  <Route path="mail" element={<MailInboxPage />} />
                  <Route path="mail/:accountId" element={<MailInboxPage />} />
                </Route>

                {/* 설정 모듈 — 2차 사이드바(개인/관리) 가 감싼다 */}
                <Route element={<SettingsModuleLayout />}>
                  {/* 개인 설정 — 전체 로그인 사용자 */}
                  <Route path="settings" element={<DesktopOnly><Navigate to="/settings/profile" replace /></DesktopOnly>} />
                  <Route path="settings/profile" element={<ProfileSettingsPage />} />
                  <Route path="settings/mail" element={<MailSettingsPage />} />
                  <Route path="settings/display" element={<DisplaySettingsPage />} />
                  <Route path="settings/notifications" element={<NotificationSettingsPage />} />
                  <Route path="settings/assistant" element={<AssistantSettingsPage />} />
                  <Route path="settings/tokens" element={<TokenSettingsPage />} />
                  <Route path="settings/my-shares" element={<MySharesPage />} />

                  {/* 워크스페이스 관리 — AdminRoute 가 ADMIN 역할이거나 화면별 권한(lib/adminAccess 표)이 있을 때 통과, 아니면 「권한 없음」 안내(WP-3108) */}
                  <Route element={<AdminRoute />}>
                    <Route path="settings/users" element={<UserListPage />} />
                    <Route path="settings/users/:id" element={<UserDetailPage />} />
                    <Route path="settings/roles" element={<RoleListPage />} />
                    <Route path="settings/roles/:id" element={<RoleDetailPage />} />
                    <Route path="settings/sso" element={<SsoSettingsPage />} />
                    {/* WP-3037 회사 휴무일 */}
                    <Route path="settings/holidays" element={<HolidaySettingsPage />} />
                    {/* 앱 설정(WP-887) — 앱마다 한 화면. 옛 노트 공유 주소의 리다이렉트는 아래 「호환 리다이렉트」에 있다. */}
                    <Route path="settings/apps/work" element={<WorkAppSettingsPage />} />
                    <Route path="settings/apps/wiki" element={<WikiSharingPage />} />
                    {/* WP-3192 결재 양식 관리 — 목록과 편집 화면(forms/new·forms/:id) */}
                    <Route path="settings/apps/approval" element={<ApprovalAppSettingsPage />} />
                    <Route path="settings/apps/approval/forms/new" element={<ApprovalFormEditPage />} />
                    <Route path="settings/apps/approval/forms/:id" element={<ApprovalFormEditPage />} />
                    <Route path="settings/audit-logs" element={<AuditLogListPage />} />
                    <Route path="settings/help-metrics" element={<HelpMetricsPage />} />
                    <Route path="settings/ai-status" element={<AiStatusOverviewPage />} />
                    <Route path="settings/ai-status/history" element={<AiStatusHistoryPage />} />
                    {/* 에이전트(WP-1281·1451) — 한 화면 네 탭 [목록 | 실행 환경 | 계정 | 설정] + 상세 페이지. locations·accounts·settings 는 정적 경로라 :id 보다 먼저 맞는다. */}
                    <Route path="settings/agents" element={<AgentManagementPage />} />
                    <Route path="settings/agents/locations" element={<AgentManagementPage />} />
                    <Route path="settings/agents/accounts" element={<AgentManagementPage />} />
                    <Route path="settings/agents/settings" element={<AgentManagementPage />} />
                    <Route path="settings/agents/:id" element={<AgentDetailPage />} />
                  </Route>
                </Route>

                {/* 호환 리다이렉트 — 구 경로 흡수 */}
                <Route path="profile" element={<Navigate to="/settings/profile" replace />} />
                {/* 관리 화면의 옛 주소 — 리다이렉트 자체는 가드가 필요 없고 도착지 화면이 AdminRoute 로 가드한다(WP-3108). */}
                <Route path="settings/wiki-sharing" element={<Navigate to="/settings/apps/wiki" replace />} />
                <Route path="settings/agent-locations" element={<Navigate to="/settings/agents/locations" replace />} />
                {/* WP-3397 「AI 정책」 화면은 에이전트 화면의 설정 탭으로 옮겼다 */}
                <Route path="settings/ai-policy" element={<Navigate to="/settings/agents/settings" replace />} />
                <Route path="admin/*" element={<AdminRedirect />} />

                {/* 없는 주소 — 앱 셸(사이드바·헤더·main) 안에서 그려 다른 메뉴로 바로 갈 수 있게 한다(WP-924).
                    로그인 전이면 ProtectedRoute 가 로그인으로 보낸 뒤 돌아와 이 화면을 본다. */}
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Route>
          </Routes>
        </Suspense>
        </DriveUploadProvider>
      </AvatarsProvider>
    </RouteErrorBoundary>
  )
}
