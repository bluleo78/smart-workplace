/**
 * 포커스 링과 채움 사이 틈(ring-offset)의 색 — 컨트롤이 놓인 표면 색을 따른다(WP-3228).
 * 틈을 페이지 바탕(--background) 색으로만 칠하면 카드(--card)·팝오버(--popover) 안에서 바탕과 다른 띠로 보인다
 * (라이트: 0.975 대 흰색, 다크: 0.13 대 팝오버 0.18). 그래서 그 표면 안에 있으면 그 표면 색으로 바꾼다.
 * 팝오버 색(bg-popover)을 쓰는 표면은 팝오버·드롭다운·하위 드롭다운·선택 목록·호버 카드·명령 목록(command)이고, 앱 레일은 불투명 사이드바 색
 * (bg-sidebar, data-surface="sidebar")이다(리뷰 후속). 반투명 사이드바(bg-sidebar/40)는 바탕과 거의 같아 바탕색 틈으로 둔다.
 * 표면이 겹치면(팝오버 안 카드) 가장 가까운 표면이 아니라 CSS 순서로 정해진다 — 그런 화면이 드물고 색 차이도 작다.
 * 문자열 그대로 두어야 Tailwind 가 소스에서 클래스를 찾는다.
 * 손으로 쓴 도우미라 shadcn 생성 폴더(components/ui) 밖 src/lib 에 둔다(WP-3228 리뷰 후속).
 */
export const RING_OFFSET_SURFACE =
  "ring-offset-background in-data-[slot=card]:ring-offset-card in-data-[slot=popover-content]:ring-offset-popover in-data-[slot=dropdown-menu-content]:ring-offset-popover in-data-[slot=dropdown-menu-sub-content]:ring-offset-popover in-data-[slot=select-content]:ring-offset-popover in-data-[slot=hover-card-content]:ring-offset-popover in-data-[slot=command]:ring-offset-popover in-data-[surface=sidebar]:ring-offset-sidebar"

/**
 * 채움 컨트롤의 포커스 틈 전체 — 포커스 때 2px 틈(ring-offset-2) + 놓인 표면 색(WP-3228).
 * 채움색이 링과 같은 계열인 컨트롤(Button default·destructive, 체크된 Checkbox·Switch, destructive Badge 등)이 함께 쓴다 —
 * 틈 두께나 표면 목록을 바꿀 때 여기 한 곳만 고친다. 두 문자열 리터럴로 두어 Tailwind 가 그대로 찾는다.
 */
export const FOCUS_RING_GAP = "focus-visible:ring-offset-2 " + RING_OFFSET_SURFACE
