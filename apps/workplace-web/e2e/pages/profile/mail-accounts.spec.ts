// 메일 계정 설정 E2E — 화면 배선(@wiring) 1건: /settings/mail 진입 → 목록 API → 빈 안내 → 추가 다이얼로그.
// 브라우저가 있어야 판정되는 것도 여기 있다: 폭이 바뀌어도 입력 유지(@layout, WP-1468), 연결 테스트 뒤 초점 유지(@input, WP-3259).
// 그 밖의 연결 테스트·저장·검증(WP-907·WP-928·WP-929)·전역 개인 비서 토글·수정(#448)·삭제·공급자 기본값(WP-879)·Outlook 팝업 흐름은
// src/pages/settings/mailSettings.test.tsx(화면 컴포넌트 테스트)가 지킨다.
import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { mailAccount } from '../../factories/mail.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expectFullRing } from '../../fixtures/focus-ring';
import { trackRequests } from '../../fixtures/requests';
import { gate, resizeAndSettle } from '../../fixtures/wait';

/** 단추의 겉모양(shadow 는 초점 링 포함) — 진행 중 전환(transition-all)이 끝난 뒤에 읽는다. 도중 값을 읽으면 「안 바뀐다」가 거짓 통과한다. */
const look = (button: Locator) =>
  button.evaluate(async (el) => {
    await Promise.allSettled(el.getAnimations().map((a) => a.finished));
    const s = getComputedStyle(el);
    return { background: s.backgroundColor, color: s.color, opacity: s.opacity, shadow: s.boxShadow };
  });
const setDark = (page: Page, on: boolean) => page.evaluate((v) => document.documentElement.classList.toggle('dark', v), on);
/** 연결 테스트가 요청까지 가도록 필수 칸을 채운다 */
const fillRequired = async (page: Page) => {
  const dialog = page.getByTestId('mail-account-dialog');
  await dialog.locator('#mail-email').fill('me@example.com');
  await dialog.locator('#mail-imap-host').fill('imap.x.com');
  await dialog.locator('#mail-imap-user').fill('me@example.com');
  await dialog.locator('#mail-smtp-host').fill('smtp.x.com');
  await dialog.locator('#mail-smtp-user').fill('me@example.com');
  await dialog.locator('#mail-pw').fill('pw');
};

test.describe('메일 계정 설정', () => {
  test('목록 비어있을 때 안내 노출 + 추가 다이얼로그 열림', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // WP-879: 기본 공급자 판단 — 미스텁이면 dev 프록시로 누수되므로 IMAP(preferred=false)으로 준다.
    await mockApi(page, 'GET', '/api/v1/mail/oauth/m365/status', { preferred: false });
    await mockApi(page, 'GET', '/api/v1/mail/accounts', []);
    await page.goto('/settings/mail');
    const section = page.getByTestId('mail-accounts-section');
    await expect(section).toBeVisible();
    await expect(section).toContainText('연결된 메일 계정이 없습니다');
    await page.getByTestId('mail-add-trigger').click();
    await expect(page.getByTestId('mail-account-dialog')).toBeVisible();
  });
});

