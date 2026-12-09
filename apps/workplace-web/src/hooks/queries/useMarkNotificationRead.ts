import { useMutation, useQueryClient } from '@tanstack/react-query'

import { notificationsApi } from '../../api/notifications'
import { apiErrorStatus, isPermanentClientStatus } from '../../lib/api-error'
import { failedOf } from '../../lib/bulkResult'
import {
  beginOwnNotificationChange,
  echoIdsForChanged,
  EchoingIdsError,
  endOwnNotificationChange,
} from '../../lib/notificationOwnChangeEcho'
import { notificationKeys } from './notificationKeys'
import { toastNotificationReadError } from './notificationReadError'

/**
 * 알림 하나 읽음 처리 — 끝나면(성공·실패 모두) 목록+안 읽은 수를 함께 무효화한다.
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
    onSettled: (changed, _error, _id, token) => {
      if (token !== undefined) endOwnNotificationChange(token, echoIdsForChanged(changed))
      void qc.invalidateQueries({ queryKey: notificationKeys.all })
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
 * 안 읽은 수·목록이 묶음 크기만큼 다시 조회됐다. 요청은 id 마다 보내되(일괄 읽음 API 가 없다) 한 변경으로 등록하고, 모두 끝난 뒤 한 번만 무효화한다.
 * 일부만 실패해도 실패 토스트 한 장을 띄우고 무효화로 서버 값에 맞춘다. 반향을 보낼 id(바뀐 것·모르는 것)만 남겨 등록을 좁힌다.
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
    onSettled: (data, error, _ids, token) => {
      const echoing = data?.echoing ?? (error instanceof EchoingIdsError ? error.echoingIds : undefined)
      if (token !== undefined) endOwnNotificationChange(token, echoing)
      void qc.invalidateQueries({ queryKey: notificationKeys.all })
    },
    onSuccess: ({ failed }) => {
      if (failed) toastNotificationReadError()
    },
    onError: toastNotificationReadError,
  })
}
