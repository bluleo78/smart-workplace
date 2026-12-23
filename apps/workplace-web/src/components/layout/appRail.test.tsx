// 데스크톱 앱 레일(AppRail)과 그 하단 묶음(워크스페이스 스위처·알림 인박스·사용자 메뉴의 「새 소식」) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 레일 항목 순서·접근 가능한 이름·펼치기/접기·안 읽음 배지, 스위처의 지연 조회·전환·비활성, 「새 소식」 메뉴·창·안 읽음 점,
// 인박스 배지·목록 문구·에이전트 배지·빈 상태·읽음 요청·이동 주소·모두 읽음·다음 페이지 이어 붙이기는 브라우저 없이 판정되므로
// e2e/pages/app-rail.spec.ts · workspace-switcher.spec.ts · whats-new.spec.ts · inbox.spec.ts 에서 옮겼다(하단 알림·내 계정 아이콘 호버 툴팁 포함 — WP-2419).
// 그 spec 들에는 실제 기하(@layout)·긴 조직명 호버 툴팁·포커스(@input)·새로고침 유지(@platform)·화면 배선(@wiring)·여러 화면 흐름(@flow)만 남는다.
// App 전체(renderPage) 대신 레일만 AppLayout 과 같은 Provider(AI 어시스턴트·인박스)로 감싸 renderScreen 으로 띄운다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import type { ReactNode } from 'react'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { AppRail } from '@/components/layout/AppRail'
import { RAIL_FOCUS_RING } from '@/components/layout/appRailModules'
import { InboxProvider } from '@/components/layout/InboxContext'
import { readAppLastLocation, writeAppLastLocation } from '@/lib/appLastLocation'
import { WHATS_NEW_STORAGE_KEY } from '@/lib/releaseNotes'
import { DriveIndexRedirect } from '@/pages/drive/DriveIndexRedirect'
import { MailInboxPage } from '@/pages/mail/MailInboxPage'
import { controlIntersection } from '@/test/kits/layout'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { Membership } from '@/types/auth'
import type { NotificationResponse } from '@/types/notification'

import { createMembership } from '../../../e2e/factories/auth.factory'
import { createChannel, createDm } from '../../../e2e/factories/messaging.factory'

// 「새 소식」 노트 — E2E 픽스처(e2e/fixtures/releases)와 같은 세 개. vitest 빌드 버전은 'dev' 라 가장 높은 공개 노트(0.9.0)가 현재 노트가 된다.
// 0.9.1 은 숨김이라 어디에도 보이지 않아야 한다.
vi.mock('@/lib/releaseNotesBundle', () => ({
  loadBundledNotes: () => [
    { version: '0.8.0', date: '2026-09-20', body: '## 메일\n- 이전 기능', hidden: false },
    { version: '0.9.0', date: '2026-10-10', body: '## 드라이브\n- 한글 문서를 바로 미리볼 수 있습니다', hidden: false },
    { version: '0.9.1', date: '2026-10-17', body: '## 숨김\n- 아직 공개하지 않는 노트', hidden: true },
  ],
}))

const TENANT_A = createMembership({ tenantId: 1, tenantName: '에이콘 워크스페이스', tenantSlug: 'acorn' })
const TENANT_B = createMembership({ tenantId: 2, tenantName: '베타 워크스페이스', tenantSlug: 'beta' })

type Counts = { channels?: ReturnType<typeof createChannel>[]; dms?: ReturnType<typeof createDm>[]; mail?: number; inbox?: number }

/** 레일이 늘 부르는 안 읽음 조회(대화·메일·인박스) — 기본은 모두 0. */
function railHandlers({ channels = [], dms = [], mail = 0, inbox = 0 }: Counts = {}) {
  return [
    http.get('/api/v1/messaging/channels', () => HttpResponse.json(channels)),
    http.get('/api/v1/messaging/dms', () => HttpResponse.json(dms)),
    http.get('/api/v1/mail/unread-summary', () => HttpResponse.json({ workUnread: mail })),
    http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: inbox })),
    // 인박스 목록 위 푸시 안내가 서버 푸시 설정을 묻는다 — 꺼진 서버로 둔다.
    http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: false, vapidPublicKey: null })),
  ]
}

/** AppLayout 과 같은 Provider 로 레일을 감싼다(AI 어시스턴트 모드·인박스 열림 상태). */
function Shell({ children }: { children: ReactNode }) {
  return (
    <AIAssistantProvider hotkeysEnabled={false}>
      <InboxProvider>{children}</InboxProvider>
    </AIAssistantProvider>
  )
}

type Options = Counts & {
  /** 시작 주소 — 기본은 홈('/'). */
  path?: string
  /** 레일 옆에 함께 그릴 본문(라우트) — 첫 화면 리다이렉트까지 볼 때(WP-3153). */
  children?: ReactNode
  handlers?: RequestHandler[]
  activeTenant?: Membership | null
  selectTenant?: (m: Membership) => Promise<void>
}

/** path(기본 홈 '/')에서 레일을 띄운다. 기본 로그인 사용자는 활성 테넌트가 없다(E2E 기본 fixture 와 같음 — 스위처 미렌더). */
function renderRail({ path = '/', children, handlers = [], activeTenant = null, selectTenant, ...counts }: Options = {}) {
  return renderScreen(
    <Shell>
      <AppRail />
      {children}
    </Shell>,
    {
      path,
      handlers: [...handlers, ...railHandlers(counts)],
      auth: { activeTenant, ...(selectTenant ? { selectTenant } : {}) },
    },
  )
}