// WP-3270: 저장 중 단추를 disabled 로 두면 실제 브라우저는 초점을 body 로 떨군다 — jsdom 은 초점을 남겨 거짓 통과하므로 @input.
test.describe('저장 중·저장 뒤의 초점과 중복 저장 (WP-3270)', () => {
  const account = mailAccount({ id: 7 });

  /** 계정 하나가 있는 목록에서 수정 대화상자를 연다 — PUT 응답은 테스트가 먼저 정한다. */
  async function openEdit(page: Page) {
    await mockApi(page, 'GET', '/api/v1/mail/oauth/m365/status', { preferred: false });
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [account]);
    await page.goto('/settings/mail');
    await page.getByTestId(`mail-account-row-${account.id}`).getByRole('button', { name: '수정' }).click();
    return page.getByTestId('mail-account-dialog');
  }

  test('저장 중과 실패 뒤에도 「저장」이 초점을 지키고 요청은 1건', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    const hold = gate();
    await page.route(`**/api/v1/mail/accounts/${account.id}`, async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      await hold.p;
      await route.fulfill({ status: 500, json: { message: 'server error' } });
    });
    const puts = trackRequests(page, 'PUT', `/api/v1/mail/accounts/${account.id}`);

    const dialog = await openEdit(page);
    const save = dialog.getByTestId('mail-save-button');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await expect(save).toBeFocused();

    // 저장 중 다시 눌러도(Enter·마우스) 초점은 단추에 남는다 — locator.click 은 aria-disabled 를 기다리므로 좌표로 누른다
    await page.keyboard.press('Enter');
    const box = (await save.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(save).toBeFocused();

    hold.release();
    await expect(save).not.toHaveAttribute('aria-disabled');
    await expect(save).toBeFocused();
    await expect(dialog).toBeVisible();
    expect(puts.count()).toBe(1);
  });

  // 닫히는 애니메이션은 jsdom 에 없다 — 그동안 단추가 초점을 쥔 채 남아 Enter 를 누르고 있으면 저장이 한 번 더 나갔다.
  test('저장이 성공해 닫히는 동안 다시 눌러도 요청은 1건', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'PUT', `/api/v1/mail/accounts/${account.id}`, account);
    const puts = trackRequests(page, 'PUT', `/api/v1/mail/accounts/${account.id}`);

    const dialog = await openEdit(page);
    // 닫히기 시작한 바로 그때 단추를 누른다 — 키 반복은 200ms 안에 맞추기 어려워 화면 안에서 누른다
    await dialog.evaluate((el) => {
      new MutationObserver((_, observer) => {
        if (el.getAttribute('data-state') !== 'closed') return;
        observer.disconnect();
        el.querySelector<HTMLButtonElement>('[data-testid="mail-save-button"]')!.click();
        document.body.dataset.pressedWhileClosing = 'true';
      }).observe(el, { attributes: true, attributeFilter: ['data-state'] });
    });
    await dialog.getByTestId('mail-save-button').press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-pressed-while-closing', 'true');
    await expect(dialog).toBeHidden();
    expect(puts.count()).toBe(1);
  });

  // WP-3304 — opacity 로 흐리면 초점 링까지 흐려진다. 계산된 색·투명도는 실제 브라우저에서만 잰다.
  test('저장 중에도 「저장」의 초점 링은 흐려지지 않고 마우스를 올려도 배경·글자색이 그대로다(라이트·다크) (WP-3304)', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    const hold = gate();
    await page.route(`**/api/v1/mail/accounts/${account.id}`, async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      await hold.p;
      await route.fulfill({ json: account });
    });

    const dialog = await openEdit(page);
    const save = dialog.getByTestId('mail-save-button');
    // 초점이 없을 때의 그림자를 테마마다 먼저 잰다 — 평소에도 그림자가 있을 수 있어 'none' 과 비교하지 않는다
    const unfocusedShadow: string[] = [];
    for (const dark of [false, true]) {
      await setDark(page, dark);
      await expect(save).not.toBeFocused();
      unfocusedShadow.push((await look(save)).shadow);
    }
    // focus-visible 링은 키보드로 옮긴 초점에 그려진다 — 앞 단추에서 Tab 으로 들어온다
    await dialog.getByRole('button', { name: '취소' }).focus();
    await page.keyboard.press('Tab');
    await expect(save).toBeFocused();
    const idleBackground: string[] = [];
    for (const dark of [false, true]) {
      await setDark(page, dark);
      await page.mouse.move(0, 0);
      const idle = await look(save);
      idleBackground.push(idle.background);
      // 양성 대조 — 누를 수 있을 때는 마우스를 올리면 배경이 바뀐다
      await save.hover();
      await expect.poll(async () => (await look(save)).background).not.toBe(idle.background);
    }

    await page.keyboard.press('Enter');
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    for (const [i, dark] of [false, true].entries()) {
      await setDark(page, dark);
      await page.mouse.move(0, 0);
      const rest = await look(save);
      expect(rest.opacity).toBe('1');
      // 저장 중에도 초점이 단추에 남고 링이 실제로 그려진다
      await expect(save).toBeFocused();
      expect(rest.shadow).not.toBe(unfocusedShadow[i]);
      // 흐려짐은 배경색으로 남는다
      expect(rest.background).not.toBe(idleBackground[i]);
      await save.hover();
      expect(await save.evaluate((el) => el.matches(':hover'))).toBe(true);
      expect(await look(save)).toEqual(rest);
    }
    await setDark(page, false);
    hold.release();
    await expect(dialog).toBeHidden();
  });

  // WP-3304 — focus-visible 링이 실제로 그려지는지는 브라우저만 판정한다.
  test('키보드로 Outlook 연결을 누르면 인증 중 안내 묶음에 초점 링이 보인다 (WP-3304)', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/oauth/m365/status', { preferred: true });
    await mockApi(page, 'GET', '/api/v1/mail/accounts', []);
    // 인가 주소 응답을 붙들어 「인증 중」에 머문다. 실패로 풀어 실제 Microsoft 로 이동하지 않게 한다.
    const hold = gate();
    await page.route('**/api/v1/mail/oauth/m365/start**', async (route) => {
      await hold.p;
      await route.fulfill({ status: 500, json: { message: 'server error' } });
    });
    await page.goto('/settings/mail');
    await page.getByTestId('mail-add-trigger').click();
    const dialog = page.getByTestId('mail-account-dialog');
    await dialog.getByRole('button', { name: 'Outlook 계정 연결' }).focus();
    const opened = page.waitForEvent('popup');
    await page.keyboard.press('Enter');
    const popup = await opened;

    const group = dialog.getByRole('group', { name: 'Outlook 계정 연결' });
    await expect(group).toBeFocused();
    const shadow = () => group.evaluate((el) => getComputedStyle(el).boxShadow);
    const focused = await shadow();
    expect(focused).not.toBe('none');
    await dialog.getByRole('combobox', { name: '공급자' }).focus();
    await expect(group).not.toBeFocused();
    expect(await shadow()).not.toBe(focused);

    hold.release();
    await popup.close();
  });

  // 키 자동 반복과 입력 칸의 암묵적 제출은 실제 브라우저만 만든다 — 실패로 잠금이 풀린 뒤의 반복이 문제다.
  test('저장이 실패하는 동안 Enter 를 누르고 있어도 요청은 1건, 뗐다 다시 누르면 새로 저장한다 (WP-3304)', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    let hold = gate();
    await page.route(`**/api/v1/mail/accounts/${account.id}`, async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      await hold.p;
      await route.fulfill({ status: 500, json: { message: 'server error' } });
    });
    const puts = trackRequests(page, 'PUT', `/api/v1/mail/accounts/${account.id}`);

    const dialog = await openEdit(page);
    const save = dialog.getByTestId('mail-save-button');
    // 폼이 받은 submit 수 — 요청 수만 보면 반복이 시작한 저장의 잠금이 뒤 입력을 삼킨 것과 구분되지 않는다
    const submits = await dialog.locator('form').evaluateHandle((el) => {
      const seen = { count: 0 };
      el.addEventListener('submit', () => (seen.count += 1));
      return seen;
    });
    const submitCount = () => submits.evaluate((seen) => seen.count);
    /** 붙든 저장을 실패로 끝낸다 — 저장 중 표시가 그려진 것을 본 뒤에 풀어야, 그려지기 전의 단추를 「끝났다」로 읽지 않는다. */
    const failSave = async () => {
      await expect(save).toHaveAttribute('aria-disabled', 'true');
      hold.release();
      await expect(save).not.toHaveAttribute('aria-disabled');
      hold = gate();
    };

    let expected = 0;
    for (const target of [save, dialog.getByLabel('표시 이름(선택)')]) {
      await target.focus();
      await page.keyboard.down('Enter');
      await failSave();
      // 떼지 않고 다시 down 하면 자동 반복(repeat) 입력으로 간다 — 저장이 실패해 잠금이 풀린 뒤라 잠금이 막아 주지 않는다
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      expect(await submitCount()).toBe(expected + 1);
      await page.keyboard.up('Enter');
      expect(puts.count()).toBe(expected + 1);

      await page.keyboard.press('Enter');
      expect(await submitCount()).toBe(expected + 2);
      await failSave();
      expected += 2;
      expect(puts.count()).toBe(expected);
    }
  });

  // WP-3386 — 저장 중에는 연결 칸이 잠겨 저장 조건이 풀리지 않는다. 저장 중 「저장」이 쥔 초점은 실패 뒤에도 남아야 한다(실제 브라우저).
  test('추가 창에서 저장 중에는 연결 칸이 고쳐지지 않고, 저장이 실패하면 「저장」이 초점을 지킨 채 다시 켜진다 (WP-3386)', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/oauth/m365/status', { preferred: false });
    await mockApi(page, 'POST', '/api/v1/mail/accounts/test', { imapOk: true, imapError: null, smtpOk: true, smtpError: null });
    const hold = gate();
    await page.route('**/api/v1/mail/accounts', async (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
      await hold.p;
      await route.fulfill({ status: 500, json: { message: 'server error' } });
    });
    const posts = trackRequests(page, 'POST', '/api/v1/mail/accounts');

    await page.goto('/settings/mail');
    await page.getByTestId('mail-add-trigger').click();
    const dialog = page.getByTestId('mail-account-dialog');
    await fillRequired(page);
    await dialog.getByTestId('mail-test-button').click();
    await expect(dialog.getByTestId('mail-test-imap')).toBeVisible();

    const save = dialog.getByTestId('mail-save-button');
    await save.press('Enter');
    await expect(save).toHaveText('저장 중…');
    // 잠긴 칸은 눌러 글자를 쳐도 값이 그대로다
    const host = dialog.locator('#mail-imap-host');
    await host.click();
    await page.keyboard.type('abc');
    await expect(host).toHaveValue('imap.x.com');
    await save.focus();
    hold.release();
    await expect(save).toHaveText('저장');
    await expect(save).not.toHaveAttribute('aria-disabled');
    await expect(save).toBeFocused();
    expect(posts.count()).toBe(1);
  });

  // WP-3386 — readOnly·aria-disabled 칸이 초점을 지키는지, 친 글자가 막히는지는 실제 브라우저 입력으로만 판정한다.
  test('칸에서 Enter 로 저장하면 저장하는 동안 초점은 그 칸에 남고 친 글자는 들어가지 않는다 (WP-3386)', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    const hold = gate();
    await page.route(`**/api/v1/mail/accounts/${account.id}`, async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      await hold.p;
      await route.fulfill({ status: 500, json: { message: 'server error' } });
    });

    const dialog = await openEdit(page);
    const name = dialog.getByLabel('표시 이름(선택)');
    await name.fill('새 이름');
    await name.press('Enter');
    await expect(name).toHaveAttribute('readonly', '');
    await page.keyboard.type('abc');
    await expect(name).toHaveValue('새 이름');
    await expect(name).toBeFocused();
    // 잠긴 칸의 초점 링은 흐려지지 않는다(WP-3227)
    await expectFullRing(name, '3px');

    // 잠긴 선택 칸도 초점을 받고, 키보드로 열리지 않는다
    const security = dialog.locator('#mail-imap-sec');
    await security.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(security).toBeFocused();
    await expectFullRing(security, '3px');

    hold.release();
    await expect(name).not.toHaveAttribute('readonly');
    await expect(security).toBeFocused();
    await name.fill('또 고침');
    await expect(name).toHaveValue('또 고침');
    // 잠금이 풀리면 같은 키로 목록이 열린다 — 앞의 「열리지 않는다」가 잠금 때문임을 함께 지킨다
    await security.press('Enter');
    await expect(page.getByRole('listbox')).toBeVisible();
  });
});

