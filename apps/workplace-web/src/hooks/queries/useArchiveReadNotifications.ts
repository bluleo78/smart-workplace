import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef } from 'react'
import { toast } from 'sonner'

import { notificationsApi } from '../../api/notifications'
import { beginOwnNotificationChange, EchoingIdsError, endOwnNotificationChange } from '../../lib/notificationOwnChangeEcho'
import { notificationKeys } from './notificationKeys'

/**
 * 「읽은 알림 보관」(WP-1689) — 확인 창 없이 바로 보관하고 「보관했습니다 · 되돌리기」 토스트를 띄운다.
 * 데스크톱 알림 창과 모바일 /notifications 머리가 같은 동작을 쓰도록 토스트까지 훅 안에 둔다.
 * 되돌리기는 지금 캐시가 아니라 이 요청의 응답(archivedIds)으로 한다 — 그 사이 새로 읽은 알림까지 되살리지 않게.
 * 보관·되돌리기 뒤에는 목록과 안 읽은 수를 함께 무효화한다(같은 all 프리픽스).
 * WP-2619: 보관은 어떤 id 가 처리될지 응답에야 알므로 요청 전엔 'any' 로 등록하고, 끝나면 응답의 archivedIds 로 좁혀 3초 유예한다.
 * WP-2784: 처리 중 재진입 막기 — 「모두 읽음」(useMarkAllNotificationsRead)과 같은 규칙이다. isPending 은 React 상태라 같은 틱의 두 번째 클릭에는
 * 아직 false 여서 요청이 두 번 가고 호출별 onSuccess(포커스 옮기기)가 덮이므로, mutate 를 동기 ref 로 감싸 끝날 때까지(성공 땐 무효화 재조회까지)
 * 온 호출은 버린다. 성공 onSuccess 는 무효화 promise 를 돌려줘 재조회로 버튼이 비활성이 된 뒤에 호출별 onSuccess 가 돌게 하고,
 * 실패 onError 는 void 라 isPending 이 바로 풀려 다시 누를 수 있다.
 * 막는 것은 mutate 뿐이다 — mutateAsync 를 쓰는 곳이 없어 감싸지 않았다. 쓰게 되면 같은 ref 로 함께 감싼다(useMarkAllNotificationsRead 와 같다).
 * WP-2784 리뷰 후속: 성공 때 'any' 등록은 onSuccess 맨 앞(무효화 전)에서 응답의 archivedIds 로 좁힌다 — onSuccess 가 무효화 promise 를
 * 돌려주면 onSettled 는 재조회가 끝난 뒤에야 불리므로, 거기서 좁히면 그동안 'any' 가 다른 탭·기기 변경의 반향까지 삼켜 목록·안 읽은 수가 낡는다.
 * onSettled 는 실패 때 좁히기와 재진입 해제만 한다.
 * 되돌리기도 호출 직전에 그 id 들로 등록하고 끝나면(성공·실패) 푼다 — 내 변경의 SSE 반향이 직접 재조회와 겹쳐 두 번 조회되지 않게.
 */
export function useArchiveReadNotifications() {
  const qc = useQueryClient()
  const invalidate = () => qc.invalidateQueries({ queryKey: notificationKeys.all })
  // 처리 중 표시 — 렌더를 기다리지 않고 바로 읽고 쓰려고 상태가 아니라 ref 다.
  const inFlight = useRef(false)
  const mutation = useMutation({
    mutationFn: () => notificationsApi.archiveRead(),
    onMutate: () => beginOwnNotificationChange({ kind: 'any' }),
    // 실패 때만 등록을 끝낸다(성공은 onSuccess 맨 앞에서 좁혔다). 실패면 처리된 id 를 모르니 빈 배열로 바로 지운다.
    // error 의 참거짓이 아니라 응답 유무로 가른다 — 빈 값으로 거부돼도 'any' 등록이 남지 않게.
    onSettled: (data, _error, _vars, token) => {
      if (data === undefined && token !== undefined) endOwnNotificationChange(token, [])
      inFlight.current = false
    },
    onSuccess: ({ archivedIds }, _vars, token) => {
      // 무효화 재조회를 기다리기 전에 응답의 id 로 좁힌다 — 그 사이 다른 탭·기기의 변경 반향을 삼키지 않게(WP-2784 리뷰 후속).
      if (token !== undefined) endOwnNotificationChange(token, archivedIds)
      const refetched = invalidate()
      // 다른 탭이 먼저 보관해 실제로 보관된 것이 없으면 되돌릴 것도 없으니 토스트를 띄우지 않는다.
      if (archivedIds.length === 0) return refetched
      toast('보관했습니다', {
        action: {
          label: '되돌리기',
          onClick: () => {
            const token = beginOwnNotificationChange({ kind: 'ids', ids: archivedIds })
            notificationsApi
              .unarchive(archivedIds)
              .then((restored) => {
                // 실제 되돌린 id 로 좁힌다 — 되돌린 것이 없으면 반향이 없어 등록을 바로 지운다(WP-2619 리뷰 후속).
                endOwnNotificationChange(token, restored)
                return invalidate()
              })
              .catch((e: unknown) => {
                endOwnNotificationChange(token, e instanceof EchoingIdsError ? e.echoingIds : undefined)
                toast.error('되돌리지 못했습니다')
                // WP-2619: 실패해도 요청 중 삼킨 반향(서버는 저장했는데 응답만 잃은 경우·다른 탭 변경)을 놓치지 않게 다시 받는다.
                void invalidate()
              })
          },
        },
      })
      return refetched
    },
    onError: () => {
      toast.error('보관하지 못했습니다')
      // WP-2619: 'any' 등록 중 삼킨 반향(응답만 잃은 저장·다른 탭 변경)이 있을 수 있어 실패해도 목록·안 읽은 수를 다시 받는다.
      void invalidate()
    },
  })
  const { mutate: rawMutate } = mutation
  const mutate = useCallback<typeof rawMutate>(
    (variables, options) => {
      if (inFlight.current) return
      inFlight.current = true
      rawMutate(variables, options)
    },
    [rawMutate],
  )
  return { ...mutation, mutate }
}