describe('레일 항목', () => {
  // WP-2840: 브라우저 기본 1px 아웃라인만 남던 레일 링크·단추에 공용 2px 포커스 링 클래스가 달린다.
  test('레일 링크 11개와 레일 단추가 키보드 포커스 링(focus-visible ring-2)을 갖는다 (WP-2840)', async () => {
    renderRail({ activeTenant: TENANT_A })
    const rail = await screen.findByTestId('app-rail')
    const links = within(within(rail).getByRole('navigation', { name: '주 내비게이션' })).getAllByRole('link')
    expect(links).toHaveLength(11)
    // 상수에서 클래스를 꺼내 쓴다 — 상수를 고칠 때 테스트를 따로 고치지 않게(실제 계산된 링은 E2E 가 본다).
    const ring = RAIL_FOCUS_RING.split(' ')
    for (const link of links) expect(link).toHaveClass(...ring)
    // 기본이 축소 상태라 rail-toggle 이 있고, rail-collapse 는 lg:hidden 이어도 DOM 에 있다 — 있는 것은 모두 본다.
    for (const id of ['rail-toggle', 'rail-collapse', 'inbox-trigger', 'workspace-switcher', 'rail-user-menu']) {
      expect(screen.getByTestId(id)).toHaveClass(...ring)
    }
  })

  // WP-3228 리뷰 후속: 레일은 표면을 알려(data-surface="sidebar") 채움 컨트롤의 포커스 틈 색이 레일 색(ring-offset-sidebar)을 따른다.
  test('레일은 포커스 틈 색을 위한 사이드바 표면 표지를 단다 (WP-3228)', async () => {
    renderRail({ activeTenant: TENANT_A })
    expect(await screen.findByTestId('app-rail')).toHaveAttribute('data-surface', 'sidebar')
  })

  // WP-2840: 햄버거는 레일 밖 bg-background 위에 떠 있어 배경 토큰과 짝인 본문 링 토큰(ring-ring)을 쓴다(지금 값은 --sidebar-ring 과 같지만 토큰 짝을 맞춘다).
  test('모바일 햄버거는 레일 밖 배경이라 본문 링 색(ring-ring)을 쓴다 (WP-2840)', async () => {
    renderRail({ activeTenant: TENANT_A })
    const toggle = await screen.findByTestId('rail-mobile-toggle')
    expect(toggle).toHaveClass('focus-visible:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-ring')
    expect(toggle).not.toHaveClass('focus-visible:ring-sidebar-ring')
  })

  // WP-1774: 레일 aside·nav 가 이름 없는 랜드마크로 남지 않게 한다.
  test('레일은 「앱 메뉴」 complementary 안의 「주 내비게이션」 navigation 이다(WP-1774)', async () => {
    renderRail()
    const aside = await screen.findByRole('complementary', { name: '앱 메뉴' })
    expect(within(aside).getByRole('navigation', { name: '주 내비게이션' })).toBeInTheDocument()
  })

  // #98·#99·#477 — 한글 라벨과 소통 우선 순서. 순서가 바뀌면 사용자가 익힌 위치가 흔들린다.
  // 지금 순서와 게시판·결재 아이콘은 WP-3303 의 사용자 확정안이다(소통 → 캘린더·작업 관리 → 결재 → 파일·노트 → 게시판).
  test('한글 라벨과 소통 우선 순서(홈·대화·메일·캘린더·작업관리·결재·드라이브·노트·게시판·연락처·설정, WP-3303)', async () => {
    renderRail()
    const rail = await screen.findByTestId('app-rail')
    expect(screen.getByTestId('rail-link-/chat')).toHaveTextContent('대화')
    expect(screen.getByTestId('rail-link-/drive')).toHaveTextContent('드라이브')
    const order = Array.from(rail.querySelectorAll('[data-testid^="rail-link-"]')).map((e) => e.getAttribute('data-testid'))
    expect(order).toEqual([
      'rail-link-/',
      'rail-link-/chat',
      'rail-link-/mail',
      'rail-link-/calendar',
      'rail-link-/projects',
      'rail-link-/approval',
      'rail-link-/drive',
      'rail-link-/wiki',
      'rail-link-/board',
      'rail-link-/contacts',
      'rail-link-/settings/profile',
    ])
    expect(screen.getByTestId('rail-link-/board').querySelector('svg')).toHaveClass('lucide-newspaper')
    expect(screen.getByTestId('rail-link-/approval').querySelector('svg')).toHaveClass('lucide-badge-check')
  })

  // #120 — 데스크톱에선 라벨 span 이 CSS 로 숨어 링크 이름이 비던 결함. 숨김이 이름에 미치는 영향은 jsdom 이 잴 수 없어
  // app-rail.spec.ts 의 @layout 이 실제 브라우저에서 보고, 여기서는 이름이 라벨 글자가 아니라 aria-label 로 고정돼 있는지 본다.
  test('모듈 링크 11개가 aria-label 로 고정된 이름을 갖고, 이름 없는 링크가 없다', async () => {
    renderRail()
    const nav = within(await screen.findByTestId('app-rail')).getByRole('navigation')
    for (const name of ['홈', '작업 관리', '대화', '메일', '게시판', '결재', '연락처', '캘린더', '드라이브', '노트', '설정']) {
      expect(within(nav).getByRole('link', { name })).toHaveAttribute('aria-label', name)
    }
    expect(within(nav).getAllByRole('link')).toHaveLength(11)
    // 홈('/')에선 홈 링크만 현재 위치다.
    expect(within(nav).getByRole('link', { name: '홈' })).toHaveAttribute('aria-current', 'page')
    expect(nav.querySelectorAll('a[aria-current="page"]')).toHaveLength(1)
  })

  // #316 — 하단 알림·유저 아이콘에도 nav 링크와 같은 shadcn Tooltip 이 붙는다. 호버하면 지연(200ms) 뒤 role="tooltip" 으로 뜬다.
  test('알림 아이콘에 호버하면 「알림」 툴팁이 뜬다(#316)', async () => {
    const { user } = renderRail()
    await user.hover(await screen.findByTestId('inbox-trigger'))
    expect(await screen.findByRole('tooltip', { name: '알림' })).toBeInTheDocument()
  })

  test('미읽음이 있으면 알림 단추 접근 이름에 수가 담긴다(WP-2607)', async () => {
    renderRail({ inbox: 3 })
    expect(await screen.findByRole('button', { name: '알림, 읽지 않음 3' })).toHaveAttribute('data-testid', 'inbox-trigger')
  })

  test('미읽음이 0 이면 알림 단추 접근 이름은 「알림」 그대로다(WP-2607)', async () => {
    renderRail({ inbox: 0 })
    expect(await screen.findByTestId('inbox-trigger')).toHaveAccessibleName('알림')
  })

  test('유저 아이콘에 호버하면 「내 계정」 툴팁이 뜬다(#316)', async () => {
    const { user } = renderRail()
    await user.hover(await screen.findByTestId('rail-user-menu'))
    expect(await screen.findByRole('tooltip', { name: '내 계정' })).toBeInTheDocument()
  })

  // #471 — 브랜드 마크 = 펼치기 토글, 펼친 뒤엔 로고 = 접기 토글(별도 버튼 없음). 상태는 localStorage 로 남긴다.
  test('마크를 누르면 펼쳐지고(접기 토글로 바뀜), 로고를 누르면 다시 접힌다', async () => {
    const { user } = renderRail()
    const toggle = await screen.findByTestId('rail-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAccessibleName('메뉴 펼치기')
    // 워드마크(Works)의 숨김·노출은 CSS(lg:hidden) 라 jsdom 이 잴 수 없다 — app-rail.spec.ts 의 @layout 이 본다.

    await user.click(toggle)
    expect(screen.queryByTestId('rail-toggle')).not.toBeInTheDocument()
    const collapse = screen.getByTestId('rail-collapse')
    expect(collapse).toHaveAttribute('aria-expanded', 'true')
    expect(collapse).toHaveAccessibleName('메뉴 접기')
    expect(window.localStorage.getItem('app-rail-expanded')).toBe('true')

    await user.click(collapse)
    expect(await screen.findByTestId('rail-toggle')).toHaveAttribute('aria-expanded', 'false')
    expect(window.localStorage.getItem('app-rail-expanded')).toBe('false')
  })

  // #471 — 레일 헤더(첫 border-b 블록)에는 브랜드 토글만 있고 워크스페이스 스위처는 하단 푸터에 있다.
  test('헤더엔 브랜드 토글만, 워크스페이스 스위처는 헤더가 아니라 하단에 있다', async () => {
    renderRail({ activeTenant: TENANT_A })
    const rail = await screen.findByTestId('app-rail')
    const header = rail.querySelector('div.border-b') as HTMLElement
    expect(within(header).getByTestId('rail-toggle')).toBeInTheDocument()
    expect(within(header).queryByTestId('workspace-switcher')).not.toBeInTheDocument()
    expect(within(rail.querySelector('div.border-t') as HTMLElement).getByTestId('workspace-switcher')).toBeInTheDocument()
  })

  // WP-796 — 대화(채널+DM 합)·메일(업무 안 읽음) 배지. 축소 레일에선 링크 이름에 수가 담긴다. 배지 없는 앱엔 그리지 않는다.
  test('대화·메일 안 읽음 배지와 링크 이름에 수가 담기고, 펼쳐도 배지가 남는다', async () => {
    const { user } = renderRail({
      channels: [createChannel({ id: 1, unreadCount: 2 })],
      dms: [createDm({ id: 2, unreadCount: 3 })],
      mail: 4,
    })
    expect(await screen.findByTestId('rail-badge-/chat')).toHaveTextContent('5')
    expect(await screen.findByTestId('rail-badge-/mail')).toHaveTextContent('4')
    expect(screen.queryByTestId('rail-badge-/calendar')).not.toBeInTheDocument()
    expect(screen.getByTestId('rail-link-/chat')).toHaveAttribute('aria-label', '대화, 읽지 않음 5')
    expect(screen.getByTestId('rail-link-/mail')).toHaveAttribute('aria-label', '메일, 업무 메일 안 읽음 4')

    await user.click(screen.getByTestId('rail-toggle'))
    expect(screen.getByTestId('rail-badge-/chat')).toHaveTextContent('5')
  })

  // 조회가 끝나기 전 기본값 0 으로 거짓 통과하지 않도록, 응답이 도착한 뒤(요청을 받은 뒤)에 배지 부재를 본다.
  test('안 읽은 것이 없으면 대화·메일 배지가 없고 이름에 수가 붙지 않는다', async () => {
    const seen = { channels: false, mail: false }
    renderRail({
      handlers: [
        http.get('/api/v1/messaging/channels', () => {
          seen.channels = true
          return HttpResponse.json([createChannel({ id: 1, unreadCount: 0 })])
        }),
        http.get('/api/v1/mail/unread-summary', () => {
          seen.mail = true
          return HttpResponse.json({ workUnread: 0 })
        }),
      ],
    })
    await waitFor(() => expect(seen).toEqual({ channels: true, mail: true }))
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(screen.queryByTestId('rail-badge-/chat')).not.toBeInTheDocument()
    expect(screen.queryByTestId('rail-badge-/mail')).not.toBeInTheDocument()
    expect(screen.getByTestId('rail-link-/chat')).toHaveAttribute('aria-label', '대화')
  })
})

describe('워크스페이스 스위처', () => {
  /** 멤버십 조회 — 요청 횟수를 센다. */
  function memberships(list: Membership[]) {
    const calls = { count: 0 }
    return { calls, handler: http.get('/api/v1/auth/memberships', () => (calls.count++, HttpResponse.json(list))) }
  }

  // 활성 테넌트가 없으면 칩을 그리지 않고, 있으면 접근 가능한 이름으로 보인다.
  test('활성 테넌트가 있을 때만 칩이 「워크스페이스 전환」 이름으로 보인다', async () => {
    const { unmount } = renderRail()
    await screen.findByTestId('app-rail')
    expect(screen.queryByTestId('workspace-switcher')).not.toBeInTheDocument()
    unmount()

    renderRail({ activeTenant: TENANT_A })
    expect(await screen.findByTestId('workspace-switcher')).toHaveAttribute('aria-label', '워크스페이스 전환')
  })

  // #219 — 레일이 그려지기만 해서는 멤버십을 부르지 않고, 칩을 열 때 한 번만 부른다.
  test('팝오버를 열기 전에는 멤버십을 조회하지 않고, 열면 1회 조회해 두 워크스페이스를 보인다', async () => {
    const m = memberships([TENANT_A, TENANT_B])
    const { user } = renderRail({ activeTenant: TENANT_A, handlers: [m.handler] })
    await user.click(await screen.findByTestId('workspace-switcher').then((el) => (expect(m.calls.count).toBe(0), el)))
    expect(await screen.findByTestId('workspace-switch-1')).toBeInTheDocument()
    expect(screen.getByTestId('workspace-switch-2')).toHaveTextContent('베타 워크스페이스')
    expect(m.calls.count).toBe(1)
  })

  // 현재 워크스페이스는 비활성이고, 다른 워크스페이스를 고르면 그 멤버십으로 전환한다(select-tenant payload 는 authPages.test.tsx 가 본다).
  test('현재 워크스페이스는 비활성, 다른 워크스페이스를 고르면 그 멤버십으로 전환한다', async () => {
    const selectTenant = vi.fn(async () => {})
    const { user } = renderRail({ activeTenant: TENANT_A, selectTenant, handlers: [memberships([TENANT_A, TENANT_B]).handler] })
    await user.click(await screen.findByTestId('workspace-switcher'))
    expect(await screen.findByTestId('workspace-switch-1')).toHaveAttribute('data-disabled')
    await user.click(screen.getByTestId('workspace-switch-2'))
    expect(selectTenant).toHaveBeenCalledTimes(1)
    expect(selectTenant).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 2 }))
  })

  // 전환할 다른 워크스페이스가 없으면(목록 1개) 표시 전용 — 그 하나가 현재 워크스페이스가 아니어도(경합 직후 등) 고를 수 없다.
  // 현재 워크스페이스는 어차피 비활성이라, 현재가 아닌 하나로 「목록 1개면 비활성」 규칙만 따로 본다.
  test('멤버십이 1개뿐이면 전환 항목이 비활성(표시 전용)이다', async () => {
    const selectTenant = vi.fn(async () => {})
    const { user } = renderRail({ activeTenant: TENANT_A, selectTenant, handlers: [memberships([TENANT_B]).handler] })
    await user.click(await screen.findByTestId('workspace-switcher'))
    expect(await screen.findByTestId('workspace-switch-2')).toHaveAttribute('data-disabled')
    await user.click(screen.getByTestId('workspace-switch-2'))
    expect(selectTenant).not.toHaveBeenCalled()
  })
})

