// /settings/agents — 에이전트 그룹으로 끌어 옮기기(WP-2916)·그룹 삭제 뒤 초점(WP-3674)·「이름 바꾸기」의 초점 이동(WP-3673) E2E. 손잡이를 마우스로 끌어 다른 그룹의 「비어 있음」 자리에 놓기,
// 확인 창·메뉴가 닫힌 뒤의 초점 이동 — 실제 브라우저 입력(@input)만 지킨다. 머리줄·메뉴·그룹 만들기·삭제는 src/pages/admin/agentListGroups.test.tsx 가 지킨다.
import type { Page } from '@playwright/test';

import { restoreAnimations } from '../../fixtures/animations';
import { expect, test } from '../../fixtures/auth.fixture';
import type { AgentGroup, AgentResponse } from '../../../src/types/agent';
import { dropDnd, gate, stableBox } from '../../fixtures/wait';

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

/** 공통 비서 없음 — 목록 화면이 늘 부르는 조회. */
const mockAssistant = (page: Page) =>
  page.route('**/api/v1/admin/workspace-assistant', (r) =>
    r.fulfill(json({ agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null })),
  );

/** 에이전트 화면이 읽는 조회(에이전트·그룹·워크스페이스 비서)를 답한다 — agents 는 부를 때마다 읽어 저장 뒤 바뀐 목록도 준다. */
async function stubAgentsPage(page: Page, agents: () => AgentResponse[]) {
  await page.route(/\/api\/v1\/admin\/agents(\?.*)?$/, (r) => (r.request().method() === 'GET' ? r.fulfill(json(agents())) : r.fallback()));
  await page.route('**/api/v1/admin/agent-groups', (r) => (r.request().method() === 'GET' ? r.fulfill(json(GROUPS)) : r.fallback()));
  await mockAssistant(page);
}

