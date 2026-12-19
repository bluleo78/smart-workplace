// Phase 6d — chat panel E2E.
// page.route 로 7 endpoint 모킹. 남은 것: 작성 흐름 배선(@wiring)·에디터 입력·멘션·포커스·수정 저장(@input),
// 말풍선 배치·스크롤(@layout).
// AGENT 표식·이전 메시지 더 보기(WP-365)·변경 없는 저장·날짜 구분선(#338)·canPost=false(WP-213)·입력 중 typing 송신·전송 실패(500)는
// src/pages/projects/chat.test.tsx(vitest 페이지 테스트, WP-980·WP-2431)가, 보내기 버튼 활성·전송 뒤 비움·실패 시 입력 보존은
// components/chat/ChatComposer.test.tsx 가, 수정 4000자 상한·수정 실패 재시도는 issueChatEditAttachment.test.tsx 가,
// 다른 멤버 typing 인디케이터는 chatRealtime.test.tsx 가, 딥링크로 열린 서랍 닫기·뒤로 가기는 issueChatDeepLinkHistory.test.tsx 가,
// 읽음 payload 는 ChatMessageList.test.tsx 가, 날짜 구분선·시각의 KST(UTC 브라우저 포함)는 DateDivider.test.tsx·formatChatTimestamp.test.ts 가 맡는다(WP-2431).

import { expect, test } from '../../fixtures/auth.fixture';
import { pauseClockAhead } from '../../fixtures/clock';
import { bodyOf, trackRequests } from '../../fixtures/requests';
import { measureBox, resizeAndSettle, stableBox } from '../../fixtures/wait';
import {
  createChatMember,
  createChatMessage,
  createChatMessagePage,
  createChatThread,
} from '../../factories/chat.factory';
import { createIssue, createIssueDetail } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { hydrateMentions } from '../../../src/lib/chat-mentions';
import { formatChatTimestamp } from '../../../src/pages/projects/components/chat/formatChatTimestamp';
import type { ChatMessageResponse } from '../../../src/types/chat';
import type { IssueDetailResponse } from '../../../src/types/issue';

const PROJECT_KEY = 'WP';
const ISSUE_NUMBER = 1;
const THREAD_ID = 100;
const ME_ID = 1;

