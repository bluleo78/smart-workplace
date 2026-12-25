/**
 * 일정 삭제 확인창의 data-testid — 페이지(AlertDialogContent)와 아래 판정이 같은 값을 쓰도록 한 곳에 둔다.
 * 닫힘 뒤 일정 초점을 다시 돌려주는 계기(onCloseAutoFocus)를 가진 대화상자는 이 확인창과 일정 수정 창(아래) 두 곳뿐이라
 * (새 일정 창은 test id 만 같고 계기가 없지만, 여는 키·포인터 입력이 기억을 먼저 비운다), 다른 확인창(캘린더 삭제·끌어 옮긴 회차 범위)
 * 안의 초점까지 기억을 붙들면 돌려줄 계기 없이 기억만 남아 뒤늦은 재조회가 낡은 칸으로 초점을 끌어갈 수 있다(WP-2874).
 */
export const CONFIRM_DELETE_DIALOG_TESTID = 'calendar-confirm-delete-dialog'

/** 일정 창의 data-testid — EventDialog 와 아래 판정이 같은 값을 쓴다. 단일→반복 저장 뒤 닫힘이 초점 복귀 계기다(WP-3559). */
export const EVENT_DIALOG_TESTID = 'calendar-event-dialog'

/**
 * 캘린더 초점 복귀(WP-2606) 보조 판정 (WP-2874).
 *
 * 초점이 아직 떨어지지 않은(activeElement 가 연결된 body 아닌 요소) 상황에서
 * 복귀 기억(pendingRestore)을 유지할지 정한다.
 *
 * 유지하는 경우:
 *  - active 가 우리가 준 요소(given) — 목록 갱신으로 사라질 때까지 지켜본다.
 *  - active 가 일정 삭제 확인창이나 일정 창 안 — Radix 대화상자는 퇴장 애니메이션 동안 초점을 쥐고 있다가
 *    언마운트되며 body 로 떨어뜨리므로, 이때 기억을 비우면 복귀할 곳을 잃는다.
 * 그 밖(사용자가 옮겼거나 칩이 그대로 남음)은 유지하지 않는다.
 */
export function keepPendingWhileFocused(active: Element | null, given: HTMLElement | null): boolean {
  if (!active) return false
  if (active === given) return true
  return active.closest(`[data-testid="${CONFIRM_DELETE_DIALOG_TESTID}"], [data-testid="${EVENT_DIALOG_TESTID}"]`) !== null
}
