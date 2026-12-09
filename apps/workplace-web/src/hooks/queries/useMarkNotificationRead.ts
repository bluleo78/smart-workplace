import { useMutation, useQueryClient } from '@tanstack/react-query'

import { notificationsApi } from '../../api/notifications'
import { beginOwnNotificationChange, endOwnNotificationChange } from '../../lib/notificationOwnChangeEcho'
import { notificationKeys } from './notificationKeys'
import { toastNotificationReadError } from './notificationReadError'

/**
 * 알림 하나 읽음 처리 — 끝나면(성공·실패 모두) 목록+안 읽은 수를 함께 무효화한다.
 * onSettled 인 이유: 실패나 응답 유실 때도 배지·목록을 서버 값으로 맞춘다. 무효화 약속은 돌려주지 않는다(isPending 을 붙잡지 않게).
 * WP-1842: 실패하면 오류 토스트로 알린다(조용히 실패하면 성공으로 오인한다).
 * WP-2619: 요청 전에 내 변경(이 id)을 등록하고 끝나면 푼다 — 서버가 같은 변경을 SSE 반향으로 또 보내 onSettled 의 직접 재조회와
 * 겹쳐 같은 조회가 두 번 나가던 것을 반향 쪽에서 거른다(성공·실패 모두 onSettled 에서 끝내 등록이 영구히 남지 않게 한다).
 * 홈 알림 위젯은 묶음의 id 마다 따로 부르므로 「모두 읽음」과 같은 토스트 id 로 겹쳐 쌓이지 않게 한다.
 */
export function useMarkNotificationRead() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => notificationsApi.markRead(id),
    onMutate: (id: number) => beginOwnNotificationChange({ kind: 'ids', ids: [id] }),
    onSettled: (_data, _error, _id, token) => {
      if (token !== undefined) endOwnNotificationChange(token)
      void qc.invalidateQueries({ queryKey: notificationKeys.all })
    },
    onError: toastNotificationReadError,
  })
}
