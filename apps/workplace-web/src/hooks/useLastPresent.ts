// 확인 창이 닫히는 동안 문구를 지키는 훅(WP-3479) — 대상 상태는 닫는 순간 null 이 되지만 창은 닫힘 애니메이션 동안 남아 있다.
import { useState } from 'react'

/**
 * value 가 null 이 아니면 그 값, null 이면 마지막으로 null 이 아니었던 값(없었으면 null).
 * 돌려준 값은 그리기에만 쓴다 — 열림 여부와 확인 처리기는 살아 있는 상태를 봐야 닫힌 뒤의 누름이 아무것도 하지 않는다.
 * 렌더 중 상태 갱신(useResetOnChange 와 같은 방식)이라 새 대상은 첫 렌더부터 보인다.
 * value 는 참조가 안정적이어야 한다 — 매 렌더 새 객체를 넘기면 렌더가 끝나지 않는다.
 */
export function useLastPresent<T>(value: T | null): T | null {
  const [last, setLast] = useState<T | null>(value)
  if (value !== null && value !== last) setLast(() => value)
  return value ?? last
}
