// WP-2585 — 인박스 행 첫 줄 넘침 회귀의 공용 데이터·단언. 데스크톱 팝오버(auth.fixture)와 모바일 /notifications(mobile.fixture)는
// Playwright 프로젝트·fixture 가 달라 spec 을 나누지만, 같은 알림과 같은 기하 단언을 써야 두 화면이 같은 것을 지킨다.
import { expect, type Page } from '@playwright/test'

import type { NotificationResponse } from '../../src/types/notification'

/** 긴 무공백 문자열 알림 3건 — OAuth 앱 이름·AI 한도 URL·긴 행위자 이름 세 갈래의 첫 줄이 행 폭을 넘지 않는지 본다. */
export function longNotifications(): NotificationResponse[] {
  const base: NotificationResponse = {
    id: 1,
    type: 'COMMENTED',
    actorId: 9,
    actorName: '업무 비서',
    actorKind: 'AGENT',
    issueId: 7,
    projectKey: 'WP',
    issueNumber: 3,
    issueTitle: '리팩터링',
    commentId: 55,
    eventId: null,
    eventTitle: null,
    eventStartsAt: null,
    read: false,
    createdAt: new Date().toISOString(),
  }
  return [
    { ...base, id: 1, type: 'OAUTH_APP_CONNECTED', actorId: null, actorName: null, actorKind: null, message: 'A'.repeat(90) },
    { ...base, id: 2, type: 'AI_ASSISTANT_LIMIT_WAIT', actorId: null, actorName: null, actorKind: null, message: '한도에 닿았습니다 https://example.com/' + 'x'.repeat(120) },
    { ...base, id: 3, actorName: 'B'.repeat(50), actorKind: 'HUMAN' },
  ]
}

/**
 * 행마다 가로 넘침이 없고 첫 줄이 상대 시각 왼쪽을 넘지 않으며, 목록 스크롤 컨테이너(overflow-x 가 visible 이 아닌 가장 가까운 조상)도
 * 가로로 넘치지 않는지 확인한다. 측정은 evaluateAll 한 번으로 모으고 단언은 행마다 메시지를 붙여 Node 에서 한다.
 */
export async function expectRowsFit(page: Page) {
  const items = page.getByTestId('inbox-item')
  await expect(items).toHaveCount(longNotifications().length)
  const { rows, list } = await items.evaluateAll((els) => {
    const rows = els.map((el) => ({
      fits: el.scrollWidth <= el.clientWidth,
      firstRight: el.querySelector('span.font-medium')!.getBoundingClientRect().right,
      timeLeft: el.querySelector(':scope > span.shrink-0')!.getBoundingClientRect().left,
    }))
    let p = els[0].parentElement
    while (p && getComputedStyle(p).overflowX === 'visible') p = p.parentElement
    return { rows, list: p ? { sw: p.scrollWidth, cw: p.clientWidth } : null }
  })
  rows.forEach((r, i) => {
    expect(r.fits, `행 ${i} scrollWidth`).toBe(true)
    expect(r.firstRight, `행 ${i} 첫 줄 right ≤ 시각 left`).toBeLessThanOrEqual(r.timeLeft + 0.5)
  })
  expect(list, '목록 스크롤 컨테이너').not.toBeNull()
  expect(list!.sw).toBeLessThanOrEqual(list!.cw)
}
