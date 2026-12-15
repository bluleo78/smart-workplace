/**
 * 일정 삭제 확인창의 data-testid — 페이지(AlertDialogContent)와 아래 판정이 같은 값을 쓰도록 한 곳에 둔다.
 * 닫힘 뒤 초점을 다시 돌려주는 계기(onCloseAutoFocus)를 가진 확인창은 이것뿐이라, 다른 확인창(캘린더 삭제·끌어 옮긴 회차 범위)
 * 안의 초점까지 기억을 붙들면 돌려줄 계기 없이 기억만 남아 뒤늦은 재조회가 낡은 칸으로 초점을 끌어갈 수 있다(WP-2874).
 */
export const CONFIRM_DELETE_DIALOG_TESTID = 'calendar-confirm-delete-dialog'

/**
 * 캘린더 초점 복귀(WP-2606) 보조 판정 (WP-2874).
 *
 * 초점이 아직 떨어지지 않은(activeElement 가 연결된 body 아닌 요소) 상황에서
 * 복귀 기억(pendingRestore)을 유지할지 정한다.
 *
 * 유지하는 경우:
 *  - active 가 우리가 준 요소(given) — 목록 갱신으로 사라질 때까지 지켜본다.
 *  - active 가 일정 삭제 확인창 안 — Radix 확인창은 퇴장 애니메이션 동안 초점을 쥐고 있다가
 *    언마운트되며 body 로 떨어뜨리므로, 이때 기억을 비우면 복귀할 곳을 잃는다.
 * 그 밖(사용자가 옮겼거나 칩이 그대로 남음)은 유지하지 않는다.
 */
export function keepPendingWhileFocused(active: Element | null, given: HTMLElement | null): boolean {
  if (!active) return false
  if (active === given) return true
  return active.closest(`[data-testid="${CONFIRM_DELETE_DIALOG_TESTID}"]`) !== null
}
