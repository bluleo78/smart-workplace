import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory'
import { createProject } from '../../factories/project.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

// 모든 이슈(/issues, WP-2316) E2E — 라우트 → 페이지 → API → 화면 대표 흐름(@wiring) 한 줄기만 둔다.
// 프로젝트 칩·그룹·정렬·주소 직렬화 판정은 src/pages/issues/allIssuesPage.test.tsx(vitest)가 지킨다.
test('모든 이슈 — 사이드바 「모든 이슈」 를 누르면 /issues 로 가 여러 프로젝트의 이슈를 행으로 그린다', { tag: '@wiring' }, async ({
  authenticatedPage: page,
}) => {
  const projects = [createProject({ id: 1, key: 'CLA', name: '고객 지원' }), createProject({ id: 2, key: 'IMS', name: '재고 관리' })]
  await mockApi(page, 'GET', '/api/v1/projects', { content: projects, page: 0, size: 100, totalElements: 2, totalPages: 1 })
  await mockApi(page, 'GET', '/api/v1/members', { content: [], page: 0, size: 100, totalElements: 0, totalPages: 0 })
  await mockApi(page, 'GET', '/api/v1/me/issues/group-counts', {
    groupBy: 'project',
    groups: [
      { key: 'CLA', count: 1 },
      { key: 'IMS', count: 1 },
    ],
  })
  const cap = await mockApi(
    page,
    'GET',
    '/api/v1/me/issues',
    createIssueSearchResponse([
      createIssue({ id: 11, projectKey: 'CLA', number: 1, title: '고객 문의' }),
      createIssue({ id: 21, projectKey: 'IMS', number: 7, title: '재고 점검' }),
    ]),
    { capture: true },
  )
  await page.goto('/projects')
  await page.getByTestId('issue-sidebar').getByRole('link', { name: '모든 이슈' }).click()
  await expect(page).toHaveURL(/\/issues$/)
  const req = await cap.waitForRequest()
  expect(req.searchParams.has('project')).toBe(false)
  await expect(page.getByTestId('issue-row-1')).toContainText('고객 문의')
  await expect(page.getByTestId('issue-row-7')).toContainText('재고 점검')
  await expect(page.getByTestId('list-group-CLA')).toBeVisible()
})
