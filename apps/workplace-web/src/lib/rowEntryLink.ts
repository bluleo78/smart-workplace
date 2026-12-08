// 클릭 가능한 표 행의 진입점(칸 안 이름 링크·액션 버튼) 클래스 — WP-2529.
// 행(<tr>)은 마우스 클릭만 받고, 키보드·낭독기 진입점은 칸 안 링크/버튼이 맡는다(RoleListPage WP-1555 와 같은 방식).
// 포커스 링 규칙(§2.8 ≥2px)을 한곳에 두어 여러 표가 어긋나지 않게 한다. 부모가 overflow:hidden(truncate)이면
// box-shadow 링이 잘리므로 truncate 는 링크 자신에 둔다.
export const ROW_ENTRY_LINK_CLASS =
  'rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
