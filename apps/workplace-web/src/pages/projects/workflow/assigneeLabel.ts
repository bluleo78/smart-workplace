/**
 * 지금 노드 담당 표시 글 — 담당이 빈 배열이면 「담당 없음」, 아니면 이름을 쉼표로 잇는다.
 * 라벨·유형으로 시작한 실행은 역할 구성원이 이슈 담당이 될 때까지 담당이 비어 있을 수 있다(WP-2186).
 */
export function assigneeLabel(assignees: { name: string }[]): string {
  return assignees.length === 0 ? '담당 없음' : assignees.map((a) => a.name).join(', ')
}

/** 배너의 담당 줄 — 빈 담당이면 「담당 없음」, 아니면 「담당: 이름들」. 배너 두 곳이 같은 규칙을 쓰게 한 곳에 둔다. */
export function assigneeLine(assignees: { name: string }[]): string {
  return assignees.length === 0 ? assigneeLabel(assignees) : `담당: ${assigneeLabel(assignees)}`
}
