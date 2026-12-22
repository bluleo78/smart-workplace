// WP-3171 참석자 빈 시간 조회 API — 서버가 구성원별 바쁨 구간만 돌려준다(일정 제목·내용은 주지 않는다).
import type { BusySlot } from '@/lib/attendeeFreeBusy'

import { client } from './client'

/** 구성원 한 명의 바쁨 구간 묶음 */
export interface FreeBusyUser {
  userId: number
  username: string
  name: string
  busy: BusySlot[]
}

export interface FreeBusyResponse {
  users: FreeBusyUser[]
}

export interface FreeBusyParams {
  userIds: number[]
  /** ISO(오프셋 포함) 시작 */
  from: string
  /** ISO(오프셋 포함) 끝(미포함) */
  to: string
  /** 편집 중인 일정 자신이 바쁨으로 잡히지 않게 뺀다 */
  excludeEventId?: number
}

export const freeBusyApi = {
  // userIds 는 쉼표로 이어 보낸다 — Spring 의 List<Long> 이 반복 키·쉼표 둘 다 받는다.
  query: ({ userIds, from, to, excludeEventId }: FreeBusyParams) =>
    client.get<FreeBusyResponse>('/calendar/free-busy', {
      params: { userIds: userIds.join(','), from, to, ...(excludeEventId != null ? { excludeEventId } : {}) },
    }),
}
