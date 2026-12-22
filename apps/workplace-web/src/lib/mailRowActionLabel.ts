/**
 * WP-3162 메일 목록 행 액션 단추의 접근 가능한 이름 규칙.
 * 행마다 같은 이름(「보관」·「별표」…)의 단추가 반복되면 스크린리더가 어느 메일의 단추인지 가를 수 없어,
 * 이름을 `<동작>: <보낸 사람> <제목>` 으로 만든다. 툴팁(title)은 짧은 동작어 그대로 둔다.
 */

/** 행 맥락 글 — 체크박스 이름(`<보낸 사람> <제목> 메일 선택`)과 같은 `<보낸 사람> <제목>`. */
export function mailRowContext(fromLabel: string, subject: string): string {
  return `${fromLabel} ${subject}`
}

/** 단추 이름 — 동작어 뒤에 행 맥락을 붙인다. */
export function mailRowActionLabel(action: string, context: string): string {
  return `${action}: ${context}`
}
