// 이니셔티브 상세 「담긴 에픽」 영역의 모바일 폭 배치(WP-2511) — 긴 에픽 제목이 와도 문서가 가로로 넘치지 않고,
// 에픽 행이 두 줄(제목 줄 위, 진척·미완료·기간 줄 아래)로 쌓인다.
// 브라우저가 있어야 판정되는 기하만 본다(@layout). 문구·계산·요청은 vitest(InitiativeEpicsSection·initiativeAddEpic).
import { createIssue, createIssueDetail } from '../../factories/issue.factory'
import { IssueRelationServer } from '../../fixtures/issueRelationServer'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf } from '../../fixtures/layout'
import { expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'

const KEY = 'WP'
/** 공백 없이 이어지는 긴 제목 — 말줄임 클래스(min-w-0·truncate)가 없으면 가로로 넘친다. */
const LONG_TITLE = '에픽' + 'x'.repeat(120)

const summary = {
  epicCount: 1,
  hiddenEpicCount: 0,
  childTotal: 8,
  childDone: 3,
  openCount: 5,
  startDate: '2026-11-03',
  dueDate: '2027-01-29',
  epics: [
    {
      key: 'AB-7',
      projectKey: 'AB',
      number: 7,
      title: LONG_TITLE,
      status: 'IN_PROGRESS',
      statusName: '진행 중',
      statusColor: 'BLUE',
      startDate: '2026-11-03',
      dueDate: '2027-01-29',
      childTotal: 8,
      childDone: 3,
      openCount: 5,
    },
  ],
}

test('이니셔티브 담긴 에픽 — 390px 에서 가로로 넘치지 않고 에픽 행이 두 줄로 쌓인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const server = new IssueRelationServer()
  server.addIssue('WP-1', '이니셔티브')
  await server.install(page)

  // 상세만 INITIATIVE 유형으로 덮는다 — 나중에 건 라우트가 먼저 적용된다.
  const detail = createIssueDetail({
    summary: {
      ...createIssue({ id: 1, number: 1, projectKey: KEY, title: '이니셔티브' }),
      type: { id: 7, name: 'INITIATIVE', colorToken: 'INDIGO', icon: 'Layers' },
      blockedBy: [],
      blocks: [],
      blocked: false,
    },
    body: '',
  })
  await page.route(
    (u) => u.pathname === `/api/v1/projects/${KEY}/issues/1`,
    (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail) }) : r.fallback()),
  )
  await page.route(
    (u) => u.pathname === `/api/v1/projects/${KEY}/issues/1/initiative-summary`,
    (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(summary) }),
  )
  await page.route(
    (u) => u.pathname === `/api/v1/projects/${KEY}/issues/1/initiative-open-issues`,
    (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], nextCursor: null }) }),
  )

  await page.goto(`/projects/${KEY}/issues/1`)

  const section = page.getByTestId('initiative-epics-section')
  await expect(section).toBeVisible()
  const row = page.getByTestId('initiative-epic-row-AB-7')
  const rowBox = await boxOf(row)
  const sectionBox = await boxOf(section)

  // 문서가 가로로 넘치지 않는다.
  await expectNoHorizontalOverflow(page)

  // 에픽 행이 영역 박스 안에 머문다.
  expect(rowBox.x).toBeGreaterThanOrEqual(sectionBox.x - 1)
  expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(sectionBox.x + sectionBox.width + 1)

  // 두 줄 — 제목 링크 아래에 진척·미완료·기간 줄이 놓인다.
  const titleBox = await boxOf(row.getByRole('link'))
  const openBox = await boxOf(page.getByTestId('initiative-epic-open-AB-7'))
  const periodBox = await boxOf(page.getByTestId('initiative-epic-period-AB-7'))
  expect(openBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height - 1)
  expect(periodBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height - 1)
  // 기간 줄도 행 박스 안에 있다.
  expect(periodBox.x + periodBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)
})
