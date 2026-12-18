// 메일 화면 테스트 도우미(WP-984, WP-966 웨이브 3 b4) — 메일 모듈(사이드바 + 받은편지함 + 작성 도크)을 renderScreen 으로 띄운다.
// App·인증 부팅·앱 셸(레일·인박스·AI 패널)은 거치지 않는다. 메일 화면이 실제로 쓰는 공급자만 둔다:
// 작성 상태(MailComposeProvider)는 AppLayout 수준이라 여기서 감싸고, 도크가 AI 모드를 읽으므로 AIAssistantProvider 도 둔다.
// 메일 기본 조회(계정·동기화 상태·목록·안 읽은 수·메일함·임시저장)는 빈 성공으로 깔고, 테스트가 handlers 로 덮는다(MSW 는 나중 등록 우선).
import { screen } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse, type RequestHandler } from 'msw'
import type { ReactNode } from 'react'
import { Route, Routes } from 'react-router-dom'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { HelpPanelProvider } from '@/components/help/HelpPanelContext'
import { MailComposeProvider } from '@/components/mail/MailComposeContext'
import { MailComposeDock } from '@/components/mail/MailComposeDock'
import { MailModuleLayout } from '@/components/mail/MailModuleLayout'
import { MailInboxPage } from '@/pages/mail/MailInboxPage'
import { renderScreen } from '@/test/renderScreen'
import type { MailAccountResponse } from '@/types/mailAccount'
import type { EmailMessageSummary } from '@/types/mailMessage'

import { personalSpace } from '../../../../e2e/factories/drive.factory'
import { mailAccount } from '../../../../e2e/factories/mail.factory'
import { createMailSignature } from '../../../../e2e/factories/mailSignature.factory'

const API = '/api/v1'

// 작성창 본문(TipTap/ProseMirror)은 입력마다 선택 영역 좌표(Range.getClientRects)를 재 스크롤을 맞춘다. jsdom 은 Range 에
// 레이아웃 API 가 없어 던지므로 빈 사각형으로 둔다 — 좌표·스크롤은 이 파일들의 관심사가 아니다(그건 E2E @layout).
const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList
Range.prototype.getClientRects ??= emptyRects
Range.prototype.getBoundingClientRect ??= () => new DOMRect()
document.elementFromPoint ??= () => null

/** 안 읽은 수(사이드바 하위 분류·회신필요) 기본값 — AI 분류가 켜진 계정의 0건. */
export function unreadCounts(overrides: Partial<{ classificationActive: boolean; inbox: number; needsReply: number; byCategory: Record<string, number>; flagged: number }> = {}) {
  return {
    classificationActive: true,
    inbox: 0,
    byCategory: { 업무: 0, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 },
    needsReply: 0,
    ...overrides,
  }
}

/** 메일 화면 기본 조회 — 계정 1건(또는 주어진 목록)·빈 목록·0 건. 테스트 handlers 가 이보다 우선한다. */
export function mailBaseHandlers({
  accounts = [mailAccount()],
  messages = [],
}: { accounts?: MailAccountResponse[]; messages?: EmailMessageSummary[] } = {}): RequestHandler[] {
  return [
    http.get(`${API}/mail/accounts`, () => HttpResponse.json(accounts)),
    http.get(`${API}/mail/accounts/:id/sync-status`, () => HttpResponse.json({ running: false })),
    http.get(`${API}/mail/accounts/:id/messages`, () => HttpResponse.json(messages)),
    http.get(`${API}/mail/accounts/:id/unread-counts`, () => HttpResponse.json(unreadCounts())),
    http.get(`${API}/mail/accounts/:id/folders`, () => HttpResponse.json([])),
    // 휴지통 보기의 비우기 진행 상태(WP-1682) — 기본은 아는 작업 없음(IDLE).
    http.get(`${API}/mail/accounts/:id/trash/empty`, () =>
      HttpResponse.json({ state: 'IDLE', total: null, deleted: 0, failed: 0, startedAt: null, finishedAt: null, errorCode: null, error: null }),
    ),
    // 서버 실시간 휴지통 수(WP-1708) — 기본은 조회 실패로 두어, 세기를 지정하지 않는 테스트의 비우기 줄이 기존처럼
    // folder.totalCount 폴백 글자를 쓰게 한다. 세기가 필요한 테스트(확인 창 문구 등)는 자기 handlers 로 덮어 쓴다.
    http.get(`${API}/mail/accounts/:id/trash/count`, () => HttpResponse.json({ message: '메일 서버에 연결하지 못했습니다' }, { status: 502 })),
    // 목록 끝이 바로 보이면 서버 이전 메일을 부른다(WP-965) — 기본은 「더 없음」(E2E setupAuthMocks 와 같음).
    http.post(`${API}/mail/accounts/:id/messages/older`, () =>
      HttpResponse.json({ running: false, fetched: 0, saved: 0, syncedSince: null, hasMore: false }),
    ),
    http.get(`${API}/mail/todo-suggestions`, () => HttpResponse.json({ items: [], suggestedCount: 0, acceptedCount: 0, doneCount: 0, defaultProjectKey: null })),
    http.get(`${API}/mail/drafts/count`, () => HttpResponse.json({ count: 0 })),
    http.get(`${API}/mail/drafts`, () => HttpResponse.json([])),
    // 메일 서명(WP-1517) — 작성창이 열기 전에 기다리는 조회. 기본은 서명 없음.
    http.get(`${API}/mail/signature`, () => HttpResponse.json(createMailSignature())),
    http.get(`${API}/mail/unread-summary`, () => HttpResponse.json({ workUnread: 0 })),
    http.post(`${API}/mail/messages/:id/read`, () => new HttpResponse(null, { status: 204 })),
    http.post(`${API}/mail/messages/:id/unread`, () => new HttpResponse(null, { status: 204 })),
    // 상세의 연결 이슈 배지·요약 — 기본은 없음.
    http.get(`${API}/mail/messages/:id/linked-issue`, () => HttpResponse.json({ issueKey: null })),
    http.get(`${API}/mail/messages/:id/summary`, () => HttpResponse.json({ summary: null })),
    // 받는사람 자동완성 — 기본은 후보 없음.
    http.get(`${API}/mail/recent-recipients`, () => HttpResponse.json([])),
    http.get(`${API}/contacts`, () => HttpResponse.json({ items: [], nextCursor: null, hasMore: false })),
    // 받는사람의 조직·내 그룹 후보(WP-1060) — 기본은 조직도·내 그룹 없음.
    http.get(`${API}/user-groups`, () => HttpResponse.json({ shared: [], personal: [] })),
    // 첨부 뷰어 ☁(드라이브에 저장)를 누르면 개인 공간을 찾는다(WP-1400) — 기본은 개인 공간 1.
    http.get(`${API}/drive/spaces`, () => HttpResponse.json([personalSpace({ id: 1 })])),
  ]
}

