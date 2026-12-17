// /settings/agents — 에이전트 그룹으로 끌어 옮기기(WP-2916) E2E. 손잡이를 마우스로 끌어 다른 그룹의 「비어 있음」 자리에 놓는 실제 브라우저 입력(@input)만 지킨다.
// 머리줄·메뉴·그룹 만들기·삭제는 src/pages/admin/agentListGroups.test.tsx 가 지킨다.
import { expect, test } from '../../fixtures/auth.fixture';
import type { AgentGroup, AgentResponse } from '../../../src/types/agent';
import { dropDnd, stableBox } from '../../fixtures/wait';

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

const GROUPS: AgentGroup[] = [
  { id: 1, name: '개발', sortOrder: 0 },
  { id: 2, name: '보안', sortOrder: 1 },
];

test.describe('/settings/agents 그룹으로 끌어 옮기기', () => {
  test('개발 그룹의 에이전트를 빈 보안 그룹 자리로 끌면 소속이 보안으로 바뀌어 저장된다', { tag: '@input' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const putBodies: { agentIds: number[]; groupIds?: (number | null)[] }[] = [];
    let current = [agent(1, 1), agent(2, null), agent(3, null)];
    await page.route(/\/api\/v1\/admin\/agents(\?.*)?$/, (r) => (r.request().method() === 'GET' ? r.fulfill(json(current)) : r.fallback()));
    await page.route('**/api/v1/admin/agent-groups', (r) => (r.request().method() === 'GET' ? r.fulfill(json(GROUPS)) : r.fallback()));
    await page.route('**/api/v1/admin/agents/order', (r) => {
      if (r.request().method() !== 'PUT') return r.fallback();
      const body = r.request().postDataJSON() as { agentIds: number[]; groupIds?: (number | null)[] };
      putBodies.push(body);
      current = body.agentIds.map((id, i) => ({ ...current.find((a) => a.id === id)!, groupId: body.groupIds?.[i] ?? null }));
      return r.fulfill(json(current));
    });
    await page.route('**/api/v1/admin/workspace-assistant', (r) =>
      r.fulfill(json({ agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null })),
    );

    await page.goto('/settings/agents');
    await expect(page.getByTestId('agent-group-empty-2')).toBeVisible();

    // 1번 손잡이를 잡아 보안 그룹의 「비어 있음」 줄 중심으로 — PointerSensor distance:8 을 넘기도록 먼저 조금 움직인다.
    const box = await stableBox(page.getByTestId('agent-drag-1'));
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 10, { steps: 4 });
    const target = await stableBox(page.getByTestId('agent-group-empty-2'));
    await page.mouse.move(x, target.y + target.height / 2, { steps: 12 });
    await dropDnd(page);

    await expect.poll(() => putBodies.length).toBe(1);
    expect(putBodies[0]).toEqual({ agentIds: [1, 2, 3], groupIds: [2, null, null] });
    await expect(page.getByTestId('agent-group-header-2')).toContainText('보안');
    await expect(page.getByTestId('agent-group-count-2')).toHaveText('1');
    await expect(page.getByTestId('agent-group-header-1')).toContainText('개발');
    await expect(page.getByTestId('agent-group-count-1')).toHaveText('0');
  });
});