test.describe('/settings/agents 그룹으로 끌어 옮기기', () => {
  test('개발 그룹의 에이전트를 빈 보안 그룹 자리로 끌면 소속이 보안으로 바뀌어 저장된다', { tag: '@input' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const putBodies: { agentIds: number[]; groupIds?: (number | null)[] }[] = [];
    let current = [agent(1, 1), agent(2, null), agent(3, null)];
    await stubAgentsPage(page, () => current);
    await page.route('**/api/v1/admin/agents/order', (r) => {
      if (r.request().method() !== 'PUT') return r.fallback();
      const body = r.request().postDataJSON() as { agentIds: number[]; groupIds?: (number | null)[] };
      putBodies.push(body);
      current = body.agentIds.map((id, i) => ({ ...current.find((a) => a.id === id)!, groupId: body.groupIds?.[i] ?? null }));
      return r.fulfill(json(current));
    });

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

/** 그룹 삭제를 모킹한다 — DELETE 가 204 로 답하면 다음 목록에서 그 그룹이 빠진다. hold 를 주면 풀릴 때까지 응답을 붙잡는다. */
async function mockGroupDelete(page: Page, initial: AgentGroup[], hold?: Promise<void>) {
  let groups = initial;
  await page.route(/\/api\/v1\/admin\/agents(\?.*)?$/, (r) => (r.request().method() === 'GET' ? r.fulfill(json([agent(1, null)])) : r.fallback()));
  await page.route('**/api/v1/admin/agent-groups', (r) => (r.request().method() === 'GET' ? r.fulfill(json(groups)) : r.fallback()));
  await page.route('**/api/v1/admin/agent-groups/*', async (r) => {
    if (r.request().method() !== 'DELETE') return r.fallback();
    await hold;
    const id = Number(new URL(r.request().url()).pathname.split('/').pop());
    groups = groups.filter((g) => g.id !== id);
    return r.fulfill({ status: 204 });
  });
  await mockAssistant(page);
}

/**
 * 머리줄 ⋯ → 「그룹 삭제…」 → 확인까지 키보드로만 한다. 확인 창을 돌려준다.
 * slowClose: 확인 창의 퇴장을 1.5초로 늘려 응답과 목록 재조회가 창 닫힘보다 먼저 오게 한다 — 실제 제품처럼 머리줄이 창을 품은 채 사라진다.
 */
async function deleteGroupByKeyboard(page: Page, groupId: number, { slowClose = false } = {}) {
  await page.getByTestId(`agent-group-menu-${groupId}`).press('Enter');
  await page.getByTestId(`agent-group-delete-${groupId}`).press('Enter');
  const dialog = page.getByRole('alertdialog');
  if (slowClose) {
    await expect(dialog).toBeVisible();
    await restoreAnimations(page);
    await page.addStyleTag({ content: '[role="alertdialog"][data-state="closed"] { animation-duration: 1.5s !important; }' });
  }
  await dialog.getByRole('button', { name: '삭제' }).press('Enter');
  return dialog;
}

test.describe('/settings/agents 그룹 삭제 뒤 초점', { tag: '@input' }, () => {
  test('응답이 확인 창이 닫히기 전에 오면 다음 그룹의 ⋯ 로 간다', async ({ adminPage: page }) => {
    await mockGroupDelete(page, GROUPS);
    await page.goto('/settings/agents');
    await deleteGroupByKeyboard(page, 1, { slowClose: true });
    await expect(page.getByTestId('agent-group-header-1')).toHaveCount(0);
    await expect(page.getByTestId('agent-group-menu-2')).toBeFocused();
  });

  test('응답이 확인 창이 닫힌 뒤에 와도 다음 그룹의 ⋯ 로 간다', async ({ adminPage: page }) => {
    const hold = gate();
    await mockGroupDelete(page, GROUPS, hold.p);
    await page.goto('/settings/agents');
    const dialog = await deleteGroupByKeyboard(page, 1);
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('agent-group-menu-1')).toBeFocused();
    hold.release();
    await expect(page.getByTestId('agent-group-header-1')).toHaveCount(0);
    await expect(page.getByTestId('agent-group-menu-2')).toBeFocused();
  });

  test('하나뿐인 그룹을 지우면 머리 「+ 그룹」으로 간다', async ({ adminPage: page }) => {
    await mockGroupDelete(page, [GROUPS[0]]);
    await page.goto('/settings/agents');
    await deleteGroupByKeyboard(page, 1);
    await expect(page.getByTestId('agent-group-header-1')).toHaveCount(0);
    await expect(page.getByTestId('agent-group-add')).toBeFocused();
  });

  test('모바일에서 하나뿐인 그룹을 지우면 머리에 보이는 「+ 그룹」으로 간다', async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockGroupDelete(page, [GROUPS[0]]);
    await page.goto('/settings/agents');
    await deleteGroupByKeyboard(page, 1);
    await expect(page.getByTestId('agent-group-header-1')).toHaveCount(0);
    await expect(page.getByTestId('agent-group-add')).toBeInViewport();
    await expect(page.getByTestId('agent-group-add')).toBeFocused();
  });
});

test('그룹 ⋯ 메뉴의 「이름 바꾸기」 — 초점이 입력 칸으로 가고, 끝내면 ⋯ 단추로 돌아온다(WP-3673)', { tag: '@input' }, async ({ adminPage: page }) => {
  await stubAgentsPage(page, () => [agent(1, 1)]);
  await page.goto('/settings/agents');
  const menu = page.getByTestId('agent-group-menu-2');
  const rename = page.getByTestId('agent-group-rename-2');
  const input = page.getByTestId('agent-group-name-input');

  // 키보드로 고른다 — 메뉴가 닫히는 움직임이 끝난 뒤에도 입력 칸에 있어야 바로 칠 수 있다.
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(rename).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rename).toHaveCount(0);
  await expect(input).toBeFocused();
  await page.keyboard.type('2');
  await expect(input).toHaveValue('보안2');
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(menu).toBeFocused();

  // 「이름 바꾸기」를 고른 Enter 를 누르고 있어도 입력 칸이 닫히지 않는다.
  await page.keyboard.press('Enter');
  await expect(rename).toBeFocused();
  await page.keyboard.down('Enter');
  await expect(input).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(rename).toHaveCount(0);
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();

  // 마우스로 고르고, 이름을 그대로 둔 채 Enter 를 길게 누른다 — 반복 입력이 ⋯ 메뉴를 다시 열지 않는다.
  await menu.click();
  await rename.click();
  await expect(rename).toHaveCount(0);
  await expect(input).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
});
