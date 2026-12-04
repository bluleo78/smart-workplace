// 이슈 「개발」 탭의 모바일 폭 배치(WP-2341) — 공백 없는 긴 MR 제목·브랜치 이름·커밋 제목이 와도 문서가 가로로 넘치지 않고
// MR 카드가 탭 영역 안에 머물며 MR 줄이 두 줄(제목 줄 아래 브랜치·파이프라인·시각 줄)로 접힌다.
// 브라우저가 있어야 판정되는 기하만 본다(@layout). 라벨·정렬·링크 속성은 vitest(IssueDevelopmentTab.test.tsx).
import { createDevBranch, createDevCommit, createDevMergeRequest, createIssueDevelopment } from '../../factories/issueDevelopment.factory'
import { IssueRelationServer } from '../../fixtures/issueRelationServer'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf } from '../../fixtures/layout'
import { expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'

const KEY = 'WP'
/** 공백 없이 이어지는 긴 문자열 — 줄바꿈 클래스(min-w-0·break-*)가 없으면 가로로 넘친다. */
const LONG = (head: string, n: number) => head + 'x'.repeat(n - head.length)

test('긴 MR·브랜치·커밋 이름 — 390px 에서 가로로 넘치지 않고 MR 카드가 탭 영역 안에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const server = new IssueRelationServer()
  server.addIssue('WP-1', '개발 탭 이슈')
  await server.install(page)

  const development = createIssueDevelopment({
    lastSyncedAt: '2026-12-04T07:00:00Z',
    mergeRequests: [
      createDevMergeRequest({ title: LONG('WP-1-', 120), sourceBranch: LONG('feature/WP-1-', 70), author: 'dev', updatedAt: '2026-12-04T07:00:00Z' }),
    ],
    branches: [createDevBranch({ name: LONG('feature/WP-1-', 90), committedAt: '2026-12-04T06:00:00Z' })],
    commits: [createDevCommit({ sha: 'a'.repeat(40), title: LONG('WP-1 ', 120), author: 'dev', committedAt: '2026-12-04T05:00:00Z' })],
  })
  await page.route(
    (u) => u.pathname === `/api/v1/projects/${KEY}/issues/1/development`,
    (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(development) }),
  )

  await page.goto(`/projects/${KEY}/issues/1`)
  await page.getByRole('tab', { name: /^개발(\s*\d+)?$/ }).click()

  const mrs = page.getByTestId('issue-development-mrs')
  await expect(mrs).toBeVisible()
  const panel = page.getByRole('tabpanel').filter({ has: mrs })
  const panelBox = await boxOf(panel)

  // 문서가 가로로 넘치지 않는다.
  await expectNoHorizontalOverflow(page)

  // MR 카드와 그 안의 제목·브랜치 줄이 탭 영역 박스 안에 있다 — 두 줄 판정을 위해 제목 줄·메타 줄 박스는 따로 보관한다.
  const mr = mrs.locator('li').first()
  const link = mr.getByRole('link')
  const titleRow = link.getByTestId('issue-development-mr-title-row')
  const metaRow = link.getByTestId('issue-development-mr-meta-row')
  const titleBox = await boxOf(titleRow)
  const metaBox = await boxOf(metaRow)
  const inside = [
    await boxOf(mr),
    await boxOf(link),
    titleBox,
    metaBox,
    await boxOf(link.getByTestId('issue-development-mr-title')),
    await boxOf(link.getByTestId('issue-development-mr-branches')),
    // 브랜치·커밋 목록의 긴 이름도 탭 영역 안에 머문다.
    await boxOf(page.getByTestId('issue-development-branches').locator('li').first()),
    await boxOf(page.getByTestId('issue-development-commits').locator('li').first()),
  ]
  for (const b of inside) {
    expect(b.x).toBeGreaterThanOrEqual(panelBox.x - 1)
    expect(b.x + b.width).toBeLessThanOrEqual(panelBox.x + panelBox.width + 1)
  }

  // 글자가 상자 밖으로 삐져나오지 않는다 — 상자는 좁아도 줄바꿈이 없으면 글자만 넘치므로 scrollWidth 로 본다(한 번의 evaluate 로 모아 본다).
  const overflowing = await page.evaluate(() => {
    const out: string[] = []
    for (const id of ['issue-development-mrs', 'issue-development-branches', 'issue-development-commits']) {
      for (const n of document.querySelectorAll(`[data-testid="${id}"] li, [data-testid="${id}"] li *`)) {
        if (n.scrollWidth > n.clientWidth) out.push(`${id} > ${n.tagName.toLowerCase()} "${(n.textContent ?? '').slice(0, 30)}" ${n.scrollWidth}>${n.clientWidth}`)
      }
    }
    return out
  })
  expect(overflowing, '글자가 상자 밖으로 넘치는 요소').toEqual([])

  // 두 줄 — 브랜치·파이프라인·시각 줄이 제목 줄보다 아래에 놓인다.
  expect(metaBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height - 1)
})
