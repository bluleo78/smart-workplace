// 알림 인박스 REST 호출. client(baseURL /api/v1) 사용.
import type { NotificationResponse } from '../types/notification'
import { client } from './client'

/** 되돌리기 한 번에 보낼 수 있는 id 수 — API `UnarchiveNotificationsRequest` 의 `@Size(max = 1000)` 과 같다. */
const UNARCHIVE_BATCH = 1000

/**
 * 다음 쪽 커서(WP-2373) — 지금까지 받은 마지막 행의 정렬 시각(at)과 id. 목록은 createdAt, 보관함은 archivedAt 이다.
 * at 은 서버가 준 ISO-8601 문자열 그대로여야 한다(Date 를 거치면 마이크로초가 잘려 경계 행을 놓친다).
 */
export interface NotificationCursor {
  at: string
  id: number
}

/** 쿼리 파라미터 — 커서가 있을 때만 cursorAt·cursorId 를 함께 넣는다(서버는 둘 중 하나만 오면 400 이다). */
function pageParams(limit: number, offset: number, cursor?: NotificationCursor) {
  return cursor
    ? { limit, offset, cursorAt: cursor.at, cursorId: cursor.id }
    : { limit, offset }
}

export const notificationsApi = {
  // offset(#610): 무한스크롤 다음 페이지 조회용, 기본 0(첫 페이지).
  // cursor(WP-2373): 다음 쪽이면 마지막 행의 커서 — 서버가 커서보다 뒤 행만 줘서 앞 행이 빠지거나 끼어들어도 경계 행을 건너뛰지 않는다.
  // offset 도 함께 보낸다(커서를 모르는 구 서버는 커서를 무시하고 offset 으로 자르므로 예전 동작 그대로).
  list: (limit = 20, offset = 0, cursor?: NotificationCursor) =>
    client
      .get<NotificationResponse[]>('/notifications', { params: pageParams(limit, offset, cursor) })
      .then((r) => r.data),
  // 보관함 목록(WP-1690) — 응답 모양은 list 와 같고 최근 보관순. 무한스크롤용 offset·커서(커서 시각은 archivedAt).
  listArchived: (limit = 20, offset = 0, cursor?: NotificationCursor) =>
    client
      .get<NotificationResponse[]>('/notifications/archived', {
        params: pageParams(limit, offset, cursor),
      })
      .then((r) => r.data),
  unreadCount: () =>
    client.get<{ count: number }>('/notifications/unread-count').then((r) => r.data.count),
  markRead: (id: number) => client.post(`/notifications/${id}/read`).then((r) => r.data),
  markAllRead: () => client.post('/notifications/read-all').then((r) => r.data),
  // 읽은 알림 모두 보관(WP-1689) — 응답은 실제로 보관된 id 목록(되돌리기 토스트가 그 묶음만 되살린다).
  archiveRead: () =>
    client
      .post<{ archivedIds: number[] }>('/notifications/archive-read')
      .then((r) => r.data),
  // 보관 되돌리기 — 내 것이면서 보관된 id 만 서버가 되살린다(남의 id 는 무시).
  // 서버는 한 번에 UNARCHIVE_BATCH 개까지 받는데 보관은 개수 제한이 없어, 1,000개 넘게 보관한 묶음도 되돌리도록
  // 그만큼씩 나눠 차례로 보낸다(동시에 보내면 서버에 한꺼번에 몰린다).
  unarchive: async (ids: number[]) => {
    for (let i = 0; i < ids.length; i += UNARCHIVE_BATCH) {
      await client.post('/notifications/unarchive', { ids: ids.slice(i, i + UNARCHIVE_BATCH) })
    }
  },
}
