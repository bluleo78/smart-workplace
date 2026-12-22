// 화면 컴포넌트 테스트 렌더 도우미(WP-995) — 동작을 가진 가장 작은 컴포넌트(사이드바·대화상자·섹션)를 MSW 와 함께 띄운다.
// renderPage 는 App 전체(인증 부팅·앱 셸·라우트)를 띄워 파일마다 모듈 불러오기·첫 화면에 10초 안팎이 든다. 여기서는 App·AuthProvider 를
// 거치지 않고(고정 AuthContext) 컴포넌트만 그려, 같은 단언이 절반 가까이 빨라진다(driveSpaceCreate: 11.7초 → 6.3초).
// 데이터 훅은 끊지 않고 MSW 로 네트워크 계층에서 모킹한다 — 폼 → payload, 응답 → 화면, 이동 주소를 renderPage 와 같은 깊이로 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { RequestHandler } from 'msw'
import type { ReactElement } from 'react'
import { BrowserRouter } from 'react-router-dom'

import { AppToaster } from '@/components/AppToaster'
import { MailComposeProvider } from '@/components/mail/MailComposeContext'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthContext, type AuthContextValue } from '@/hooks/auth-context-value'

import { PAGE_ASYNC_TIMEOUT } from './asyncTimeout'
import { trackLocation } from './locationProbe'
import {
  boardBaseHandlers,
  calendarSettingsBaseHandlers,
  displayPreferencesBaseHandlers,
  helpMetricBaseHandlers,
  mailSettingsBaseHandlers,
  wikiStarHandlers,
} from './msw/baseHandlers'
import { server } from './msw/server'
import { type RememberedProjectTabs, seedProjectTabs } from './projectTabMemory'
import { testAuthValue } from './renderWithProviders'

type RenderScreenOptions = {
  /** 시작 주소 — 컴포넌트가 useParams·검색 파라미터를 읽으면 그 모양으로 준다. 라우트 패턴이 필요하면 ui 를 Routes 로 감싼다. */
  path?: string
  /** 이 테스트의 API 응답. 앱 셸 기본 조회(baseHandlers)는 깔지 않는다 — 컴포넌트가 부르는 것만 준다. */
  handlers?: RequestHandler[]
  /** 로그인 사용자·역할 — 기본은 testAuthValue(일반 사용자 id 1). */
  auth?: Partial<AuthContextValue>
  /**
   * 렌더 전에 심을 프로젝트 마지막 탭(WP-1478) — 기본 { WP: 'issues' }(조건 없는 /projects/WP 가 이슈 탭으로 열린다).
   * 다른 키로 이슈 목록을 열면 그 키를 넘기고, 기본 탭(개요)을 보려면 {} 를 넘긴다. 이미 심은 키는 덮지 않는다.
   */
  projectTabs?: RememberedProjectTabs
  /** 조회 재시도 횟수 기본값 — 기본은 끔(false). 훅이 스스로 재시도를 끄는지 볼 때만 켠다(WP-1781). */
  queryRetry?: number | false
}

/**
 * ui 를 QueryClient(재시도 끔)·고정 AuthContext·BrowserRouter(jsdom 세션 히스토리)·메일 쓰기 도크 상태·툴팁·토스트로 감싸 그린다.
 * 반환값의 user 는 userEvent 인스턴스, location() 은 지금 주소다. 모듈을 정적으로 불러오므로 첫 findBy* 에 긴 timeout 이 필요 없다.
 */
export function renderScreen(ui: ReactElement, { path = '/', handlers = [], auth, projectTabs, queryRetry = false }: RenderScreenOptions = {}) {
  // 화면 테스트도 renderPage 처럼 비동기 대기를 늘린다(WP-1006) — 되돌리기는 setup.ts afterEach.
  configure({ asyncUtilTimeout: PAGE_ASYNC_TIMEOUT })
  seedProjectTabs(projectTabs)
  // 도움말 열기 기록(WP-1512)은 도움말을 여는 어느 화면 테스트나 부른다 — 기본 204 를 맨 뒤에 깔아 테스트 핸들러가 먼저 걸리게 한다.
  // 메일 작성 방식 기본값(WP-1744)도 같다 — 작성 상태 공급자가 든 화면 키트마다 부르므로 기본(DOCK)을 맨 뒤에 깐다.
  // 새 일정 기본 캘린더 설정(WP-2169)도 캘린더 사이드바·일정 창을 띄우는 화면마다 부르므로 기본(null → isDefault 폴백)을 맨 뒤에 깐다.
  // 본문 글자 크기(WP-2269)도 메일 화면이 부르므로 기본(보통)을 맨 뒤에 깐다.
  server.use(
    ...handlers,
    ...helpMetricBaseHandlers,
    ...mailSettingsBaseHandlers,
    ...calendarSettingsBaseHandlers,
    ...wikiStarHandlers,
    ...displayPreferencesBaseHandlers,
    ...boardBaseHandlers,
  )
  window.history.replaceState(null, '', path)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: queryRetry, staleTime: 30_000, refetchOnWindowFocus: false }, mutations: { retry: false, networkMode: 'always' } },
  })
  const { Tracked, location } = trackLocation(path)
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={{ ...testAuthValue, ...auth }}>
        <BrowserRouter>
          <Tracked>
            {/* 앱 셸(AppLayout)이 까는 메일 쓰기 도크 상태 — 어느 화면의 사람 카드든 「메일 쓰기」가 이것을 쓴다(WP-1767). 상태만 든 공급자라 요청은 없다. */}
            <MailComposeProvider>
              <TooltipProvider>{ui}</TooltipProvider>
            </MailComposeProvider>
            {/* 앱과 같은 토스트 영역(위치·접근성 이름) — WP-1428 */}
          <AppToaster />
          </Tracked>
        </BrowserRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
  return { ...view, user: userEvent.setup(), queryClient, location }
}

/** renderScreen 이 돌려주는 userEvent 인스턴스 타입 — 테스트 안 도우미 함수의 인자 타입으로 쓴다. */
export type ScreenUser = ReturnType<typeof renderScreen>['user']