// WP-1468: lg(1024px) 경계를 넘나드는 폭 변경은 AppLayout 의 셸(MobileShell ↔ 데스크톱 레일)을 갈아 끼운다 — 페이지가 다시 마운트되면 열린 창·입력이 사라진다.
// matchMedia 가 jsdom 에서 셸 교체를 일으키지 못하므로 실제 브라우저 폭 변경(@layout)으로만 검증할 수 있다.
test.describe('화면 폭이 바뀌어도 입력 유지(WP-1468)', () => {
  const DESKTOP = { width: 1440, height: 900 };
  const MOBILE = { width: 390, height: 844 };
  const ACCOUNT = mailAccount({ id: 7, emailAddress: 'owner@example.test', displayName: '원래 이름' });

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/oauth/m365/status', { preferred: false });
    await page.setViewportSize(DESKTOP);
  });

  test('추가 창의 입력이 lg 경계를 넘어도 남는다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/accounts', []);
    await page.goto('/settings/mail');
    await page.getByTestId('mail-add-trigger').click();
    const dialog = page.getByTestId('mail-account-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('이메일 주소').fill('draft@example.test');

    await resizeAndSettle(page, MOBILE);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('이메일 주소')).toHaveValue('draft@example.test');

    await resizeAndSettle(page, DESKTOP);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('이메일 주소')).toHaveValue('draft@example.test');

    // 취소로 닫은 뒤 다시 열면 초안이 남지 않고 빈 폼이다
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();
    await page.getByTestId('mail-add-trigger').click();
    await expect(dialog.getByLabel('이메일 주소')).toHaveValue('');
  });

  test('수정 창의 고친 값이 폭이 바뀌어도 남는다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [ACCOUNT]);
    await page.goto('/settings/mail');
    await page.getByTestId(`mail-account-row-${ACCOUNT.id}`).getByRole('button', { name: '수정' }).click();
    const dialog = page.getByTestId('mail-account-dialog');
    await expect(dialog.getByLabel('표시 이름(선택)')).toHaveValue('원래 이름');
    await dialog.getByLabel('표시 이름(선택)').fill('바뀐 이름');

    await resizeAndSettle(page, MOBILE);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('표시 이름(선택)')).toHaveValue('바뀐 이름');
  });
});

