// Phase 4b 의존성 도메인 E2E — WP-887 부터 차단은 「관계」 그룹의 「＋ 관계 추가」 창에서 건다(저장은 그대로 의존성 API).
// 시나리오 1 (smoke): 상세 진입 → 관계 추가 창에서 「차단 중」 + 이슈 찾기 → POST payload 검증
//   → 「차단 중」 묶음에 행 노출 → X 클릭으로 제거 → DELETE 쿼리 검증 → 행 제거 확인.
// 시나리오 2 (#312): 의존성 행 삭제 버튼 hover-reveal·키보드 포커스(@input). 시나리오 3: 좁은 레일의 링크 행 2줄 배치(@layout).
// 409(DEPENDENCY_CYCLE) 토스트·창 유지, 링크 행 상태 이름(WP-869), 이른 마감일 경고(#669), 완료 전환 확인창(#827)은
// 페이지 테스트 src/pages/projects/dependencies.test.tsx 가 지킨다(WP-971).
// 시나리오 4 (@input, WP-3610): 상태 선택을 키보드로 「완료」 — 확인창이 같은 Enter 에 닫히지 않고, 닫힌 뒤 초점이 상태 칸으로 돌아온다.

import type { Page, Route } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { trackRequests } from '../../fixtures/requests';
import { expectStays, gate } from '../../fixtures/wait';
import type { IssueLookupItem } from '../../../src/types/issue';
import { createIssue, createIssueDetail } from '../../factories/issue.factory';
import { makeTaskType, systemTypes } from '../../factories/issueType.factory';
import { statusFieldsOf } from '../../factories/projectStatus.factory';
import type { IssueLinkSummary } from '../../../src/types/issue';

const KEY = 'WP';
const ISSUES_BASE = `/api/v1/projects/${KEY}/issues`;

