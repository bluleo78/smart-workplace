// WP-373 — 이슈 챗 질문 표시 E2E. 기하(@layout)만 남긴다: AI 번호 목록 항목 간격, 좁은 챗 칸의 작성창 안내 한 줄 높이.
// 백엔드 없이 page.route 로 모킹한다. 시각은 시드로 고정한다.
// 질문 표시 상태(열림·답변됨·unknown)·SSE 새 질문·작업 상태 갱신·작성창 안내 교체(담당자 변경·chat-thread 알림)는
// src/pages/projects/chatQuestionOptions.test.tsx 가 지킨다(WP-2419, TC 스크린샷 test-results/tc/chat-question/ 일부는 줄어든다).
// 판정 로직 자체는 questionState.test.ts 가 본다.

import type { Page } from '@playwright/test';

import { createAgentWork } from '../../factories/agentWork.factory';
import { createChatMember, createChatMessage, createChatThread } from '../../factories/chat.factory';
import { createIssue, createIssueDetail } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { expect, test } from '../../fixtures/auth.fixture';
import { json } from '../../fixtures/mobile-chat';

const PROJECT_KEY = 'WP';
const ISSUE_NUMBER = 1;
const THREAD_ID = 100;
const ME_ID = 1;
const AI_ID = 50;

const ai = (id: number, createdAt: string, body: string, question = false) =>
  createChatMessage({
    id,
    threadId: THREAD_ID,
    authorId: AI_ID,
    authorName: '코드 봇',
    authorKind: 'AGENT',
    body,
    question,
    createdAt,
  });

/** 시안과 같은 5개 메시지 — 102(번호 목록 3줄 질문, 답변됨), 105(열린 질문). */
function seedMessages() {
  return [
    ai(101, '2026-10-14T01:00:00Z', '작업을 시작합니다.'),
    ai(102, '2026-10-14T01:01:00Z', '확인이 필요합니다.\n\n1. 첫째 항목\n2. 둘째 항목\n3. 셋째 항목', true),
    createChatMessage({
      id: 103,
      threadId: THREAD_ID,
      authorId: ME_ID,
      authorName: '테스트 사용자',
      body: '2번으로 가주세요',
      createdAt: '2026-10-14T01:02:00Z',
    }),
    ai(104, '2026-10-14T01:03:00Z', '알겠습니다. 진행합니다.'),
    ai(105, '2026-10-14T01:04:00Z', '배포 전에 확인할 게 있어요. 계속할까요?', true),
  ];
}

const KODI = { id: 77, username: 'kodi', name: '코디', kind: 'AGENT' as const };

