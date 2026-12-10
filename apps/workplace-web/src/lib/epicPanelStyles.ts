// 에픽 패널 항목 공용 스타일(WP-2641) — 진행 중 항목(EpicItemButton)과 「종료된 에픽」 구역이 같은 키 줄·↗ 링크 자리를 쓴다.

/**
 * 제목 위 에픽 키 한 줄 — 번호로 상위 에픽을 지정할 때 에픽을 열지 않고 확인하게 한다(VOC WPV-148).
 * pl-4 = 색점 8px + gap-2 8px 로 제목 시작 x 에 맞춘다. 긴 키는 잘라 제목 줄 배치를 밀지 않는다.
 * font-normal — 선택 행 버튼의 font-semibold(SELECTED_ROW_CLASS)가 키 줄까지 굵게 하지 않게 한다(WP-2641 리뷰 후속).
 */
export const EPIC_KEY_LINE_CLASS = 'block truncate pl-4 text-xs font-normal text-muted-foreground tabular-nums';

/**
 * ↗ 상세 링크(행 위에 겹친 absolute) — 평소 투명·포인터 무시, hover·키보드 포커스(group-kbd)·터치 기기에서 보인다.
 * top-5 = 행 위 여백(py-1.5) 위에 키 줄(text-xs 줄 높이 16px)을 더한 만큼 내려 제목·개수 줄 높이에 세운다 —
 * EPIC_KEY_LINE_CLASS 의 줄 높이를 바꾸면 이 값도 함께 바꾼다.
 * 터치에선 ::after 로 사방 10px 넓혀 보이는 24px 를 터치 영역 44px 로 맞춘다(레이아웃 그대로).
 */
export const EPIC_OPEN_LINK_CLASS =
  "pointer-events-none absolute right-1 top-5 flex size-6 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover:pointer-events-auto group-hover:opacity-100 group-kbd:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5 pointer-coarse:after:content-['']";