async function setupCommonStubs(
  page: import('@playwright/test').Page,
  detailRef: { current: IssueDetailResponse },
) {
  await page.route(`**/api/v1/projects/${PROJECT_KEY}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(createProject()),
    }),
  );
  await page.route(`**/api/v1/projects/${PROJECT_KEY}/members`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  );
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(detailRef.current),
      }),
  );
  for (const sub of ['watchers', 'labels', 'attachments']) {
    await page.route(
      (url) =>
        url.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}/${sub}`,
      (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    );
  }
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/labels`,
    (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  );
}

interface ChatStubs {
  thread: ReturnType<typeof createChatThread>;
  messages: ChatMessageResponse[];
  /** 첫 페이지 뒤 커서 — 주면 그 커서로 olderPages 의 페이지를 이어 응답한다. */
  nextCursor?: string;
  olderPages?: Record<string, ChatMessageResponse[]>;
}

const MESSAGE_PATH = /\/api\/v1\/chat\/messages\/\d+$/;
const messageIdOf = (url: URL) => Number(url.pathname.split('/').pop());

// 채팅 라우트는 응답만 맡고, 무엇을 보냈는지는 여기서 돌려주는 tracker 로 읽는다.
// 테스트가 뒤에서 같은 URL 을 다시 route(실패 주입 등)해도 기록은 빠지지 않는다.
// postDelayMs — 전송 POST 응답을 늦춰 optimistic(pending) 상태를 보는 테스트만 준다(기본 즉시, WP-2431 — 모든 전송이 0.6초씩 더 쓰던 것을 걷었다).
async function setupChatStubs(
  page: import('@playwright/test').Page,
  stubs: ChatStubs,
  { postDelayMs = 0 }: { postDelayMs?: number } = {},
) {
  const creates = trackRequests(page, 'POST', `/api/v1/chat/threads/${THREAD_ID}/messages`);
  const patches = trackRequests(page, 'PATCH', MESSAGE_PATH);
  const deletes = trackRequests(page, 'DELETE', MESSAGE_PATH);
  let createdCount = 0;
  await page.route(
    (url) =>
      url.pathname ===
      `/api/v1/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}/chat/thread`,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(stubs.thread),
      }),
  );
  await page.route(
    (url) => url.pathname === `/api/v1/chat/threads/${THREAD_ID}/messages`,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const cursor = new URL(route.request().url()).searchParams.get('cursor');
      const page = cursor
        ? createChatMessagePage(stubs.olderPages?.[cursor] ?? [])
        : createChatMessagePage(stubs.messages, stubs.nextCursor ?? null);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(page),
      });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/v1/chat/threads/${THREAD_ID}/messages`,
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const payload = route.request().postDataJSON() as { body: string };
      createdCount += 1;
      const saved = createChatMessage({
        id: 1000 + createdCount,
        threadId: THREAD_ID,
        authorId: ME_ID,
        authorName: '테스트 사용자',
        authorKind: 'HUMAN',
        body: payload.body,
        // 백엔드 hydrator 모사 — body 의 <@id> 토큰을 멤버 정보로 채운다.
        mentions: hydrateMentions(payload.body, stubs.thread.members),
      });
      stubs.messages = [...stubs.messages, saved];
      // optimistic(pending) 상태가 관찰 가능하도록 옵션이 있을 때만 지연 — 실제 네트워크 지연 모사.
      if (postDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, postDelayMs));
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify(saved),
      });
    },
  );
  await page.route(
    (url) => /\/api\/v1\/chat\/messages\/\d+$/.test(url.pathname),
    (route) => {
      const url = new URL(route.request().url());
      const id = Number(url.pathname.split('/').pop());
      if (route.request().method() === 'PATCH') {
        const payload = route.request().postDataJSON() as { body: string };
        stubs.messages = stubs.messages.map((m) =>
          m.id === id ? { ...m, body: payload.body, editedAt: new Date().toISOString() } : m,
        );
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(stubs.messages.find((m) => m.id === id)),
        });
      }
      if (route.request().method() === 'DELETE') {
        stubs.messages = stubs.messages.map((m) =>
          m.id === id ? { ...m, deleted: true, body: '(삭제됨)' } : m,
        );
        return route.fulfill({ status: 204 });
      }
      return route.fallback();
    },
  );
  await page.route(
    (url) => url.pathname === `/api/v1/chat/threads/${THREAD_ID}/read`,
    (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      return route.fulfill({ status: 204 });
    },
  );
  return {
    creates,
    patches,
    createBodies: () => creates.bodies<{ body: string }>(),
    patchBodies: () =>
      patches.requests().map((r) => ({
        id: messageIdOf(new URL(r.url())),
        body: (bodyOf(r) as { body: string }).body,
      })),
    deleteIds: () => deletes.urls().map(messageIdOf),
  };
}

function freshStubs(): ChatStubs {
  return {
    thread: createChatThread({
      threadId: THREAD_ID,
      issueId: 1,
      members: [
        createChatMember({ userId: ME_ID, username: 'testuser', name: '테스트 사용자' }),
        createChatMember({
          userId: 99,
          username: 'ai-agent',
          name: 'AI Agent',
          kind: 'AGENT',
        }),
      ],
      recentMessages: [],
    }),
    messages: [],
  };
}

