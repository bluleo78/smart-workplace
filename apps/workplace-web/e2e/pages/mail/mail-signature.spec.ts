// 메일 서명 설정 E2E(WP-1517) — 브라우저가 있어야 판정되는 것만 둔다.
// @input·@layout: 실제 붙여넣기(ClipboardEvent + DataTransfer text/html)로 Outlook 서명이 「붙여넣은 서명 · 원본 그대로」 미리 보기로
//   바뀌고(WP-1726), 격리 iframe 안에서 클래스 서식·링크 원본 색이 실제로 그려지는가(계산된 스타일은 jsdom 이 잴 수 없다).
// @input: 키보드로 저장·비우기·붙여넣기를 해도 초점이 남는다(WP-3562) — 꺼지거나 사라진 칸의 초점이 body 로 떨어지는 것은 브라우저만 재현한다.
// @wiring: /settings/mail 진입 → 서명 조회 API → 「서명」 카드에 저장된 서명·스위치가 보인다.
// @input: 「편집기로 바꾸기」 확인·실패 안내의 「다시 시도」를 키보드로 눌러도 초점이 남는다(WP-3612) — 대화상자 닫힘·안내 제거의 초점 이동은 브라우저만 재현한다.
// 스위치·저장 payload·비우기·오류·이미지 인증 요청은 src/pages/settings/mailSignature.test.tsx(화면 테스트)가 지킨다.
import type { Locator } from '@playwright/test';

import { createMailSignature } from '../../factories/mailSignature.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { trackRequests } from '../../fixtures/requests';
import { gate } from '../../fixtures/wait';

/** 1×1 PNG — 붙여 넣은 로고 이미지 대신. */
const PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** Outlook 데스크톱 서명을 복사했을 때 클립보드 text/html 과 같은 모양 — 껍데기·클래스 규칙(MsoNormal)·표·링크(원본 인라인 색)·이미지. */
const OUTLOOK_HTML =
  `<html><head><style><!--p.MsoNormal{font-family:"Malgun Gothic";font-size:10pt;color:#1F4E79}--></style></head><body>` +
  `<!--StartFragment--><table><tr><td><p class=MsoNormal>홍길동</p>` +
  `<p class=MsoNormal><a href="https://example.com" style="color:black;text-decoration:none">example</a></p>` +
  `<p><img src="${PNG_DATA_URI}" width="40" height="40"></p></td></tr></table><!--EndFragment--></body></html>`;

