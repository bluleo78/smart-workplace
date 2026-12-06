import type { Route } from '@playwright/test'

import { expect, test } from '../fixtures/auth.fixture'
import { mockMyAssistantModels, mockMyAssistantStatus } from '../fixtures/my-assistant-mock'
import { trackRequests } from '../fixtures/requests'

// 설정 > AI 비서 「개인 비서」 섹션 E2E — 브라우저가 있어야 판정되는 것만 남긴다(WP-966).
// - @wiring: /settings/assistant 진입 → 상태 조회 → anthropic 토큰 등록 → 재조회로 설정됨(화면당 1건, 페이지 제목 포함)
// - @platform: Gen:iA 연결 시작 → 새 탭(팝업) → 완료 → 모델 갱신·등록 → 연결 해제(WP-2174)
// 등록 폼 payload(opencode 프로브·모델·접두), 모델 미선택·짧은 토큰 차단, 모델 목록·로딩·빈 목록 폴백, 이름·모델·생각의 깊이
// 변경 payload, API 실패 토스트, 토큰 라벨 표시, Gen:iA 카드·연결됨 메타·다시 로그인은 화면 테스트
// src/pages/profile/personalAssistantSection.test.tsx 가 지킨다. 이미지 입력(vision) 선택 3건(등록 폼 자동 감지·수동 입력·등록 뒤 모델 변경)도 거기로 옮겼다(WP-2419).

interface AssistantStatusFixture {
  configured: boolean
  tokenLabel: string | null
  tokenLastUsedAt: string | null
  model: string | null
  thinkingDepth: string | null
  name?: string | null
  provider?: string | null
  baseUrl?: string | null
  vision?: boolean | null
  // WP-2174: Gen:iA 로그인 메타 — 직접 붙인 연결엔 없다(선택 필드).
  loginSource?: string | null
  loginEmail?: string | null
  loginExpiresAt?: string | null
}

function unconfiguredStatus(): AssistantStatusFixture {
  return {
    configured: false,
    tokenLabel: null,
    tokenLastUsedAt: null,
    model: null,
    thinkingDepth: null,
    name: null,
    provider: null,
    baseUrl: null,
  }
}

function configuredStatus(overrides: Partial<AssistantStatusFixture> = {}): AssistantStatusFixture {
  return {
    configured: true,
    tokenLabel: null,
    tokenLastUsedAt: null,
    model: 'claude-sonnet-4-6',
    thinkingDepth: 'HIGH',
    name: null,
    provider: 'anthropic',
    baseUrl: null,
    ...overrides,
  }
}

// ── WP-2174: Gen:iA 브라우저 로그인 — 서버 GeniaLoginResponse 와 같은 모양 ─────────────────
const GENIA_BASE_URL = 'https://genia.example/v1'
const GENIA_TOKEN_EXPIRES = '2099-12-31T12:00:00+09:00'
const GENIA_AUTHORIZE_URL = 'https://login.microsoftonline.com/authorize?state=abc'

/** 시작(201)·대기(GET) 응답 — 진행 만료 10분을 응답 시점 기준으로 준다. */
function geniaPendingBody() {
  return {
    id: 'login-1',
    status: 'PENDING',
    authorizeUrl: GENIA_AUTHORIZE_URL,
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    accountId: null,
    accountEmail: null,
    errorMessage: null,
    accessToken: null,
    baseURL: GENIA_BASE_URL,
  }
}

/** 성공(GET) 응답 — 토큰·이메일·만료·주소 가 웹 등록(PUT)으로 그대로 옮겨간다. */
function geniaSucceededBody() {
  return {
    id: 'login-1',
    status: 'SUCCEEDED',
    authorizeUrl: null,
    expiresAt: GENIA_TOKEN_EXPIRES,
    accountId: null,
    accountEmail: 'test@x.com',
    errorMessage: null,
    accessToken: 'at-genia',
    baseURL: GENIA_BASE_URL,
  }
}

