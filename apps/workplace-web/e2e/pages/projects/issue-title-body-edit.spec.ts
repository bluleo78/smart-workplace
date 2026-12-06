// 이슈 상세 제목·본문 인라인 수정 E2E (refs #117) — 브라우저가 있어야 판정되는 것만 남긴다:
// 긴 제목 줄바꿈·편집 버튼 계산 opacity·본문 입력칸 높이(@layout), 실제 마우스 드래그로 고른 본문이 편집 진입이 아님(WP-1412)·편집 진입 직후 고른 본문 교체(WP-1996)(@input).
// PATCH payload·빈 제목 차단·Esc/취소·200자 상한·저장 실패 뒤 포커스·Esc·5만자 상한·초안 정리·사용자별 초안 키·SPA 이탈 뒤 뒤로가기 초안 복구는
// src/pages/projects/issueDetailEdit.test.tsx, 한글 IME 합성 이벤트(조합 Enter·꼬리 Enter·Safari 229·조합 중 Esc)는
// src/pages/projects/components/InlineEditableTitle.test.tsx 페이지·컴포넌트 테스트가 지킨다(WP-971·WP-2419).

import { expect, test } from '../../fixtures/auth.fixture';
import { trackRequests } from '../../fixtures/requests';
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';

const PROJECT_KEY = 'WP';
const ISSUE_NUMBER = 1;
const ISSUES_PATH = `/api/v1/projects/${PROJECT_KEY}/issues`;
const ISSUE_DETAIL_PATH = `${ISSUES_PATH}/${ISSUE_NUMBER}`;

// 가변 상태 + 보낸 PATCH 본문(순서대로).
interface Stub {
  title: string;
  body: string;
  patches: () => Record<string, unknown>[];
}

// 상세 페이지 진입에 필요한 스텁 일괄 설정.
async function setupStubs(page: import('@playwright/test').Page): Promise<Stub> {
  const patches = trackRequests(page, 'PATCH', ISSUE_DETAIL_PATH);
  const stub: Stub = { title: '원본 제목', body: '원본 본문', patches: () => patches.bodies<Record<string, unknown>>() };

  await page.route(`**/api/v1/projects/${PROJECT_KEY}`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createProject()) }),
  );
  await page.route(`**/api/v1/projects/${PROJECT_KEY}/members`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  );
  // 보드 페이지(#824 draft 테스트 — 브레드크럼 이탈 왕복) 진입 시 필요한 이슈 검색 GET.
  await page.route(
    (url) => url.pathname === ISSUES_PATH,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createIssueSearchResponse([])),
      });
    },
  );

  // 이슈 상세 GET — 가변 title/body 를 읽어 응답(재조회 시 새 값 반영).
  await page.route(
    (url) => url.pathname === ISSUE_DETAIL_PATH,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          createIssueDetail({
            summary: createIssue({ id: ISSUE_NUMBER, number: ISSUE_NUMBER, title: stub.title }),
            body: stub.body,
          }),
        ),
      });
    },
  );

  // 상세 보조 엔드포인트.
  for (const sub of ['watchers', 'labels', 'attachments', 'children']) {
    await page.route(
      (url) => url.pathname === `${ISSUE_DETAIL_PATH}/${sub}`,
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    );
  }

  // 이슈 상세 PATCH — 가변 상태 갱신.
  await page.route(
    (url) => url.pathname === ISSUE_DETAIL_PATH,
    (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      if (typeof payload.title === 'string') stub.title = payload.title;
      if (typeof payload.body === 'string') stub.body = payload.body;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createIssue({ id: ISSUE_NUMBER, number: ISSUE_NUMBER, title: stub.title })),
      });
    },
  );

  return stub;
}

