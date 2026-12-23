// 설정 앱 내비게이션 — 페이지 테스트(WP-971).
// 구 경로 리다이렉트(/profile·/admin/*·/settings/wiki-sharing), 관리 그룹·앱 설정 그룹의 역할별 노출, AdminRoute 직접 주소 차단(「권한 없음」 안내),
// 사이드바 링크로 화면 이동·선택 표시는 브라우저 없이 판정되므로 e2e/pages/settings/settings-nav.spec.ts·settings-layout.spec.ts·notification-settings.spec.ts·
// work-app-settings.spec.ts·wiki-sharing.spec.ts 에서 옮겼다. 선택 항목의 계산된 배경색(@layout)은 settings-nav.spec.ts 에 남는다.
// renderPage 를 쓰는 이유: 라우트 매칭(Navigate·AdminRoute 가드)과 설정 모듈 레이아웃(사이드바)·이동한 화면 내용을 함께 본다.
import type { QueryClient } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { myPermissionsKey } from '@/hooks/queries/useMyPermissions'
import { MOCK_ADMIN_ROLE, MOCK_USER_ROLE } from '@/test/msw/baseHandlers'
import { myPermissionsHandler } from '@/test/msw/myPermissionsHandler'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import { createUser } from '../../../e2e/factories/auth.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'

const ADMIN = { user: createUser({ aiAvailable: false }), roles: [MOCK_ADMIN_ROLE, MOCK_USER_ROLE] }

/** 설정 화면들이 부르는 조회 — 이동한 화면이 그려질 만큼만 빈 응답으로 준다. */
const settingsHandlers = [
  http.get('/api/v1/push/config', () => HttpResponse.json({ enabled: false, vapidPublicKey: null })),
  http.get('/api/v1/admin/issue-relation-types', () => HttpResponse.json([])),
  http.get('/api/v1/admin/wiki/shares', () => HttpResponse.json([])),
  http.get('/api/v1/admin/wiki/share-policy', () => HttpResponse.json({ externalShareEnabled: true })),
  http.get('/api/v1/admin/wiki/recording-policy', () => HttpResponse.json({ enabled: false, retentionDays: 90, engineName: null, engineHost: null })),
  // 구성원 화면(WP-2633)은 역할 배지·필터를 위해 관리자 전용 /users 와 /roles 를 읽는다.
  http.get('/api/v1/users', () => HttpResponse.json(createPageResponse([]))),
  http.get('/api/v1/roles', () => HttpResponse.json([])),
]

/** 그룹 nav 안의 링크 이름들(순서 그대로). */
const linkNames = (group: HTMLElement) => within(group).getAllByRole('link').map((a) => a.textContent?.trim())

/**
 * 내 권한 조회가 끝나(success·error 확정, 요청 없음) 사이드바가 그 결과로 다시 그려질 때까지 기다린다.
 * `await sidebar()` 는 인증만 끝나면 풀려 조회 전에 부재를 단언하는 틈이 있었다 — 항목이 「없다」는 판정은 조회 결과를 받은 뒤에만 의미가 있다.
 */
