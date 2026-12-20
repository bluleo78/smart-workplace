// 메일 목록 행 hover 단추 공통 클래스 — 받은편지함(MailInboxPage)과 임시보관함(MailDraftsList)이 같은 모양을 쓰도록 한 곳에 둔다(WP-2624).

/**
 * 행 hover 아이콘 버튼 공통 모양 — 읽음 전환 버튼과 같은 크기·테두리.
 * WP-3102: 24px → 32px(size-8) 최소 타깃. 행 높이는 음수 여백으로 흡수해 그대로 둔다.
 * 늘린 8px 는 모두 위쪽(-mt-2, 행 위 여백 쪽)으로 — 아래로 넘으면 아래 줄(제목) 윗부분을 덮어 제목을 눌러도 메일이 열리지 않았다(리뷰 지적, 2차에서
 * 아래 2px 도 없앰). pt-2 로 아이콘은 글줄 가운데에 둔다.
 */
export const ROW_ICON_BUTTON_CLASS =
  'inline-flex size-8 -mt-2 pt-2 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40'

/**
 * 행 hover 단추 묶음 span 의 클래스 — 평소엔 폭 0 으로 접어 자리를 차지하지 않고, hover·키보드 포커스·메뉴 열림 때만 펼친다.
 * display 가 아니라 폭으로 접어 탭 순서에 남는다. 터치(coarse)에선 숨은 채 탭이 닿지 않게 pointer-events 를 끈다(WP-237).
 * 행 루트에 `group` 클래스가 있어야 group-hover 가 동작한다.
 * WP-3102: 안의 단추(ROW_ICON_BUTTON_CLASS)가 32px 에 위로 8px 넘쳐, 이 묶음이 overflow-hidden 으로 잘라내지 않게
 * pt-2 로 32px 높이를 같은 쪽으로 만들어 단추를 담고, -mt-3.5·-mb-0.5 로 행 높이에는 16px 만 잡히게 한다
 * (폭 0 이라도 높이는 있어 덜 줄이면 임시보관함 행이 늘었다).
 */
export const ROW_HOVER_ACTIONS_CLASS =
  '-mt-3.5 -mb-0.5 flex w-0 shrink-0 items-center gap-1 overflow-hidden pt-2 opacity-0 group-hover:w-auto group-hover:opacity-100 focus-within:w-auto focus-within:opacity-100 has-[[data-state=open]]:w-auto has-[[data-state=open]]:opacity-100 pointer-coarse:pointer-events-none'

/**
 * 받은편지함 행용 묶음 — 첫 줄이 별표·읽음 전환 단추(ROW_ICON_BUTTON_CLASS, 순높이 24px)로 24px 높이라, 묶음도 순높이 24px(-mt-2 만)로 둬
 * 안의 단추 윗선이 읽음 전환 단추와 같다(위 임시보관함용은 줄이 16px 라 -mt-3.5·-mb-0.5 로 16px 만 잡는다 — 그대로 쓰면 이동 단추가 2px 높게 떴다, 후속 리뷰 지적).
 */
export const ROW_HOVER_ACTIONS_INBOX_CLASS =
  '-mt-2 flex w-0 shrink-0 items-center gap-1 overflow-hidden pt-2 opacity-0 group-hover:w-auto group-hover:opacity-100 focus-within:w-auto focus-within:opacity-100 has-[[data-state=open]]:w-auto has-[[data-state=open]]:opacity-100 pointer-coarse:pointer-events-none'
