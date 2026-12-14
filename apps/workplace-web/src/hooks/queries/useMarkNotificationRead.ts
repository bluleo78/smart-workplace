import { type InfiniteData, type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query'

import { notificationsApi } from '../../api/notifications'
import { apiErrorStatus, isPermanentClientStatus } from '../../lib/api-error'
import { failedOf } from '../../lib/bulkResult'
import {
  beginOwnNotificationChange,
  echoIdsForChanged,
  EchoingIdsError,
  endOwnNotificationChange,
} from '../../lib/notificationOwnChangeEcho'
import type { NotificationResponse } from '../../types/notification'
import { notificationKeys } from './notificationKeys'
import { toastNotificationReadError } from './notificationReadError'

/**
 * 캐시의 무한스크롤 목록에서 id 가 맞는 안 읽은 행만 `read: true` 로 바꾼다 — 캐시가 없으면 아무것도 만들지 않는다.
 * 바뀐 행이 없는 쪽은 같은 배열을, 바뀐 행이 전혀 없으면 같은 data 를 돌려 불필요한 다시 그리기·구독자 알림을 피한다.
 */
function patchRead(qc: QueryClient, queryKey: readonly unknown[], idSet: ReadonlySet<number>): void {
  qc.setQueryData<InfiniteData<NotificationResponse[]>>(queryKey, (old) => {
    if (!old) return old
    const isUnreadTarget = (n: NotificationResponse) => idSet.has(n.id) && !n.read
    let touched = false
    const pages = old.pages.map((page) => {
      if (!page.some(isUnreadTarget)) return page
      touched = true
      return page.map((n) => (isUnreadTarget(n) ? { ...n, read: true } : n))
    })
    return touched ? { ...old, pages } : old
  })
}

/**
 * 읽음으로 바뀐 알림 id 를 받아 둔 목록·보관함 캐시에 직접 반영하고 안 읽은 수만 다시 받는다(WP-2802).
 * 왜: 한 행 읽음 때문에 notificationKeys.all 을 무효화하면 활성 무한스크롤이 받아 둔 모든 쪽을 처음부터 다시 조회한다(쪽이 쌓일수록 N회).
 * 읽음은 행의 read 만 바꾸고 수·순서·쪽 경계는 그대로라 캐시를 직접 고쳐도 서버 값과 어긋나지 않는다.
 * 목록·보관함은 stale 표시도 하지 않는다 — 표시하면 인박스를 닫았다 다시 열 때(재마운트) 받아 둔 쪽을 모두 다시 받아
 * 요청이 줄지 않고 미뤄질 뿐이다(라이브 검증 10쪽 확인). 새 알림·다른 탭 변경은 SSE 무효화와 staleTime 이 맡는다.
 * 동기 처리다 — onSettled 직후 화면(홈 위젯의 포커스 구제 등)이 행이 빠진 것을 바로 보게 한다.
 */
function applyReadInCache(qc: QueryClient, ids: readonly number[]): void {
  // 안 읽은 수는 목록 행으로는 알 수 없어 서버 값을 다시 받는다.
  void qc.invalidateQueries({ queryKey: notificationKeys.unreadCount() })
  const idSet = new Set(ids)
  for (const queryKey of [notificationKeys.list(), notificationKeys.archived()]) {
    patchRead(qc, queryKey, idSet)
    repatchWhenSettled(qc, queryKey, idSet)
  }
}

const noop = () => {}

/**
 * 그 조회가 지금 진행 중이면, 끝난 뒤(성공·실패 모두) 같은 패치를 한 번 더 적용한다.
 * 진행 중 응답이 패치 전의 낡은 `read: false` 를 실어 올 수 있기 때문이다 — 취소하면 새 알림·다음 쪽 같은 정당한 조회까지 잃으므로
 * 취소하지도 다시 받지도 않고 끝나길 기다린다. 조회가 제거돼도 캐시가 없어 패치는 아무것도 만들지 않는다.
 */
function repatchWhenSettled(qc: QueryClient, queryKey: readonly unknown[], idSet: ReadonlySet<number>): void {
  const query = qc.getQueryCache().find({ queryKey, exact: true })
  if (!query || query.state.fetchStatus !== 'fetching') return
  void query.promise?.then(noop, noop).then(() => patchRead(qc, queryKey, idSet))
}

/**
 * 알림 하나 읽음 처리 — 성공하면 받아 둔 목록·보관함 캐시의 그 행만 읽음으로 고치고 안 읽은 수만 다시 받는다(WP-2802).
 * 실패(응답 유실 포함)하면 목록+안 읽은 수를 함께 무효화해 서버 값으로 맞춘다 — 서버가 저장했는지 모르기 때문이다.
 * onSettled 인 이유: 실패나 응답 유실 때도 배지·목록을 서버 값으로 맞춘다. 무효화 약속은 돌려주지 않는다(isPending 을 붙잡지 않게).
 * WP-1842: 실패하면 오류 토스트로 알린다(조용히 실패하면 성공으로 오인한다).
 * WP-2619: 요청 전에 내 변경(이 id)을 등록하고 끝나면 푼다 — 서버가 같은 변경을 SSE 반향으로 또 보내 onSettled 의 직접 재조회와
 * 겹쳐 같은 조회가 두 번 나가던 것을 반향 쪽에서 거른다(성공·실패 모두 onSettled 에서 끝내 등록이 영구히 남지 않게 한다).
 * 서버가 바뀐 것이 없다고 답하면(changed 0 — 이미 읽음) 반향이 오지 않으므로 등록을 바로 지운다(WP-2619 리뷰 후속).
 * 실패 토스트는 「모두 읽음」과 같은 토스트 id 로 겹쳐 쌓이지 않게 한다.
 */
export function useMarkNotificationRead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => notificationsApi.markRead(id),
    onMutate: (id: number) => beginOwnNotificationChange({ kind: 'ids', ids: [id] }),
    onSettled: (changed, error, id, token) => {
      if (token !== undefined) endOwnNotificationChange(token, echoIdsForChanged(changed))
      // 실패는 서버 상태를 모르니 전부 다시 받고, 성공은 그 행만 캐시에서 읽음으로 고친다.
      if (error) void qc.invalidateQueries({ queryKey: notificationKeys.all })
      else applyReadInCache(qc, [id])
    },
    onError: toastNotificationReadError,
  })
}