async function settlePermissions(queryClient: QueryClient, status: 'success' | 'error') {
  await waitFor(
    () => {
      const state = queryClient.getQueryState(myPermissionsKey)
      expect(state?.status).toBe(status)
      expect(state?.fetchStatus).toBe('idle')
    },
    { timeout: PAGE_LOAD_TIMEOUT },
  )
  // 캐시 갱신이 구독자(사이드바)에게 닿는 한 틱을 흘려 보낸다 — 시간 추측이 아니라 대기열 비우기.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const sidebar = () => screen.findByTestId('settings-sidebar', {}, { timeout: PAGE_LOAD_TIMEOUT })

describe('구 경로 리다이렉트', () => {
  test('구 /profile 은 /settings/profile 로 간다', async () => {
    const { location } = renderPage('/profile', { handlers: settingsHandlers })
    expect(await screen.findByRole('heading', { name: '비밀번호 변경' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toBe('/settings/profile')
  })

  // 착지한 구성원 화면은 공용 PageHeader(제목 「구성원」)에 추가 버튼을 둔다(e2e settings-layout.spec 에서 옮김).
  test('구 /admin/users 는 /settings/users 로 가고 구성원 헤더·추가 버튼이 보인다(관리자)', async () => {
    const { location } = renderPage('/admin/users', { ...ADMIN, handlers: settingsHandlers })
    expect(await screen.findByTestId('add-member-button', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByTestId('page-header')).toHaveTextContent('구성원')
    expect(location()).toBe('/settings/users')
  })

  // WP-887 — 「워크스페이스 관리 › 노트 공유」를 「앱 설정 › 노트」로 옮겼다. 옛 주소는 새 주소로 보내고 사이드바는 「노트」를 고른다.
  test('옛 /settings/wiki-sharing 은 /settings/apps/wiki 로 가고 사이드바 「앱 설정 › 노트」가 선택된다 (WP-887)', async () => {
    const { location } = renderPage('/settings/wiki-sharing', { ...ADMIN, handlers: settingsHandlers })
    expect(await screen.findByTestId('wiki-sharing-admin-page', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toBe('/settings/apps/wiki')
    expect(within(screen.getByTestId('settings-apps-group')).getByRole('link', { name: '노트' })).toHaveAttribute('aria-current', 'page')
  })
})

describe('일반 사용자', () => {
  test('관리 그룹·앱 설정 그룹이 없고 「내 공유」는 보인다', async () => {
    renderPage('/settings/profile', { handlers: settingsHandlers })
    const nav = await sidebar()
    expect(within(nav).getByRole('link', { name: '내 공유' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: '화면' })).toBeInTheDocument() // WP-2269
    expect(screen.queryByTestId('settings-admin-group')).not.toBeInTheDocument()
    expect(screen.queryByTestId('settings-apps-group')).not.toBeInTheDocument()
  })

  // AdminRoute 가 화면을 그리지 않고 「권한 없음」을 안내한다(홈으로 보내지 않는다, WP-3108).
  // 권한 없는 일반 사용자에게는 화면이 요구하는 권한 이름이 안내된다(WP-3109 로 권한으로 열림).
  // 옛 노트 공유 주소는 리다이렉트가 가드 밖에 있어 새 주소로 먼저 가고, 도착지 화면에서 막힌다.
  test.each([
    ['/settings/users', '/settings/users', '필요한 권한: 구성원 조회(user:read)'],
    ['/settings/apps/work', '/settings/apps/work', '필요한 권한: 작업 관리 설정(issue_relation_type:manage)'],
    ['/settings/apps/wiki', '/settings/apps/wiki', '필요한 권한: 노트 공유 관리(wiki_share:manage)'],
    ['/settings/wiki-sharing', '/settings/apps/wiki', '필요한 권한: 노트 공유 관리(wiki_share:manage)'],
  ])(
    '%s 직접 접근은 %s 에서 「권한 없음」·필요한 권한 안내가 보이고 화면은 그려지지 않는다',
    async (path, landed, hint) => {
      const { location } = renderPage(path, { handlers: settingsHandlers })
      expect(await screen.findByText('권한 없음', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
      expect(screen.getByText(hint)).toBeInTheDocument()
      expect(location()).toBe(landed)
      expect(screen.queryByTestId('work-app-settings-page')).not.toBeInTheDocument()
      expect(screen.queryByTestId('wiki-sharing-admin-page')).not.toBeInTheDocument()
      expect(screen.queryByTestId('add-member-button')).not.toBeInTheDocument()
    },
  )

  test('사이드바 「알림」으로 알림 설정 화면에 간다', async () => {
    const { user, location } = renderPage('/settings/profile', { handlers: settingsHandlers })
    await user.click(within(await sidebar()).getByRole('link', { name: '알림' }))
    expect(await screen.findByTestId('notification-settings-page')).toBeInTheDocument()
    expect(location()).toBe('/settings/notifications')
  })
})

describe('관리자', () => {
  // WP-887 — 앱 설정 그룹에 「작업 관리·노트」가 있고, 작업 관리로 가면 그 링크가 선택된다.
  test('사이드바 「앱 설정 › 작업 관리」로 이동하고 선택 표시가 붙는다 (WP-887)', async () => {
    const { user, location } = renderPage('/settings/profile', { ...ADMIN, handlers: settingsHandlers })
    await sidebar()
    const group = screen.getByTestId('settings-apps-group')
    expect(within(group).getByRole('link', { name: '노트' })).toBeInTheDocument()
    await user.click(within(group).getByRole('link', { name: '작업 관리' }))
    expect(await screen.findByTestId('work-app-settings-page')).toBeInTheDocument()
    expect(location()).toBe('/settings/apps/work')
    expect(within(group).getByRole('link', { name: '작업 관리' })).toHaveAttribute('aria-current', 'page')
  })
})

// WP-3037 — 「휴무일」은 관리자에게만, SSO 바로 다음에 보인다.
describe('휴무일 항목 (WP-3037)', () => {
  test('관리자에게 「휴무일」이 SSO 바로 다음에 있다', async () => {
    renderPage('/settings/profile', { ...ADMIN, handlers: settingsHandlers })
    await sidebar()
    const links = within(screen.getByRole('navigation', { name: '워크스페이스 관리' })).getAllByRole('link').map((a) => a.textContent?.trim())
    expect(links[links.indexOf('SSO') + 1]).toBe('휴무일')
  })

  test('일반 사용자에게는 「휴무일」이 없다', async () => {
    renderPage('/settings/profile', { handlers: settingsHandlers })
    await sidebar()
    expect(screen.queryByRole('link', { name: '휴무일' })).not.toBeInTheDocument()
  })
})

// WP-3108 — 관리 항목은 ADMIN 역할이 아니라 화면별 권한으로 항목 단위로 거른다.
describe('관리 항목 권한 거르기 (WP-3108)', () => {
  test('audit:read 구성원은 「워크스페이스 관리」에 감사 로그·도움말 측정만 보이고 「앱 설정」은 없다', async () => {
    renderPage('/settings/profile', { handlers: [myPermissionsHandler(['audit:read']), ...settingsHandlers] })
    await sidebar()
    const group = await screen.findByTestId('settings-admin-group')
    expect(linkNames(group)).toEqual(['감사 로그', '도움말 측정'])
    expect(screen.getByRole('navigation', { name: '워크스페이스 관리' })).toBeInTheDocument()
    expect(screen.queryByTestId('settings-apps-group')).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '앱 설정' })).not.toBeInTheDocument()
    expect(screen.queryByText('앱 설정')).not.toBeInTheDocument()
  })

  test('관리 권한이 없는 구성원은 두 그룹과 헤더가 모두 없다', async () => {
    const { queryClient } = renderPage('/settings/profile', { handlers: [myPermissionsHandler([]), ...settingsHandlers] })
    await sidebar()
    await settlePermissions(queryClient, 'success')
    expect(screen.queryByTestId('settings-admin-group')).not.toBeInTheDocument()
    expect(screen.queryByTestId('settings-apps-group')).not.toBeInTheDocument()
    expect(screen.queryByText('워크스페이스 관리')).not.toBeInTheDocument()
    expect(screen.queryByText('앱 설정')).not.toBeInTheDocument()
  })

  test('권한 조회가 처음부터 실패하면(받아 둔 권한 없음) 두 그룹이 없다', async () => {
    const { queryClient } = renderPage('/settings/profile', { handlers: [myPermissionsHandler({ status: 500 }), ...settingsHandlers] })
    await sidebar()
    // 실패가 확정될 때까지 기다린 뒤에도 관리 항목이 없어야 한다(조회 중 깜빡임이 아니라 실패 상태를 본다).
    await settlePermissions(queryClient, 'error')
    expect(screen.queryByTestId('settings-admin-group')).not.toBeInTheDocument()
    expect(screen.queryByTestId('settings-apps-group')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '프로필' })).toBeInTheDocument()
  })

  test('ADMIN 은 지금과 같은 항목을 같은 순서로 전부 본다', async () => {
    renderPage('/settings/profile', { ...ADMIN, handlers: settingsHandlers })
    await sidebar()
    expect(linkNames(screen.getByTestId('settings-admin-group'))).toEqual([
      '구성원', '에이전트', 'AI 현황', 'AI 정책', '역할', 'SSO', '휴무일', '감사 로그', '도움말 측정',
    ])
    expect(linkNames(screen.getByTestId('settings-apps-group'))).toEqual(['작업 관리', '노트', '결재'])
  })
})

// WP-3109 — 구성원·역할·SSO·앱 설정이 권한으로 열려 사이드바에 항목 단위로 보인다.
describe('권한별 사이드바 항목 (WP-3109)', () => {
  test('user:read 만 있으면 「워크스페이스 관리」에 구성원만 보이고 「앱 설정」은 없다', async () => {
    renderPage('/settings/profile', { handlers: [myPermissionsHandler(['user:read']), ...settingsHandlers] })
    await sidebar()
    const group = await screen.findByTestId('settings-admin-group')
    expect(linkNames(group)).toEqual(['구성원'])
    expect(screen.queryByTestId('settings-apps-group')).not.toBeInTheDocument()
  })

  test('role:read + sso:manage 면 역할·SSO 만 그 순서로 보인다', async () => {
    renderPage('/settings/profile', { handlers: [myPermissionsHandler(['role:read', 'sso:manage']), ...settingsHandlers] })
    await sidebar()
    const group = await screen.findByTestId('settings-admin-group')
    expect(linkNames(group)).toEqual(['역할', 'SSO'])
  })

  test('issue_relation_type:manage + wiki_share:manage 면 「앱 설정」에 작업 관리·노트가 보이고 관리 그룹은 없다', async () => {
    renderPage('/settings/profile', {
      handlers: [myPermissionsHandler(['issue_relation_type:manage', 'wiki_share:manage']), ...settingsHandlers],
    })
    await sidebar()
    const group = await screen.findByTestId('settings-apps-group')
    expect(linkNames(group)).toEqual(['작업 관리', '노트'])
    expect(screen.queryByTestId('settings-admin-group')).not.toBeInTheDocument()
  })

  test('휴무일 권한(holiday:manage)만으로는 휴무일이 열리지 않아 항목이 없다', async () => {
    renderPage('/settings/profile', { handlers: [myPermissionsHandler(['holiday:manage']), ...settingsHandlers] })
    await sidebar()
    await waitFor(() => expect(screen.queryByTestId('settings-admin-group')).not.toBeInTheDocument())
  })
})

describe('설정 사이드바 랜드마크', () => {
  test('관리자는 개인 설정·워크스페이스 관리·앱 설정 nav 와 사이드바에 이름이 있다 — 랜드마크 이름(WP-1774)', async () => {
    renderPage('/settings/profile', { ...ADMIN, handlers: settingsHandlers })
    await sidebar()
    const aside = screen.getByRole('complementary', { name: '설정 사이드바' })
    expect(within(aside).getByRole('navigation', { name: '개인 설정' })).toBeInTheDocument()
    expect(within(aside).getByRole('navigation', { name: '워크스페이스 관리' })).toBeInTheDocument()
    expect(within(aside).getByRole('navigation', { name: '앱 설정' })).toBeInTheDocument()
  })

  test('일반 사용자는 개인 설정 nav 만 있다 — 랜드마크 이름(WP-1774)', async () => {
    renderPage('/settings/profile', { handlers: settingsHandlers })
    await sidebar()
    const aside = screen.getByRole('complementary', { name: '설정 사이드바' })
    expect(within(aside).getByRole('navigation', { name: '개인 설정' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '워크스페이스 관리' })).toBeNull()
    expect(screen.queryByRole('navigation', { name: '앱 설정' })).toBeNull()
  })
})
