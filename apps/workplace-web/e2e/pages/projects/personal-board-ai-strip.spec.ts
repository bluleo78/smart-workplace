// WP-3025 띠 카드 — 긴 제목 두 줄·경과 시간/배지 겹침 없음·반복/대기/오래 지난 작업의 메타 줄이 카드 밖으로 넘치지 않는다(@layout).
// WP-2636 개인 보드 위 「AI 위임 작업」 띠 — 띠가 보드 높이를 깨지 않는다(@layout).
// 띠 쿼리(aiDelegation=only)·보드 exclude 배선과 클릭 이동은 src/pages/projects/personalProjectDetail.test.tsx 가 지킨다.
// 여기서는 jsdom 이 못 재는 기하만 본다: 띠가 보드 위에 있고, 보드(board-scroll)가 띠 높이만큼 줄어 본문 스크롤 영역 안에 들어가며,
// 바깥 본문(personal-scroll)은 스크롤되지 않고 컬럼이 자체 스크롤한다.
import { agentWorker, createAgentWork } from '../../factories/agentWork.factory';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { boxOf, expectInside } from '../../fixtures/layout';
import type { IssueStatus } from '../../../src/types/issue';
import type { Page } from '@playwright/test';

const KEY = 'PME';

/** 개인 프로젝트 보드 준비 — 뷰포트·프로젝트 목 응답, 그리고 이슈 검색 라우트(위임 띠 쿼리 aiDelegation=only 는 ai, 나머지는 others). */
async function setupStrip(page: Page, ai: ReturnType<typeof createIssue>[], others: (params: URLSearchParams) => unknown = () => createIssueSearchResponse([])) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}`, createProject({ id: 7, key: KEY, name: '개인 작업', type: 'PERSONAL', isDefault: true }));
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/labels`, []);
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/cycles`, []);
  await mockApi(page, 'GET', `/api/v1/projects/${KEY}/types`, []);
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${KEY}/issues`,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      return route.fulfill({ json: params.get('aiDelegation') === 'only' ? createIssueSearchResponse(ai) : others(params) });
    },
  );
}

test('보드 위 AI 위임 띠가 있어도 보드는 남은 높이 안에서 컬럼이 자체 스크롤한다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 위임 작업 3건(띠) + 컬럼마다 30건(화면보다 길게) — 컬럼 쿼리는 시드 상태 id(1~3)로 좁혀 온다.
  const ai = Array.from({ length: 3 }, (_, i) =>
    createIssue({ id: 900 + i, number: 900 + i, projectKey: KEY, status: 'IN_PROGRESS', title: `AI 작업 ${i}`, assignees: [agentWorker], agentWork: [createAgentWork({ state: 'WORKING' })] }),
  );
  const BASE: Record<string, number> = { TODO: 100, IN_PROGRESS: 200, DONE: 300 };
  await setupStrip(page, ai, (params) => {
    const status = ({ '2': 'IN_PROGRESS', '3': 'DONE' } as Record<string, IssueStatus>)[params.get('statusId') ?? ''] ?? 'TODO';
    const items = Array.from({ length: 30 }, (_, i) =>
      createIssue({ id: BASE[status] + i, number: BASE[status] + i, projectKey: KEY, status, title: `${status} 이슈 ${i}` }),
    );
    return createIssueSearchResponse(items);
  });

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

test('띠 카드는 긴 제목을 두 줄로 보이고 경과 시간·상태 배지가 제목 아래 줄에서 겹치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 60자를 넘고 공백 없는 긴 토큰이 섞인 제목 + 보고 문구·경과 시간·상태가 모두 있는 작업 한 건.
  const title = '분기 보고서 초안 정리 https://example.com/reports/2026/q4/very-long-path-without-any-spaces-1234567890 마무리';
  const N = 910;
  const ai = [
    createIssue({
      id: N,
      number: N,
      projectKey: KEY,
      status: 'IN_PROGRESS',
      title,
      assignees: [agentWorker],
      agentWork: [createAgentWork({ state: 'WORKING', note: '초안 작성 중이며 검토 의견을 반영하는 단계입니다' })],
    }),
  ];
  await setupStrip(page, ai);

  await page.goto(`/projects/${KEY}?view=board`);
  const card = page.getByTestId(`ai-box-row-${N}`).locator('xpath=..');
  const titleEl = page.getByTestId(`ai-box-title-${N}`);
  const last = page.getByTestId(`ai-box-last-${N}`);
  const badge = page.getByTestId(`ai-box-meta-${N}`).getByText('AI 작업 중', { exact: true });
  const [c, t, l, b] = await Promise.all([boxOf(card), boxOf(titleEl), boxOf(last), boxOf(badge)]);
  const lineHeight = await titleEl.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));

  // 카드 폭 w-96(384px).
  expect(Math.abs(c.width - 384)).toBeLessThanOrEqual(2);
  // 제목이 두 줄로 감기고 카드 안에 든다(긴 한 단어도 넘치지 않음).
  expect(t.height).toBeGreaterThanOrEqual(lineHeight * 1.5);
  await expectInside(titleEl, card);
  // 경과 시간·배지는 제목 아래 줄에 있어 겹치지 않고, 배지가 카드 오른쪽 끝 밖으로 밀리지 않는다.
  expect(l.y).toBeGreaterThanOrEqual(t.y + t.height - 1);
  expect(b.y).toBeGreaterThanOrEqual(t.y + t.height - 1);
  expect(b.x + b.width).toBeLessThanOrEqual(c.x + c.width);
});

test('띠 카드 메타 줄은 반복·다음 회차 대기·오래 지난 작업이어도 카드 밖으로 넘치지 않고 배지가 끝까지 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 반복 + 다음 회차 대기(예정 시각이 지남) + 2시간 넘게 지난(stale) + 보고 문구 — 메타 줄 요소가 가장 많은 경우.
  const N = 920;
  const ai = [
    {
      ...createIssue({
        id: N,
        number: N,
        projectKey: KEY,
        status: 'IN_PROGRESS',
        title: '아침 브리핑',
        assignees: [agentWorker],
        agentWork: [
          createAgentWork({
            state: 'SCHEDULED',
            nextRunAt: '2020-01-01T00:00:00Z',
            overdue: true,
            stale: true,
            note: '지난 회차 결과를 정리해 두었고 다음 회차에서 이어서 처리합니다',
          }),
        ],
      }),
      // 긴 여러 요일 규칙 + 꺼짐 — 반복 표식이 가장 길어져 줄어들지 않으면 배지를 밀어내는 경우.
      recurrence: { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA', time: '08:30', enabled: false },
    },
  ];
  await setupStrip(page, ai);

  await page.goto(`/projects/${KEY}?view=board`);
  const card = page.getByTestId(`ai-box-row-${N}`).locator('xpath=..');
  const meta = page.getByTestId(`ai-box-meta-${N}`);
  await expect(meta).toBeVisible();
  // 배지는 줄어들지 않는 마지막 shrink-0 요소 — 메타 줄 안에서 끝까지 보여야 한다.
  const badge = meta.locator(':scope > span.shrink-0').last();
  const [c, m, b] = await Promise.all([boxOf(card), boxOf(meta), boxOf(badge)]);
  expect(b.width).toBeGreaterThan(0);
  expect(m.x + m.width).toBeLessThanOrEqual(c.x + c.width);
  expect(b.x + b.width).toBeLessThanOrEqual(c.x + c.width);
  expect(b.x + b.width).toBeLessThanOrEqual(m.x + m.width + 1);
});