// 상세 페이지 진입에 필요한 공통 stub 묶음 — project / members / types / labels.
async function setupCommonStubs(page: Page) {
  await page.route(`**/api/v1/projects/${KEY}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 1,
        key: KEY,
        name: 'P',
        description: '',
        ownerId: 1,
        ownerName: 'T',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    }),
  );
  await page.route(`**/api/v1/projects/${KEY}/members`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { userId: 1, username: 'me', name: 'Me', role: 'OWNER' },
      ]),
    }),
  );
  await page.route(`**/api/v1/projects/${KEY}/types`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(systemTypes()),
    }),
  );
  await page.route(`**/api/v1/projects/${KEY}/labels`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  );
  await page.route(
    (url) => url.pathname === `${ISSUES_BASE}/1/watchers`,
    (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  );
  await page.route(
    (url) => url.pathname === `${ISSUES_BASE}/1/attachments`,
    (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  );
}

/** 「관계」 그룹 머리(접기 버튼) — 접혀 있으면 이름에 배지 수가 붙고, 옆 「관계 추가」 버튼과 구분되게 앵커로 고정한다. */
function relationsGroupTrigger(page: Page) {
  return page.getByTestId('property-group-relations').getByRole('button', { name: /^관계(\s*\d+)?$/ });
}

/** 관계 대상 찾기 스텁 — 받은 검색 주소를 기록하고 items 를 돌려준다. */
async function stubLookup(page: Page, items: IssueLookupItem[]) {
  const lookups = trackRequests(page, 'GET', '/api/v1/issues/lookup');
  await page.route(
    (url) => url.pathname === '/api/v1/issues/lookup',
    (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(items) }),
  );
  return lookups;
}

/** 관계 추가 창을 열고 「이 이슈는…」 말을 고른 뒤 번호로 찾아 그 이슈를 고른다. */
async function pickBlockingTarget(page: Page, label: string, query: string, number: number) {
  await page.getByTestId('issue-relation-add').click();
  await expect(page.getByTestId('issue-relation-dialog')).toBeVisible();
  await page.getByTestId('issue-relation-type-select').click();
  await page.getByRole('option', { name: label, exact: true }).click();
  await page.getByTestId('issue-relation-search').fill(query);
  await page.getByTestId(`issue-relation-result-${KEY}-${number}`).click();
}

/**
 * 미완료 선행이 있는 「할 일」 이슈 상세를 띄우고, 상태 칸에서 키보드(Enter → 화살표 → Enter)로 「완료」를 골라
 * 완료 확인창까지 연다(WP-3610). PATCH 는 성공하고 다음 조회부터 바뀐 상태를 돌려준다. PATCH 기록을 돌려준다.
 * hold 를 주면 그 키로 「완료」를 고르고 떼지 않은 채 둔다. patchGate 를 주면 그것이 풀릴 때까지 PATCH 응답을 미룬다(느린 저장).
 */
async function openDoneConfirmByKeyboard(
  page: Page,
  { hold, patchGate }: { hold?: 'Enter' | ' '; patchGate?: Promise<void> } = {},
) {
  const taskType = makeTaskType();
  let statusPatch: ReturnType<typeof statusFieldsOf> | null = null;
  const patches = trackRequests(page, 'PATCH', `${ISSUES_BASE}/1`);
  await setupCommonStubs(page);
  await page.route(
    (url) => url.pathname === `${ISSUES_BASE}/1`,
    async (route) => {
      const req = route.request();
      if (req.method() === 'PATCH') {
        await patchGate;
        statusPatch = statusFieldsOf((req.postDataJSON() as { statusId: number }).statusId);
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createIssueDetail({
          summary: {
            ...createIssue({ id: 1, number: 1, title: 'task A' }),
            type: taskType,
            blockedBy: [{ number: 99, title: '선행 이슈', status: 'TODO', type: taskType, dueDate: null }],
            blocks: [],
            blocked: true,
            ...statusPatch,
          },
          body: '',
        })),
      });
    },
  );

  await page.goto(`/projects/${KEY}/issues/1`);
  const trigger = page.getByTestId('issue-status-select');
  await expect(trigger).toContainText('할 일');
  await trigger.focus();
  await page.keyboard.press('Enter');
  // Radix 는 옵션 초점을 비동기로 옮긴다 — 한 칸마다 초점이 닿은 것을 보고 다음 키를 누른다.
  await expect(page.getByTestId('issue-status-option-1')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('issue-status-option-2')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('issue-status-option-3')).toBeFocused();
  if (hold) await page.keyboard.down(hold);
  else await page.keyboard.press('Enter');
  await expect(page.getByTestId('status-done-blocked-cancel')).toBeFocused();
  return patches;
}

test.describe('의존성', () => {
  test(
    '관계 추가 창에서 차단 중 추가 → POST payload + 행 노출 → 제거 → DELETE + 행 사라짐',
    { tag: ['@wiring', '@smoke'] },
    async ({ authenticatedPage: page }) => {
      const taskType = makeTaskType();
      // 서버 상태 mock — 현재 issue#1 의 blocks 리스트. mutation 마다 누적/제거.
      let blocks: IssueLinkSummary[] = [];
      const depPosts = trackRequests(page, 'POST', `${ISSUES_BASE}/1/dependencies`);
      const depDeletes = trackRequests(page, 'DELETE', `${ISSUES_BASE}/1/dependencies`);

      await setupCommonStubs(page);

      // 이슈 상세 — 호출될 때마다 최신 blocks/blocked 반영.
      await page.route(
        (url) => url.pathname === `${ISSUES_BASE}/1`,
        (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(createIssueDetail({
              summary: {
                ...createIssue({ id: 1, number: 1, title: 'task A' }),
                type: taskType,
                blockedBy: [],
                blocks,
                blocked: false,
              },
              body: '',
            })),
          }),
      );

      // 의존성 컬렉션 — POST(추가) + DELETE(제거).
      await page.route(
        (url) => url.pathname === `${ISSUES_BASE}/1/dependencies`,
        (route: Route) => {
          const req = route.request();
          if (req.method() === 'POST') {
            const body = req.postDataJSON() as { otherNumber: number; direction: string };
            blocks = [
              ...blocks,
              {
                number: body.otherNumber,
                title: `이슈 ${body.otherNumber}`,
                status: 'TODO',
                type: taskType,
                dueDate: null,
              },
            ];
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify(createIssueDetail({
                summary: {
                  ...createIssue({ id: 1, number: 1, title: 'task A' }),
                  type: taskType,
                  blockedBy: [],
                  blocks,
                  blocked: false,
                },
                body: '',
              })),
            });
          }
          if (req.method() === 'DELETE') {
            const url = new URL(req.url());
            const on = Number(url.searchParams.get('otherNumber'));
            blocks = blocks.filter((b) => b.number !== on);
            return route.fulfill({ status: 204, body: '' });
          }
          return route.continue();
        },
      );

      // 찾기 결과 — 현재 이슈(#1)도 섞여 오지만 창이 거른다.
      const lookups = await stubLookup(page, [
        { projectKey: KEY, number: 1, title: 'task A', status: 'TODO', type: taskType },
        { projectKey: KEY, number: 42, title: '이슈 42', status: 'TODO', type: taskType },
      ]);

      await page.goto(`/projects/${KEY}/issues/1`);
      // 관계 그룹은 기본 접힘 — 펼쳐야 관계 섹션이 DOM 에 마운트됨 (#343). 비어 있으면 「없음」 한 줄.
      await relationsGroupTrigger(page).click();
      await expect(page.getByTestId('issue-relations-section')).toHaveText('없음');

      // 관계 추가 창 — 「차단 중」 + 번호로 찾아 고른 뒤 추가.
      await pickBlockingTarget(page, '차단 중', '42', 42);
      // 찾기 요청 — 번호만 쳐도 그대로 묻고 현재 프로젝트를 from 으로 싣는다(서버가 이 프로젝트의 그 번호를 20건 상한 안 맨 앞에 둔다).
      expect(lookups.lastUrl()?.searchParams.get('q')).toBe('42');
      expect(lookups.lastUrl()?.searchParams.get('from')).toBe(KEY);
      await expect(page.getByTestId(`issue-relation-result-${KEY}-1`)).toHaveCount(0);
      await page.getByTestId('issue-relation-submit').click();

      // POST payload — direction='blocks' 컨트랙트 검증(차단은 의존성 API 로 간다).
      await expect
        .poll(() => depPosts.lastBody())
        .toEqual({ otherNumber: 42, direction: 'blocks' });

      // 성공 토스트 + 「차단 중」 묶음의 행 노출 + 창 닫힘 (mutateAsync 완료 후).
      await expect(page.getByText('차단 관계를 추가했습니다')).toBeVisible();
      await expect(page.getByTestId('blocks-list').getByTestId('issue-link-row-42')).toBeVisible();
      await expect(page.getByTestId('issue-relation-dialog')).toHaveCount(0);

      // 제거 — hover 후 X 클릭 (#312: hover-reveal 패턴이므로 hover 필수) → DELETE 발생 → 행 사라짐.
      const linkRow42 = page.getByTestId('issue-link-row-42');
      await linkRow42.hover();
      await page.getByTestId('issue-link-remove-42').click();

      await depDeletes.waitFor();
      const url = depDeletes.urls()[0];
      expect(url.searchParams.get('otherNumber')).toBe('42');
      expect(url.searchParams.get('direction')).toBe('blocks');

      await expect(page.getByText('차단 관계를 제거했습니다')).toBeVisible();
      await expect(page.getByTestId('issue-link-row-42')).toHaveCount(0);
    },
  );

  // #312 — 의존성 행 삭제 버튼 hover-reveal 패턴 회귀 테스트.
  // WP-468 — 숨김은 투명도로만 한다: 키보드(Tab)로도 닿고, 포커스를 받으면 보이며 Enter 로 제거된다.
  test('의존성 행 삭제 버튼은 hover·키보드 포커스 때만 보이고 키보드로 제거할 수 있다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const taskType = makeTaskType();
    const blockingLink: IssueLinkSummary = {
      number: 99,
      title: '선행 이슈',
      status: 'TODO',
      type: taskType,
      dueDate: null,
    };

    await setupCommonStubs(page);

    // blockedBy 에 행 1개 포함한 이슈 상세.
    await page.route(
      (url) => url.pathname === `${ISSUES_BASE}/1`,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createIssueDetail({
            summary: {
              ...createIssue({ id: 1, number: 1, title: 'task A' }),
              type: taskType,
              blockedBy: [blockingLink],
              blocks: [],
              blocked: true,
            },
            body: '',
          })),
        }),
    );

    await page.goto(`/projects/${KEY}/issues/1`);
    // 관계 그룹은 기본 접힘 — 펼쳐야 의존성 행이 DOM 에 마운트됨 (#343).
    await relationsGroupTrigger(page).click();
    await expect(page.getByTestId('blocked-by-list').getByTestId('issue-link-row-99')).toBeVisible();

    const row = page.getByTestId('issue-link-row-99');
    const removeBtn = page.getByTestId('issue-link-remove-99');

    // hover 전: 삭제 버튼이 보이지 않는다(투명).
    await expect(removeBtn).toHaveCSS('opacity', '0');

    // hover 후: 삭제 버튼이 표시됨.
    await row.hover();
    await expect(removeBtn).toHaveCSS('opacity', '1');
    await page.mouse.move(0, 0);
    await expect(removeBtn).toHaveCSS('opacity', '0');

    // 키보드: 행의 이슈 링크에서 Tab 하면 제거 버튼으로 포커스가 가고 보인다.
    const removes = trackRequests(page, 'DELETE', `${ISSUES_BASE}/1/dependencies`);
    await page.route(
      (url) => url.pathname === `${ISSUES_BASE}/1/dependencies`,
      (route) => route.fulfill({ status: 204, body: '' }),
    );
    await row.getByRole('link', { name: '선행 이슈' }).focus();
    await page.keyboard.press('Tab');
    await expect(removeBtn).toBeFocused();
    await expect(removeBtn).toHaveCSS('opacity', '1');
    await page.keyboard.press('Enter');
    await removes.waitFor(1);
    expect(removes.lastUrl()?.searchParams.get('otherNumber')).toBe('99');
  });

  /** 실제 길이의 제목 — 좁은 오른쪽 레일에서 제목이 상태에 밀려 굶지 않는지 본다. */
  const LONG_LINK_TITLE = '결제 모듈 환불 처리 간헐적 실패 — PG사 웹훅 재시도 시 중복 환불 방지 로직 검토';

  // WP-869 — 링크 행이 범주 라벨(「진행 중」)만 보여 사용자 정의 상태(「검토 중」)를 알 수 없었다.
  // WP-991 — 관계 줄은 한 줄: [상태 아이콘][유형 아이콘] 키 제목. 상태 이름은 아이콘 툴팁·aria-label 로만.
  test('링크 행은 한 줄로, 상태 이름은 상태 아이콘 툴팁으로 보인다', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
    const taskType = makeTaskType();
    await setupCommonStubs(page);
    await page.route(
      (url) => url.pathname === `${ISSUES_BASE}/1`,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createIssueDetail({
            summary: {
              ...createIssue({ id: 1, number: 1, title: 'task A' }),
              type: taskType,
              blockedBy: [
                { number: 5, title: LONG_LINK_TITLE, status: 'IN_PROGRESS', statusId: 12, statusName: '검토 중', statusColor: 'PURPLE', type: taskType, dueDate: null },
                // 구 서버 응답 — 상태 이름이 없으면 범주 라벨.
                { number: 6, title: '옛 응답 선행', status: 'DONE', type: taskType, dueDate: null },
              ],
              blocks: [],
              blocked: true,
            },
            body: '',
          })),
        }),
    );

    await page.goto(`/projects/${KEY}/issues/1`);
    await relationsGroupTrigger(page).click();
    const row = page.getByTestId('issue-link-row-5');
    const status = page.getByTestId('issue-link-status-5');
    // 상태는 아이콘만 — 상태 색(PURPLE)이고 상태 이름(범주 라벨이 아니라 프로젝트 상태 이름)을 aria-label 로 알린다.
    await expect(status.getByRole('img', { name: '상태: 검토 중' })).toHaveClass(/text-purple-700/);
    await expect(row).not.toContainText('검토 중');
    await expect(row).not.toContainText('진행 중');
    // 구 서버 응답 — 상태 이름이 없으면 범주 라벨.
    await expect(page.getByTestId('issue-link-status-6').getByRole('img', { name: '상태: 완료' })).toBeVisible();
    // 마우스를 올리면 상태 이름이 툴팁으로 보인다.
    await status.hover();
    await expect(page.getByRole('tooltip')).toHaveText('검토 중');

    // 한 줄 구성 — 상태 아이콘·키·제목이 같은 줄 가운데에 있고, 행이 두 줄로 늘지 않으며, 긴 제목이 남는 폭을 대부분 쓴다.
    // WP-1882 — 추정 원인: 네 상자를 따로(왕복 네 번) 재면 부하 속 늦은 레이아웃 이동 때문에 서로 다른 순간의 좌표를
    // 비교하게 되어 상태 아이콘 중심과 제목 중심이 8px 어긋나 보였을 것으로 본다(로컬에서는 재현하지 못했다).
    // 그래서 한 번의 evaluate 로 같은 프레임에서 모두 읽고, 정착 전이면 toPass 로 다시 잰다(오차는 그대로).
    const mid = (b: { y: number; height: number }) => b.y + b.height / 2;
    await expect(async () => {
      const { title, key, statusBox, rowBox } = await row.evaluate((li, longTitle) => {
        // 없는 요소는 이름을 붙여 던진다 — toPass 가 다시 재고, 끝내 없으면 어느 요소가 안 맞는지 실패 메시지로 보인다.
        const rect = (el: Element | null, name: string) => {
          if (!el) throw new Error(`링크 행 측정 대상(${name})이 아직 없다`);
          return el.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number };
        };
        // 제목은 텍스트가 정확히 긴 제목과 같은 링크만 고른다(첫 링크를 어림으로 고르지 않는다).
        const titleEl = Array.from(li.querySelectorAll('a')).find((e) => e.textContent?.trim() === longTitle) ?? null;
        // 같은 프로젝트 이슈는 키를 「#5」 로 줄여 보인다(WP-887). 그런 span 이 둘 이상이면 어느 것을 잴지 모호하니 throw 한다.
        const keySpans = Array.from(li.querySelectorAll('span')).filter((e) => e.textContent?.trim() === '#5');
        if (keySpans.length > 1) throw new Error('키 「#5」 를 가진 span 이 둘 이상이다');
        return {
          statusBox: rect(li.querySelector('[data-testid="issue-link-status-5"]'), '상태 아이콘'),
          key: rect(keySpans[0] ?? null, '키 #5'),
          title: rect(titleEl, '제목 링크'),
          rowBox: rect(li, '행'),
        };
      }, LONG_LINK_TITLE);
      expect(Math.abs(mid(statusBox) - mid(title)), '상태 아이콘·제목 중앙 차이').toBeLessThanOrEqual(2);
      expect(Math.abs(mid(key) - mid(title)), '키·제목 중앙 차이').toBeLessThanOrEqual(2);
      expect(statusBox.x, '상태 아이콘이 키보다 왼쪽').toBeLessThan(key.x);
      expect(rowBox.height, '행이 두 줄로 늘지 않음').toBeLessThan(title.height * 2);
      expect(title.x + title.width - statusBox.x, '제목이 남는 폭을 대부분 씀').toBeGreaterThan((rowBox.width - 24) * 0.75);
    }).toPass();
  });

  // WP-3610 — 「완료」를 고른 Enter 의 기본 동작(누르고 있으면 자동 반복 keydown 도)이 새로 초점을 받은 「취소」를 눌러 확인창이 닫혔다.
  test('「완료」를 고른 Enter 를 누르고 있어도 확인창이 열린 채 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const patches = await openDoneConfirmByKeyboard(page, { hold: 'Enter' });
    const dialog = page.getByTestId('status-done-blocked-dialog');
    // 떼지 않고 다시 down 하면 repeat=true 인 keydown 이 간다.
    await page.keyboard.down('Enter');
    // 「닫히지 않는다」 — 닫히는 중(퇴장 애니메이션)에도 보이므로 열림 상태가 유지되는지 본다.
    await expectStays(page, () => dialog.getAttribute('data-state'), 'open');
    await expect(page.getByTestId('status-done-blocked-cancel')).toBeFocused();
    await page.keyboard.up('Enter');
    expect(patches.count()).toBe(0);
    // 뗐다가 새로 누른 Enter 는 「취소」를 그대로 누른다.
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('issue-status-select')).toBeFocused();
  });

  // WP-3610 리뷰 후속 — Space 는 뗄 때 누른다. 누르고 있으면 반복 keydown 이 「취소」를 눌린 상태로 만들어 떼는 순간 창이 닫혔다.
  test('「완료」를 고른 Space 를 누르고 있다 떼도 확인창이 열린 채 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const patches = await openDoneConfirmByKeyboard(page, { hold: ' ' });
    const dialog = page.getByTestId('status-done-blocked-dialog');
    await page.keyboard.down(' ');
    await page.keyboard.up(' ');
    await expectStays(page, () => dialog.getAttribute('data-state'), 'open');
    expect(patches.count()).toBe(0);
    // 새로 누른 Space 는 「취소」를 그대로 누른다.
    await page.keyboard.press(' ');
    await expect(dialog).toHaveCount(0);
  });

  // WP-3610 리뷰 후속 — 「취소」를 누른 Enter 를 떼지 않으면, 초점을 돌려받은 상태 칸을 반복 입력이 눌러 목록이 열렸다 닫혔다 했다.
  test('「취소」에서 Enter 를 길게 눌러도 상태 목록이 열리지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openDoneConfirmByKeyboard(page);
    await page.keyboard.down('Enter');
    const trigger = page.getByTestId('issue-status-select');
    await expect(trigger).toBeFocused();
    await page.keyboard.down('Enter');
    await expectStays(page, () => trigger.getAttribute('aria-expanded'), 'false');
    await page.keyboard.up('Enter');
    // 새로 누른 Enter 는 목록을 그대로 연다.
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('issue-status-option-1')).toBeFocused();
  });

  // WP-3610 리뷰 후속 — Space 로 고르고 떼지 않으면, 초점을 돌려받은 상태 칸이 반복 입력에 목록을 다시 열었다.
  test('상태를 고른 Space 를 누르고 있어도 상태 목록이 다시 열리지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openDoneConfirmByKeyboard(page);
    await page.keyboard.press('Escape');
    const trigger = page.getByTestId('issue-status-select');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('issue-status-option-1')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('issue-status-option-2')).toBeFocused();
    await page.keyboard.down(' ');
    await expect(trigger).toBeFocused();
    await page.keyboard.down(' ');
    await expectStays(page, () => trigger.getAttribute('aria-expanded'), 'false');
    await page.keyboard.up(' ');
  });

  // WP-3610 — 확인창을 연 요소(Select 옵션)는 이미 사라져, 닫으면 초점이 body 로 빠졌다.
  for (const close of ['Esc', '취소'] as const) {
    test(`완료 확인창을 「${close}」로 닫으면 초점이 상태 칸으로 돌아온다`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      const patches = await openDoneConfirmByKeyboard(page);
      await page.keyboard.press(close === 'Esc' ? 'Escape' : 'Enter');
      await expect(page.getByTestId('status-done-blocked-dialog')).toHaveCount(0);
      const trigger = page.getByTestId('issue-status-select');
      await expect(trigger).toBeFocused();
      await expect(trigger).toContainText('할 일');
      expect(patches.count()).toBe(0);
    });
  }

  // WP-3610 — 저장이 창이 닫힌 뒤까지 걸리면 상태 칸이 잠겨 있다. 잠금이 풀릴 때 초점이 돌아와야 한다.
  test('완료 확인창을 「완료로 변경」로 닫으면 저장이 늦어도 초점이 상태 칸으로 돌아온다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const patchGate = gate();
    const patches = await openDoneConfirmByKeyboard(page, { patchGate: patchGate.p });
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('status-done-blocked-confirm')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('status-done-blocked-dialog')).toHaveCount(0);
    const trigger = page.getByTestId('issue-status-select');
    await expect(trigger).toBeDisabled();
    patchGate.release();
    await expect(trigger).toBeEnabled();
    await expect(trigger).toBeFocused();
    await expect(trigger).toContainText('완료');
    expect(patches.lastBody()).toMatchObject({ statusId: 3 });
  });
});
