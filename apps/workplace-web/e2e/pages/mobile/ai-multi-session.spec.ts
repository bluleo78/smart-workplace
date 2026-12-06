// 모바일 AI 시트 멀티 세션(WP-190) — 390px 가로 넘침만 E2E 에 남긴다(@layout: jsdom 은 기하를 잴 수 없다).
// 대화 목록 버튼 점·aria-label·목록 상태 문구·상한 안내의 [대화 목록 보기]·SSE 재연결 안내(WP-265)·다른 창 답변 안내는
// src/pages/mobile/mobileAiSheet.test.tsx 가 지킨다(WP-2419 리뷰 반영).
import { ask, sessionItem, setupLiveChat, summary, TITLE_A, TITLE_B, TITLE_C } from '../../fixtures/ai-live-chat'
import { expect, expectNoHorizontalOverflow, stubChat, test } from '../../fixtures/mobile.fixture'

test('시트: 동시 답변 상한 안내와 대화 목록이 390px 에서 가로로 넘치지 않는다 (WP-190)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubChat(page)
  const live = await setupLiveChat(page)
  live.queueStart({ correlationId: 'corr-a', sessionId: 's-a' })
  live.queueStart({ correlationId: 'corr-b', sessionId: 's-b' })
  live.queueStart({ correlationId: 'corr-c', sessionId: 's-c' })
  live.setSessions([summary('s-c', TITLE_C, 1), summary('s-b', TITLE_B, 2), summary('s-a', TITLE_A, 3)])
  await page.goto('/chat')
  await page.getByTestId('mobile-tab-ai').click()
  for (const t of [TITLE_A, TITLE_B, TITLE_C]) {
    await ask(page, live, t)
    await page.getByTestId('ai-sheet-new-session').click()
  }
  // 대화 목록 버튼의 점(다른 대화 답변 중)이 붙은 헤더와 상한 안내가 함께 보이는 상태.
  await expect(page.getByTestId('chat-limit-notice')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  // 긴 제목 + 「답변 생성 중…」 상태 문구가 있는 목록.
  await page.getByTestId('ai-sheet-session-switcher').click()
  await expect(sessionItem(page, TITLE_B)).toBeVisible()
  await expectNoHorizontalOverflow(page)
})