/** Gen:iA 로그인으로 연결된 비서 상태 — 배지·이메일·만료 예정 표시용. */
function geniaConnectedStatus(): AssistantStatusFixture {
  return {
    ...configuredStatus({ model: 'genia/gpt-5', provider: 'opencode', baseUrl: GENIA_BASE_URL, thinkingDepth: null }),
    loginSource: 'genia',
    loginEmail: 'test@x.com',
    loginExpiresAt: GENIA_TOKEN_EXPIRES,
  }
}

// GET 상태 — 공용 목(my-assistant-mock)에 이 spec 의 상태 타입을 붙인다.
const mockStatus = (page: import('@playwright/test').Page, get: () => AssistantStatusFixture) => mockMyAssistantStatus(page, get)

// PUT /users/me/assistant/credential — 성공 응답. 등록 요청 tracker 를 돌려준다.
function mockCredentialRegister(
  page: import('@playwright/test').Page,
  onSuccess?: () => void,
) {
  const requests = trackRequests(page, 'PUT', '/api/v1/users/me/assistant/credential')
  page.route('**/api/v1/users/me/assistant/credential', (route: Route) => {
    if (route.request().method() === 'PUT') {
      onSuccess?.()
      return route.fulfill({ status: 204, body: '' })
    }
    return route.fallback()
  })
  return requests
}

// GET /users/me/assistant/models — 설정된 비서의 서버 모델 목록(공용 목).
const mockModels = mockMyAssistantModels

// POST /users/me/assistant/models/probe — 성공/실패 응답. 프로브 요청 tracker 를 돌려준다.
function mockProbe(
  page: import('@playwright/test').Page,
  opts: { status: 200 | 502; models?: Array<{ id: string; label: string }> },
) {
  const requests = trackRequests(page, 'ANY', '/api/v1/users/me/assistant/models/probe')
  page.route('**/api/v1/users/me/assistant/models/probe', (route) => {
    if (opts.status === 502) {
      return route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ message: '프로바이더 연결에 실패했습니다' }),
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ models: opts.models ?? [] }),
    })
  })
  return requests
}

