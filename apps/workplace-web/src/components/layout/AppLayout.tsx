// src/components/layout/AppLayout.tsx
// 전역 셸 — 좌측 앱 런처 LNB + 모듈 콘텐츠 + AI 어시스턴트(칩/사이드/풀스크린). 상단 GNB 없음.
import { type ReactNode, Suspense, useEffect, useMemo } from 'react'
import { Outlet, useNavigate } from 'react-router-dom'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { AiChatDeepLink } from '@/components/ai/AiChatDeepLink'
import { AIChip } from '@/components/ai/AIChip'
import { AiDialogTargetsProvider } from '@/components/ai/dialogTargets/AiDialogTargets'
import { LazyAIFullscreen, LazyMobileAiSheet } from '@/components/ai/LazyAiSurfaces'
import { AiScreenContextProvider } from '@/components/ai/screen-context/AiScreenContextProvider'
import { OutlookDefaultPrompt } from '@/components/calendar/OutlookDefaultPrompt'
import { DriveUploadPanelHost } from '@/components/drive/upload/DriveUploadPanelHost'
import { HelpPanelProvider } from '@/components/help/HelpPanelContext'
import { HelpTrigger } from '@/components/help/HelpTrigger'
import { MobileHelpSheet } from '@/components/help/MobileHelpSheet'
import { DashboardEditDraftProvider } from '@/components/home/dashboard/DashboardEditDraftContext'
import { AppRail } from '@/components/layout/AppRail'
import { HeaderDensityProvider } from '@/components/layout/HeaderDensityContext'
import { InboxProvider } from '@/components/layout/InboxContext'
import { NodeSlot, PageHost } from '@/components/layout/NodeSlot'
import { PageLoader } from '@/components/layout/PageLoader'
import { RightDock } from '@/components/layout/RightDock'
import { MAIN_CONTENT_ID, SkipToMainLink } from '@/components/layout/SkipToMainLink'
import { TopCenterSlot } from '@/components/layout/TopCenterSlot'
import { useNodeBridge } from '@/components/layout/useNodeBridge'
import { LazyMailComposeDock } from '@/components/mail/LazyMailComposeDock'
import { MailComposeProvider } from '@/components/mail/MailComposeContext'
import { MailComposeWindowSync } from '@/components/mail/MailComposeWindowSync'
import { MailDraftDeepLink } from '@/components/mail/MailDraftDeepLink'
import { MobileChromeProvider } from '@/components/mobile/MobileChromeContext'
import { MobileShell } from '@/components/mobile/MobileShell'
import { SearchPaletteHost } from '@/components/search/SearchPaletteHost'
import { SearchTrigger } from '@/components/search/SearchTrigger'
import { SendToChatHost } from '@/components/share/SendToChatHost'
import { useShareHotkeys } from '@/components/share/useShareHotkeys'
import { ChatSessionProvider } from '@/hooks/ChatSessionContext'
import { useInitialProjectsPrefetch } from '@/hooks/initialProjectsPrefetch'
import { MessagingConnectionContext } from '@/hooks/MessagingConnectionContext'
import { useAppLinkConfig } from '@/hooks/queries/useAppLinks'
import { useAiAvailable } from '@/hooks/useAiAvailable'
import { useAuth } from '@/hooks/useAuth'
import { useEventStream } from '@/hooks/useEventStream'
import { useInitialAiTasksPrefetch } from '@/hooks/useInitialAiTasksPrefetch'
import { useInitialHomePrefetch } from '@/hooks/useInitialHomePrefetch'
import { useInitialIssuePrefetch } from '@/hooks/useInitialIssuePrefetch'
import { useInitialMailPrefetch } from '@/hooks/useInitialMailPrefetch'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIssueOriginTracker } from '@/hooks/useIssueOrigin'
import { usePushSyncOnLogin } from '@/hooks/usePushSyncOnLogin'
import { openPushTarget, takePendingPushTarget } from '@/lib/push/openTarget'
import { GlobalPersonCardAssignHost } from '@/pages/projects/components/PersonCardAssignHost'

/**
 * 셸 밖에 떠 있는 창(메일 쓰기 창·업로드 패널)의 칸 — 도움말 옆으로 비켜서는 미리 보기가 열린 동안 막고 감춘다(inertPageArea 의 blockFloating, WP-3630).
 * 창이 없을 때도 늘 그려 두어 나중에 열린 창도 함께 막힌다. 막는 동안에도 언마운트하지 않아 쓰던 내용이 남는다.
 */