// WP-3259: 연결 테스트 중 단추를 네이티브 disabled 로 잠그면 브라우저가 초점을 body 로 떨군다.
// jsdom 은 disabled 가 돼도 초점을 빼지 않아 거짓 통과하므로 실제 브라우저(@input)에서 본다.
test.describe('연결 테스트 뒤에도 초점이 단추에 남는다 (WP-3259)', { tag: ['@input'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/oauth/m365/status', { preferred: false });
    await mockApi(page, 'GET', '/api/v1/mail/accounts', []);
    await page.goto('/settings/mail');
    await page.getByTestId('mail-add-trigger').click();
    await expect(page.getByTestId('mail-account-dialog')).toBeVisible();
  });

  test('칸을 비운 채 Enter 로 누르면 오류가 떠도 초점이 단추에 남는다', async ({ authenticatedPage: page }) => {
    const button = page.getByTestId('mail-test-button');
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('mail-account-dialog')).toContainText('IMAP 호스트를 입력하세요');
    await expect(button).toBeFocused();
  });

  test('요청이 도는 동안과 끝난 뒤에도 초점이 남고, 도는 중 Enter·마우스 누름은 무시된다', async ({ authenticatedPage: page }) => {
    // 응답을 붙들어 두어 「테스트 중」 상태를 관찰한다
    const held = gate();
    const sent = trackRequests(page, 'POST', '/api/v1/mail/accounts/test');
    await page.route('**/api/v1/mail/accounts/test', async (route) => {
      await held.p;
      await route.fulfill({ json: { imapOk: true, imapError: null, smtpOk: true, smtpError: null } });
    });

    await fillRequired(page);

    const button = page.getByTestId('mail-test-button');
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
    await expect(button).toHaveText('테스트 중…');
    await sent.waitFor();

    await page.keyboard.press('Enter');
    // 마우스로 다시 눌러도 초점이 단추에 남는다 — locator.click 은 aria-disabled 를 비활성으로 보고 기다리므로 실제 좌표를 누른다
    const box = (await button.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(button).toBeFocused();
    held.release();

    await expect(page.getByTestId('mail-test-imap')).toHaveText('IMAP 연결됨');
    await expect(button).not.toHaveAttribute('aria-disabled');
    await expect(button).toBeFocused();
    expect(sent.count()).toBe(1);
  });

  // 리뷰 후속 — 초점 링은 단추의 opacity 를 따라 흐려지고, 호버 색은 누를 수 있는 것처럼 보이게 한다.
  test('요청이 도는 동안 초점 링은 흐려지지 않고 마우스를 올려도 배경·글자색이 그대로다(라이트·다크)', async ({ authenticatedPage: page }) => {
    const held = gate();
    await page.route('**/api/v1/mail/accounts/test', async (route) => {
      await held.p;
      await route.fulfill({ json: { imapOk: true, imapError: null, smtpOk: true, smtpError: null } });
    });
    await fillRequired(page);
    const button = page.getByTestId('mail-test-button');

    await button.focus();
    for (const dark of [false, true]) {
      await setDark(page, dark);
      await page.mouse.move(0, 0);
      const idle = await look(button);
      // 양성 대조 — 누를 수 있을 때는 마우스를 올리면 배경이 바뀐다
      await button.hover();
      await expect.poll(async () => (await look(button)).background).not.toBe(idle.background);
    }

    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    for (const dark of [false, true]) {
      await setDark(page, dark);
      await page.mouse.move(0, 0);
      const rest = await look(button);
      expect(rest.opacity).toBe('1');
      await button.hover();
      expect(await button.evaluate((el) => el.matches(':hover'))).toBe(true);
      expect(await look(button)).toEqual(rest);
    }
    // 문서를 다음 테스트가 이어 쓰므로 테마를 되돌린다
    await setDark(page, false);
    held.release();
    await expect(button).not.toHaveAttribute('aria-disabled');
  });

  test('Enter 를 누르고 있어도 테스트는 한 번만 돌고, 뗐다 다시 누르면 새로 돈다', async ({ authenticatedPage: page }) => {
    const sent = trackRequests(page, 'POST', '/api/v1/mail/accounts/test');
    await mockApi(page, 'POST', '/api/v1/mail/accounts/test', { imapOk: true, imapError: null, smtpOk: true, smtpError: null });
    await fillRequired(page);
    const button = page.getByTestId('mail-test-button');
    // 단추가 받은 click 수 — 요청 수만 보면 반복이 시작한 테스트의 잠금이 뒤 입력을 삼켜 합이 맞아 보일 수 있다
    const clicks = await button.evaluateHandle((el) => {
      const seen = { count: 0 };
      el.addEventListener('click', () => (seen.count += 1));
      return seen;
    });
    const clickCount = () => clicks.evaluate((seen) => seen.count);
    await button.focus();
    await page.keyboard.down('Enter');
    await expect(page.getByTestId('mail-test-imap')).toHaveText('IMAP 연결됨');
    await expect(button).not.toHaveAttribute('aria-disabled');
    // 떼지 않고 다시 down 하면 브라우저에 자동 반복(repeat) 입력으로 간다 — 앞 테스트가 끝난 뒤라 잠금이 막아 주지 않는다
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    expect(await clickCount()).toBe(1);
    await page.keyboard.up('Enter');
    expect(sent.count()).toBe(1);

    await page.keyboard.press('Enter');
    expect(await clickCount()).toBe(2);
    await expect.poll(() => sent.count()).toBe(2);
  });
});
