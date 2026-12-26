// 노트 「최근」·「즐겨찾기」 목록이 함께 쓰는 표 열과 접는 규칙. 폭 기준(44rem)은 이 파일에만 적는다 — 어긋나면 같은 정보가 두 번 보이거나 사라진다.

/**
 * 표 열 — 제목(남는 폭) · 공간 · 때 · 별 · ⋯. 목록 폭(@container)이 44rem 미만이면 제목 칸과 별·⋯ 만 두고
 * 공간·때는 제목 칸 안 둘째·셋째 줄로 접어 가로로 넘치지 않게 한다.
 * 창 폭이 아니라 목록 폭을 보는 이유(WP-3654) — 도움말·AI 패널이 열리면 창은 넓어도 목록이 좁아져 제목 칸이 0px 이 된다.
 * 44rem 의 근거 — 고정 폭 칸 25rem + 칸 사이 3rem + 좌우 여백 2rem 을 빼고도 제목 칸에 14rem 이 남는다.
 */
export const WIKI_ROW_GRID =
  'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-6 gap-y-2 @min-[44rem]:grid-cols-[minmax(0,1fr)_9rem_12rem_2rem_2rem] @min-[44rem]:gap-3'

/** 목록이 넓을 때만 보이는 머리 줄 — WIKI_ROW_GRID 의 grid 를 이기도록 그 뒤에 둔다(cn 이 뒤엣것을 남긴다). */
export const WIKI_WIDE_HEADER = 'hidden @min-[44rem]:grid'

/** 목록이 넓을 때만 보이는 칸(공간·때). */
export const WIKI_WIDE_CELL = 'hidden @min-[44rem]:block'

/** 목록이 좁을 때만 보이는 줄 — 넓으면 제 칸이 따로 있는 정보. */
export const WIKI_NARROW_ONLY = '@min-[44rem]:hidden'
