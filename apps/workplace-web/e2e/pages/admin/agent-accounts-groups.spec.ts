// /settings/agents/accounts — 계정 그룹으로 끌어 옮기기(WP-2905)와 그룹 삭제 뒤 초점(WP-3674) E2E. 손잡이를 마우스로 끌어 다른 그룹의 「비어 있음」 자리·다른 그룹의 계정 줄에 놓기,
// 확인 창이 닫힌 뒤의 초점 이동 — 실제 브라우저 입력(@input)만 지킨다.
// 머리줄·메뉴·그룹 만들기·삭제·이름 중복은 src/pages/admin/agentAccountGroups.test.tsx 가 지킨다.
import { expect, test } from '../../fixtures/auth.fixture';
import { createAccount } from '../../../src/test/kits/admin/agentAccounts';
import type { AgentAccountGroup, AgentAccountResponse } from '../../../src/types/agentAccount';
import { dropDnd, stableBox } from '../../fixtures/wait';

const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

const GROUPS: AgentAccountGroup[] = [
  { id: 1, name: '개발', sortOrder: 0 },
  { id: 2, name: '보안', sortOrder: 1 },
];

type OrderBody = { accountIds: number[]; groupIds?: (number | null)[] };

/** 계정·그룹 목록과 순서 저장(PUT)을 모킹한다 — 저장 본문을 모으고, 받은 순서·소속대로 다음 목록을 낸다. */
async function mockAccounts(page: import('@playwright/test').Page, initial: AgentAccountResponse[]) {
  const putBodies: OrderBody[] = [];
  let current = initial;
  await page.route('**/api/v1/admin/agent-accounts', (r) => (r.request().method() === 'GET' ? r.fulfill(json(current)) : r.fallback()));
  await page.route('**/api/v1/admin/agent-account-groups', (r) => (r.request().method() === 'GET' ? r.fulfill(json(GROUPS)) : r.fallback()));
  await page.route('**/api/v1/admin/agent-accounts/order', (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    const body = r.request().postDataJSON() as OrderBody;
    putBodies.push(body);
    current = body.accountIds.map((id, i) => ({ ...current.find((a) => a.id === id)!, groupId: body.groupIds?.[i] ?? null }));
    return r.fulfill(json(current));
  });
  return putBodies;
}

/** 손잡이를 잡아 대상 줄 중심으로 끌어 놓는다 — PointerSensor distance:8 을 넘기도록 먼저 조금 움직인다. */
async function dragTo(page: import('@playwright/test').Page, handleTestId: string, targetTestId: string) {
  const box = await stableBox(page.getByTestId(handleTestId));
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 10, { steps: 4 });
  const target = await stableBox(page.getByTestId(targetTestId));
  await page.mouse.move(x, target.y + target.height / 2, { steps: 12 });
  await dropDnd(page);
}

test.describe('/settings/agents/accounts 그룹으로 끌어 옮기기', () => {
  test('개발 그룹의 계정을 빈 보안 그룹 자리로 끌면 소속이 보안으로 바뀌어 저장된다', { tag: '@input' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const putBodies = await mockAccounts(page, [
      createAccount({ id: 1, label: 'Claude 팀 A', groupId: 1 }),
      createAccount({ id: 2, label: 'Claude 팀 B', groupId: null }),
      createAccount({ id: 3, label: 'Claude 팀 C', groupId: null }),
    ]);

    await page.goto('/settings/agents/accounts');
    await expect(page.getByTestId('agent-account-group-empty-2')).toBeVisible();

    await dragTo(page, 'agent-account-drag-1', 'agent-account-group-empty-2');

    await expect.poll(() => putBodies.length).toBe(1);
    expect(putBodies[0]).toEqual({ accountIds: [1, 2, 3], groupIds: [2, null, null] });
    await expect(page.getByTestId('agent-account-group-header-2')).toContainText('보안');
    await expect(page.getByTestId('agent-account-group-count-2')).toHaveText('1');
    await expect(page.getByTestId('agent-account-group-header-1')).toContainText('개발');
    await expect(page.getByTestId('agent-account-group-count-1')).toHaveText('0');
  });

  test('그룹 없음의 계정을 개발 그룹의 계정 줄로 끌면 그 그룹으로 들어가 저장된다', { tag: '@input' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const putBodies = await mockAccounts(page, [
      createAccount({ id: 1, label: 'Claude 팀 A', groupId: 1 }),
      createAccount({ id: 2, label: 'Claude 팀 B', groupId: 1 }),
      createAccount({ id: 3, label: 'Claude 팀 C', groupId: null }),
    ]);

    await page.goto('/settings/agents/accounts');
    await expect(page.getByTestId('agent-account-row-3')).toBeVisible();

    await dragTo(page, 'agent-account-drag-3', 'agent-account-row-1');

    await expect.poll(() => putBodies.length).toBe(1);
    expect(putBodies[0]).toEqual({ accountIds: [3, 1, 2], groupIds: [1, 1, 1] });
    await expect(page.getByTestId('agent-account-group-header-1')).toContainText('개발');
    await expect(page.getByTestId('agent-account-group-count-1')).toHaveText('3');
  });

  // 머리줄의 ⋯ 가 계정 줄의 ⋯ 와 같은 세로선에 선다 — 칸 폭이 폭마다 달라(1280 이상 고정 비율·그 아래 자동 배치) 두 폭 모두 본다.
  for (const width of [1280, 1024]) {
    test(`${width} — 그룹 머리줄의 ⋯ 메뉴가 계정 줄의 ⋯ 메뉴와 같은 세로선에 선다`, { tag: '@layout' }, async ({ adminPage: page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockAccounts(page, [
        createAccount({ id: 1, label: 'Claude 팀 A', groupId: 1 }),
        createAccount({ id: 2, label: 'Claude 팀 B', groupId: null }),
      ]);

      await page.goto('/settings/agents/accounts');
      await expect(page.getByTestId('agent-account-group-header-1')).toBeVisible();

      const header = await stableBox(page.getByTestId('agent-account-group-menu-1'));
      const row = await stableBox(page.getByTestId('agent-account-menu-1'));
      expect(Math.abs(header.x - row.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(header.width - row.width)).toBeLessThanOrEqual(1);
    });
  }
});

test.describe('/settings/agents/accounts 그룹 삭제 뒤 초점', () => {
  test('그룹을 키보드로 지우면 다음 그룹의 ⋯ 로 간다', { tag: '@input' }, async ({ adminPage: page }) => {
    await mockAccounts(page, [createAccount({ id: 1, label: 'Claude 팀 A', groupId: null })]);
    // 삭제가 204 로 답하면 다음 그룹 목록에서 그 그룹이 빠진다 — 뒤에 건 라우트가 먼저 걸린다.
    let groups = GROUPS;
    await page.route('**/api/v1/admin/agent-account-groups', (r) => (r.request().method() === 'GET' ? r.fulfill(json(groups)) : r.fallback()));
    await page.route('**/api/v1/admin/agent-account-groups/*', (r) => {
      if (r.request().method() !== 'DELETE') return r.fallback();
      const id = Number(new URL(r.request().url()).pathname.split('/').pop());
      groups = groups.filter((g) => g.id !== id);
      return r.fulfill({ status: 204 });
    });

    await page.goto('/settings/agents/accounts');
    await page.getByTestId('agent-account-group-menu-1').press('Enter');
    await page.getByTestId('agent-account-group-delete-1').press('Enter');
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).press('Enter');

    await expect(page.getByTestId('agent-account-group-header-1')).toHaveCount(0);
    await expect(page.getByTestId('agent-account-group-menu-2')).toBeFocused();
  });
});
