// 메일 목록 행 hover 단추 공통 클래스 — 받은편지함(MailInboxPage)과 임시보관함(MailDraftsList)이 같은 모양을 쓰도록 한 곳에 둔다(WP-2624).

/** 행 hover 아이콘 버튼 공통 모양 — 읽음 전환 버튼과 같은 크기·테두리. */
export const ROW_ICON_BUTTON_CLASS =
  'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40'

/**
 * 행 hover 단추 묶음 span 의 클래스 — 평소엔 폭 0 으로 접어 자리를 차지하지 않고, hover·키보드 포커스·메뉴 열림 때만 펼친다.
 * display 가 아니라 폭으로 접어 탭 순서에 남는다. 터치(coarse)에선 숨은 채 탭이 닿지 않게 pointer-events 를 끈다(WP-237).
 * 행 루트에 `group` 클래스가 있어야 group-hover 가 동작한다.
 */
export const ROW_HOVER_ACTIONS_CLASS =
  'flex w-0 shrink-0 items-center gap-1 overflow-hidden opacity-0 group-hover:w-auto group-hover:opacity-100 focus-within:w-auto focus-within:opacity-100 has-[[data-state=open]]:w-auto has-[[data-state=open]]:opacity-100 pointer-coarse:pointer-events-none'
