// /settings/agents 「목록」 탭 표 배치(WP-2955) E2E — jsdom 이 잴 수 없는 기하(@layout)와 행 메뉴로 연 새 그룹 줄의 실제 브라우저 포커스(@input)를 지킨다.
// 에이전트 칸이 표 폭의 절반을 넘지 않는 것, 「+ 그룹」으로 연 새 그룹 줄이 화면 아래 「그룹 없음」 구역 앞이어도 화면 안으로 스크롤되는 것.
// 줄의 자리·이름 입력·만들기·강조는 src/pages/admin/agentListGroups.test.tsx 가 지킨다.
import type { AgentGroup, AgentResponse } from '../../../src/types/agent';
import { expect, test } from '../../fixtures/auth.fixture';

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

const agent = (id: number, groupId: number | null): AgentResponse =>
  ({
    id,
    groupId,
    username: `agent-${id}`,
    name: `에이전트${id}`,
    email: null,
    isActive: true,
    createdAt: '2026-05-20T09:00:00Z',
    type: 'REGULAR',
    ownerName: null,
    runtime: 'INTERNAL',
    runMode: 'SERVER',
    lastKeyUsedAt: null,
    description: null,
    instructions: null,
  }) as AgentResponse;

const GROUPS: AgentGroup[] = [{ id: 1, name: '개발', sortOrder: 0 }];

// 그룹 1개 + 그룹 안 에이전트 5개 + 그룹 없음 에이전트 20개 — 「그룹 없음」 구역이 화면 아래로 밀린다.
const AGENTS = [...Array.from({ length: 5 }, (_, i) => agent(i + 1, 1)), ...Array.from({ length: 20 }, (_, i) => agent(i + 6, null))];

test.describe('/settings/agents 목록 표 배치', () => {
  test.beforeEach(async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route(/\/api\/v1\/admin\/agents(\?.*)?$/, (r) => (r.request().method() === 'GET' ? r.fulfill(json(AGENTS)) : r.fallback()));
    await page.route('**/api/v1/admin/agent-groups', (r) => (r.request().method() === 'GET' ? r.fulfill(json(GROUPS)) : r.fallback()));
    await page.route('**/api/v1/admin/workspace-assistant', (r) =>
      r.fulfill(json({ agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null })),
    );
    await page.goto('/settings/agents');
    await expect(page.getByTestId('agent-row-1')).toBeVisible();
  });

  test('agentColumn_atMostHalfOfTable', { tag: ['@layout'] }, async ({ adminPage: page }) => {
    const table = page.getByRole('table', { name: '에이전트 목록' });
    const head = table.getByRole('columnheader', { name: '에이전트', exact: true });
    const tableBox = await table.boundingBox();
    const headBox = await head.boundingBox();
    expect(tableBox).not.toBeNull();
    expect(headBox).not.toBeNull();
    expect(headBox!.width).toBeLessThanOrEqual(tableBox!.width * 0.5);
  });

  test('rowMenuNewGroup_inputKeepsFocusAndTakesTyping', { tag: ['@input'] }, async ({ adminPage: page }) => {
    await page.getByTestId('agent-menu-3').click();
    await page.getByTestId('agent-move-group-3').focus();
    await page.keyboard.press('ArrowRight');
    await page.getByTestId('agent-move-group-3-new').click();
    const input = page.getByTestId('agent-group-name-input');
    await expect(input).toBeFocused();
    // 메뉴가 닫히며 Radix 가 ⋯ 로 포커스를 되돌리는 시점은 한 틱 뒤다 — 그 뒤에도 입력이 포커스를 지켜 글자가 들어가야 한다.
    await page.keyboard.type('보안');
    await expect(input).toHaveValue('보안');
    await expect(input).toBeFocused();
  });

  test('createRow_scrolledIntoView', { tag: ['@layout'] }, async ({ adminPage: page }) => {
    await page.getByTestId('agent-group-add').click();
    await expect(page.getByTestId('agent-group-create-row')).toBeInViewport();
  });
});
