// WP-2585 — 모바일 /notifications(390px) 에서 행 첫 줄의 긴 무공백 문자열이 목록을 가로로 넘치게 하던 결함의 회귀.
// 폭·넘침·겹침은 브라우저 레이아웃이 있어야 알 수 있어(@layout) E2E 로 둔다.
import { mockApi } from '../../fixtures/api-mock'
import { expectRowsFit, longNotifications } from '../../fixtures/inbox-row-overflow'
import { expectNoHorizontalOverflow, test } from '../../fixtures/mobile.fixture'

test('모바일 알림 화면에서 첫 줄의 긴 무공백 문자열이 390px 안에서 줄바꿈된다 (WP-2585)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockApi(page, 'GET', '/api/v1/notifications', longNotifications())
  await mockApi(page, 'GET', '/api/v1/notifications/archived', [])
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 3 })
  await page.goto('/notifications')
  await expectRowsFit(page)
  await expectNoHorizontalOverflow(page)
})
