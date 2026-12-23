// WP-3243 — 담당 없음으로 멈춘 실행의 조치 배너가 좁은 폭(390px)과 데스크톱에서 잘리지 않는다.
// 제목 「<노드> — 조치 필요 — 담당 없음」·까닭 줄·「담당 바꾸기」「조치」 두 단추가 뷰포트 안에서 줄바꿈돼야 한다.
// 넘침(scrollWidth ≤ clientWidth)·뷰포트 안 위치는 jsdom 이 재지 못해 브라우저에서 본다. 문구·단추 순서는 vitest(issueWorkflowSuspendedBanner.test.tsx).

import type { Page } from '@playwright/test'

import { createChatThread } from '../../factories/chat.factory'
import { createIssue, createIssueDetail } from '../../factories/issue.factory'
import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'

const PROJECT_KEY = 'PROJ'
const ISSUE_NUMBER = 1
const ISSUE_ID = 100

const LONG_MESSAGE = '워크플로우-자동화-검토-봇-에이전트가 이슈 담당에서 빠져 이 단계를 맡은 담당이 없습니다(김관리자, 12/22 10:00)'

/** 이슈 상세 페이지가 부르는 API 를 최소로 막고, 지금 노드가 UNASSIGNED(담당 없음)로 멈춘 실행을 돌려준다. */
async function mockUnassignedSuspended(page: Page) {
  const summary = { ...createIssue({ projectKey: PROJECT_KEY, id: ISSUE_ID, number: ISSUE_NUMBER }) }
  const detail = createIssueDetail({ summary })
  await page.route(`**/api/v1/projects/${PROJECT_KEY}`, (route) =>
    route.fulfill({ json: createProject({ key: PROJECT_KEY, viewerRole: 'OWNER' }) }))
  await page.route(`**/api/v1/projects/${PROJECT_KEY}/members`, (route) => route.fulfill({ json: [{ userId: 1, username: 'testuser', name: '테스트 사용자', kind: 'HUMAN', role: 'OWNER', createdAt: null }] })) // 관리자 단추(담당 바꾸기)는 내가 소유자일 때만
  await page.route((url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`, (route) =>
    route.fulfill({ json: detail }))
  for (const sub of ['watchers', 'labels', 'attachments', 'drive-links']) {
    await page.route((url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}/${sub}`, (route) =>
      route.fulfill({ json: [] }))
  }
  await page.route((url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/labels`, (route) => route.fulfill({ json: [] }))
  await page.route((url) => url.pathname === '/api/v1/drive/spaces', (route) => route.fulfill({ json: [] }))
  await page.route((url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}/chat/thread`, (route) =>
    route.fulfill({ json: createChatThread({ threadId: 999, recentMessages: [] }) }))
  const me = { id: 1, username: 'me', name: '나', kind: 'HUMAN' }
  await page.route((url) => url.pathname === `/api/v1/issues/${ISSUE_ID}/workflow`, (route) =>
    route.fulfill({
      json: {
        runId: 5, status: 'SUSPENDED', revision: 4, workflowId: 3, versionNo: 2,
        currentNode: {
          key: 'dev', name: '개발 단계 — 코드 작성과 자체 점검', type: 'task', roleKey: null, assignees: [],  reassignScope: 'ANY',
          enteredAt: new Date(Date.now() - 3 * 3600_000).toISOString(), nodeRunStatus: 'BLOCKED', instructions: null,
          suspendReason: { rule: 'UNRESPONSIVE', cause: 'UNASSIGNED', message: LONG_MESSAGE },
        },
        outcomes: [], path: [], remainingNodeKeys: [], context: {},
      },
    }))
  await page.route((url) => url.pathname === '/api/v1/workflows/3/versions/2', (route) =>
    route.fulfill({
      json: {
        versionNo: 2, sourceYaml: '',
        model: { schema: 's', roles: [], shared: [], layout: [], start: [{ to: 'dev' }], nodes: [{ key: 'dev', name: '개발 단계', type: 'task', use: [], requires: [], outputs: [], outcomes: [], conditions: [] }] },
      },
    }))
}

for (const [label, width, height] of [['390px', 390, 844], ['데스크톱', 1280, 800]] as const) {
  test(`담당 없음 멈춤 배너의 제목·까닭·단추가 ${label} 에서 잘리지 않는다 (WP-3243)`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width, height })
    await mockUnassignedSuspended(page)
    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`)

    const title = page.getByTestId('issue-workflow-suspended-title')
    const reason = page.getByTestId('issue-workflow-suspended-reason')
    await expect(title).toContainText('조치 필요 — 담당 없음')
    await expect(reason).toContainText('담당 없음 — ')

    const banner = page.getByTestId('issue-workflow-suspended-banner')
    const bannerBox = await banner.boundingBox()
    expect(bannerBox).not.toBeNull()
    expect(bannerBox!.x + bannerBox!.width).toBeLessThanOrEqual(width)
    for (const el of [title, reason, banner]) {
      const overflow = await el.evaluate((node) => node.scrollWidth - node.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
    }
    // 두 단추가 모두 보이고 뷰포트 안에 있다 — 모바일에서는 제목 아래로 내려가도 된다.
    for (const name of ['담당 바꾸기', '조치']) {
      const box = await banner.getByRole('button', { name, exact: true }).boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    }
  })
}
