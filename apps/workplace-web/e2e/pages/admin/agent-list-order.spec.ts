// /settings/agents — 에이전트 목록 순서 바꾸기(WP-2915) E2E. 손잡이를 마우스로 끌어 놓는 실제 브라우저 입력(@input)만 지킨다.
// ⋯ 위로/아래로 이동·개인 비서 제외·상세 이동 막기는 src/pages/admin/agentListOrder.test.tsx 가 지킨다.
import { expect, test } from '../../fixtures/auth.fixture';
import type { AgentResponse } from '../../../src/types/agent';
import { dropDnd, stableBox } from '../../fixtures/wait';

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

const agent = (id: number): AgentResponse => ({
  id,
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
} as AgentResponse);

const AGENTS = [agent(1), agent(2), agent(3)];

test.describe('/settings/agents 목록 순서 바꾸기', () => {
  test('손잡이를 끌어 3번째 에이전트를 맨 위로 옮기고, 새로고침해도 같은 순서다', { tag: '@input' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // PUT /order 가 보낸 본문 — 받은 순서대로 이후 GET 도 답해 서버가 순서를 저장한 상태를 흉내 낸다.
    const putBodies: { agentIds: number[] }[] = [];
    let current = AGENTS;
    await page.route(/\/api\/v1\/admin\/agents(\?.*)?$/, (r) => (r.request().method() === 'GET' ? r.fulfill(json(current)) : r.fallback()));
    await page.route('**/api/v1/admin/agents/order', (r) => {
      if (r.request().method() !== 'PUT') return r.fallback();
      const body = r.request().postDataJSON() as { agentIds: number[] };
      putBodies.push(body);
      current = body.agentIds.map((id) => AGENTS.find((a) => a.id === id)!);
      return r.fulfill(json(current));
    });
    await page.route('**/api/v1/admin/workspace-assistant', (r) =>
      r.fulfill(json({ agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null })),
    );

    await page.goto('/settings/agents');
    await expect(page.getByTestId('agent-row-3')).toBeVisible();

    const rowIds = async () =>
      (await page.locator('[data-testid^="agent-row-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!))).map((t) =>
        Number(t.replace('agent-row-', '')),
      );
    expect(await rowIds()).toEqual([1, 2, 3]);

    // 3번째 손잡이를 잡아 첫 줄 위로 — PointerSensor distance:8 을 넘기도록 조금 움직인 뒤 대상 줄 중심으로 옮긴다.
    const box = await stableBox(page.getByTestId('agent-drag-3'));
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 10, { steps: 4 });
    const target = await stableBox(page.getByTestId('agent-row-1'));
    await page.mouse.move(x, target.y + target.height / 2, { steps: 12 });
    await dropDnd(page);

    await expect.poll(() => putBodies.length).toBe(1);
    expect(putBodies[0]).toEqual({ agentIds: [3, 1, 2] });
    await expect.poll(rowIds).toEqual([3, 1, 2]);

    // 새로고침 — 서버가 저장한 순서가 그대로 보인다.
    await page.reload();
    await expect(page.getByTestId('agent-row-3')).toBeVisible();
    expect(await rowIds()).toEqual([3, 1, 2]);
  });
});