describe('사용자 메뉴 — 새 소식(WP-439)', () => {
  // 메뉴 순서는 사용자가 익힌 위치 — 프로필 → 새 소식 → 테마 전환 → 로그아웃.
  test('첫 방문이면 아바타·항목에 점이 있고, 메뉴 순서는 프로필 → 새 소식 → 테마 전환 → 로그아웃', async () => {
    const { user } = renderRail()
    expect(await screen.findByTestId('rail-user-avatar-dot')).toBeInTheDocument()
    await user.click(screen.getByTestId('rail-user-menu'))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((e) => e.textContent?.trim() ?? '')).toEqual([
      expect.stringContaining('프로필'),
      expect.stringContaining('새 소식'),
      expect.stringContaining('테마 전환'),
      expect.stringContaining('로그아웃'),
    ])
    expect(within(screen.getByTestId('whats-new-menu-item')).getByTestId('whats-new-dot')).toBeInTheDocument()
  })

  // 현재 노트 본문·날짜, 접힌 이전 소식(펼치면 보임), 숨김 노트는 어디에도 없다. 열면 확인 처리돼 점이 바로 꺼진다.
  test('새 소식 창 — 현재 노트와 접힌 이전 소식을 보이고 숨김 노트는 없으며, 열면 점이 꺼지고 확인 버전을 남긴다', async () => {
    const { user } = renderRail()
    await user.click(await screen.findByTestId('rail-user-menu'))
    await user.click(await screen.findByTestId('whats-new-menu-item'))
    const dialog = await screen.findByTestId('whats-new-dialog')
    expect(dialog).toHaveTextContent('한글 문서를 바로 미리볼 수 있습니다')
    expect(dialog).toHaveTextContent('2026-10-10')
    expect(within(dialog).queryByText('이전 기능')).not.toBeInTheDocument()
    await user.click(within(dialog).getByTestId('whats-new-previous-0.8.0'))
    expect(within(dialog).getByText('이전 기능')).toBeInTheDocument()
    expect(within(dialog).queryByTestId('whats-new-previous-0.9.1')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('아직 공개하지 않는 노트')).not.toBeInTheDocument()

    expect(screen.queryByTestId('rail-user-avatar-dot')).not.toBeInTheDocument()
    expect(window.localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBe('0.9.0')
  })

  test('이미 현재 버전을 본 브라우저는 처음부터 아바타·항목에 점이 없다', async () => {
    window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, '0.9.0')
    const { user } = renderRail()
    await user.click(await screen.findByTestId('rail-user-menu'))
    expect(await screen.findByTestId('whats-new-menu-item')).toBeInTheDocument()
    expect(screen.queryByTestId('whats-new-dot')).not.toBeInTheDocument()
    expect(screen.queryByTestId('rail-user-avatar-dot')).not.toBeInTheDocument()
  })
})

