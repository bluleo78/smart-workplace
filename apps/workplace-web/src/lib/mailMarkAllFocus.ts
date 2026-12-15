/**
 * 메일 「모두 읽음」 확인 창이 닫힐 때 초점을 돌려줄 대상을 고른다 (WP-2872).
 *
 * 왜: 「읽음으로 표시」를 누르면 트리거 단추가 곧바로 disabled 가 되어 Radix 의 기본 초점 복귀가
 * 실패하고 초점이 BODY 로 떨어진다. 그래서 살아 있는 대상을 순서대로 찾는다.
 * 순서: 트리거(disabled 아님) → 「안 읽은 메일만」 토글(disabled 아님) → 목록 스크롤 영역 → 같은 필터 줄의 검색 칸 → null.
 * 검색 칸은 목록이 빈 상태로 바뀌어 스크롤 영역이 없을 때의 마지막 대체다 — 필터 줄이 보이는 한 늘 있다.
 * null 이면 호출부는 아무것도 하지 않는다(필터 줄 미표시).
 * skipTrigger: 「읽음으로 표시」 확인으로 닫힌 경우 — 닫히는 순간엔 트리거가 아직 켜져 있지만 곧
 * isPending 으로 disabled 가 되어 초점이 다시 BODY 로 떨어지므로 트리거를 건너뛴다.
 */
export function pickMarkAllCloseFocus(root: ParentNode, skipTrigger = false): HTMLElement | null {
  // 켜져 있는(disabled 아닌) 요소만 초점을 받을 수 있다 — :not(:disabled) 로 셀렉터에서 거른다.
  const enabled = (testId: string) => root.querySelector<HTMLElement>(`[data-testid="${testId}"]:not(:disabled)`)
  return (
    (skipTrigger ? null : enabled('mail-mark-all-read')) ??
    enabled('mail-unread-toggle') ??
    root.querySelector<HTMLElement>('[data-testid="mail-list-scroll"]') ??
    root.querySelector<HTMLElement>('[data-testid="mail-search"]')
  )
}