function ShellFloating({ children }: { children: ReactNode }) {
  return (
    <div data-shell-floating className="contents inert:invisible">
      {children}
    </div>
  )
}

export function AppLayout() {
  const { user, activeTenant, selectTenant } = useAuth()
  // AI 가용성 — 비서 없으면 AIChip·AISidePanel·AIFullscreen·MobileAiSheet 미렌더.
  const aiAvailable = useAiAvailable()
  // WP-121: 모바일(<lg) 여부 — 탭바 셸 / 데스크톱 레일 레이아웃 분기.
  const isMobile = useIsMobile()
  // WP-1468: 페이지(Outlet) DOM 을 담는 분리된 호스트 — 셸이 바뀌어도 같은 노드를 새 셸의 슬롯으로 옮겨 붙인다.
  const pageBridge = useNodeBridge()
  // 인증된 앱 셸에서 통합 실시간 SSE 를 1회 구독(유저당 단일 커넥션). chat·messaging·notify 이벤트를
  // 이름 prefix 로 fan-out 한다. 과거 3개 스트림(커넥션 3개)을 단일 /api/v1/events 로 통합(#506).
  const { isConnected } = useEventStream(user?.id ?? 0)
  // 연결 상태를 하위 채팅 UI(끊김 배너)로 전달 — isConnected 변동 시에만 새 value.
  const messagingConn = useMemo(() => ({ isConnected }), [isConnected])
  // WP-1234 링크 단축키(⇧⌘, 링크 복사·⌘. 키 복사) — AI 사용 여부와 무관하게 앱 셸에서 한 번 건다.
  useShareHotkeys()

  // 앱 진입(로그인·새로고침·테넌트 전환) 시 이 기기 구독을 서버에 재등록 — 계정 전환 시 소유자 이전·VAPID 키 변경 재구독.
  // 실패하면 앱을 열어 둔 채 다시 시도한다 (WP-3359).
  usePushSyncOnLogin(user?.id)

  // 이슈 상세의 "이전 화면으로 돌아가기"가 출발 화면을 찾도록 히스토리 위치를 기록(#885).
  useIssueOriginTracker()
  // 첫 주소가 이슈 상세면 상세 데이터를 미리 요청(WP-2074) — 인증 뒤 셸이 먼저 그려지는 자리라(WP-2021 Suspense 경계) 페이지 청크를 기다리지 않는다.
  // 아래 대기 푸시 목적지 effect 보다 위에 둔다 — 그 effect 가 take 하는 목적지를 여기서는 peek 만 하기 때문(WP-2116).
  useInitialIssuePrefetch()
  // WP-3220: 첫 주소가 홈이면 레이아웃·알림 목록을 미리 요청(토큰 직후 경로가 못 돌았을 때의 대체 경로).
  useInitialHomePrefetch()
  // 첫 주소(또는 대기 푸시 목적지)가 메일 받은편지함이면 계정·설정·목록을 미리 요청(WP-3212) — 위와 같은 peek 규칙.
  useInitialMailPrefetch()
  useInitialAiTasksPrefetch() // WP-3218: AI 위임 작업 첫 진입 목록·건수 미리 요청
  // WP-3204: 첫 주소가 /projects 면 내 프로젝트 목록을 미리 요청(토큰 직후 경로가 못 돌았을 때의 대체 경로).
  useInitialProjectsPrefetch()
  // 채팅·노트의 앱 링크 판정에 쓸 공개 웹 주소 호스트(WP-1165) — 내부 주소로 접속해도 공개 주소 링크가 카드로 나오게.
  useAppLinkConfig()

  const navigate = useNavigate()
  // 로그인 전에 알림을 탭했다면 저장된 목적지로 1회 이동.
  useEffect(() => {
    const pending = takePendingPushTarget()
    if (pending) void openPushTarget(pending, { activeTenantId: activeTenant?.tenantId ?? null, selectTenant, navigate })
    // 최초 진입 1회만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // 열린 창에서 알림을 탭하면 SW 가 보내는 이동 요청.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== 'push-navigate') return
      void openPushTarget(
        { tenantId: typeof e.data.tenantId === 'number' ? e.data.tenantId : null, url: e.data.url },
        { activeTenantId: activeTenant?.tenantId ?? null, selectTenant, navigate },
      )
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [activeTenant, selectTenant, navigate])

  return (
    <MailComposeProvider>
      <MobileChromeProvider>
      <ChatSessionProvider>
        <AIAssistantProvider hotkeysEnabled={aiAvailable}>
          {/* WP-1505: 도움말 패널 상태(열림·폭·이동·? 단축키) — 아래 셸 분기 바깥이라 데스크톱·모바일 셸이 같은 상태를 본다. */}
          <HelpPanelProvider>
          {/* WP-54: 화면 컨텍스트 store — 페이지(Outlet)가 등록하고 AI 패널이 읽는다. */}
          <AiScreenContextProvider>
          {/* WP-1511: AI 답의 「창 열기」 단추가 열 수 있는 대화상자 등록부 — 화면 참고 store 안쪽에 둔다. */}
          <AiDialogTargetsProvider>
            <HeaderDensityProvider>
            {/* WP-384: /?aiChat=<id> 딥링크 — 패널을 열고 그 대화를 복원한다(비서가 있을 때만). */}
            {aiAvailable && <AiChatDeepLink />}
            {/* 인박스 패널 오픈 상태를 AppRail(InboxPanel)·본문이 공유 — 합성 레이어가 패널을 연다. */}
            <InboxProvider>
              {/* WP-162: 홈 편집 초안 저장소 — 아래 셸 분기(isMobile)보다 바깥에 둬야 lg 경계 리사이즈로 셸이 바뀌어
                  Dashboard 가 다시 마운트돼도 미저장 초안·편집 모드가 유지된다. */}
              <DashboardEditDraftProvider>
              {/* 메시징 SSE 연결 상태를 하위 채팅 UI(ChatModuleLayout 끊김 배너)로 전달 */}
              <MessagingConnectionContext.Provider value={messagingConn}>
                {/* WP-1768: 사람 카드 「일 맡기기」 전역 처리기 — 채팅·노트처럼 프로젝트가 없는 곳의 AI 카드가 프로젝트를 고르는 새 이슈 창을 연다.
                    두 셸(AI 패널·시트 포함)과 페이지(PageHost)를 함께 감싼다. 이슈 상세는 자기 프로젝트로 고정한 호스트로 덮는다.
                    프로젝트 화면(/projects/:key/...) 안이면 그 프로젝트를 창의 처음 값으로 고른다(바꿀 수는 있다). */}
                <GlobalPersonCardAssignHost>
                {/* WP-121: 모바일(<lg)은 탭바 셸, 데스크톱은 기존 레일 레이아웃(DOM 불변). */}
                {isMobile ? (
                  // WP-54 표식 유지 — display:contents 로 레이아웃 영향 없이 페이지 영역 컨테이너 역할.
                  <div data-ai-page-root className="contents">
                    {/* WP-1505: 도움말 시트 — AI 시트와 한 번에 하나(MobileHelpSheet 가 조정). 비서가 없어도 도움말은 연다. */}
                    <MobileShell
                      overlay={
                        <>
                          {aiAvailable && <LazyMobileAiSheet />}
                          <MobileHelpSheet />
                        </>
                      }
                    >
                      <NodeSlot bridge={pageBridge} />
                    </MobileShell>
                  </div>
                ) : (
                  /* WP-54: 페이지 영역 컨테이너 표식 — side 모드 엔티티 다이얼로그가 열리면 AI 패널 외 자식(AppRail·main)을 inert. */
                  <div data-ai-page-root className="flex h-screen overflow-hidden bg-background text-foreground">
                    {/* WP-815: 첫 Tab 위치 — 레일을 건너뛰고 본문으로. */}
                    <SkipToMainLink />
                    <AppRail />
                    {/* AI 칩 — fixed 상단 중앙, 데스크톱 전용(모바일은 탭바 가운데 AI 가 대신한다). 비서 있을 때만.
                        WP-2925: DOM 순서가 Tab 순서라 레일과 본문 사이에 둔다(body 포털이면 본문 뒤로 밀렸다). 페이지 영역 inert 는 이 틀을 건너뛴다.
                        WP-1353: 칩 오른쪽에 통합 검색 트리거(가운데 팔레트). 비서가 없으면 검색이 칩 자리에 선다.
                        WP-1505: 검색 오른쪽에 도움말 「?」 — 비서가 있든 없든 검색 → 도움말 순서.
                        WP-1611: 제목 자리가 모자라면 같은 단추가 페이지 헤더 안(오른쪽 액션 앞)으로 들어간다(TopCenterSlot). */}
                    <TopCenterSlot densityChip={aiAvailable} trailing={aiAvailable ? <><SearchTrigger /><HelpTrigger /></> : <HelpTrigger />}>
                      {aiAvailable ? <AIChip /> : <SearchTrigger />}
                    </TopCenterSlot>
                    {/* tabIndex=-1 — 「본문 바로가기」가 포커스를 줄 수 있게(Tab 순서에는 들지 않음). 포커스 링은 그리지 않는다. */}
                    <main
                      id={MAIN_CONTENT_ID}
                      tabIndex={-1}
                      className="relative flex min-w-0 flex-1 flex-col overflow-hidden pt-12 outline-none lg:pt-0"
                    >
                      <NodeSlot bridge={pageBridge} />
                      {/* 풀스크린 — main 의 absolute inset-0 자식 → 콘텐츠 영역만 덮음(AppRail 미포함). 비서 있을 때만. */}
                      {aiAvailable && <LazyAIFullscreen />}
                    </main>
                    {/* 오른쪽 도킹 — 도움말 패널(WP-1505)·AI 사이드 패널을 flex 형제로 붙여 본문을 밀어냄(reflow).
                        둘 다 열리면 나란히, 본문이 좁아지면 한 칸에 위아래. AI 패널은 비서 있을 때만. */}
                    <RightDock aiAvailable={aiAvailable} />
                  </div>
                )}
                {/* WP-1468: 페이지는 셸 분기 뒤 형제 자리에서 한 번만 렌더 — 셸이 바뀌어도 다시 마운트되지 않고 각 셸의 NodeSlot 이 호스트 DOM 을 옮겨 붙인다(이유는 NodeSlot.tsx·useNodeBridge.ts). */}
                {/* WP-2021: 페이지 청크(lazy)만 이 경계에서 기다린다. 경계가 App 최상위 하나뿐이면 청크가 걸린 동안 셸(AppLayout)까지 커밋되지 못해
                    셸의 전역 조회·SSE(/api/v1/events)가 페이지 청크 뒤로 밀린다. 청크 로드 실패는 바깥 PageErrorBoundary 가 그대로 잡는다. */}
                <PageHost bridge={pageBridge}><Suspense fallback={<PageLoader />}><Outlet /></Suspense></PageHost>
                </GlobalPersonCardAssignHost>
              </MessagingConnectionContext.Provider>
              </DashboardEditDraftProvider>
            </InboxProvider>
            {/* WP-1356·WP-1354: 모바일은 상단 🔍 트리거 대신 탭 첫 화면 헤더 🔍·다른 화면이 openSearchPalette 로 열고, 전체 화면 검색은 이 호스트 하나가 그린다(뒤로 가기로 닫힘). */}
            {isMobile && <SearchPaletteHost />}
            {/* 메일 작성 도크 — fixed, 앱 전역. 처음 작성을 열 때 불러온다(WP-970). draft 없으면 null. AI 모드(전체화면이면 우측 하단으로 접는다)를 읽으므로 AI 공급자 안. */}
            <ShellFloating>
              <LazyMailComposeDock />
            </ShellFloating>
            {/* WP-1535: 메일 작성 새 창이 보내거나 닫으면 이 창의 보낸편지함·임시보관함을 다시 받는다. */}
            <MailComposeWindowSync />
            {/* WP-1786: 메일 보내기 실패 알림이 보낸 /mail?draftId=N 을 받아 그 임시보관을 작성 창으로 연다. */}
            <MailDraftDeepLink />
            {/* WP-1235 「채팅·이슈로 보내기」 — 🔗 토스트·⋯·⬆︎ 시트가 openSendToChat 으로 연다. 셸 분기(isMobile) 밖에 둬 어느 화면에서나 뜬다. */}
            <SendToChatHost />
            {/* WP-1534 드라이브 업로드 패널 — 셸 분기 밖이라 lg 경계로 셸이 바뀌어도 접힘 상태가 유지되고, 어느 메뉴에서나 보인다. */}
            <ShellFloating>
              <DriveUploadPanelHost />
            </ShellFloating>
            {/* M365 연결 사용자에게 새 일정 기본 캘린더를 Outlook 으로 할지 한 번 묻는다(WP-2171) */}
            <OutlookDefaultPrompt />
            </HeaderDensityProvider>
          </AiDialogTargetsProvider>
          </AiScreenContextProvider>
          </HelpPanelProvider>
        </AIAssistantProvider>
      </ChatSessionProvider>
      </MobileChromeProvider>
    </MailComposeProvider>
  )
}
