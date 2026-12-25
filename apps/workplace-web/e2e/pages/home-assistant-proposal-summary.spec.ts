// WP-3618: 확인카드·결과 줄의 요약 줄바꿈 E2E — 제안 요약의 \n(요약·참석자·충돌)이 각각 다른 줄로 보이고,
// 한 줄 요약의 모양은 그대로이며, 좁은 패널에서 띄어쓰기 없는 긴 제목이 넘치지 않는다.
// jsdom 은 white-space 로 나뉜 줄과 넘침을 잴 수 없어 브라우저에서 본다(@layout).

import { expect, test } from '../fixtures/auth.fixture';
import { mockHomeChatGeneration, mockHomeProposals, proposal } from '../fixtures/home-chat-mock';

/** 띄어쓰기 없는 120자 영문 제목 — 강제 줄바꿈이 없으면 패널을 넘친다(한글은 음절 사이에서 저절로 끊겨 넘침을 못 잡는다). */
const LONG_TITLE = 'longtitle1'.repeat(12);
const CONFLICT = `[충돌] 같은 시간대에 겹침 1건이 있습니다: ${LONG_TITLE}`;
/** 첫 줄의 공백 두 칸은 화면에서 하나로 합쳐져야 한다(pre-line). */
const MULTILINE = `내일 10시  팀 미팅\n참석자: 김민수(minsu)\n${CONFLICT}`;
const SINGLE = '주간 회의 삭제';

test('여러 줄 요약 — 확인 카드와 결과 줄이 줄을 나눠 그리고 넘치지 않는다', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await mockHomeChatGeneration(page, {
    frames: [
      { event: 'delta', data: { text: '확인해 주세요.' } },
      {
        event: 'pending_action',
        data: {
          sessionId: 's-sum-1',
          actions: [proposal(41, MULTILINE), proposal(42, SINGLE, {}, 'calendar.delete_event')],
        },
      },
      { event: 'done', data: { sessionId: 's-sum-1' } },
    ],
  });
  await mockHomeProposals(page, { reply: () => ({ status: 'DONE' }), summaries: { 41: MULTILINE } });
  await page.goto('/');
  await page.getByTestId('chat-launcher').click();
  await page.getByTestId('chat-input').fill('내일 10시 팀 미팅 잡아줘');
  await page.getByRole('button', { name: '보내기' }).click();

  const items = page.getByTestId('pending-action-item');
  await expect(items).toHaveCount(2);
  const multi = items.filter({ hasText: '팀 미팅' });
  const multiSummary = multi.locator(':scope > span').first();
  const singleSummary = items.filter({ hasText: SINGLE }).locator(':scope > span').first();

  // innerText 는 화면에 그려진 줄바꿈·공백 합침을 그대로 돌려준다.
  const lines = async (el: typeof multiSummary) => (await el.innerText()).split('\n');
  expect(await lines(multiSummary)).toEqual(['내일 10시 팀 미팅', '참석자: 김민수(minsu)', CONFLICT]);

  // 한 줄 요약은 한 줄 높이 그대로.
  const single = await singleSummary.evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    lineHeight: parseFloat(getComputedStyle(el).lineHeight),
  }));
  expect(Math.abs(single.height - single.lineHeight)).toBeLessThanOrEqual(1);

  // 띄어쓰기 없는 긴 제목이 카드·패널 밖으로 넘치지 않는다.
  const card = (await page.getByTestId('pending-action-card').boundingBox())!;
  const summaryBox = (await multiSummary.boundingBox())!;
  expect(summaryBox.x + summaryBox.width).toBeLessThanOrEqual(card.x + card.width + 1);
  const scroll = page.getByTestId('chat-scroll');
  expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

  await page.screenshot({ path: 'test-results/tc/home-assistant-proposal-summary/multiline-card.png' });

  // 승인 뒤 결과 줄도 같은 줄 나눔.
  await multi.getByRole('button', { name: '승인' }).click();
  const result = page.getByTestId('action-result');
  await expect(result).toHaveAttribute('data-status', 'done');
  expect(await lines(result.locator('span'))).toEqual([
    '승인 완료: 내일 10시 팀 미팅',
    '참석자: 김민수(minsu)',
    CONFLICT,
  ]);
  const panel = (await scroll.boundingBox())!;
  const resultBox = (await result.boundingBox())!;
  expect(resultBox.x + resultBox.width).toBeLessThanOrEqual(panel.x + panel.width + 1);
  expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});
