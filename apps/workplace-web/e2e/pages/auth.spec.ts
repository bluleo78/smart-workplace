// 인증 진입 E2E — 로그인 화면·인증 셸 진입·로그아웃 흐름·관리자 화면 진입의 배선만 남긴다.
// 로그아웃 뒤 이슈 본문 초안 정리(WP-699)·다음 사용자에게 앞 사용자 캐시가 안 보이는 것(WP-700)은
// 페이지 테스트 src/pages/authSession.test.tsx 가, 로그인 폼 payload·오류 문구는 src/pages/publicRoutes.test.tsx 가 지킨다(WP-971).
import { expect, test } from '../fixtures/auth.fixture'
import { mockApi } from '../fixtures/api-mock'

// 로그인 페이지 자체 진입 (인증 불필요)
test('로그인 페이지가 보인다', { tag: ['@wiring', '@smoke'] }, async ({ page }) => {
  // #495 — 로그인 페이지가 마운트 시 가입 가용성을 조회하므로 기본 스텁(가용)으로 백엔드 누수 방지.
  await mockApi(page, 'GET', '/api/v1/auth/signup-available', { available: true })
  // WP-48 — 로그인 페이지가 마운트 시 SSO 가용성(/auth/sso/status)도 조회한다. 미스텁 시 로컬 백엔드로 누수돼 401 → refresh 실패 → /login 강제 이동으로 테스트가 깨진다.
  await mockApi(page, 'GET', '/api/v1/auth/sso/status', { m365: false })
  await page.goto('/login')
  await expect(page.getByText('Gen:iA Works')).toBeVisible()
  await expect(page.getByRole('button', { name: /로그인/ })).toBeVisible()
})

// 인증된 상태로 진입 시 홈이 보인다 (HomePage)
test('인증 상태에서 홈에 진입한다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
  await page.goto('/')
  // 셸 전환 — 좌측 앱 레일(LNB)이 보이면 인증 셸 진입 성공.
  await expect(page.getByTestId('app-rail')).toBeVisible()
  // 홈은 사이드바 대신 상단 헤더가 모듈 타이틀("홈")을 타 모듈과 동일하게 보여준다(#505).
  await expect(page.getByTestId('canvas-header').getByText('홈')).toBeVisible()
})

// 헤더 사용자 메뉴에서 로그아웃 — 서버 호출 + 로그인 페이지 이동
test('헤더 메뉴에서 로그아웃하면 로그인 페이지로 이동한다', { tag: ['@flow', '@smoke'] }, async ({ authenticatedPage: page }) => {
  const logoutCapture = await mockApi(page, 'POST', '/api/v1/auth/logout', {}, { capture: true })

  await page.goto('/')
  // 셸 전환 — 사용자 메뉴는 앱 레일 하단으로 이동(AppRailUserMenu).
  await expect(page.getByTestId('app-rail')).toBeVisible()

  await page.getByRole('button', { name: '사용자 메뉴' }).click()
  await page.getByRole('menuitem', { name: '로그아웃' }).click()

  // 서버 logout 호출 + /login 이동
  await logoutCapture.waitForRequest()
  await expect(page).toHaveURL(/\/login$/)
})

// ADMIN 권한이면 사용자 관리 페이지 진입 가능
test('관리자 권한으로 사용자 관리 페이지에 진입한다', { tag: ['@wiring', '@smoke'] }, async ({ adminPage: page }) => {
  // 페이지가 호출하는 사용자 목록 API 를 빈 배열로 모킹
  await page.route('**/api/v1/users**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ content: [], page: 0, size: 50, totalElements: 0, totalPages: 0 }),
    }),
  )
  await page.goto('/settings/users')
  // 페이지 자체가 렌더 (NotFound 가 아님) 만 확인 — 실제 표 내용은 폴리싱 후
  await expect(page).toHaveURL(/\/settings\/users/)
})
