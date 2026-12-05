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

/**
 * macOS Chrome 의 한글 마지막 글자 확정 순서 — 조합 Enter(229, isComposing) → compositionend → 조합 아닌 꼬리 Enter(13)를
 * 고정 시각 1000/1010/1020 으로 넣는다(꼬리 Enter 무시 창 안). 훅은 이 꼬리 Enter 를 무시해야 한다.
 */
export function fireImeTrailingEnter(node: Element, data: string) {
  fireAtTimeStamp(node, new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true, cancelable: true }), 1000)
  fireAtTimeStamp(node, new CompositionEvent('compositionend', { data, bubbles: true }), 1010)
  fireAtTimeStamp(node, new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }), 1020)
}

/** 무시 창을 한참 지난 시각(5000)의 진짜 Enter — fireImeTrailingEnter 뒤에 넣어 이벤트가 실제로 닿는지 가르는 반증으로 쓴다. */
export function fireEnterAfterImeWindow(node: Element) {
  fireAtTimeStamp(node, new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }), 5000)
}
