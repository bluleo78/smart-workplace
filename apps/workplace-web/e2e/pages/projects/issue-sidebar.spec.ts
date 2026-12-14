// 작업 관리 2차 사이드바 E2E — 라우트별 노출 배선(@wiring) 한 줄기만 남긴다.
// 즐겨찾기 팀 프로젝트 링크(name → href·배지·비즐겨찾기 숨김)는 페이지 테스트 src/pages/projects/issueSidebar.test.tsx 가 지킨다(WP-980).
import { expect, test } from '../../fixtures/auth.fixture'

test('이슈 모듈에 2차 사이드바가 보이고 홈에는 없다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
  // useProjects 는 PageResponse<ProjectResponse> 형태(content 배열) 를 기대한다.
  await page.route('**/api/v1/projects**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }),
    }),
  )
  await page.goto('/projects')
  await expect(page.getByTestId('issue-sidebar')).toBeVisible()
  // 앱 타이틀 헤더("작업 관리")로 현재 앱을 식별할 수 있다(Slack 모델)
  await expect(page.getByTestId('issue-sidebar').getByText('작업 관리', { exact: true })).toBeVisible()
  await expect(page.getByTestId('issue-sidebar').getByRole('link', { name: '내 작업' })).toBeVisible()
  await expect(page.getByTestId('issue-sidebar').getByRole('link', { name: 'AI 위임 작업' })).toBeVisible()

  await page.goto('/')
  await expect(page.getByTestId('issue-sidebar')).toHaveCount(0)
})

// WP-2842 — 「프로젝트」 머리의 ＋ 단추는 눌러 맞히기 쉽게 32×32 이상이어야 하고(디자인 시스템 10장 §I),
// 히트 영역을 키워도 머리 줄 높이(24px)와 ＋ 아이콘 자리는 예전 그대로여야 한다(아래 「전체 보기」 항목이 밀리지 않게).
// jsdom 은 박스 크기를 잴 수 없어 @layout E2E 로 둔다.
test('넓은 사이드바 「새 프로젝트」 단추는 32×32 이상이고 머리 줄 높이·아이콘 자리는 그대로다(WP-2842)', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
  await page.route('**/api/v1/projects**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }),
    }),
  )
  await page.goto('/projects')
  const sidebar = page.getByTestId('issue-sidebar')
  const btn = page.getByTestId('sidebar-create-project')
  await expect(btn).toBeVisible()

  const box = await btn.boundingBox()
  const row = await btn.locator('..').boundingBox()
  const icon = await btn.locator('svg').boundingBox()
  const side = await sidebar.boundingBox()
  if (!box || !row || !icon || !side) throw new Error('요소 크기를 잴 수 없다')

  // 히트 영역 32×32 이상
  expect(box.width).toBeGreaterThanOrEqual(32)
  expect(box.height).toBeGreaterThanOrEqual(32)
  // 머리 줄 높이 24px 유지
  expect(Math.abs(row.height - 24)).toBeLessThanOrEqual(0.5)
  // ＋ 아이콘 가운데는 머리 줄 오른쪽 끝에서 24px(px-3 12 + 예전 단추 반 12)
  const iconCenterX = icon.x + icon.width / 2
  expect(Math.abs(row.x + row.width - iconCenterX - 24)).toBeLessThanOrEqual(1)
  // 단추가 사이드바 밖으로 삐져나가 잘리지 않는다(우변만 — 상하 4px 늘어남은 스크롤 맨 끝에서만 순간적으로 닿는 계획상의 절충이다)
  expect(box.x + box.width).toBeLessThanOrEqual(side.x + side.width)
})