test.describe('이슈 chat panel', () => {
  test(
    'happy path: chat section 노출 → 메시지 작성 → optimistic + 서버 확정',
    { tag: ['@wiring', '@smoke'] },
    async ({ authenticatedPage: page }) => {
      const detailRef = {
        current: createIssueDetail({
          summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: 'chat 테스트' }),
        }),
      };
      await setupCommonStubs(page, detailRef);
      const stubs = freshStubs();
      // pending 마커를 보는 테스트라 전송 응답을 늦춘다.
      const sent = await setupChatStubs(page, stubs, { postDelayMs: 600 });

      await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
      // freshStubs() 빈 recentMessages → 패널 기본 접힘 → 수동 펼침.
      await page.getByTestId('issue-chat-open').click();

      await expect(page.getByTestId('chat-section')).toBeVisible();
      await expect(page.getByTestId('chat-empty')).toBeVisible();

      await page.getByTestId('chat-composer-input').click();
      await page.keyboard.type('안녕하세요');
      await page.getByTestId('chat-composer-submit').click();

      // optimistic 즉시 노출 — pending 마커.
      await expect(
        page.locator('[data-testid^=chat-message-][data-pending="true"]'),
      ).toContainText('안녕하세요');

      // 서버 확정 — pending 사라지고 영구 id 의 row 가 보임.
      // #358: fileIds/driveFileIds 빈 배열이 함께 전송됨 (첨부 없는 경우)
      await expect.poll(() => sent.createBodies()).toEqual([
        { body: '안녕하세요', fileIds: [], driveFileIds: [] },
      ]);
      await expect(page.getByTestId(`chat-message-${1001}`)).toBeVisible();
    },
  );

  test('@mention — 멤버 선택 → 칩 → <@id> 전송 + 이름 칩 렌더', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: 'mention 테스트' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    // 서버 확정 전(pending) 칩 이름도 보려고 전송 응답을 늦춘다.
    const sent = await setupChatStubs(page, stubs, { postDelayMs: 600 });

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    // freshStubs() 빈 recentMessages → 패널 기본 접힘 → 수동 펼침.
    await page.getByTestId('issue-chat-open').click();

    const input = page.getByTestId('chat-composer-input');
    await input.click();
    await page.keyboard.type('hi @ai');
    await expect(page.getByTestId('chat-mention-popover')).toBeVisible();
    await page.getByTestId('chat-mention-option-99').click();

    await expect(input).toContainText('@AI Agent');

    await page.getByTestId('chat-composer-submit').click();

    // #43: 서버 응답(600ms 지연) 전 optimistic(pending) 행의 칩도 올바른 이름이다(@알 수 없음 X).
    await expect(
      page.locator('[data-testid^=chat-message-][data-pending="true"] [data-testid=chat-mention-chip-99]'),
    ).toHaveText('@AI Agent');
    await expect.poll(() => sent.createBodies().map((p) => p.body.trim())).toEqual(['hi <@99>']);
    const agentChip = page.getByTestId('chat-mention-chip-99');
    await expect(agentChip).toHaveText('@AI Agent');
    // #208: AGENT 멘션칩은 ai-accent 토큰(raw purple 회귀 방지).
    // #884: 이 메시지는 본인 말풍선(bg-primary/10) 안이라 칩 배경은 bg-background (타인 메시지는 bg-ai-accent-subtle).
    await expect(agentChip).toHaveClass(/bg-background/);
    await expect(agentChip).toHaveClass(/text-ai-accent/);
    await expect(agentChip).not.toHaveClass(/purple/);
  });

  // 회귀 — 인라인 편집기의 멘션 팝업이 열린 상태에서 composer 로 포커스 이동 후 Enter.
  // (예전 버그: Enter 가드가 DOM 전역 조회라 다른 인스턴스 팝업까지 잡혀 composer 전송이 차단됨)
  test('다른 인스턴스의 멘션 팝업이 열려있어도 composer Enter 전송은 차단되지 않는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: 'cross-instance popup' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    stubs.thread = {
      ...stubs.thread,
      recentMessages: [
        createChatMessage({
          id: 700,
          threadId: THREAD_ID,
          authorId: ME_ID,
          authorName: '테스트 사용자',
          authorKind: 'HUMAN',
          body: '편집 대상',
        }),
      ],
    };
    stubs.messages = stubs.thread.recentMessages;
    const sent = await setupChatStubs(page, stubs);

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    // #558: 채팅은 드로어 — 상호작용 전 헤더 버튼으로 연다.
    await page.getByTestId('issue-chat-open').click();

    // 인라인 편집기 열고 '@' 입력으로 그 인스턴스의 멘션 팝업을 띄운다.
    const row700 = page.getByTestId('chat-message-700');
    await row700.hover();
    await page.getByTestId('chat-message-edit-700').click();
    const editor = page.getByTestId('chat-message-editor-input');
    await editor.click();
    await page.keyboard.type(' @ai');
    await expect(page.getByTestId('chat-mention-popover')).toBeVisible();

    // 편집기 팝업이 열린 채로 composer 로 포커스 이동 → 평범한 메시지 작성 → Enter 전송.
    const composer = page.getByTestId('chat-composer-input');
    await composer.click();
    await page.keyboard.type('전송되어야 함');
    await page.keyboard.press('Enter');

    // composer 의 멘션 없는 body 가 POST 되어야 한다 (Enter 가 삼켜지지 않음).
    await expect
      .poll(() => sent.createBodies().map((p) => p.body.trim()))
      .toEqual(['전송되어야 함']);
  });

  test('본인 메시지는 우측 말풍선, 타인은 좌측 — 툴바는 말풍선 위·키보드 접근 가능 (#884)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: '좌우 분리' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    // 멘션 hydrate 용 멤버 — 에이전트(99)와 동료(20).
    const members = [
      ...stubs.thread.members,
      createChatMember({ userId: 20, username: 'peer', name: '동료' }),
    ];
    stubs.thread = {
      ...stubs.thread,
      members,
      recentMessages: [
        createChatMessage({
          id: 610,
          threadId: THREAD_ID,
          authorId: 20,
          authorName: '동료',
          authorKind: 'HUMAN',
          body: '스테이징에서 메일 동기화 스케줄러가 3분 주기로 도는지 확인했습니다. <@99> <@1>',
          mentions: hydrateMentions('<@99> <@1>', members),
        }),
        createChatMessage({
          id: 611,
          threadId: THREAD_ID,
          authorId: ME_ID,
          authorName: '테스트 사용자',
          authorKind: 'HUMAN',
          // 공백 없는 긴 문자열 포함 — 스크롤 목록 안에서 말풍선이 패널을 옆으로 넓히지 않는지 확인.
          body: `확인했습니다 <@99> <@20> 참고: https://example.com/${'very-long-path-segment-'.repeat(12)}end`,
          mentions: hydrateMentions('<@99> <@20>', members),
          editedAt: '2026-01-01T10:00:00Z',
        }),
        // 긴 파일명 첨부만 있는 본인 메시지 — 카드가 본인 컬럼을 넘지 않는지 확인.
        createChatMessage({
          id: 612,
          threadId: THREAD_ID,
          authorId: ME_ID,
          authorName: '테스트 사용자',
          authorKind: 'HUMAN',
          body: '',
          attachments: [
            {
              fileId: 950,
              messageId: 612,
              originalName: `2026-10-01_운영배포_체크리스트_최종_v3_${'아주긴파일명_'.repeat(14)}.xlsx`,
              mimeType: 'application/vnd.ms-excel',
              sizeBytes: 49152,
              attachedById: ME_ID,
              attachedByName: '테스트 사용자',
              attachedAt: '2026-01-01T10:00:00Z',
            },
          ],
        }),
      ],
    };
    stubs.messages = stubs.thread.recentMessages;
    await setupChatStubs(page, stubs);

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    // #558: 채팅은 드로어 — 상호작용 전 헤더 버튼으로 연다.
    await page.getByTestId('issue-chat-open').click();

    // 본인: 우측 말풍선, 아바타·이름 없음.
    const ownRow = page.getByTestId('chat-message-611');
    await expect(ownRow).toHaveAttribute('data-own', 'true');
    await expect(ownRow).toHaveClass(/justify-end/);
    const ownBody = page.getByTestId('chat-message-body-611');
    await expect(ownBody).toHaveClass(/rounded-2xl/);
    await expect(ownBody).toHaveClass(/bg-primary\/10/);
    await expect(ownRow.getByTestId(`chat-avatar-${ME_ID}`)).toHaveCount(0);
    await expect(ownRow.getByText('테스트 사용자', { exact: true })).toHaveCount(0);

    // 타인: 좌측, 아바타·이름 있음, 말풍선 없음.
    const peerRow = page.getByTestId('chat-message-610');
    await expect(peerRow).toHaveAttribute('data-own', 'false');
    await expect(peerRow).not.toHaveClass(/justify-end/);
    await expect(peerRow.getByTestId('chat-avatar-20')).toBeVisible();
    await expect(peerRow.getByText('동료', { exact: true })).toBeVisible();
    await expect(page.getByTestId('chat-message-body-610')).not.toHaveClass(/rounded-2xl/);
    // 타인 메시지의 멘션 칩은 기존 클래스를 유지한다(본인 말풍선 전용 bg-background 로 새지 않음).
    const peerAgentChip = peerRow.getByTestId('chat-mention-chip-99');
    await expect(peerAgentChip).toHaveClass(/bg-ai-accent-subtle/);
    await expect(peerAgentChip).toHaveClass(/text-ai-accent/);
    await expect(peerAgentChip).not.toHaveClass(/bg-background/);
    const peerHumanChip = peerRow.getByTestId('chat-mention-chip-1');
    await expect(peerHumanChip).toHaveClass(/bg-muted/);
    await expect(peerHumanChip).toHaveClass(/text-foreground/);
    await expect(peerHumanChip).not.toHaveClass(/bg-background/);

    // 회귀: 본인 메시지도 hover 없이 시각이 보인다(시각 줄 = 툴바와 같은 relative 컨테이너의 span).
    const ownTime = ownRow
      .locator('div.relative')
      .first()
      .locator('span', { hasText: formatChatTimestamp(stubs.thread.recentMessages[1].createdAt) })
      .first();
    await expect(ownTime).toBeVisible();
    await expect(ownTime).toHaveCSS('opacity', '1');

    // 본인 "(수정됨)" 은 좁은 시각 줄에서 단어 중간에 끊기지 않는다.
    await expect(ownRow.getByLabel('수정됨')).toHaveClass(/whitespace-nowrap/);

    // 본인 말풍선(bg-primary/10) 안에서 멘션 칩이 배경에 묻히지 않도록 칩은 bg-background 를 쓴다.
    const agentChip = ownRow.getByTestId('chat-mention-chip-99');
    await expect(agentChip).toHaveClass(/bg-background/);
    await expect(agentChip).toHaveClass(/text-ai-accent/);
    const humanChip = ownRow.getByTestId('chat-mention-chip-20');
    await expect(humanChip).toHaveClass(/bg-background/);
    await expect(humanChip).toHaveClass(/text-foreground/);
    // wrap-anywhere 말풍선 안에서 칩이 '@' 와 이름 사이에서 끊기지 않는다.
    await expect(agentChip).toHaveClass(/whitespace-nowrap/);
    await expect(humanChip).toHaveClass(/whitespace-nowrap/);

    // 첨부 카드: 본인 행 안에 들어오고 75%(lg 미만은 85% — U4-L1)를 넘지 않는다(기본 + 320px 폭).
    const assertCardInsideRow = async () => {
      const row = await stableBox(page.getByTestId('chat-message-612'));
      const card = await stableBox(page.getByTestId('attachment-card-950'));
      const ratio = page.viewportSize()!.width < 1024 ? 0.85 : 0.75;
      expect(card.x).toBeGreaterThanOrEqual(row.x);
      expect(card.x + card.width).toBeLessThanOrEqual(row.x + row.width + 1);
      expect(card.width).toBeLessThanOrEqual(row.width * ratio + 1);
    };
    // 창 크기 변경 직후엔 셸(모바일↔데스크톱) 전환 레이아웃이 아직 안 끝났을 수 있어, 자리 잡을 때까지 다시 잰다(부하 시 flaky).
    await expect(assertCardInsideRow).toPass();
    // 320 은 모바일 레이아웃(<1024)이라 다시 그려지는 동안 옛 배치를 잴 수 있어, 새 배치에서 맞을 때까지 다시 잰다(WP-225).
    await resizeAndSettle(page, { width: 320, height: 800 });
    await expect(assertCardInsideRow).toPass();
    await resizeAndSettle(page, { width: 1280, height: 720 });

    // 좌표: 본인 말풍선은 타인 본문보다 오른쪽에서 끝난다(데스크톱으로 되돌린 직후라 같은 이유로 다시 잰다).
    await expect(async () => {
      const ownBox = await measureBox(ownBody);
      const peerBox = await measureBox(page.getByTestId('chat-message-body-610'));
      expect(ownBox.x).toBeGreaterThan(peerBox.x);
    }).toPass();

    // 툴바: hover 전 opacity 0 이지만 tab 순서에는 있다 → 포커스만으로 드러난다.
    const toolbar = page.getByTestId('chat-message-toolbar-611');
    // 드로어를 여는 클릭 위치의 포인터가 행 위에 남아 hover 로 판정되지 않도록 치운다.
    await page.mouse.move(0, 0);
    await expect(toolbar).toHaveCSS('opacity', '0');
    await page.getByTestId('chat-message-edit-611').focus();
    // WP-940 — 수정·삭제 이름에 메시지 미리보기를 붙여 행마다 구분한다.
    await expect(page.getByTestId('chat-message-edit-611')).toHaveAccessibleName(/^「.+」 메시지 수정$/);
    await expect(page.getByTestId('chat-message-delete-611')).toHaveAccessibleName(/^「.+」 메시지 삭제$/);
    await expect(toolbar).toHaveCSS('opacity', '1');

    // 툴바는 말풍선 위에 있고 겹치지 않는다.
    const toolbarBox = await stableBox(toolbar);
    expect(toolbarBox.y + toolbarBox.height).toBeLessThanOrEqual((await stableBox(ownBody)).y + 0.5);

    // 타인 메시지에는 툴바가 없다(수정·삭제는 본인만).
    await expect(page.getByTestId('chat-message-toolbar-610')).toHaveCount(0);

    // 긴 URL 이 있어도 목록과 그 조상(스크롤 목록 포함) 어디에도 가로 넘침이 없다.
    const overflows = await page.getByTestId('chat-message-611').evaluate((el) => {
      for (let n: Element | null = el; n; n = n.parentElement) {
        if (n.scrollWidth > n.clientWidth + 1) return true;
      }
      return false;
    });
    expect(overflows).toBe(false);
  });

  // #884 후속: 드로워를 열면 바로 입력할 수 있게 컴포저에 포커스가 간다(툴바는 드러나지 않는다).
  // 첫 열기(스레드 로드 후 컴포저 마운트)와 재열기(캐시로 즉시 마운트) 두 경로를 모두 본다.
  test('드로워를 열면 컴포저에 포커스 — 첫 열기·재열기 (#884)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: '포커스' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    // 스레드 미리보기와 목록 조회가 같은 메시지를 줘야 한다 — 목록이 진실이라 시드(자리표시자)를 덮어쓰는데,
    // 목록이 비면 메시지가 사라져 툴바 판정을 못 한다(WP-3064 리뷰의 placeholder 방식).
    const message = createChatMessage({
      id: 620,
      threadId: THREAD_ID,
      authorId: ME_ID,
      authorName: '테스트 사용자',
      authorKind: 'HUMAN',
      body: '본인 메시지 — 툴바가 포커스로 드러나면 안 된다',
    });
    stubs.thread = {
      ...stubs.thread,
      recentMessages: [message],
    };
    stubs.messages = [message];
    await setupChatStubs(page, stubs);
    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);

    const input = page.getByTestId('chat-composer-input');
    const toolbar = page.getByTestId('chat-message-toolbar-620');
    for (const round of ['첫 열기', '재열기']) {
      await page.getByTestId('issue-chat-open').click();
      await expect(input, round).toBeFocused();
      // 여는 클릭의 포인터가 행 위에 남아 hover 로 판정되지 않도록 치운다.
      await page.mouse.move(0, 0);
      await expect(toolbar, round).toHaveCSS('opacity', '0');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('issue-chat-drawer')).toHaveCount(0);
    }
  });

  test('본인 메시지 수정 + 삭제', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: '수정삭제' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    stubs.thread = {
      ...stubs.thread,
      recentMessages: [
        createChatMessage({
          id: 600,
          threadId: THREAD_ID,
          authorId: ME_ID,
          authorName: '테스트 사용자',
          authorKind: 'HUMAN',
          body: '원본',
        }),
        createChatMessage({
          id: 601,
          threadId: THREAD_ID,
          authorId: ME_ID,
          authorName: '테스트 사용자',
          authorKind: 'HUMAN',
          body: '지울 것',
        }),
      ],
    };
    stubs.messages = stubs.thread.recentMessages;
    const sent = await setupChatStubs(page, stubs);
    // 삭제의 실행 취소 지연(5s)을 가상 시계로 넘긴다(mobile/uiux-u4 와 같은 방식).
    await page.clock.install();

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    // #558: 채팅은 드로어 — 상호작용 전 헤더 버튼으로 연다.
    await page.getByTestId('issue-chat-open').click();

    // 수정.
    const row600 = page.getByTestId('chat-message-600');
    await row600.hover();
    await page.getByTestId('chat-message-edit-600').click();
    const editor = page.getByTestId('chat-message-editor-input');
    // 수정칸은 작성칸과 다른 이름으로 읽힌다(WP-831).
    await expect(editor).toHaveAccessibleName('메시지 수정');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('수정본');
    await page.getByTestId('chat-message-editor-save').click();

    await expect.poll(() => sent.patchBodies()).toEqual([{ id: 600, body: '수정본' }]);
    await expect(page.getByTestId('chat-message-body-600')).toHaveText('수정본');

    // 삭제 직전 시계를 멈춘다 — 이후 시간은 fastForward 로만 흐른다(실시간과 섞지 않는다). 로드·수정이 끝난 뒤라 페이지 로드를 막지 않는다. 기준은 페이지 시계다(테스트 프로세스 시계와 어긋나 과거로 거절되는 것을 막는다).
    await pauseClockAhead(page, 2000);
    const row601 = page.getByTestId('chat-message-601');
    await row601.hover();
    await page.getByTestId('chat-message-delete-601').click();
    // 멈춘 시계에서는 토스트 마운트(타이머·rAF)가 돌지 않아 조금만 흘린다 — 5초 지연보다 한참 짧다.
    await page.clock.runFor(100);

    // #125: Undo 토스트 — 즉시 DELETE 를 호출하지 않는다.
    await expect(page.getByText('메시지를 삭제했습니다')).toBeVisible();
    // 실행 취소가 없으면 지연(5s) 후 실제 DELETE 호출 + 마스킹 — 5.5초를 가상 시계로 보낸다.
    expect(sent.deleteIds()).toEqual([]);
    await page.clock.fastForward(5500);
    await expect.poll(() => sent.deleteIds()).toEqual([601]);
    // 응답 반영(쿼리 알림이 타이머를 쓴다)은 멈춘 시계에서는 돌지 않아, 조금씩 흘리며 마스킹을 기다린다.
    await expect
      .poll(async () => {
        await page.clock.runFor(50);
        return page.getByTestId('chat-message-body-601').textContent();
      })
      .toContain('(삭제됨)');
  });

  // WP-832: 키보드로 지운 메시지가 「(삭제됨)」으로 다시 그려지며 삭제 버튼이 사라져 포커스가 body 로 빠졌다 — 그 메시지 행으로 잇는다.
  // 빈 채팅에서 시작한다 — 메시지가 없으면 목록 대신 빈 안내를 그려, 목록이 나중에 생겨도 포커스를 추적해야 한다.
  test('키보드로 본인 메시지를 지우면 (삭제됨) 이 된 그 메시지 행이 포커스를 받는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: '키보드 삭제' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const sent = await setupChatStubs(page, freshStubs());
    // 삭제의 실행 취소 지연(5s)을 가상 시계로 넘긴다.
    await page.clock.install();

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    await page.getByTestId('issue-chat-open').click();
    // 첫 메시지를 보내 목록이 생기게 한다(스텁이 id 1001 로 저장).
    await page.getByTestId('chat-composer-input').click();
    await page.keyboard.type('지울 것');
    await page.getByTestId('chat-composer-submit').click();
    await expect(page.getByTestId('chat-message-1001')).toBeVisible();
    // 삭제 직전 시계를 멈춘다 — 이후 시간은 fastForward 로만 흐른다(실시간과 섞지 않는다).
    await pauseClockAhead(page, 2000);
    // 툴바는 opacity 토글이라 키보드 포커스로도 닿는다 — 확정된 행의 삭제 버튼에 포커스를 두고 Enter.
    await page.getByTestId('chat-message-delete-1001').focus();
    await page.keyboard.press('Enter');
    await page.clock.runFor(100);
    await expect(page.getByText('메시지를 삭제했습니다')).toBeVisible();
    // 실행 취소가 없으면 지연(5s) 후 실제 DELETE + 마스킹 — 5.5초를 가상 시계로 보낸다.
    await page.clock.fastForward(5500);
    await expect.poll(() => sent.deleteIds()).toEqual([1001]);
    // 응답 반영은 멈춘 시계에서는 돌지 않아, 조금씩 흘리며 마스킹을 기다린다.
    await expect
      .poll(async () => {
        await page.clock.runFor(50);
        return page.getByTestId('chat-message-body-1001').textContent();
      })
      .toContain('(삭제됨)');
    await expect(page.getByTestId('chat-message-1001')).toBeFocused();
  });

  // #40-2 회귀 — 메시지가 많으면 로드 시 목록(스크롤 칸)이 바닥으로 스크롤된다.
  test('메시지가 많으면 로드 시 마지막 메시지로 스크롤된다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: 'scroll' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    // 30건 — h-[min(60vh,480px)] 를 넘겨 스크롤이 생기도록.
    const many = Array.from({ length: 30 }, (_, i) =>
      createChatMessage({
        id: i + 1,
        threadId: THREAD_ID,
        authorId: 99,
        authorName: 'AI Agent',
        authorKind: 'AGENT',
        body: `메시지 ${i + 1}`,
        createdAt: new Date(Date.now() + i * 1000).toISOString(),
      }),
    );
    stubs.thread = { ...stubs.thread, recentMessages: many };
    stubs.messages = many;
    await setupChatStubs(page, stubs);

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    // #558: 채팅은 드로어 — 상호작용 전 헤더 버튼으로 연다.
    await page.getByTestId('issue-chat-open').click();
    await expect(page.getByTestId('chat-message-list')).toBeVisible();

    // 뷰포트가 바닥에 도달했는지 직접 검증 (chat section 이 페이지 fold 아래라 toBeInViewport 는 혼동됨).
    await expect
      .poll(async () =>
        // 목록 자신이 스크롤 칸이다(WP-1749 — Radix ScrollArea 뷰포트를 걷어냄). 넘치지 않으면 스크롤을 못 본 것이라 실패값.
        page.getByTestId('chat-message-list').evaluate((root) => {
          if (root.scrollHeight <= root.clientHeight) return -1;
          return root.scrollHeight - root.scrollTop - root.clientHeight;
        }),
      )
      .toBeLessThan(4);
  });

  // WP-1749 — 목록을 일반 overflow 칸으로 바꾼 뒤에도 「이전 메시지 더 보기」(앞쪽 prepend)는 바닥으로 튀지 않는다
  // (마지막 메시지가 그대로라 바닥 스크롤 effect 가 돌지 않는다). 보던 첫 메시지는 앞에 붙은 메시지 아래에 그대로 남는다.
  test('이전 메시지를 더 불러와도 목록이 바닥으로 튀지 않는다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: 'prepend' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    const at = (i: number) => new Date(Date.now() + i * 1000).toISOString();
    const msg = (id: number, i: number) =>
      createChatMessage({ id, threadId: THREAD_ID, authorId: 99, authorName: 'AI Agent', authorKind: 'AGENT', body: `메시지 ${id}`, createdAt: at(i) });
    const recent = Array.from({ length: 30 }, (_, i) => msg(i + 1, i));
    const older = Array.from({ length: 10 }, (_, i) => msg(500 + i, i - 100));
    // 첫 화면은 스레드 응답의 최근 메시지 + 다음 커서(recentNextCursor)로 그린다 — 커서가 있어야 「이전 메시지 더 보기」가 뜬다.
    stubs.thread = { ...stubs.thread, recentMessages: recent, recentNextCursor: 'older-1' };
    stubs.messages = recent;
    stubs.nextCursor = 'older-1';
    stubs.olderPages = { 'older-1': older };
    await setupChatStubs(page, stubs);

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    await page.getByTestId('issue-chat-open').click();
    const list = page.getByTestId('chat-message-list');
    const fromBottom = () => list.evaluate((root) => root.scrollHeight - root.scrollTop - root.clientHeight);
    await expect.poll(fromBottom).toBeLessThan(4);

    // 맨 위로 올려 「이전 메시지 더 보기」를 누른다.
    await list.evaluate((root) => {
      root.scrollTop = 0;
    });
    await page.getByTestId('chat-load-more').click();
    await expect(page.getByTestId('chat-message-500')).toBeAttached();
    // 앞에 붙은 메시지가 있어도 바닥으로 내려가지 않고, 보던 첫 메시지(1)는 붙은 메시지(509) 아래에 있다.
    expect(await fromBottom()).toBeGreaterThan(100);
    const first = (await page.getByTestId('chat-message-1').boundingBox())!;
    const lastOlder = (await page.getByTestId('chat-message-509').boundingBox())!;
    expect(first.y).toBeGreaterThan(lastOlder.y);
  });

  // 전송 후에도 입력창에 포커스가 남아 마우스 클릭 없이 연속 입력 가능 (ProseMirror).
  test('전송 후 입력창 포커스 유지 — 연속 입력', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: 'focus' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    const sent = await setupChatStubs(page, stubs);

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    // freshStubs() 빈 recentMessages → 패널 기본 접힘 → 수동 펼침.
    await page.getByTestId('issue-chat-open').click();

    const input = page.getByTestId('chat-composer-input');
    await input.click();
    await page.keyboard.type('첫 메시지');
    await page.keyboard.press('Enter');

    await expect.poll(() => sent.createBodies().map((p) => p.body.trim())).toEqual(['첫 메시지']);
    // #123 — 성공 시에만 입력창을 비운다. 서버 확정(1001) 후 컴포저가 비워지고 포커스가 복귀한다.
    await expect(page.getByTestId('chat-message-1001')).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).not.toContainText('첫 메시지');

    await page.keyboard.type('이어서');
    await expect(input).toContainText('이어서');
  });

  // 회귀(#357) — Shift+Enter 줄바꿈 미작동 (HardBreak extension 누락)
  // 과거 버그: extensions 배열에 HardBreak 없음 → Shift+Enter 가 줄바꿈 삽입 안 하고 단일 paragraph 유지.
  // HardBreak 추가 후 <br> 삽입 → 서버 전송 body에 newline 포함 검증.
  test('Shift+Enter 줄바꿈 삽입 → 서버 body 에 \\n 포함 (HardBreak 회귀)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const detailRef = {
      current: createIssueDetail({
        summary: createIssue({ id: 1, number: ISSUE_NUMBER, title: 'hard-break 테스트' }),
      }),
    };
    await setupCommonStubs(page, detailRef);
    const stubs = freshStubs();
    const sent = await setupChatStubs(page, stubs);

    await page.goto(`/projects/${PROJECT_KEY}/issues/${ISSUE_NUMBER}`);
    await page.getByTestId('issue-chat-open').click();

    const input = page.getByTestId('chat-composer-input');
    await input.click();

    // "첫 번째 줄" 입력 → Shift+Enter → "두 번째 줄" 입력
    await page.keyboard.type('첫 번째 줄');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('두 번째 줄');

    // 핵심 검증: 전송 body에 줄바꿈(\n)이 포함되어야 한다.
    // HardBreak 없으면 단일 paragraph로 합쳐져 \n 없이 전송됨.
    await page.getByTestId('chat-composer-submit').click();
    await expect
      .poll(() => sent.createBodies().map((p) => p.body))
      .toEqual([expect.stringContaining('\n')]);
  });
});
