// 노트 「최근」·「즐겨찾기」 목록이 함께 쓰는 제목 아래 경로 줄.

/**
 * 제목 아래 경로 줄을 공간 구간(prefix)과 상위 구간(rest)으로 가른다(WP-2699) —
 * 넓은 폭에서는 별도의 「공간」 칸이 공간 이름을 보여 주므로 prefix 를 감추고 rest 만,
 * 좁은 폭에서는 prefix 를 덧붙여 그대로 「공간 › 상위 › 부모」를 그린다.
 */
export function wikiPathLine({ spaceName, ancestorTitles }: { spaceName: string; ancestorTitles: string[] }): {
  prefix: string
  rest: string
} {
  // 공간 구간 — 조상이 이어 붙을 자리(›)까지 포함해 rest 와 맞물리게 한다.
  const prefix = ancestorTitles.length ? `${spaceName} › ` : spaceName
  const rest = ancestorTitles.join(' › ')
  return { prefix, rest }
}
