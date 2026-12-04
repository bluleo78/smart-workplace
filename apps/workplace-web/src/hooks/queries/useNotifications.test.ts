import { describe, expect, it } from 'vitest'

import type { NotificationResponse } from '../../types/notification'
import { flattenNotificationPages } from './useNotifications'

/** 테스트용 알림 한 건 — id 만 달라지고 나머지 필수 필드는 고정값. */
function notification(id: number): NotificationResponse {
  return {
    id,
    type: 'CALENDAR_RSVP_CHANGED',
    actorId: 1,
    actorName: '홍길동',
    actorKind: 'HUMAN',
    issueId: 0,
    projectKey: '',
    issueNumber: 0,
    issueTitle: '',
    commentId: null,
    eventId: 10,
    eventTitle: '주간 회의',
    eventStartsAt: '2026-12-05T01:00:00Z',
    read: false,
    createdAt: '2026-12-04T00:00:00Z',
  }
}

describe('flattenNotificationPages', () => {
  it('쪽 사이에 겹친 같은 id 를 한 번만 남기고 순서를 유지한다', () => {
    // offset 페이지네이션 중 새 알림이 끼어들면 앞 쪽의 마지막 행이 다음 쪽 첫 행으로 다시 온다.
    const a1 = notification(1)
    const a2 = notification(2)
    const a3 = notification(3)

    const result = flattenNotificationPages([[a1, a2], [a2, a3]])

    expect(result.map((n) => n.id)).toEqual([1, 2, 3])
  })

  it('undefined 면 빈 배열을 돌려준다', () => {
    expect(flattenNotificationPages(undefined)).toEqual([])
  })
})
