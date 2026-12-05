// 테스트 공용 — 한글 IME 합성 이벤트(keydown·compositionend)를 고정 timeStamp 로 넣는 도우미.
import { act } from '@testing-library/react'

/**
 * 이벤트 하나를 고정 timeStamp 로 넣는다 — 훅의 100ms 꼬리 판정 창(IME_TRAILING_ENTER_MS)에 실행 속도가 기대지 않게(WP-1928 리뷰 후속 ①, #1696).
 * 간격 10ms(1000 → 1010 → 1020)는 그 창 안이다. dispatch 는 act 로 감싸 React 상태 갱신이 끝난 뒤 돌아온다.
 */
export function fireAtTimeStamp(node: Element, event: Event, timeStamp: number) {
  Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  act(() => {
    node.dispatchEvent(event)
  })
}