// ─── 알림 인박스 ───

/** 알림 1건 — e2e/pages/inbox.spec.ts 와 같은 기본값(이름에 AI 가 없는 AGENT 의 코멘트). */
function notif(over: Partial<NotificationResponse> = {}): NotificationResponse {
  return {
    id: 1,
    type: 'COMMENTED',
    actorId: 9,
    actorName: 'AI 동료',
    actorKind: 'AGENT',
    issueId: 7,
    projectKey: 'WP',
    issueNumber: 3,
    issueTitle: '리팩터링',
    commentId: 55,
    eventId: null,
    eventTitle: null,
    eventStartsAt: null,
    read: false,
    createdAt: new Date().toISOString(),
    ...over,
  }
}

/**
 * 인박스를 열고 행이 그려질 때까지 기다린다. reads 는 읽음 POST 를 받은 알림 id 목록.
 * archive 는 「읽은 알림 보관」(WP-1689) 요청 횟수, unarchived 는 되돌리기 요청 바디의 ids 목록. archivedIds 는 보관 응답.
 */
async function openInbox(
  list: NotificationResponse[] | ((offset: string | null) => NotificationResponse[]),
  unread = 1,
  archivedIds: number[] = [],
) {
  const reads: number[] = []
  const readAll = { count: 0 }
  const archive = { count: 0 }
  const unarchived: number[][] = []
  const view = renderRail({
    inbox: unread,
    handlers: [
      http.get('/api/v1/notifications', ({ request }) => {
        const offset = new URL(request.url).searchParams.get('offset')
        return HttpResponse.json(typeof list === 'function' ? list(offset) : list)
      }),
      http.post('/api/v1/notifications/:id/read', ({ params }) => {
        reads.push(Number(params.id))
        return new HttpResponse(null, { status: 204 })
      }),
      http.post('/api/v1/notifications/read-all', () => {
        readAll.count++
        return new HttpResponse(null, { status: 204 })
      }),
      http.post('/api/v1/notifications/archive-read', () => {
        archive.count++
        return HttpResponse.json({ archivedIds })
      }),
      http.post('/api/v1/notifications/unarchive', async ({ request }) => {
        const body = (await request.json()) as { ids: number[] }
        unarchived.push(body.ids)
        return HttpResponse.json({ restoredIds: body.ids })
      }),
    ],
  })
  await view.user.click(await screen.findByTestId('inbox-trigger'))
  const panel = await screen.findByTestId('inbox-panel')
  return { ...view, panel, reads, readAll, archive, unarchived }
}

