// M365 OAuth 팝업 콜백 E2E — 성공 경로의 배선(라우트 → POST /complete → 성공 UI + opener 통지) 1건만 남긴다.
// 동의 거부(백엔드 호출 없음)·백엔드 400 의 실패 UI·통지는 화면 테스트 src/pages/publicRoutes.test.tsx 가 지킨다(WP-971).
// 완료 API 는 로그인한 본인만 부르므로(WP-1289) 팝업도 로그인된 세션(refresh 쿠키)으로 착지한다 — authenticatedPage 를 쓴다.
import type { Page } from '@playwright/test'

import { expect, test } from '../../fixtures/auth.fixture'

import { trackRequests } from '../../fixtures/requests'

// opener.postMessage 스파이 설치(팝업 컨텍스트 모사) — 콜백 페이지는 실제로 항상 팝업이므로
// opener 가 존재한다. opener 가 없으면 페이지가 /settings/mail 로 navigate 하여 에러 UI 가
// 사라지는 별개 경로를 타므로, 모든 케이스에서 팝업 컨텍스트를 모사해 에러/성공 UI 를 안정적으로 검증한다.
async function installOpenerSpy(page: Page) {
  await page.addInitScript(() => {
    ;(window as unknown as { __posted: unknown[] }).__posted = []
    Object.defineProperty(window, 'opener', {
      configurable: true,
      value: {
        postMessage: (msg: unknown) =>
          (window as unknown as { __posted: unknown[] }).__posted.push(msg),
      },
    })
  })
}

// 팝업 콜백 페이지: code/state → POST /complete 중계 → 결과 통지 + 성공/실패 UI.
// opener.postMessage 를 스파이로 가로채 통지 페이로드를 검증한다.
test.describe('M365 OAuth 콜백 페이지', () => {
  test('성공: code/state 를 POST /complete 로 보내고 성공 UI + opener 통지', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
    await installOpenerSpy(page)

    const completes = trackRequests(page, 'POST', '/api/v1/mail/oauth/m365/complete')
    await page.route('**/api/v1/mail/oauth/m365/complete', async (route) => {
      await route.fulfill({ status: 200, json: { connected: true } })
    })

    await page.goto('/oauth/m365/callback?code=AUTHCODE&state=STATE123')

    await expect(page.getByText('연결되었습니다.', { exact: false })).toBeVisible()
    expect(completes.lastBody()).toEqual({ code: 'AUTHCODE', state: 'STATE123' })
    const posted = await page.evaluate(
      () => (window as unknown as { __posted: unknown[] }).__posted,
    )
    expect(posted).toContainEqual({ source: 'm365-oauth', ok: true, state: 'STATE123' })
  })
})
