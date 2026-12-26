import { useMutationState } from '@tanstack/react-query'
import { useState } from 'react'

import { messagingKeys } from '@/hooks/queries/messagingKeys'

/**
 * 이 화면을 연 뒤 이 대화(DM·채널)를 숨기거나 나가는 중이거나 그렇게 끝냈는지(WP-1677·WP-3635).
 * 숨기기·나가기가 성공하면 /chat 으로 가는데, 라우터(BrowserRouter)는 이동을 startTransition 으로 그려 새 화면이 커밋되기
 * 전까지 이 화면이 남는다. 그 사이 무효화·SSE 로 다시 받은 목록·상세(내가 빠진)가 오면 급한 업데이트라 전환을 앞질러
 * 이 화면을 다시 그리므로, 이것이 참이면 「대화를 찾을 수 없습니다」(DM)·참여 안내(채널) 대신 보던 화면을 그대로 그린다.
 * 화면을 연 뒤에 보낸 요청만 본다 — 예전에 숨긴/나간 대화를 다시 연 경우는 그 안내가 맞다.
 * 실패(400·409·500)는 보지 않는다 — 토스트를 띄우고 이 화면에 머무는 흐름은 그대로다.
 */
export function useDepartingConversation(conversationId: number | undefined): boolean {
  // KeyedByParam 이 대화마다 다시 마운트하므로 이 값은 「이 대화 화면을 연 시각」이다.
  const [enteredAt] = useState(() => Date.now())
  const departures = useMutationState({
    filters: {
      mutationKey: messagingKeys.dmDeparture(),
      predicate: (m) =>
        conversationId != null &&
        m.state.variables === conversationId &&
        m.state.submittedAt >= enteredAt &&
        (m.state.status === 'pending' || m.state.status === 'success'),
    },
    select: (m) => m.mutationId,
  })
  return departures.length > 0
}
