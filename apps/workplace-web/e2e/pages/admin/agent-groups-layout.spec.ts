// /settings/agents 「목록」 탭 표 배치(WP-2955) E2E — jsdom 이 잴 수 없는 기하(@layout)와 행 메뉴로 연 새 그룹 줄의 실제 브라우저 포커스(@input)를 지킨다.
// 에이전트 칸이 표 폭의 절반을 넘지 않는 것, 2xl(1600px)에서 표가 감싸개 안에 들고 메뉴 칸이 잘리지 않으며 퍼센트 칸이 합 100% 미만의 비율(13%)을 지키는 것,
// 「+ 그룹」으로 연 새 그룹 줄이 화면 아래 「그룹 없음」 구역 앞이어도 화면 안으로 스크롤되는 것.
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

  // 2xl(1536px~)은 생성일 칸까지 보여 퍼센트 칸 합을 92%(30+13×4+10)로 둔다 — 남은 폭을 고정 칸(손잡이 w-8·메뉴 w-14)이 쓰고, 표가 감싸개보다 넓어지지 않으며 메뉴 칸이 잘리지 않아야 한다.
  // Chromium 은 합이 100% 를 넘어도 줄여 맞추므로, 칸 비율(실행 환경 ≈ 13%)도 함께 봐서 15% 로 되돌리면 깨지게 한다.
  test('wide2xl_tableFitsWrapper_menuColumnVisible', { tag: ['@layout'] }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const table = page.getByRole('table', { name: '에이전트 목록' });
    await expect(table.getByRole('columnheader', { name: '생성일' })).toBeVisible();
    const fit = await table.evaluate((el) => {
      const wrap = el.parentElement!.getBoundingClientRect();
      const t = el.getBoundingClientRect();
      return { tableW: t.width, wrapRight: wrap.right, scroll: el.parentElement!.scrollWidth - el.parentElement!.clientWidth };
    });
    expect(fit.scroll).toBeLessThanOrEqual(0);
    const menuHead = table.getByRole('columnheader', { name: '메뉴' });
    const menuBox = await menuHead.boundingBox();
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(fit.wrapRight + 0.5);
    const envBox = await table.getByRole('columnheader', { name: '실행 환경' }).boundingBox();
    expect(Math.abs(envBox!.width / fit.tableW - 0.13)).toBeLessThan(0.006);
    // 에이전트 칸은 여전히 표 폭의 절반을 넘지 않는다.
    const headBox = await table.getByRole('columnheader', { name: '에이전트', exact: true }).boundingBox();
    expect(headBox!.width).toBeLessThanOrEqual(fit.tableW * 0.5);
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