test.describe('이슈 상세 제목·본문 인라인 수정 (#117)', () => {
  // WP-462: 데스크톱 상세 제목은 한 줄 말줄임 없이 줄바꿈해 전부 보인다.
  test('데스크톱 상세의 긴 제목은 잘리지 않고 여러 줄로 전부 보이고, 본문 편집 버튼은 hover 없이 보인다(WP-462·#266)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const stub = await setupStubs(page);
    stub.title = '사용자 인증 토큰 만료 시 자동 갱신 실패 문제 수정 및 리프레시 흐름 정리와 함께 세션 만료 안내 문구를 다듬고 재로그인 경로를 단순화하는 작업 — 모바일·데스크톱 공통';
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);

    const text = page.getByTestId('issue-title-heading').getByText(stub.title, { exact: true });
    await expect(text).toBeVisible();
    const m = await text.evaluate((el) => ({
      clipped: el.scrollWidth > el.clientWidth,
      lines: Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)),
    }));
    expect(m.clipped).toBe(false);
    expect(m.lines).toBeGreaterThan(1);

    // 같은 화면에서 이어 본다(반복 goto 제거, 실패 위치는 soft 로 드러난다) — 회귀(#266): 본문 편집 버튼은 hover 없이 계산 opacity 1.
    await expect.soft(page.getByText('원본 본문'), '본문이 보인다').toBeVisible();
    await expect.soft(page.getByRole('button', { name: '본문 편집' }), '본문 편집 버튼 opacity').toHaveCSS('opacity', '1');
  });

  // WP-1411: 본문 편집 입력칸은 본문 길이에 맞춰 늘어나고(최소 160px), 화면 높이 70% 에서 멈춘 뒤 그 안에서만 스크롤한다.
  // 높이·스크롤은 jsdom 이 잴 수 없어 E2E(@layout)로 지킨다.
  test.describe('본문 편집 입력칸 높이가 본문 길이를 따른다(WP-1411)', { tag: '@layout' }, () => {
    const VIEWPORT = { width: 1440, height: 900 };

    // n 줄짜리 본문 — 줄마다 내용이 달라야 마크다운 렌더·입력칸 모두 실제 줄 수가 된다.
    const linesBody = (n: number) => Array.from({ length: n }, (_, i) => `본문 ${i + 1}번째 줄`).join('\n');

    // 본문을 바꿔 상세에 들어가 편집을 열고, 입력칸 높이·스크롤 크기를 잰다.
    async function openBodyEditor(page: import('@playwright/test').Page, body: string) {
      const stub = await setupStubs(page);
      stub.body = body;
      await page.setViewportSize(VIEWPORT);
      await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
      // 마크다운은 홑줄바꿈을 한 문단으로 묶으므로 부분 일치로 본문 표시를 기다린다.
      await expect(page.getByText('본문 1번째 줄').first()).toBeVisible();
      await page.getByRole('button', { name: '본문 편집' }).click();
      // 편집칸은 원문 한 줄 = 문단 하나(WP-1656).
      const editor = page.getByTestId('issue-body-textarea');
      await expect(editor.locator('p')).toHaveCount(body.split('\n').length);
      return editor;
    }

    const measure = (editor: import('@playwright/test').Locator) =>
      editor.evaluate((el) => ({
        height: el.getBoundingClientRect().height,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }));

    test('한 줄 본문이면 입력칸은 최소 높이(160px)를 지킨다', async ({ authenticatedPage: page }) => {
      const editor = await openBodyEditor(page, linesBody(1));
      const m = await measure(editor);
      expect(Math.abs(m.height - 160)).toBeLessThanOrEqual(2);
    });

    test('15줄 본문이면 입력칸이 늘어나 안에서 스크롤하지 않고 전부 보인다', async ({ authenticatedPage: page }) => {
      const editor = await openBodyEditor(page, linesBody(15));
      const m = await measure(editor);
      expect(m.height).toBeGreaterThan(160);
      expect(m.scrollHeight).toBeLessThanOrEqual(m.clientHeight + 2);
    });

    test('60줄 본문이면 입력칸은 화면 높이 70% 에서 멈추고 안에서 스크롤하며, 저장 버튼이 화면 안에 남는다', async ({
      authenticatedPage: page,
    }) => {
      const editor = await openBodyEditor(page, linesBody(60));
      // 편집에 들어간 그 자리에서(손으로 스크롤하기 전) 저장 버튼이 화면 안에 있다.
      const saveButton = page.getByRole('button', { name: '저장', exact: true });
      await expect(saveButton).toBeInViewport();
      const m = await measure(editor);
      // 상한(70vh)까지 늘어난 뒤 거기서 멈춘다.
      expect(m.height).toBeGreaterThanOrEqual(VIEWPORT.height * 0.7 - 2);
      expect(m.height).toBeLessThanOrEqual(VIEWPORT.height * 0.7 + 2);
      expect(m.scrollHeight).toBeGreaterThan(m.clientHeight);
      // 입력칸 윗단을 화면 맨 위에 맞춰도(위쪽 머리말이 더 짧은 화면과 같은 배치) 저장 버튼이 화면 안에 남는다.
      await editor.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await expect(saveButton).toBeInViewport();
    });
  });

  // WP-1412 — 실제 마우스 드래그 끝(mouseup)에 브라우저가 내는 click 이 편집 진입으로 처리되지 않는다.
  // jsdom 은 드래그 뒤 click 을 만들지 않아 거짓 통과할 수 있으므로 브라우저에서 본다.
  test('본문 글자를 드래그로 고르면 편집기로 바뀌지 않고 선택이 남으며, 이어 한 번 누르면 편집기가 열린다(WP-1412)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupStubs(page);
    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    const text = page.getByText('원본 본문', { exact: true });
    await expect(text).toBeVisible();

    // 글자 왼쪽 끝 근처에서 오른쪽 끝 근처까지 끌어 고른다.
    const box = await text.boundingBox();
    if (!box) throw new Error('본문 글자 위치를 알 수 없다');
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, y, { steps: 10 });
    await page.mouse.up();

    await expect(page.getByTestId('issue-body-textarea')).toHaveCount(0);
    expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).not.toBe('');

    // 고른 글자 위를 그냥 한 번 누르면 지금처럼 편집기가 열린다(선택이 남은 채 오는 click).
    await text.click();
    await expect(page.getByTestId('issue-body-textarea')).toBeVisible();
  });

  test('본문 편집 진입 직후 고른 본문을 입력이 통째로 바꾼다(WP-1996)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupStubs(page);
    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    // 편집칸이 뜨는 프레임에서 고르게 미리 등록 — 편집기 생성보다 먼저 등록된 rAF 라 같은 프레임 안에서
    // 마운트 동작과 나란히 돈다(부하로 프레임이 겹칠 때의 순서를 재현).
    await page.evaluate(() => {
      const selectInFrame = () => {
        const el = document.querySelector('[data-testid="issue-body-textarea"]') as HTMLElement | null;
        if (!el) { requestAnimationFrame(selectInFrame); return; }
        el.focus();
        const sel = window.getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      };
      requestAnimationFrame(selectInFrame);
    });
    await page.getByRole('button', { name: '본문 편집' }).click();
    const editor = page.getByTestId('issue-body-textarea');
    await expect(editor).toBeFocused();                       // 자동 포커스는 유지
    // 두 프레임을 기다린다 — 한 프레임은 편집기 마운트·선택 반영, 다음 프레임에서 그 뒤 동작이 끝나는 구간.
    // 그 사이에 tiptap 이 미룬 포커스가 끼어들면 선택이 문서 끝으로 접히므로, 두 프레임을 확실히 지난 뒤 입력한다.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
    await page.keyboard.insertText('저장 안 하고 이탈할 초안');
    await expect(editor).toHaveText('저장 안 하고 이탈할 초안'); // 원본이 통째로 바뀐다(덧붙지 않는다)
  });

});