describe('알림 인박스', () => {
  test('안 읽은 수가 종 배지로 보인다', async () => {
    renderRail({ inbox: 3 })
    expect(await screen.findByTestId('inbox-badge')).toHaveTextContent('3')
  })

  // #698 — 패널은 「알림」 이름의 대화상자. WP-935 — AGENT 행위자에는 공용 에이전트 배지(Bot + 「에이전트」, ai-accent 토큰).
  test('패널을 열면 목록을 보이고 「알림」 이름을 가지며, AI 행위자에 에이전트 배지를 단다', async () => {
    const { panel } = await openInbox([notif({ actorName: '업무 비서' })])
    expect(panel).toHaveAttribute('aria-label', '알림')
    const item = (await screen.findAllByTestId('inbox-item'))[0]
    expect(item).toHaveTextContent('업무 비서')
    expect(item).toHaveTextContent('WP-3 리팩터링')
    const badge = within(item).getByTestId('agent-badge')
    expect(badge).toHaveTextContent('에이전트')
    expect(badge.className).toMatch(/bg-ai-accent-subtle/)
  })

  // #636·WP-935 — 이름에 "AI" 가 있어도 배지를 달고, 예전 「AI」 글자 칩은 없다(「AI AI」 중복 없음).
  test('액터 이름에 "AI" 가 있어도 에이전트 배지를 달고 「AI」 글자 칩은 없다', async () => {
    await openInbox([notif({ actorName: 'My AI', actorKind: 'AGENT' })])
    const item = (await screen.findAllByTestId('inbox-item'))[0]
    expect(item).toHaveTextContent('My AI')
    expect(within(item).getByTestId('agent-badge')).toHaveTextContent('에이전트')
    expect(within(item).queryByText('AI', { exact: true })).not.toBeInTheDocument()
  })

  // 디자인 시스템 §2.5 — 아이콘 + 제목 + 설명. #186 — 알림이 없으면 「모두 읽음」이 비활성.
  test('빈 목록은 아이콘·제목·설명의 빈 상태를 보이고 「모두 읽음」이 비활성이다', async () => {
    await openInbox([], 0)
    const empty = await screen.findByTestId('inbox-empty')
    expect(empty).toHaveTextContent('새 알림이 없습니다')
    expect(empty).toHaveTextContent('이슈 배정, 코멘트, 상태 변경 알림이 여기에 표시됩니다.')
    // 06 §B 규격(WP-1939): 아이콘 40px muted — 흐린 opacity-30 이 남지 않는다.
    const icon = empty.querySelector('svg')
    expect(icon).not.toBeNull()
    expect(icon).toHaveClass('h-10', 'w-10', 'text-muted-foreground')
    expect(icon).not.toHaveClass('opacity-30')
    expect(screen.getByTestId('inbox-mark-all')).toBeDisabled()
  })

  test('읽은 알림만 있으면(안 읽음 0) 「모두 읽음」이 비활성이다', async () => {
    await openInbox([notif({ read: true })], 0)
    await screen.findAllByTestId('inbox-item')
    expect(screen.getByTestId('inbox-mark-all')).toBeDisabled()
  })

  test('「모두 읽음」을 누르면 read-all 을 요청한다', async () => {
    const { user, readAll } = await openInbox([notif()])
    await screen.findAllByTestId('inbox-item')
    await waitFor(() => expect(screen.getByTestId('inbox-mark-all')).toBeEnabled())
    await user.click(screen.getByTestId('inbox-mark-all'))
    await waitFor(() => expect(readAll.count).toBe(1))
  })

  // WP-1689 — 제목 줄에 「모두 읽음」·「읽은 알림 보관」. 읽은 알림이 하나도 없으면 보관은 비활성(안 읽은 수와 무관).
  test('제목 줄에 「읽은 알림 보관」이 있고, 목록에 읽은 알림이 없으면 비활성이다', async () => {
    const { panel } = await openInbox([notif({ id: 1 }), notif({ id: 2 })], 2)
    await screen.findAllByTestId('inbox-item')
    const button = within(panel).getByTestId('inbox-archive-read')
    expect(button).toHaveTextContent('읽은 알림 보관')
    expect(button).toBeDisabled()
    expect(within(panel).getByTestId('inbox-mark-all')).toBeInTheDocument()
  })

  test('빈 목록이면 「읽은 알림 보관」이 비활성이다', async () => {
    await openInbox([], 0)
    await screen.findByTestId('inbox-empty')
    expect(screen.getByTestId('inbox-archive-read')).toBeDisabled()
  })

  // 누르면 확인 없이 바로 보관 → 「보관했습니다 · 되돌리기」 토스트. 되돌리기는 방금 받은 id 묶음만 되살린다.
  test('읽은 알림이 있으면 눌러 바로 보관하고, 토스트의 「되돌리기」가 방금 보관한 id 만 되살린다', async () => {
    const { user, archive, unarchived } = await openInbox(
      [notif({ id: 1 }), notif({ id: 2, read: true }), notif({ id: 3, read: true })],
      1,
      [2, 3],
    )
    await screen.findAllByTestId('inbox-item')
    await waitFor(() => expect(screen.getByTestId('inbox-archive-read')).toBeEnabled())
    await user.click(screen.getByTestId('inbox-archive-read'))
    await waitFor(() => expect(archive.count).toBe(1))
    expect(await screen.findByText('보관했습니다')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(unarchived).toEqual([[2, 3]]))
  })

  // 서버의 되돌리기는 한 번에 1,000개까지라, 오래 쓴 사용자의 첫 보관(1,000개 넘음)도 되돌릴 수 있게 1,000개씩 차례로 나눠 보낸다.
  test('1,000개 넘게 보관해도 「되돌리기」는 1,000개씩 나눠 모두 되살린다', async () => {
    const many = Array.from({ length: 2345 }, (_, i) => i + 10)
    const { user, archive, unarchived } = await openInbox([notif({ id: 2, read: true })], 0, many)
    await screen.findAllByTestId('inbox-item')
    await waitFor(() => expect(screen.getByTestId('inbox-archive-read')).toBeEnabled())
    await user.click(screen.getByTestId('inbox-archive-read'))
    await waitFor(() => expect(archive.count).toBe(1))
    await user.click(await screen.findByRole('button', { name: '되돌리기' }))
    await waitFor(() => expect(unarchived.map((ids) => ids.length)).toEqual([1000, 1000, 345]))
    expect(unarchived.flat()).toEqual(many)
  })

  // 그 사이 다른 탭이 이미 보관해 실제로 보관된 것이 없으면 되돌릴 것도 없어 토스트를 띄우지 않는다.
  test('보관된 것이 0개면 토스트를 띄우지 않는다', async () => {
    const { user, archive } = await openInbox([notif({ id: 2, read: true })], 0, [])
    await screen.findAllByTestId('inbox-item')
    await waitFor(() => expect(screen.getByTestId('inbox-archive-read')).toBeEnabled())
    await user.click(screen.getByTestId('inbox-archive-read'))
    await waitFor(() => expect(archive.count).toBe(1))
    // 응답 처리(무효화·토스트 판단)가 끝날 틈을 준 뒤 확인한다.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(screen.queryByText('보관했습니다')).not.toBeInTheDocument()
  })

  // 행 클릭 → 그 알림만 읽음 처리하고 이슈 상세로 간다.
  test('행을 누르면 읽음 요청 후 이슈 상세로 간다', async () => {
    const { user, reads, location } = await openInbox([notif()])
    await user.click((await screen.findAllByTestId('inbox-item'))[0])
    await waitFor(() => expect(reads).toEqual([1]))
    expect(location()).toBe('/projects/WP/issues/3')
  })

  // #613 — 우선순위 변경은 상태 변경과 같은 꼴의 문구. WP-869 — 상태 변경은 새 상태 이름을 받침에 맞는 조사로 싣고, 이름이 없으면 기존 문구.
  test('우선순위·상태 변경 알림 문구 — 새 상태 이름이 있으면 싣는다', async () => {
    const { user, location } = await openInbox(
      [
        notif({ id: 4, type: 'PRIORITY_CHANGED', actorId: 2, actorName: '양동희', actorKind: 'HUMAN', commentId: null }),
        notif({ id: 5, type: 'STATUS_CHANGED', actorName: '김리드', actorKind: 'HUMAN', commentId: null, statusName: '검토 중' }),
        notif({ id: 6, type: 'STATUS_CHANGED', actorName: '박개발', actorKind: 'HUMAN', commentId: null, statusName: null }),
      ],
      3,
    )
    const items = await screen.findAllByTestId('inbox-item')
    expect(items[0]).toHaveTextContent('양동희님이 우선순위를 변경했습니다')
    expect(items[1]).toHaveTextContent("김리드님이 상태를 '검토 중'으로 변경했습니다")
    expect(items[2]).toHaveTextContent('박개발님이 상태를 변경했습니다')
    await user.click(items[0])
    await waitFor(() => expect(location()).toBe('/projects/WP/issues/3'))
  })

  // #659·#585 — 일정 알림(리마인더·초대)은 일정 제목을 보이고 eventId 딥링크로 간다. WP-712 — 변경·취소는 라벨, 취소는 eventId 가 없어 캘린더로.
  test('일정 알림 — 리마인더·초대는 일정 제목과 eventId 딥링크, 변경·취소는 라벨, 취소는 캘린더로 간다', async () => {
    const calendarNotif = (over: Partial<NotificationResponse>) =>
      notif({ actorId: 2, actorName: '양동희', actorKind: 'HUMAN', commentId: null, ...over })
    const { user, location } = await openInbox(
      [
        calendarNotif({ id: 2, type: 'REMINDER', actorId: null, actorName: null, actorKind: null, eventId: 5, eventTitle: '팀 회의', eventStartsAt: '2026-06-10T01:00:00Z' }),
        calendarNotif({ id: 3, type: 'CALENDAR_INVITED', eventId: 6, eventTitle: '분기 킥오프', eventStartsAt: '2026-07-10T01:00:00Z' }),
        calendarNotif({ id: 21, type: 'CALENDAR_EVENT_UPDATED', eventId: 8, eventTitle: '주간 회의', eventStartsAt: '2026-07-10T03:00:00Z' }),
        calendarNotif({ id: 22, type: 'CALENDAR_EVENT_CANCELED', eventId: null, eventTitle: '분기 리뷰', eventStartsAt: '2026-07-11T01:00:00Z' }),
      ],
      4,
    )
    const items = await screen.findAllByTestId('inbox-item')
    expect(items[0]).toHaveTextContent('일정 알림')
    expect(items[0]).toHaveTextContent('팀 회의')
    expect(items[1]).toHaveTextContent('양동희')
    expect(items[1]).toHaveTextContent('일정에 초대했습니다')
    expect(items[1]).toHaveTextContent('분기 킥오프')
    expect(items[2]).toHaveTextContent('일정을 변경했습니다')
    expect(items[2]).toHaveTextContent('주간 회의')
    expect(items[3]).toHaveTextContent('일정을 취소했습니다')
    expect(items[3]).toHaveTextContent('분기 리뷰')

    await user.click(items[1])
    await waitFor(() => expect(location()).toBe('/calendar?eventId=6'))
    await user.click(screen.getByTestId('inbox-trigger'))
    await user.click((await screen.findAllByTestId('inbox-item'))[3])
    await waitFor(() => expect(location()).toBe('/calendar'))
  })

  // WP-452 — 이슈 챗 AI 질문·멘션은 챗 드로워가 열린 이슈 상세(?chat=1)로. WP-650 — 코멘트 멘션은 드로워 없이.
  // WP-913 — AI 검토 요청·차단됨은 서버 푸시와 같은 문구, 검토 요청은 드로워 없이 상세로.
  test('이슈 챗·코멘트 멘션·AI 작업 알림 문구와 이동 주소', async () => {
    const { user, reads, location } = await openInbox(
      [
        notif({ id: 21, type: 'AI_QUESTION', actorName: '개발 에이전트', commentId: null, issueNumber: 12, issueTitle: '알림 연결' }),
        notif({ id: 22, type: 'ISSUE_CHAT_MENTION', actorName: '박민수', actorKind: 'HUMAN', commentId: null, issueNumber: 12, issueTitle: '알림 연결' }),
        notif({ id: 31, type: 'ISSUE_COMMENT_MENTION', actorName: '박민수', actorKind: 'HUMAN', commentId: 501, issueNumber: 12, issueTitle: '알림 연결' }),
        notif({ id: 41, type: 'AI_REVIEW_REQUESTED', actorName: '개발 에이전트', agentWorkState: 'REVIEW', commentId: null, issueNumber: 12, issueTitle: '알림 연결' }),
        notif({ id: 42, type: 'AI_QUESTION', actorName: '개발 에이전트', agentWorkState: 'BLOCKED', commentId: null, issueNumber: 13 }),
      ],
      5,
    )
    const items = await screen.findAllByTestId('inbox-item')
    expect(items[0]).toHaveTextContent('개발 에이전트')
    expect(items[0]).toHaveTextContent('님이 이슈 챗에서 질문했습니다')
    expect(items[0]).toHaveTextContent('WP-12 알림 연결')
    expect(items[1]).toHaveTextContent('박민수님이 이슈 챗에서 회원님을 멘션했습니다')
    expect(items[2]).toHaveTextContent('박민수님이 코멘트에서 회원님을 멘션했습니다')
    expect(items[3]).toHaveTextContent('님이 검토를 요청했습니다')
    expect(items[4]).toHaveTextContent('님이 작업이 차단됐다고 알렸습니다')

    await user.click(items[0])
    await waitFor(() => expect(location()).toBe('/projects/WP/issues/12?chat=1'))
    for (const [index, id] of [
      [2, 31],
      [3, 41],
    ] as const) {
      await user.click(screen.getByTestId('inbox-trigger'))
      await user.click((await screen.findAllByTestId('inbox-item'))[index])
      await waitFor(() => expect(reads).toContain(id))
      expect(location()).toBe('/projects/WP/issues/12')
    }
    expect(reads).toEqual([21, 31, 41])
  })

  // #610 — 20건 상한 해소: 바닥 근처까지 스크롤하면 offset=20 다음 페이지를 요청해 이어 붙인다.
  // jsdom 은 레이아웃이 없어 스크롤 크기를 직접 정해 「바닥에 닿음」을 만든다(닿기 전엔 요청이 없어야 한다).
  // WP-1170 — 관리자가 내 개인 비서 연결을 해제하면 비서 주인이 받는다. 행위자가 없으면(일회성 정리) 「시스템님이」 대신 행위자 없는 문구.
  // 이슈·일정 줄이 붙지 않고, 누르면 다시 연결할 내 비서 설정으로 간다.
  test('개인 비서 연결 해제 알림 — 행위자 유무별 문구, 이슈 줄 없음, 내 비서 설정으로 이동', async () => {
    // 서버는 이슈 필드를 비워 보낸다(null) — 타입은 이슈 알림 기준이라 단언으로 넣는다.
    const revoked = (over: Partial<NotificationResponse>) =>
      notif({
        type: 'PERSONAL_ASSISTANT_REVOKED',
        issueId: null as unknown as number,
        projectKey: null as unknown as string,
        issueNumber: null as unknown as number,
        issueTitle: null as unknown as string,
        commentId: null,
        ...over,
      })
    const { user, reads, location } = await openInbox(
      [
        revoked({ id: 61, actorId: 2, actorName: '김관리', actorKind: 'HUMAN' }),
        revoked({ id: 62, actorId: null, actorName: null, actorKind: null }),
      ],
      2,
    )
    const items = await screen.findAllByTestId('inbox-item')
    expect(items[0]).toHaveTextContent('김관리님이 내 개인 비서의 AI 연결을 해제했습니다 — 다시 연결해 주세요')
    expect(items[1]).toHaveTextContent('내 개인 비서의 AI 연결이 해제됐습니다 — 다시 연결해 주세요')
    expect(items[1]).not.toHaveTextContent('시스템')
    for (const item of items) expect(item).not.toHaveTextContent('null')
    await user.click(items[1])
    await waitFor(() => expect(reads).toEqual([62]))
    expect(location()).toBe('/settings/assistant')
  })

  // WP-1686 — 새 앱 연결: 행위자가 없고 이슈 필드도 null. 앱 이름(message)과 끊기 안내를 보이고, 누르면 설정 › API 토큰으로 간다.
  test('새 앱 연결 알림 — 앱 이름과 끊기 안내, 행위자·이슈 줄 없음, 토큰 설정으로 이동', async () => {
    const { user, reads, location } = await openInbox(
      [
        notif({
          id: 71,
          type: 'OAUTH_APP_CONNECTED',
          actorId: null,
          actorName: null,
          actorKind: null,
          issueId: null as unknown as number,
          projectKey: null as unknown as string,
          issueNumber: null as unknown as number,
          issueTitle: null as unknown as string,
          commentId: null,
          message: 'Claude',
        }),
      ],
      1,
    )
    const item = (await screen.findAllByTestId('inbox-item'))[0]
    expect(item).toHaveTextContent('새 앱 연결 — Claude')
    expect(item).toHaveTextContent('내가 연결하지 않았다면 설정 › API 토큰에서 끊어 주세요')
    // 끊는 곳을 알려 주는 안내라 좁은 화면에서도 끝까지 보여야 한다 — 한 줄 말줄임(truncate) 대신 두 줄까지 감싼다.
    const notice = within(item).getByText('내가 연결하지 않았다면 설정 › API 토큰에서 끊어 주세요')
    expect(notice).not.toHaveClass('truncate')
    expect(notice).toHaveClass('line-clamp-2', 'break-words')
    expect(item).not.toHaveTextContent('시스템')
    expect(item).not.toHaveTextContent('null')
    await user.click(item)
    await waitFor(() => expect(reads).toEqual([71]))
    expect(location()).toBe('/settings/tokens')
    // location() 은 pathname+search 만 돌려주므로 앵커는 BrowserRouter 가 반영한 jsdom 주소에서 본다(WP-1687).
    expect(window.location.hash).toBe('#connected-apps')
  })

  test('목록 끝이 화면에 들어오면 offset 다음 페이지를 요청해 이어 붙인다', async () => {
    const page1 = Array.from({ length: 20 }, (_, i) => notif({ id: 20 - i, issueNumber: 20 - i }))
    const page2 = Array.from({ length: 5 }, (_, i) => notif({ id: 100 - i, issueNumber: 100 - i }))
    const io = controlIntersection()
    const offsets: (string | null)[] = []
    await openInbox((offset) => {
      offsets.push(offset)
      return offset === '20' ? page2 : page1
    }, 25)
    // 첫 커밋은 앞 8행 — 나머지는 전환 렌더로 붙으니 20행이 될 때까지 기다린다(WP-3221)
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(20))
    // 공용 LoadMoreFooter 의 sentinel(WP-1848) — 끝이 화면 밖이면 요청하지 않고, 들어오면 다음 페이지를 요청한다.
    // 지켜보기 전에 보낸 「안 보인다」는 받을 대상이 없어 아무것도 검사하지 못한다 — 지켜본 뒤 보내고, 요청이 갈 틈을 준다(WP-3288)
    await waitFor(() => expect(io.watching()).toContain(screen.getByTestId('inbox-next-page')))
    io.set(() => false)
    await settleAbsence(50)
    expect(offsets).not.toContain('20')

    await io.setUntil(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(25))
    expect(offsets).toContain('20')
    const items = screen.getAllByTestId('inbox-item')
    expect(items[20]).toHaveTextContent('WP-100')
    expect(items[24]).toHaveTextContent('WP-96')
  })
})