/** 초점이 있는 칸에 Outlook 서명을 붙여 넣는다 — 실제 브라우저의 paste 이벤트. */
const pasteOutlook = (target: Locator) =>
  target.evaluate((el, html) => {
    const data = new DataTransfer();
    data.setData('text/html', html);
    data.setData('text/plain', '홍길동\nexample');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, OUTLOOK_HTML);

test.describe('메일 서명 설정', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 같은 화면의 계정 목록이 부르는 조회 — 미스텁이면 dev 프록시로 샌다.
    await mockApi(page, 'GET', '/api/v1/mail/oauth/m365/status', { preferred: false });
    await mockApi(page, 'GET', '/api/v1/mail/accounts', []);
  });

  test('Outlook 서식이 든 HTML 을 붙여 넣으면 원본 그대로 미리 보기로 바뀌고 링크 색이 원본대로 그려진다', { tag: ['@input', '@layout'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'PUT', '/api/v1/mail/signature', createMailSignature({ html: '<p>저장됨</p>', pasted: true }));
    const puts = trackRequests(page, 'PUT', '/api/v1/mail/signature');
    await page.goto('/settings/mail');

    const editor = page.getByTestId('mail-signature-editor');
    await expect(editor).toBeVisible();
    await editor.click();
    // 실제 브라우저의 paste 이벤트 — 편집기가 ProseMirror 보다 먼저 받아 「원본 그대로」 모드로 넘긴다.
    await pasteOutlook(editor);

    const preview = page.getByTestId('mail-signature-pasted');
    await expect(preview.getByText('붙여넣은 서명 · 원본 그대로')).toBeVisible();
    await expect(editor).toHaveCount(0);
    // 격리 iframe 안 — 클래스 규칙(MsoNormal)이 인라인으로 풀려 글꼴·색이 그려지고, 링크는 원본 인라인 색(검정·밑줄 없음)이 이긴다.
    const frame = preview.frameLocator('iframe[title="서명"]');
    await expect(frame.getByText('홍길동')).toHaveCSS('color', 'rgb(31, 78, 121)');
    await expect(frame.getByText('홍길동')).toHaveCSS('font-size', '13.3333px');
    const link = frame.getByRole('link', { name: 'example' });
    await expect(link).toHaveCSS('color', 'rgb(0, 0, 0)');
    await expect(link).toHaveCSS('text-decoration-line', 'none');
    // 높이는 내용에 맞춘다 — 세 줄(글·링크·로고)이 잘리지 않는다.
    await expect.poll(async () => (await preview.locator('iframe[title="서명"]').boundingBox())?.height ?? 0).toBeGreaterThan(40);

    await page.getByRole('button', { name: '저장' }).click();
    await puts.waitFor(1);
    const body = puts.lastBody<{ html: string; autoNew: boolean; autoReply: boolean; pasted: boolean }>();
    expect(body?.pasted).toBe(true);
    expect(body?.html).toContain('Malgun Gothic');
    expect(body?.html).toContain('font-size:10pt');
    expect(body?.html).toMatch(/color:\s*#1F4E79/i);
    expect(body?.html).toContain('<table');
    expect(body?.html).not.toMatch(/<style|<!--/);
    expect(body?.html).toContain('href="https://example.com"');
    expect(body?.html).toContain('src="data:image/png;base64,');
    expect(body).toMatchObject({ autoNew: true, autoReply: false });
  });

  test('설정 › 메일 계정에 서명 카드가 보이고 저장된 서명을 불러온다', { tag: ['@wiring'] }, async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'GET',
      '/api/v1/mail/signature',
      createMailSignature({ html: '<p>홍길동 · 개발팀</p>', autoNew: false, autoReply: true, updatedAt: '2026-11-12T00:00:00Z' }),
    );
    await page.goto('/settings/mail');

    const card = page.getByTestId('mail-signature-card');
    // exact — 「서명을 자동으로 넣을 메일」 소제목도 '서명' 을 포함한다.
    await expect(card.getByRole('heading', { name: '서명', exact: true })).toBeVisible();
    await expect(card.getByTestId('mail-signature-editor')).toContainText('홍길동 · 개발팀');
    await expect(card.getByRole('switch', { name: '새 메일' })).not.toBeChecked();
    await expect(card.getByRole('switch', { name: '답장·전달' })).toBeChecked();
    await expect(card.getByRole('button', { name: '저장' })).toHaveAttribute('aria-disabled', 'true');
  });

  test('키보드로 저장해도 저장 중과 저장 뒤에 초점이 「저장」에 남는다', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/signature', createMailSignature({ html: '<p>홍길동</p>' }));
    // 저장 응답을 붙잡아 「저장 중…」 동안의 초점도 본다.
    const held = gate();
    await page.route((u) => u.pathname === '/api/v1/mail/signature', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      await held.p;
      return route.fulfill({ json: createMailSignature({ html: '<p>홍길동</p>', autoReply: true }) });
    });
    await page.goto('/settings/mail');

    const card = page.getByTestId('mail-signature-card');
    await expect(card.getByTestId('mail-signature-editor')).toContainText('홍길동');
    await card.getByRole('switch', { name: '답장·전달' }).press('Space');
    const save = card.getByRole('button', { name: /^저장/ });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(save).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(save).toHaveText('저장 중…');
    await expect(save).toBeFocused();

    held.release();
    await expect(save).toHaveText('저장');
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await expect(save).toBeFocused();
  });

  test('키보드로 비우거나 붙여 넣어도 초점이 문서 처음으로 떨어지지 않는다', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/signature', createMailSignature({ html: '<p>홍길동</p>' }));
    await page.goto('/settings/mail');

    const card = page.getByTestId('mail-signature-card');
    const editor = card.getByTestId('mail-signature-editor');
    await expect(editor).toContainText('홍길동');
    const clear = card.getByRole('button', { name: '비우기' });
    await clear.press('Enter');
    await expect(clear).toHaveAttribute('aria-disabled', 'true');
    await expect(clear).toBeFocused();

    // 편집기 → 미리 보기: 붙여 넣던 편집기가 사라진다.
    await editor.focus();
    await pasteOutlook(editor);
    await expect(card.getByRole('button', { name: '다시 붙여넣기' })).toBeFocused();
  });

  test('키보드로 「편집기로 바꾸기」를 확인하면 열린 편집기가 초점을 받는다', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/signature', createMailSignature({ html: '<p style="color:#1F4E79">홍길동</p>', pasted: true }));
    await page.goto('/settings/mail');

    const card = page.getByTestId('mail-signature-card');
    await card.getByRole('button', { name: '편집기로 바꾸기' }).press('Enter');
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '바꾸기' }).press('Enter');
    const editor = card.getByTestId('mail-signature-editor');
    await expect(editor).toBeFocused();
    // 대화상자가 다 닫힌 뒤에도 초점을 빼앗기지 않는다.
    await expect(dialog).toHaveCount(0);
    await expect(editor).toBeFocused();
  });

  for (const { pasted, title } of [
    { pasted: false, title: '일반 서명이면 초점이 서명 카드 안에 남는다' },
    { pasted: true, title: '붙여넣은 서명이면 초점이 「다시 붙여넣기」로 간다' },
  ]) {
    test(`키보드로 「다시 시도」해 불러오면 ${title}`, { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
      // 처음은 500, 그 뒤 응답은 붙잡아 「다시 부르는 중」의 초점도 본다.
      let fail = true;
      const held = gate();
      await page.route((u) => u.pathname === '/api/v1/mail/signature', async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        if (fail) return route.fulfill({ status: 500, json: { message: 'server error' } });
        await held.p;
        return route.fulfill({ json: createMailSignature({ html: '<p>홍길동</p>', pasted }) });
      });
      await page.goto('/settings/mail');

      const card = page.getByTestId('mail-signature-card');
      const retry = card.getByTestId('mail-signature-error-retry');
      await expect(retry).toBeVisible();
      fail = false;
      await retry.press('Enter');
      await expect(retry).toHaveAttribute('aria-disabled', 'true');
      await expect(retry).toBeFocused();

      held.release();
      await expect(card.getByTestId('mail-signature-error')).toHaveCount(0);
      if (pasted) {
        await expect(card.getByRole('button', { name: '다시 붙여넣기' })).toBeFocused();
      } else {
        await expect(card.getByTestId('mail-signature-editor')).toBeVisible();
        await expect.poll(() => card.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      }
    });
  }
});
