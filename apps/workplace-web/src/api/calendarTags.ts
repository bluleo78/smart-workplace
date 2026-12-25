import type { CalendarTag, CalendarTagRequest, TagFeed } from '../types/calendar'
import { client } from './client'

// 캘린더 태그 CRUD + 일정에 태그 붙이기 + 태그별 구독 주소(iCal 피드). (WP-714·715)
export const calendarTagsApi = {
  list: () => client.get<CalendarTag[]>('/calendar/tags'),
  create: (body: CalendarTagRequest) => client.post<CalendarTag>('/calendar/tags', body),
  update: (id: number, body: CalendarTagRequest) => client.patch<CalendarTag>(`/calendar/tags/${id}`, body),
  remove: (id: number) => client.delete<void>(`/calendar/tags/${id}`),
  // 일정의 태그 바꾸기 — 서버는 baseTagIds(고르기 시작한 태그)와 tagIds 의 차이만 반영한다(WP-3527).
  // 반복 회차 id 면 서버가 마스터에 붙인다.
  setEventTags: (eventId: number, tagIds: number[], baseTagIds: number[]) =>
    client.put<void>(`/calendar/events/${eventId}/tags`, { tagIds, baseTagIds }),
  // 구독 주소 — GET 조회, POST 발급·재발급(이전 주소 즉시 무효), DELETE 폐기.
  getFeed: (id: number) => client.get<TagFeed>(`/calendar/tags/${id}/feed`),
  createFeed: (id: number) => client.post<TagFeed>(`/calendar/tags/${id}/feed`),
  removeFeed: (id: number) => client.delete<void>(`/calendar/tags/${id}/feed`),
}