// ─── 마지막 위치 복원(WP-3153) ───

describe('마지막 위치 복원(WP-3153)', () => {
  // renderRail 기본은 활성 테넌트가 없다 — 사용자 1·워크스페이스 없음이 주인이다.
  const OWNER = { userId: 1, tenantId: null }

  /** 확인 요청 응답 — 프로젝트·채널·메일 계정·드라이브 공간·폴더 경로. */
  function checkHandlers(projectStatus = 200) {
    return [
      http.get('/api/v1/projects/:key', ({ params }) =>
        projectStatus === 200
          ? HttpResponse.json({ id: 1, key: params.key, name: '워크플레이스' })
          : HttpResponse.json({ message: 'x' }, { status: projectStatus }),
      ),
      http.get('/api/v1/messaging/channels/:id', ({ params }) => HttpResponse.json(createChannel({ id: Number(params.id) }))),
      http.get('/api/v1/mail/accounts', () => HttpResponse.json([{ id: 3, email: 'a@b.c' }])),
      http.get('/api/v1/drive/spaces/:id', ({ params }) => HttpResponse.json({ id: Number(params.id), name: '공간' })),
      http.get('/api/v1/drive/folders/:id/path', () => HttpResponse.json([])),
    ]
  }

  test.each([
    ['작업 관리', 'work', '/mail/3', '/projects/WP/timeline'],
    ['대화', 'chat', '/mail/3', '/chat/channels/12'],
    ['메일', 'mail', '/projects/WP', '/mail/3?box=5'],
    ['드라이브', 'drive', '/mail/3', '/drive/spaces/5?folderId=88'],
  ] as const)('다른 앱에서 「%s」를 누르면 기록한 곳(%s)으로 간다', async (name, app, from, saved) => {
    writeAppLastLocation(app, OWNER, saved)
    const { user, location } = renderRail({ path: from, handlers: checkHandlers() })
    await user.click(await screen.findByRole('link', { name: new RegExp(`^${name}`) }))
    await waitFor(() => expect(location()).toBe(saved))
  })

  test('작업 관리 안(/me/tasks/assigned)에서 「작업 관리」는 기록과 상관없이 전체 보기(/projects)로 간다', async () => {
    writeAppLastLocation('work', OWNER, '/projects/WP')
    const { user, location } = renderRail({ path: '/me/tasks/assigned', handlers: checkHandlers() })
    await user.click(await screen.findByRole('link', { name: '작업 관리' }))
    await waitFor(() => expect(location()).toBe('/projects'))
  })

  test('대화 안(/chat/channels/12)에서 「대화」는 /chat 으로 간다', async () => {
    const { user, location } = renderRail({ path: '/chat/channels/12', handlers: checkHandlers() })
    await user.click(await screen.findByRole('link', { name: /^대화/ }))
    await waitFor(() => expect(location()).toBe('/chat'))
  })

  test('기록이 없으면 링크 주소(/drive)로 간다', async () => {
    const { user, location } = renderRail({ path: '/mail/3', handlers: checkHandlers() })
    await user.click(await screen.findByRole('link', { name: '드라이브' }))
    await waitFor(() => expect(location()).toBe('/drive'))
  })

  test('기록한 프로젝트가 404 면 /projects 로 가고 기록을 지운다', async () => {
    writeAppLastLocation('work', OWNER, '/projects/WP/timeline')
    const { user, location } = renderRail({ path: '/mail/3', handlers: checkHandlers(404) })
    await user.click(await screen.findByRole('link', { name: '작업 관리' }))
    await waitFor(() => expect(location()).toBe('/projects'))
    // 첫 화면 도착 뒤 기록 효과가 돌 틈을 준 다음 본다 — 덮어쓰기를 거짓 통과로 놓치지 않게.
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(readAppLastLocation('work', OWNER)).toBeNull()
  })

  test('확인이 500 으로 실패하면 /projects 로 가고 기록은 남는다', async () => {
    writeAppLastLocation('work', OWNER, '/projects/WP/timeline')
    const { user, location } = renderRail({ path: '/mail/3', handlers: checkHandlers(500) })
    await user.click(await screen.findByRole('link', { name: '작업 관리' }))
    await waitFor(() => expect(location()).toBe('/projects'))
    // 첫 화면 도착 뒤 기록 효과가 돌 틈을 준 다음 본다 — 덮어쓰기를 거짓 통과로 놓치지 않게.
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(readAppLastLocation('work', OWNER)).toBe('/projects/WP/timeline')
  })

  test('확인이 3초 안에 끝나지 않으면 오류로 보고 /projects 로 가며 기록은 남는다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      writeAppLastLocation('work', OWNER, '/projects/WP')
      const { user, location } = renderRail({
        path: '/mail/3',
        // 응답이 오지 않는 확인 — 멈춘 네트워크.
        handlers: [http.get('/api/v1/projects/:key', () => new Promise<never>(() => {}))],
      })
      await user.click(await screen.findByRole('link', { name: '작업 관리' }))
      expect(location()).toBe('/mail/3')
      await act(async () => {
        vi.advanceTimersByTime(3100)
      })
      await waitFor(() => expect(location()).toBe('/projects'))
      await act(() => new Promise((r) => setTimeout(r, 0)))
      expect(readAppLastLocation('work', OWNER)).toBe('/projects/WP')
    } finally {
      vi.useRealTimers()
    }
  })

  // 드라이브 첫 화면(/drive)은 개인 공간으로 replace 리다이렉트한다 — 그 이동도 「기록하지 않음」 표식을 이어 받아야 기록이 남는다.
  test('드라이브 확인이 500 이면 첫 화면 리다이렉트(개인 공간)까지 가도 기록은 남는다', async () => {
    writeAppLastLocation('drive', OWNER, '/drive/spaces/5')
    const { user, location } = renderRail({
      path: '/mail/3',
      handlers: [
        http.get('/api/v1/drive/spaces', () => HttpResponse.json([{ id: 1, name: '내 공간', type: 'PERSONAL' }])),
        http.get('/api/v1/drive/spaces/:id', () => HttpResponse.json({ message: 'x' }, { status: 500 })),
      ],
      children: (
        <Routes>
          <Route path="/drive" element={<DriveIndexRedirect />} />
          <Route path="*" element={null} />
        </Routes>
      ),
    })
    await user.click(await screen.findByRole('link', { name: '드라이브' }))
    await waitFor(() => expect(location()).toBe('/drive/spaces/1'))
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(readAppLastLocation('drive', OWNER)).toBe('/drive/spaces/5')
  })

  // 메일 첫 화면(/mail)은 첫 계정으로 replace 리다이렉트한다 — 그 이동도 기록을 덮지 않아야 한다.
  test('메일 확인이 500 이면 첫 계정 리다이렉트까지 가도 기록은 남는다', async () => {
    writeAppLastLocation('mail', OWNER, '/mail/3?box=5')
    let mailAccountCalls = 0
    const { user, location } = renderRail({
      path: '/projects/WP',
      handlers: [
        // 확인(첫 호출)만 500 으로 실패하고, 첫 화면이 다시 부르는 조회는 성공해 첫 계정으로 리다이렉트한다.
        http.get('/api/v1/mail/accounts', () =>
          ++mailAccountCalls === 1 ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json([{ id: 3, email: 'a@b.c' }]),
        ),
      ],
      children: (
        <Routes>
          <Route path="/mail" element={<MailInboxPage />} />
          <Route path="*" element={null} />
        </Routes>
      ),
    })
    await user.click(await screen.findByRole('link', { name: /^메일/ }))
    await waitFor(() => expect(location()).toBe('/mail/3'))
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(readAppLastLocation('mail', OWNER)).toBe('/mail/3?box=5')
  })

  test('A 확인이 늦는 동안 B 를 누르면 A 응답이 와도 B 의 기록한 곳으로 간다', async () => {
    writeAppLastLocation('work', OWNER, '/projects/WP/timeline')
    writeAppLastLocation('drive', OWNER, '/drive/spaces/5?folderId=88')
    let releaseA: () => void = () => {}
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    const { user, location } = renderRail({
      path: '/mail/3',
      handlers: [
        // 작업 관리(A) 확인만 늦게 응답한다.
        http.get('/api/v1/projects/:key', async ({ params }) => {
          await gateA
          return HttpResponse.json({ id: 1, key: params.key, name: '워크플레이스' })
        }),
        http.get('/api/v1/drive/spaces/:id', ({ params }) => HttpResponse.json({ id: Number(params.id), name: '공간' })),
        http.get('/api/v1/drive/folders/:id/path', () => HttpResponse.json([])),
      ],
    })
    await user.click(await screen.findByRole('link', { name: '작업 관리' }))
    await user.click(await screen.findByRole('link', { name: '드라이브' }))
    await waitFor(() => expect(location()).toBe('/drive/spaces/5?folderId=88'))
    releaseA()
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(location()).toBe('/drive/spaces/5?folderId=88')
  })

  test('같은 사용자라도 다른 워크스페이스의 기록은 쓰지 않는다', async () => {
    writeAppLastLocation('drive', { userId: 1, tenantId: 1 }, '/drive/spaces/5')
    const { user, location } = renderRail({ path: '/mail/3', activeTenant: TENANT_B, handlers: checkHandlers() })
    await user.click(await screen.findByRole('link', { name: '드라이브' }))
    await waitFor(() => expect(location()).toBe('/drive'))
  })

  test('다른 사용자의 기록은 쓰지 않는다', async () => {
    writeAppLastLocation('drive', { userId: 2, tenantId: null }, '/drive/spaces/5')
    const { user, location } = renderRail({ path: '/mail/3', handlers: checkHandlers() })
    await user.click(await screen.findByRole('link', { name: '드라이브' }))
    await waitFor(() => expect(location()).toBe('/drive'))
  })

  test('Ctrl 클릭은 가로채지 않는다(새 탭 열기 유지)', async () => {
    writeAppLastLocation('work', OWNER, '/projects/WP/timeline')
    renderRail({ path: '/mail/3', handlers: checkHandlers() })
    const link = await screen.findByRole('link', { name: '작업 관리' })
    // fireEvent.click 은 preventDefault 되지 않았을 때 true 를 돌려준다.
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true)
  })

  test('이슈 상세(/projects/WP/issues/12)에 있으면 작업 관리 기록은 프로젝트(/projects/WP)다', async () => {
    renderRail({ path: '/projects/WP/issues/12', handlers: checkHandlers() })
    await screen.findByTestId('app-rail')
    await waitFor(() => expect(readAppLastLocation('work', OWNER)).toBe('/projects/WP'))
  })
})
