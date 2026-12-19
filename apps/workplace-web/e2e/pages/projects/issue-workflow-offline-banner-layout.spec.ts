// WP-3035 — 오프라인 2시간으로 멈춘 실행의 조치 배너가 좁은 폭(390px)에서 잘리지 않는다.
// 제목 「<노드> — 조치 필요 — 담당 AI 오프라인」과 까닭 「담당 AI 오프라인 — 담당 AI … 오프라인 · 마지막 접속 …」은 한 줄에 안 들어가
// 줄바꿈돼야 한다. 글이 배너 밖으로 넘치는지(scrollWidth ≤ clientWidth)는 jsdom 이 재지 못해 브라우저에서 본다.
// 문구 분기(cause OFFLINE → 오프라인, 그 밖 → 반응 없음)는 vitest(issueWorkflowSuspendedBanner.test.tsx)가 지킨다.
// 이슈 상세 카드(IssueWorkflowCard)의 까닭 줄은 같은 suspendReasonText 를 쓰므로 여기서는 배너만 잰다.

import type { Page } from '@playwright/test'

import { createChatThread } from '../../factories/chat.factory'
import { createIssue, createIssueDetail } from '../../factories/issue.factory'
import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'

const PROJECT_KEY = 'PROJ'
const ISSUE_NUMBER = 1
const ISSUE_ID = 100

const LONG_MESSAGE = '담당 AI 워크플로우-자동화-검토-봇-에이전트 2시간째 오프라인 · 마지막 접속 09:10'

/** 이슈 상세 페이지가 부르는 API 를 최소로 막고, 지금 노드가 OFFLINE 으로 멈춘 실행을 돌려준다. */
async function mockOfflineSuspended(page: Page) {
  const summary = { ...createIssue({ projectKey: PROJECT_KEY, id: ISSUE_ID, number: ISSUE_NUMBER }) }
  const detail = createIssueDetail({ summary })
  await page.route(`**/api/v1/projects/${PROJECT_KEY}`, (route) =>
    route.fulfill({ json: createProject({ key: PROJECT_KEY, viewerRole: 'OWNER' }) }))
  await page.route(`**/api/v1/projects/${PROJECT_KEY}/members`, (route) => route.fulfill({ json: [] }))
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
          key: 'dev', name: '개발 단계 — 코드 작성과 자체 점검', type: 'task', roleKey: null, assignees: [me],
          enteredAt: new Date(Date.now() - 3 * 3600_000).toISOString(), nodeRunStatus: 'BLOCKED', instructions: null,
          suspendReason: { rule: 'UNRESPONSIVE', cause: 'OFFLINE', message: LONG_MESSAGE },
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

test('오프라인 멈춤 배너의 제목·까닭 글이 390px 에서 잘리지 않고 줄바꿈된다 (WP-3035)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockOfflineSuspended(page)
  await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`)

  const title = page.getByTestId('issue-workflow-suspended-title')
  const reason = page.getByTestId('issue-workflow-suspended-reason')
  await expect(title).toContainText('조치 필요 — 담당 AI 오프라인')
  await expect(reason).toContainText('담당 AI 오프라인 — 담당 AI')

  // 글이 상자 밖으로 넘치지 않는다 — 줄바꿈은 허용(높이는 재지 않는다).
  for (const el of [title, reason]) {
    const overflow = await el.evaluate((node) => node.scrollWidth - node.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  }
  // 배너 상자도 화면 폭 안에 있다 — 가로 스크롤이 생기지 않는다.
  const banner = page.getByTestId('issue-workflow-suspended-banner')
  const box = await banner.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
})