test.describe('프로필 개인 비서', () => {
  test('미설정 → anthropic 토큰 등록 → 설정됨', { tag: ['@wiring', '@smoke'] }, async ({
    authenticatedPage: page,
  }) => {
    let configured = false
    await mockStatus(page, () => (configured ? configuredStatus() : unconfiguredStatus()))
    const requests = mockCredentialRegister(page, () => {
      configured = true
    })
    await mockModels(page, [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }])

    await page.goto('/settings/assistant')
    // 페이지 제목 = 사이드바 메뉴 라벨(#651)
    await expect(page.getByRole('heading', { name: 'AI 비서' })).toBeVisible()

    // 기본 선택 — anthropic.
    await expect(page.getByTestId('credential-provider-anthropic')).toBeChecked()

    await page.getByTestId('assistant-token-input').fill('x'.repeat(40))
    await page.getByRole('button', { name: '등록' }).click()

    await expect(page.getByText('개인 비서 토큰을 저장했습니다.')).toBeVisible()
    await expect(page.getByTestId('assistant-configured')).toBeVisible()
    await expect(page.getByTestId('assistant-connection-badge')).toHaveText('Claude 구독')

    expect(requests.count()).toBe(1)
    expect(requests.bodies()[0]).toEqual({ provider: 'anthropic', token: 'x'.repeat(40) })
  })


  // WP-2174 실행 시나리오 — 1) Gen:iA 연결 시작 → 새 탭(팝업)으로 로그인 → 완료 → 모델 드롭다운 갱신 → 등록,
  // 2) 연결 해제로 미설정 폼 복귀. 새 탭을 실제로 여는 브라우저 동작이라 jsdom 화면 테스트 대신 @platform.
  test('Gen:iA 연결 시작→새 탭→완료→모델 갱신→등록, 이어서 연결 해제', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    let configured = false
    let loggedIn = false
    await mockStatus(page, () => (configured ? geniaConnectedStatus() : unconfiguredStatus()))
    const puts = mockCredentialRegister(page, () => {
      configured = true
    })
    await mockProbe(page, { status: 200, models: [{ id: 'genia/gpt-5', label: 'GPT-5' }] })
    await mockModels(page, [{ id: 'genia/gpt-5', label: 'GPT-5' }], 'opencode')

    // Gen:iA 진행 API — 시작(POST)은 PENDING, 조회(GET)은 완료 전 PENDING·완료 뒤 SUCCEEDED, 취소(DELETE)는 204.
    await page.route('**/api/v1/users/me/assistant/genia-logins', (route) => {
      if (route.request().method() === 'POST') {
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(geniaPendingBody()) })
      }
      return route.fallback()
    })
    await page.route('**/api/v1/users/me/assistant/genia-logins/login-1', (route) => {
      const method = route.request().method()
      if (method === 'GET') {
        const body = loggedIn ? geniaSucceededBody() : geniaPendingBody()
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
      }
      if (method === 'DELETE') return route.fulfill({ status: 204, body: '' })
      return route.fallback()
    })
    // 연결 해제(DELETE /users/me/assistant) — 상태 조회(GET)는 앞의 mockStatus 가 받으므로 GET 을 그대로 넘긴다.
    await page.route('**/api/v1/users/me/assistant', (route) => {
      if (route.request().method() === 'DELETE') {
        configured = false
        return route.fulfill({ status: 204, body: '' })
      }
      return route.fallback()
    })
    // 새 탭이 갈 Microsoft 주소 — 격리망 밖이라 응답만 가로채 열린 URL 을 확정적으로 확인한다.
    await page
      .context()
      .route(/login\.microsoftonline\.com/, (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Microsoft 로그인</title>ok' }),
      )

    // 앱의 2초 폴링을 실시간으로 기다리지 않도록 가짜 시계로 당긴다(WP-2419) — 시계는 설치 뒤에도 실제 시간대로 흐른다.
    await page.clock.install()
    await page.goto('/settings/assistant')

    // 시나리오 1 — Gen:iA 카드: 토큰·BaseURL 칸 없이 로그인 칸만 보인다
    await page.getByTestId('credential-provider-genia').click()
    await expect(page.getByTestId('assistant-token-input')).toHaveCount(0)
    await expect(page.getByTestId('credential-base-url')).toHaveCount(0)
    await page.getByTestId('genia-login-start').click()
    const link = page.getByTestId('genia-login-open')
    await expect(link).toBeVisible()

    // 새 탭(팝업)으로 로그인 주소를 연다
    const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])
    await expect(popup).toHaveURL(/login\.microsoftonline\.com/)
    await popup.close()
    loggedIn = true
    await page.clock.runFor(2_000)

    // 완료 → 「로그인됨」 + 자동 프로브 → 모델 드롭다운 갱신(2초 폴링을 시계로 당겼다)
    await expect(page.getByTestId('genia-login-done')).toHaveText('로그인됨 — test@x.com')
    const select = page.getByTestId('credential-model-select')
    await expect(select).toBeVisible()
    await select.click()
    await page.getByRole('option', { name: 'GPT-5' }).click()

    await page.getByRole('button', { name: '등록' }).click()
    await expect(page.getByText('개인 비서를 등록했습니다.')).toBeVisible()
    expect(puts.lastBody()).toMatchObject({
      provider: 'opencode',
      model: 'genia/gpt-5',
      providerConfig: { providerId: 'genia', options: { baseURL: GENIA_BASE_URL, apiKey: 'at-genia' } },
      geniaLogin: { email: 'test@x.com', expiresAt: GENIA_TOKEN_EXPIRES },
    })

    // 연결됨 — Gen:iA 배지·이메일·로그인 만료 예정
    await expect(page.getByTestId('assistant-connection-badge')).toHaveText('Gen:iA')
    const row = page.getByTestId('assistant-genia-connected')
    await expect(row).toContainText('test@x.com')
    await expect(row).toContainText('로그인 만료 예정 2099-12-31')

    // 시나리오 2 — 연결 해제 → 미설정 등록 폼으로 돌아온다
    await page.getByRole('button', { name: '연결 해제' }).click()
    await expect(page.getByText('개인 비서를 해제했습니다.')).toBeVisible()
    await expect(page.getByTestId('credential-provider-anthropic')).toBeChecked()
  })
})
