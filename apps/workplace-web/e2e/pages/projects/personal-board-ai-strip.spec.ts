// WP-2636 개인 보드 위 「AI 위임 작업」 띠 — 띠가 보드 높이를 깨지 않는다(@layout).
// 띠 쿼리(aiDelegation=only)·보드 exclude 배선과 클릭 이동은 src/pages/projects/personalProjectDetail.test.tsx 가 지킨다.
// 여기서는 jsdom 이 못 재는 기하만 본다: 띠가 보드 위에 있고, 보드(board-scroll)가 띠 높이만큼 줄어 본문 스크롤 영역 안에 들어가며,
// 바깥 본문(personal-scroll)은 스크롤되지 않고 컬럼이 자체 스크롤한다.
import { agentWorker, createAgentWork } from '../../factories/agentWork.factory';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { boxOf } from '../../fixtures/layout';
import type { IssueStatus } from '../../../src/types/issue';

const KEY = 'PME';

test('보드 위 AI 위임 띠가 있어도 보드는 남은 높이 안에서 컬럼이 자체 스크롤한다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}`, createProject({ id: 7, key: KEY, name: '개인 작업', type: 'PERSONAL', isDefault: true }));
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/labels`, []);
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/cycles`, []);
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/types`, []);
  // 위임 작업 3건(띠) + 컬럼마다 30건(화면보다 길게) — 컬럼 쿼리는 시드 상태 id(1~3)로 좁혀 온다.
  const ai = Array.from({ length: 3 }, (_, i) =>
    createIssue({ id: 900 + i, number: 900 + i, projectKey: KEY, status: 'IN_PROGRESS', title: `AI 작업 ${i}`, assignees: [agentWorker], agentWork: [createAgentWork({ state: 'WORKING' })] }),
  );
  const BASE: Record<string, number> = { TODO: 100, IN_PROGRESS: 200, DONE: 300 };
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${KEY}/issues`,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      if (params.get('aiDelegation') === 'only') return route.fulfill({ json: createIssueSearchResponse(ai) });
      const status = ({ '2': 'IN_PROGRESS', '3': 'DONE' } as Record<string, IssueStatus>)[params.get('statusId') ?? ''] ?? 'TODO';
      const items = Array.from({ length: 30 }, (_, i) =>
        createIssue({ id: BASE[status] + i, number: BASE[status] + i, projectKey: KEY, status, title: `${status} 이슈 ${i}` }),
      );
      return route.fulfill({ json: createIssueSearchResponse(items) });
    },
  );

  await page.goto(`/projects/${KEY}?view=board`);
  const strip = page.getByTestId('ai-delegation-box');
  await expect(strip).toBeVisible();
  await expect(page.getByTestId('board-col-1')).toContainText('TODO 이슈 29');

  const [s, board, outer] = await Promise.all([boxOf(strip), boxOf(page.getByTestId('board-scroll')), boxOf(page.getByTestId('personal-scroll'))]);
  // 띠는 보드 위, 보드는 본문 스크롤 영역을 넘지 않는다(띠 높이만큼 줄었다).
  expect(s.y + s.height).toBeLessThanOrEqual(board.y + 1);
  expect(board.y + board.height).toBeLessThanOrEqual(outer.y + outer.height + 1);
  // 바깥 본문은 스크롤하지 않고, 보드가 자체 스크롤한다.
  const overflow = await page.evaluate(() => {
    const o = document.querySelector('[data-testid="personal-scroll"]') as HTMLElement;
    const b = document.querySelector('[data-testid="board-scroll"]') as HTMLElement;
    return { outer: o.scrollHeight - o.clientHeight, board: b.scrollHeight - b.clientHeight };
  });
  expect(overflow.outer).toBeLessThanOrEqual(1);
  expect(overflow.board).toBeGreaterThan(0);
});
