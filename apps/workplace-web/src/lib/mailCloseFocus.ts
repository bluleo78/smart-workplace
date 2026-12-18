import type { MailView } from './mailView'

/**
 * 닫힘 초점 예약이 속한 보기 키 (WP-3019).
 * 분류 탭(전체·업무·분류)은 같은 받은편지함 목록을 거르기만 하고 상세를 닫을 때 탭이 붙으며 바뀌므로 한 키로 묶고,
 * 서버 폴더·별표 등 다른 보기는 목록이 달라지므로 종류·폴더별로 나눈다.
 */
export function closeFocusViewKey(view: Pick<MailView, 'kind' | 'folderId'>): string {
  if (view.kind === 'all' || view.kind === 'category' || view.kind === 'work') return 'inbox'
  return `${view.kind}:${view.folderId ?? ''}`
}

/**
 * 메일 상세가 닫힌 뒤 초점을 받을 목록 행 id 를 정한다 (WP-3019).
 *
 * 상세를 닫으면 초점이 사라진 단추에서 body 로 떨어지므로, 키보드·스크린리더 사용자가
 * 목록 위치를 잃지 않게 알맞은 행으로 이어 주기 위한 순수 규칙이다.
 *
 * @param order    지금 목록에 보이는 메일 id 순서
 * @param closedId 닫힌 상세의 메일 id
 * @param removed  목록에서 빠지는 동작인가(보관·옮기기·삭제 true, 안 읽음 false — 행이 남는다)
 * @returns 초점을 줄 행 id. null 이면 호출 쪽이 목록 영역 → 빈 상태 순으로 대체한다.
 */
export function pickCloseFocusRowId(
  order: readonly number[],
  closedId: number,
  removed: boolean,
): number | null {
  const index = order.indexOf(closedId)
  // 목록 순서에 없는 메일(펼친 대화 메일 등)은 이어 줄 행이 없다.
  if (index < 0) return null
  if (!removed) return closedId
  // 빠진 자리를 이어받는 다음 행, 마지막이면 앞 행, 하나뿐이면 없음.
  return order[index + 1] ?? order[index - 1] ?? null
}
