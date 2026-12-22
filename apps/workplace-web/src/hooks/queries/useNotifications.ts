import { infiniteQueryOptions, useInfiniteQuery } from '@tanstack/react-query'

import { type NotificationCursor, notificationsApi } from '../../api/notifications'
import type { NotificationResponse } from '../../types/notification'
import { notificationKeys } from './notificationKeys'

/** 한 쪽 크기 — 테스트가 같은 값을 쓰도록 내보낸다. */
export const PAGE_SIZE = 20

/** 쪽 요청 인자 — offset 은 지금까지 받은 원본 건수, cursor 는 마지막 행의 정렬 시각·id(없으면 offset 만). */
interface NotificationPageParam {
  offset: number
  cursor?: NotificationCursor
}

/**
 * 알림 목록류 무한스크롤 공용 본체 — 커서(keyset) 페이지네이션(WP-2373). 알림 목록과 보관함(WP-1690)은 쿼리키·가져오는 함수·
 * 정렬 시각 필드만 다르고 페이지 크기·다음 쪽 판정·캐시 시간이 같아 한 곳에 둔다. 쓰는 쪽은 아래 공개 훅을 부른다.
 * sortAt 은 그 목록의 정렬 시각(목록 createdAt, 보관함 archivedAt)을 꺼내는 함수다.
 */
function notificationPagesOptions(
  queryKey: readonly unknown[],
  fetchPage: (
    limit: number,
    offset: number,
    cursor?: NotificationCursor,
  ) => Promise<NotificationResponse[]>,
  sortAt: (n: NotificationResponse) => string | null | undefined,
) {
  return infiniteQueryOptions({
    queryKey,
    queryFn: ({ pageParam }) => fetchPage(PAGE_SIZE, pageParam.offset, pageParam.cursor),
    initialPageParam: { offset: 0 } as NotificationPageParam,
    // 마지막 페이지가 PAGE_SIZE 미만이면 더 이상 없음.
    // 다음 쪽은 마지막으로 받은 행의 (정렬 시각, id) 커서로 받는다 — 쪽 사이에 앞 행이 보관·삭제돼 빠지거나 새 알림이 끼어들어도
    // offset 만 쓰면 경계 행을 건너뛰거나 겹치기 때문이다. 시각은 서버가 준 문자열 그대로 되돌려 보낸다.
    // offset(= 서버가 준 원본 개수 allPages.flat().length — 겹침을 걸러낸 개수가 아니다, WP-2372)도 늘 같이 보낸다:
    // 커서를 모르는 구 서버(롤링 배포 중)는 커서를 무시하고 예전처럼 offset 으로 자른다.
    // 마지막 행에 정렬 시각이 없으면(구 서버의 보관함 행) 커서 없이 offset 만 보낸다.
    // 쪽 사이에 같은 행이 겹쳐 오는 경우는 화면에서 flattenNotificationPages 가 걸러 보여준다.
    getNextPageParam: (lastPage, allPages): NotificationPageParam | undefined => {
      if (lastPage.length < PAGE_SIZE) return undefined
      const last = lastPage[lastPage.length - 1]
      const at = sortAt(last)
      return {
        offset: allPages.flat().length,
        cursor: at ? { at, id: last.id } : undefined,
      }
    },
    staleTime: 10_000,
  })
}

/** 알림 목록 조회 정의 — useNotifications 와 첫 진입 미리 요청(useInitialHomePrefetch, WP-3220)이 같은 키·쪽 구조를 쓴다. */
export function notificationsListQuery() {
  return notificationPagesOptions(notificationKeys.list(), notificationsApi.list, (n) => n.createdAt)
}

// 알림 무한스크롤(#610) — 패널이 열려 있을 때만(enabled) 조회.
// data.pages 는 페이지별 배열(NotificationResponse[][]) — 소비처는 flattenNotificationPages() 로 평탄화한다.
export function useNotifications(enabled: boolean) {
  return useInfiniteQuery({ ...notificationsListQuery(), enabled })
}

/**
 * 보관함 무한스크롤(WP-1690) — 알림 목록과 같은 모양. 보관함 탭을 열었을 때만(enabled) 조회한다.
 * 키가 notificationKeys.all 아래라 보관·되돌리기 뒤 prefix 무효화로 갱신된다.
 */
export function useArchivedNotifications(enabled: boolean) {
  return useInfiniteQuery({
    ...notificationPagesOptions(
      notificationKeys.archived(),
      notificationsApi.listArchived,
      (n) => n.archivedAt, // 보관함은 최근 보관순이라 커서 시각이 보관 시각이다
    ),
    enabled,
  })
}

// useNotifications() 의 페이지 배열을 평탄화한 단건 목록으로 변환(대시보드 위젯 등 첫 페이지만 필요한 소비처용).
// 쪽 사이에 같은 알림이 겹쳐 오면(구 서버처럼 offset 으로 받는 중 새 알림이 끼어든 경우) 같은 id 는 처음 것만 남기고 순서는 유지한다 —
// 겹친 채로 그리면 같은 알림이 두 번 보이고 React key 도 충돌한다.
export function flattenNotificationPages(
  pages: NotificationResponse[][] | undefined,
): NotificationResponse[] {
  const seen = new Set<number>()
  return (pages?.flat() ?? []).filter((n) => {
    if (seen.has(n.id)) return false
    seen.add(n.id)
    return true
  })
}
