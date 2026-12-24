// 확인 창이 닫히는 동안 문구를 지키는 훅(WP-3479) — 대상 상태는 닫는 순간 null 이 되지만 창은 닫힘 애니메이션 동안 남아 있다.
import { useState } from 'react'

/**
 * value 가 null 이 아니면 그 값, null 이면 마지막으로 null 이 아니었던 값(없었으면 null).
 * 돌려준 값은 그리기에만 쓴다 — 열림 여부와 확인 처리기는 살아 있는 상태를 봐야 닫힌 뒤의 누름이 아무것도 하지 않는다.
 * 렌더 중 상태 갱신(useResetOnChange 와 같은 방식)이라 새 대상은 첫 렌더부터 보인다.
 * value 는 참조가 안정적이어야 한다 — 매 렌더 새 객체를 넘기면 렌더가 끝나지 않는다.
 */
export function useLastPresent<T>(value: T | null): T | null {
  return useValueWhileOpen(value, value !== null)
}

/**
 * 열려 있는 동안은 살아 있는 값을 쓰고, 닫히면 마지막으로 보인 값을 굳힌다(WP-3479).
 * useLastPresent 와 달리 「비어 있음」도 굳힌다 — 닫히는 창에 늦게 온 안내가 새로 나타나지 않는다.
 * value 는 렌더 사이에 참조가 같아야 한다(원시값·상태·조회 결과).
 */
export function useValueWhileOpen<T>(value: T, open: boolean): T {
  const [held, setHeld] = useState(() => value)
  if (open && !Object.is(held, value)) setHeld(() => value)
  return open ? value : held
}
