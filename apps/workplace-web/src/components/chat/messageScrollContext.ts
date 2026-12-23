// 메시지 스크롤 영역의 「보던 위치 지키기」 컨텍스트(WP-2550 리뷰 후속) — MessageScrollArea 가 주고 MessageList 가 쓴다.
// 무엇을: 행을 나눠 그리는 중(useProgressiveRows) 위로 올려 읽는 사람의 자리를, 위에 붙는 묶음이 밀지 않게 한다.
// iOS Safari 는 overflow-anchor 가 없어 브라우저가 대신 지켜 주지 않는다.
// 왜 컨텍스트: 행을 나눠 그리면(useProgressiveRows) 묶음이 붙는 커밋은 MessageList 만 다시 그려 스크롤 영역의 레이아웃 이펙트가
// 돌지 않는다. 묶음이 붙은 바로 그 커밋(페인트 전)에 MessageList 의 레이아웃 이펙트가 되돌려야 화면이 밀리지 않는다.
// 컴포넌트 파일과 나눈 이유: 컴포넌트 파일이 훅·컨텍스트를 함께 내보내면 Fast Refresh 가 깨진다(react-refresh/only-export-components).
import { createContext, useContext } from 'react'

/**
 * 위쪽에 행을 붙일 때 보던 위치를 지키는 한 쌍.
 * save — 붙이기 직전(묶음의 setState 바로 전) 지금 맨 위 행(붙을 자리 바로 아래)의 화면 위치를 잰다. 스크롤 이벤트를 기다리지 않고
 *        지금 위치를 읽어, 같은 프레임에 사용자가 막 움직인 위치도 놓치지 않는다. anchor 를 주면 맨 위 행 대신 그 행을 잰다
 *        (WP-3282 — 중간의 행을 접고 펼칠 때는 화면에 보이는 행이 기준이어야 한다).
 * restore — 붙은 커밋의 레이아웃 이펙트에서 그 행이 밀린 만큼 scrollTop 을 더한다. save 없이 부르면 아무것도 하지 않는다.
 * resync — 행 높이를 바꾼 커밋 뒤 다른 곳으로 옮기기 직전에 부른다(WP-3282). 하단 고정의 판정 기준을 지금 위치·높이로 맞춰,
 *        옮기는 스크롤이 「바닥에 붙은 채 내용이 자란 것」으로 읽혀 되돌려지지 않게 한다.
 * underfilled — 지금 그려진 행이 스크롤 영역을 못 채우는가(WP-3214). 못 채우면 scrollTop 0 이라 Chromium 이 앵커링을 안 해,
 *        나중에 위에 붙는 묶음의 수동 보정이 레이아웃 시프트로 잡힌다 — 페인트 전에 더 그려 영역을 넘기게 하는 판정이다.
 *        영역 밖(NOOP)·영역을 못 찾음·숨겨져 높이가 0 이면 잴 수 없어 null — 부르는 쪽은 null 을 「찼다」로 보지 않는다(WP-3214 리뷰 후속).
 *        node — 부르는 쪽(목록)이 자기 DOM 노드를 넘긴다. 영역과 같은 커밋에 처음 마운트될 때(캐시된 채널로 앱 안 이동)는 자식의
 *        레이아웃 이펙트가 부모 영역 div 의 ref 부착보다 먼저 돌아 영역 ref 가 아직 비어 있다 — 노드의 조상에서 영역을 찾아 쓴다.
 */
export interface ScrollDistanceKeeper {
  save: (anchor?: Element | null) => void
  restore: () => void
  resync: () => void
  underfilled: (node?: Element | null) => boolean | null
}

const noop = () => {}
const NOOP_KEEPER: ScrollDistanceKeeper = { save: noop, restore: noop, resync: noop, underfilled: () => null }

export const MessageScrollContext = createContext<ScrollDistanceKeeper>(NOOP_KEEPER)

/** 가장 가까운 메시지 스크롤 영역의 위치 지키기 — 영역 밖(스레드 칸 등)이면 아무것도 하지 않는다. */
export function useScrollDistanceKeeper(): ScrollDistanceKeeper {
  return useContext(MessageScrollContext)
}
