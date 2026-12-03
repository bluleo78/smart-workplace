// 이슈 목록 내보내기 파일 받기 E2E(WP-2313) — 브라우저 다운로드 동작(@platform)만 지킨다.
// 대상·열·형식 선택과 요청 파라미터는 페이지 테스트(IssueExportDialog.test.tsx 등)가 지킨다.
import { readFile } from 'node:fs/promises';

import type { Page } from '@playwright/test';

import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { makeTaskType, systemTypes } from '../../factories/issueType.factory';
import { createMember, createProject } from '../../factories/project.factory';
import { expect, test } from '../../fixtures/auth.fixture';

const KEY = 'WP';
const ISSUES = `/api/v1/projects/${KEY}/issues`;
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

const ME = createMember({ userId: 1, name: '테스트 사용자', username: 'testuser', role: 'MEMBER' });
const ISSUE_LIST = [1, 2, 3].map((n) =>
  createIssue({ id: n, number: n, projectKey: KEY, title: `내보낼 이슈 ${n}`, type: makeTaskType(), status: 'TODO' }),
);

// 서버 응답은 스텁이다 — 실제 파일 형식(열·값·BOM)은 API 통합 테스트(IssueExportApiTest)가 지킨다. 여기선 브라우저 다운로드만 본다.
/** 목록·메타 스텁과 내보내기 응답 — BOM + 머리글 + 이슈 3줄 CSV 를 Content-Disposition 과 함께 돌려준다. */
async function mock(page: Page) {
  await page.route(`**/api/v1/projects/${KEY}`, (r) => r.fulfill(json(createProject({ key: KEY, type: 'TEAM', viewerIsMember: true }))));
  await page.route((u) => u.pathname === `/api/v1/projects/${KEY}/types`, (r) => r.fulfill(json(systemTypes())));
  await page.route((u) => u.pathname === `/api/v1/projects/${KEY}/members`, (r) => r.fulfill(json([ME])));
  for (const p of ['labels', 'cycles', 'views', 'milestones']) {
    await page.route((u) => u.pathname === `/api/v1/projects/${KEY}/${p}`, (r) => r.fulfill(json([])));
  }
  await page.route((u) => u.pathname === ISSUES, (r) => r.fulfill(json(createIssueSearchResponse(ISSUE_LIST, null))));
  const csv = '\uFEFF상태,우선순위,ID,제목,담당자,마감,링크\r\n' +
    ISSUE_LIST.map((i) => `TODO,보통,${KEY}-${i.number},${i.title},,,`).join('\r\n') + '\r\n';
  await page.route((u) => u.pathname === `${ISSUES}/export`, (r) =>
    r.fulfill({
      status: 200,
      contentType: 'text/csv; charset=UTF-8',
      headers: {
        'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent('WP-이슈-20261203-1530.csv'),
        'access-control-expose-headers': 'Content-Disposition',
      },
      body: Buffer.from(csv, 'utf8'),
    }),
  );
}

test.describe('이슈 목록 내보내기', () => {
  test('CSV 를 고르면 파일이 내려받아진다 — 파일명 규칙·BOM·줄 수', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await mock(page);
    await page.goto(`/projects/${KEY}?view=list&group=none`);

    await page.getByTestId('issue-export-trigger').click();
    await expect(page.getByTestId('issue-export-dialog')).toBeVisible();
    await page.getByTestId('issue-export-format-csv').click();

    const download = page.waitForEvent('download');
    await page.getByTestId('issue-export-submit').click();
    const file = await download;

    expect(file.suggestedFilename()).toMatch(/^[A-Z][A-Z0-9]*-이슈-\d{8}-\d{4}\.csv$/);
    const path = await file.path();
    const bytes = await readFile(path);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = bytes.toString('utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(lines).toHaveLength(1 + ISSUE_LIST.length);
  });
});
