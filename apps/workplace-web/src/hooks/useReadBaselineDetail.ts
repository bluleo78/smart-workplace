import { useState } from 'react'

import type { ChannelResponse } from '@/types/messaging'

// 읽음 기준점(미읽음 구분선·캐치업)에 쓸 채널 상세를 고른다(WP-2453).
// 평소에는 지금 상세(detail)를 그대로 돌려준다 — main 과 같다. 캐시에 남은 옛 상세가 먼저 그려졌다가 다시 받아진
// 새 상세로 바뀌면 새 값을 써야 한다(이미 읽은 메시지가 미읽음으로 다시 보이지 않게).
// 예외는 「이 화면에서 참여」 하나다 — 멤버 창이나 참여 안내(WP-3635)에서 참여에 성공하면 freeze() 를 불러 그때의 비멤버 상세를 얼리고,
// 이 채널에 있는 동안 계속 쓴다. 참여로 바뀐 lastReadMessageId 때문에 방문 도중 구분선·캐치업이 움직이지 않게 하려는 것이다.
// 다른 곳(다른 기기·찾아보기·AI)에서 참여한 것은 freeze() 가 불리지 않아 얼리지 않는다 — 진짜 미읽음을 숨기지 않게.
export function useReadBaselineDetail(detail: ChannelResponse | undefined): {
  markSource: ChannelResponse | undefined
  freeze: () => void
} {
  // 참여 직전에 얼린 비멤버 상세. 다른 채널 상세가 오면 id 가 달라 쓰지 않는다.
  const [frozen, setFrozen] = useState<ChannelResponse | null>(null)
  const markSource = frozen && frozen.id === detail?.id ? frozen : detail
  // 참여 성공 직후 부른다 — 상세가 아직 다시 받아지기 전이라 detail 은 참여 직전의 비멤버 상세다.
  const freeze = () => {
    if (detail && !detail.member) setFrozen(detail)
  }
  return { markSource, freeze }
}