type RenderMailOptions = NonNullable<Parameters<typeof renderScreen>[1]> & {
  accounts?: MailAccountResponse[]
  messages?: EmailMessageSummary[]
  /** 공급자 안(페이지 영역 앞)에 더 그릴 것 — 예: AI 모드를 바꾸는 테스트 단추(메일 트리엔 AI 패널이 없다). */
  extra?: ReactNode
}

/** 메일 화면을 path 로 띄운다. handlers 는 기본 조회보다 우선한다. */
export function renderMail(path = '/mail/1', { handlers = [], accounts, messages, extra, ...rest }: RenderMailOptions = {}) {
  // App 의 메일 라우트(MailModuleLayout + MailInboxPage)와 AppLayout 의 작성 상태·도크만 그린다.
  const ui = (
    <MailComposeProvider>
      <AIAssistantProvider hotkeysEnabled={false}>
        {/* WP-1505: 모바일 메일 목록 헤더의 「?」가 도움말 상태를 읽는다 — AppLayout 처럼 AI 공급자 안에 둔다. */}
        <HelpPanelProvider>
        {extra}
        {/* AppLayout 처럼 페이지 영역 표식 — 크게 보기 작성창이 이 안을 inert 로 만든다. 도크는 이 바깥(앱 전역)에 둔다. */}
        <div data-ai-page-root>
          <main>
            <Routes>
              <Route element={<MailModuleLayout />}>
                <Route path="/mail" element={<MailInboxPage />} />
                <Route path="/mail/:accountId" element={<MailInboxPage />} />
              </Route>
              {/* 메일 모듈 밖 — 이탈 뒤 도크 유지 같은 판정에 쓴다. */}
              <Route path="*" element={<div data-testid="outside-mail" />} />
            </Routes>
          </main>
        </div>
        <MailComposeDock />
        </HelpPanelProvider>
      </AIAssistantProvider>
    </MailComposeProvider>
  )
  return renderScreen(ui, {
    ...rest,
    path,
    // MSW 는 한 번에 넘긴 목록에서 앞의 것이 우선한다 — 테스트 handlers 를 기본 조회보다 앞에 둔다.
    handlers: [...handlers, ...mailBaseHandlers({ accounts, messages })],
  })
}

/** 요청 기록 — 핸들러 안에서 URL·본문을 모은다. */
export type Recorded<T = unknown> = { url: URL; body: T }

/** method + 경로 핸들러를 만들고 요청을 calls 에 쌓는다. reply 는 응답(기본 204). */
export function record<T = unknown>(
  method: 'get' | 'post' | 'put' | 'delete' | 'patch',
  path: string,
  reply: (call: Recorded<T>, n: number) => Response | Promise<Response> = () => new HttpResponse(null, { status: 204 }),
) {
  const calls: Recorded<T>[] = []
  const handler = http[method](path, async ({ request }) => {
    let body: unknown = null
    const text = await request.clone().text()
    if (text) {
      try {
        body = JSON.parse(text)
      } catch {
        body = text
      }
    }
    const call = { url: new URL(request.url), body: body as T }
    calls.push(call)
    return reply(call, calls.length)
  })
  return { handler, calls, last: () => calls[calls.length - 1] }
}

/**
 * 데스크톱 메일 상세의 ⋯ 「더보기」 메뉴를 연다(WP-2278) — 안 읽음·보관·옮기기·분류·본문 확대·AI·완전히 삭제가 이 안에 있다.
 * 상세가 그려질 때까지 기다린 뒤 누르고, 열린 메뉴 요소를 돌려준다. sub 를 주면 그 하위 메뉴 트리거(mail-move·mail-category)를
 * 키보드(포커스 + ArrowRight)로 이어서 연다 — jsdom 은 호버로 연 하위 메뉴가 포인터가 움직이는 순간 닫힌다.
 */
export async function openMailMore(user: UserEvent, sub?: 'mail-move' | 'mail-category') {
  await user.click(await screen.findByTestId('mail-more'))
  const menu = await screen.findByTestId('mail-more-menu')
  if (sub) {
    const trigger = await screen.findByTestId(sub)
    trigger.focus()
    await user.keyboard('{ArrowRight}')
  }
  return menu
}