/** 실패했지만 서버가 저장했을 수 있는가 — 응답이 없거나(네트워크·시간 초과) 일시 실패(5xx·408·429)면 그렇다. 그 밖의 4xx 는 바꾸지 않은 것이 확실하다. */
function mayHaveSaved(reason: unknown): boolean {
  return !isPermanentClientStatus(apiErrorStatus(reason))
}

/**
 * 여러 알림을 한 번에 읽음 처리 — 홈 알림 위젯의 묶음 확인(WP-2619 리뷰 후속). id 마다 개별 훅을 부르면 끝날 때마다 알림 키를 무효화해
 * 안 읽은 수·목록이 묶음 크기만큼 다시 조회됐다. 요청은 id 마다 보내되(일괄 읽음 API 가 없다) 한 변경으로 등록하고, 모두 끝난 뒤 한 번만 반영한다.
 * 모두 성공이면 캐시만 고치고 안 읽은 수만 다시 받는다(WP-2802). 일부만 실패해도 실패 토스트 한 장을 띄우고 무효화로 서버 값에 맞춘다. 반향을 보낼 id(바뀐 것·모르는 것)만 남겨 등록을 좁힌다.
 */
export function useMarkNotificationsRead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (ids: number[]) => {
      const results = await Promise.allSettled(ids.map((id) => notificationsApi.markRead(id)))
      // 반향이 올 수 있는 id — 바뀐 것(changed > 0), 응답을 모르는 것(옛 서버), 응답 없이·5xx 로 실패한 것(서버는 저장했는데 응답만
      // 잃었을 수 있다). 4xx(지워짐·볼 수 없음)는 서버가 바꾸지 않았으니 반향이 없다.
      const echoing = ids.filter((_, i) => {
        const r = results[i]
        return r.status === 'rejected' ? mayHaveSaved(r.reason) : r.value !== 0
      })
      const failed = failedOf(ids, results).length
      // 모두 실패하면 변경 실패로 던진다 — isError·호출별 onError 가 실패를 알게. 일부 실패는 성공으로 두고 토스트만 띄운다.
      if (failed === ids.length) throw new EchoingIdsError(echoing)
      return { echoing, failed: failed > 0 }
    },
    onMutate: (ids: number[]) => beginOwnNotificationChange({ kind: 'ids', ids }),
    onSettled: (data, error, ids, token) => {
      const echoing = data?.echoing ?? (error instanceof EchoingIdsError ? error.echoingIds : undefined)
      if (token !== undefined) endOwnNotificationChange(token, echoing)
      // 모두 성공하면 그 행들만 캐시에서 읽음으로 고친다(WP-2802) — 받아 둔 모든 쪽을 다시 받지 않는다.
      // 일부 실패·전부 실패는 어느 id 가 저장됐는지 모르니 목록+안 읽은 수를 함께 무효화해 서버 값으로 맞춘다.
      if (data && !data.failed) applyReadInCache(qc, ids)
      else void qc.invalidateQueries({ queryKey: notificationKeys.all })
    },
    onSuccess: ({ failed }) => {
      if (failed) toastNotificationReadError()
    },
    onError: toastNotificationReadError,
  })
}
