// WP-2585 — 인박스 행 첫 줄(span.font-medium)의 긴 무공백 문자열(앱 이름·URL·긴 이름)이 320px 팝오버 폭을 넘어
// 목록이 가로로 넘치고 상대 시각과 겹치던 결함의 회귀. 폭·넘침·겹침은 브라우저 레이아웃이 있어야 알 수 있어(@layout) E2E 로 둔다.
import { mockApi } from '../fixtures/api-mock'
import { test } from '../fixtures/auth.fixture'
import { expectRowsFit, longNotifications } from '../fixtures/inbox-row-overflow'

test('인박스 행 첫 줄의 긴 무공백 문자열이 팝오버 폭 안에서 줄바꿈된다 (WP-2585)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockApi(page, 'GET', '/api/v1/notifications', longNotifications())
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 3 })
  await page.goto('/')
  await page.getByTestId('inbox-trigger').click()
  await expectRowsFit(page)
})
