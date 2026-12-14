// /settings/agents/accounts — AI 계정 순서 바꾸기(WP-2822) E2E. 손잡이를 마우스로 끌어 놓는 실제 브라우저 입력(@input)만 지킨다.
// ⋯ 위로/아래로 이동·낙관 갱신·실패 롤백·손잡이 접근성은 src/pages/admin 의 vitest 가 지킨다.
import { expect, test } from '../../fixtures/auth.fixture';
import { createAccount } from '../../../src/test/kits/admin/agentAccounts';
import type { AgentAccountResponse } from '../../../src/types/agentAccount';
import { dropDnd, stableBox } from '../../fixtures/wait';

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

const ACCOUNTS: AgentAccountResponse[] = [
  createAccount({ id: 1, label: 'Claude 팀 A' }),
  createAccount({ id: 2, label: 'Claude 팀 B' }),
  createAccount({ id: 3, label: 'Claude 팀 C' }),
];

test.describe('/settings/agents/accounts 순서 바꾸기', () => {
  test('손잡이를 끌어 3번째 계정을 맨 위로 옮긴다', { tag: '@input' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // PUT /order 가 보낸 본문 — 받은 순서대로 응답해 서버가 순서를 저장한 상태를 흉내 낸다.
    const putBodies: { accountIds: number[] }[] = [];
    let current = ACCOUNTS;
    await page.route('**/api/v1/admin/agent-accounts', (r) => (r.request().method() === 'GET' ? r.fulfill(json(current)) : r.fallback()));
    await page.route('**/api/v1/admin/agent-accounts/order', (r) => {
      if (r.request().method() !== 'PUT') return r.fallback();
      const body = r.request().postDataJSON() as { accountIds: number[] };
      putBodies.push(body);
      current = body.accountIds.map((id) => ACCOUNTS.find((a) => a.id === id)!);
      return r.fulfill(json(current));
    });

    await page.goto('/settings/agents/accounts');
    await expect(page.getByTestId('agent-account-row-3')).toBeVisible();

    const rowIds = async () =>
      (await page.locator('[data-testid^="agent-account-row-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!))).map((t) =>
        Number(t.replace('agent-account-row-', '')),
      );
    expect(await rowIds()).toEqual([1, 2, 3]);

    // 3번째 손잡이를 잡아 첫 줄 위로 — PointerSensor distance:8 을 넘기도록 조금 움직인 뒤 대상 줄 중심으로 옮긴다(settings-statuses 와 같은 순서).
    const box = await stableBox(page.getByTestId('agent-account-drag-3'));
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 10, { steps: 4 });
    const target = await stableBox(page.getByTestId('agent-account-row-1'));
    await page.mouse.move(x, target.y + target.height / 2, { steps: 12 });
    await dropDnd(page);

    await expect.poll(() => putBodies.length).toBe(1);
    expect(putBodies[0]).toEqual({ accountIds: [3, 1, 2] });
    await expect.poll(rowIds).toEqual([3, 1, 2]);
  });
});
