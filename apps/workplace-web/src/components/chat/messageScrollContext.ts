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
 *        지금 위치를 읽어, 같은 프레임에 사용자가 막 움직인 위치도 놓치지 않는다.
 * restore — 붙은 커밋의 레이아웃 이펙트에서 그 행이 밀린 만큼 scrollTop 을 더한다. save 없이 부르면 아무것도 하지 않는다.
 */
export interface ScrollDistanceKeeper {
  save: () => void
  restore: () => void
}

const noop = () => {}
const NOOP_KEEPER: ScrollDistanceKeeper = { save: noop, restore: noop }

export const MessageScrollContext = createContext<ScrollDistanceKeeper>(NOOP_KEEPER)

/** 가장 가까운 메시지 스크롤 영역의 위치 지키기 — 영역 밖(스레드 칸 등)이면 아무것도 하지 않는다. */
export function useScrollDistanceKeeper(): ScrollDistanceKeeper {
  return useContext(MessageScrollContext)
}