async function setup(page: Page, opts: { externalAgent?: typeof KODI | null } = {}) {
  const messages = seedMessages();
  // 질문한 AI(50)의 작업 상태 — 「답변됨」 판정 기준이므로 기본은 답변 대기. 테스트가 바꾼 뒤 이슈 상세 리페치로 반영된다.
  // updatedAt 을 주면 작업의 마지막 갱신 시각을 고정한다(WP-391 — 질문 글보다 이른지 비교), fail 이면 이슈 상세가 500 을 돌려준다.
  const workRef: { state: 'INPUT_REQUIRED' | 'WORKING' | null; updatedAt?: string; fail?: boolean } = {
    state: 'INPUT_REQUIRED',
  };
  // 스레드 응답이 싣는 외부 실행 AI — 담당자 변경 시나리오에서 테스트가 바꾼다.
  const agentRef = { current: opts.externalAgent ?? null };
  const detailNow = () =>
    createIssueDetail({
      summary: createIssue({
        id: 1,
        number: ISSUE_NUMBER,
        title: '질문 표시 테스트',
        agentWork: workRef.state
          ? [
              createAgentWork({
                worker: { id: AI_ID, username: 'codebot', name: '코드 봇', kind: 'AGENT' },
                state: workRef.state,
                ...(workRef.updatedAt && { updatedAt: workRef.updatedAt }),
              }),
            ]
          : [],
      }),
    });
  const thread = createChatThread({
    threadId: THREAD_ID,
    issueId: 1,
    members: [createChatMember({ userId: ME_ID, username: 'testuser', name: '테스트 사용자' })],
    recentMessages: messages,
    externalAgent: opts.externalAgent ?? null,
  });
  await page.route(`**/api/v1/projects/${PROJECT_KEY}`, (r) => r.fulfill(json(createProject())));
  await page.route(`**/api/v1/projects/${PROJECT_KEY}/members`, (r) => r.fulfill(json([])));
  await page.route(
    (u) => u.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`,
    (r) => (workRef.fail ? r.fulfill({ status: 500, body: '{}' }) : r.fulfill(json(detailNow()))),
  );
  for (const sub of ['watchers', 'labels', 'attachments']) {
    await page.route(
      (u) => u.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}/${sub}`,
      (r) => r.fulfill(json([])),
    );
  }
  await page.route(
    (u) => u.pathname === `/api/v1/projects/${PROJECT_KEY}/labels`,
    (r) => r.fulfill(json([])),
  );
  await page.route(
    (u) => u.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}/chat/thread`,
    (r) => r.fulfill(json({ ...thread, externalAgent: agentRef.current })),
  );
  await page.route(
    (u) => u.pathname === `/api/v1/chat/threads/${THREAD_ID}/messages`,
    (r) =>
      r.request().method() !== 'GET'
        ? r.fallback()
        : r.fulfill(json({ items: messages, nextCursor: null, hasMore: false })),
  );
  await page.route(
    (u) => u.pathname === `/api/v1/chat/threads/${THREAD_ID}/read`,
    (r) => r.fulfill({ status: 204 }),
  );
  return { agentRef, workRef };
}

/** 드로워를 열고 시드 메시지가 그려질 때까지 기다린다(캐시 준비 신호). */
async function openDrawer(page: Page) {
  await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
  await page.getByTestId('issue-chat-open').click();
  await expect(page.getByTestId('chat-message-105')).toBeVisible();
}

test.describe('이슈 챗 질문 표시', () => {
  test('AI 메시지의 번호 목록은 항목 사이가 벌어지지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setup(page);
    await openDrawer(page);

    const items = page.getByTestId('chat-message-body-102').locator('li');
    await expect(items).toHaveCount(3);
    const a = await items.nth(0).boundingBox();
    const b = await items.nth(1).boundingBox();
    // 예전에는 바깥 pre-wrap 이 블록 사이 개행을 빈 줄로 그려 한 줄 이상 벌어졌다.
    expect(b!.y - (a!.y + a!.height)).toBeLessThan(8);
  });

  test.describe('작성창 안내 (WP-373 §5.2, WP-1499)', () => {
    const emptyLine = (page: Page) =>
      page.getByTestId('chat-composer').locator('.ProseMirror p.is-editor-empty');

    // WP-1499 — 예전 긴 안내(WP-373)는 좁은 이슈 챗 칸(WP-990)에서 두 줄로 접혀 입력창을 키워야 했다. 이제 안내는
    // 짧은 placeholder 한 줄 + 입력칸 아래 한 줄이라, 좁은 칸에서도 빈 입력칸은 한 줄 높이로 남는다.
    test('좁은 이슈 챗 칸에서도 빈 입력칸이 한 줄 높이이고 안내는 한 줄, 아래 한 줄 설명이 보이며 「이(가)」가 없다', { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      await setup(page, { externalAgent: { ...KODI, name: 'AI 개발자1' } });
      await openDrawer(page);
      const line = emptyLine(page);
      await expect(line).toHaveAttribute('data-placeholder', 'AI 개발자1에게 메시지 (Shift+Enter 로 줄바꿈)');
      const note = page.getByTestId('chat-implicit-agent-hint');
      await expect(note).toBeVisible();
      await expect(note).toHaveText('담당 AI AI 개발자1 · 멘션 없이도 답합니다');

      const m = await line.evaluate((p) => {
        const before = getComputedStyle(p, '::before');
        return {
          lineHeight: parseFloat(getComputedStyle(p).lineHeight),
          p: p.getBoundingClientRect().height,
          // 안내(::before)가 그려진 높이 — 접히면 두 줄 높이가 된다(WP-1499 전에는 접힌 둘째 줄이 입력칸 밖으로 잘렸다).
          hint: parseFloat(before.height),
          whiteSpace: before.whiteSpace,
          textOverflow: before.textOverflow,
        };
      });
      // 빈 입력 줄은 한 줄 높이이고, 안내는 좁은 칸에서도 접히지 않고 한 줄로 남아 넘치면 말줄임으로 잘린다.
      expect(m.p).toBeLessThan(m.lineHeight * 1.5);
      expect(m.hint).toBeLessThan(m.lineHeight * 1.5);
      expect(m.whiteSpace).toBe('nowrap');
      expect(m.textOverflow).toBe('ellipsis');
      // 아래 한 줄 설명도 한 줄이다 — 위아래 여백(pb-2 등)을 뺀 글 높이로 잰다.
      const noteBox = await note.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          h: el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
          lh: parseFloat(cs.lineHeight),
        };
      });
      expect(noteBox.h).toBeLessThan(noteBox.lh * 1.5);
      await page.screenshot({ path: 'test-results/tc/chat-question/composer-hint-desktop-narrow.png' });
    });
  });
});
