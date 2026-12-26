/**
 * 드라이브 모아 보기 목록(「최근」·「별표」·「공유받은 항목」)의 접힘 클래스 — 세 화면이 같은 목록 폭에서 함께 접히게 한곳에 둔다(WP-3655).
 * 44rem 의 근거는 DriveRecentView 의 ROW_GRID 주석에 있다. 열 정의(ROW_GRID)는 화면마다 달라 각 파일에 두므로, 폭을 바꾸면 그 셋도 함께 고친다.
 * Tailwind 가 소스에서 읽을 수 있게 완성된 문자열로 쓴다.
 */
/** 표 모양의 머리 줄 — 넓은 목록에서만 보인다. */
export const COLLECTED_HEADER = 'hidden border-b py-2 text-xs text-muted-foreground @min-[44rem]:grid'
/** 넓은 목록에서만 보이는 칸(공간·사람·시각). */
export const COLLECTED_WIDE_CELL = 'hidden truncate @min-[44rem]:block'
/** 좁은 목록에서만 보이는 글 — 숨은 칸을 이름 아래로 접은 줄. */
export const COLLECTED_NARROW_ONLY = '@min-[44rem]:hidden'
/** 행 아이콘 — 12rem 미만(패널을 넓히고 왼쪽 앱 메뉴까지 펼친 경우)에서는 숨겨 이름 자리를 남긴다. */
export const COLLECTED_ROW_ICON = 'h-8 w-8 shrink-0 p-1 @max-[12rem]:hidden'
