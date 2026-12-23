// WP-3368 설정 › AI 정책 — 사이드바에서 들어가 웹 검색 허용을 끄는 배선(@wiring).
// 권한 없음·에이전트 화면에서 빠진 것은 src/pages/admin/aiPolicy.test.tsx, 절의 로딩·실패·저장 동작은
// src/pages/admin/workspaceAiSettings.test.tsx(vitest)가 지킨다.
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

test('사이드바에서 AI 정책으로 이동하고 웹 검색 허용을 끈다', { tag: '@wiring' }, async ({ adminPage: page }) => {
  // GET 은 fixture 기본(허용)을 그대로 쓴다 — 같은 주소에 PUT 만 덮는다.
  const put = await mockApi(page, 'PUT', '/api/v1/admin/workspace-ai-settings', { webSearchAllowed: false }, { capture: true })
  await page.goto('/settings/profile')
  await page.getByTestId('settings-admin-group').getByRole('link', { name: 'AI 정책' }).click()
  await expect(page).toHaveURL(/\/settings\/ai-policy$/)
  await page.getByRole('switch', { name: '웹 검색 허용' }).click()
  await expect.poll(() => put.lastRequest()?.payload).toEqual({ webSearchAllowed: false })
})
