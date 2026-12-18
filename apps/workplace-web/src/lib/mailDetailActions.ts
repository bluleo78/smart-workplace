// 데스크톱 메일 상세 동작 줄(WP-2278) — 어떤 동작을 줄에 바로 두고 어떤 동작을 「더보기」 메뉴로 넣을지 정한다.
// 단추가 열 개를 넘어 상세 머리가 두세 줄로 불어나던 것을, 자주 쓰는 다섯 개만 밖에 두고 나머지를 한 메뉴로 접어 한 줄로 줄이려는 판정이다.
// 화면(MessageDetailPanel)은 늘 있는 답장·전체답장·전달·별표를 고정으로 그리고, 밖의 삭제/되살리기 여부와 더보기 항목·순서는
// 이 결과를 따른다 — 더보기 순서를 바꾸려면 여기 한 곳만 고친다.

/** 동작 하나의 이름 — 화면이 이름마다 단추·메뉴 항목을 그린다. */
export type MailDetailActionId =
  | 'reply'
  | 'replyAll'
  | 'forward'
  | 'flag'
  | 'trash'
  | 'restore'
  | 'markUnread'
  | 'archive'
  | 'move'
  | 'category'
  | 'zoom'
  | 'aiReplyDraft'
  | 'aiIssue'
  | 'permanentDelete'

/** 지금 이 메일·보기에서 쓸 수 있는 동작 — 보낸편지함·휴지통·AI 꺼짐에 따라 달라진다. */
export interface MailDetailActionAvail {
  archive: boolean
  move: boolean
  trash: boolean
  restore: boolean
  permanentDelete: boolean
  /** 분류 바꾸기(onChangeCategory 가 있을 때). */
  category: boolean
  /** 본문 확대(본문이 있고 확대 막대가 닫혀 있을 때). */
  zoom: boolean
  /** AI 답장 초안·AI 이슈 생성(비서가 있고 AI 사용 계정일 때). */
  ai: boolean
}

/**
 * 동작을 줄 밖(바로 누르는 단추)과 더보기 메뉴로 나눈다. 밖은 답장·전체답장·전달·별표 + 삭제(휴지통 보기는 되살리기),
 * 더보기는 안 읽음·보관·옮기기·분류·본문 확대·AI 두 개·완전히 삭제 순서다. 못 쓰는 동작은 뺀다(안 읽음·답장류·별표는 늘 있다).
 */
export function splitMailDetailActions(avail: MailDetailActionAvail): { outside: MailDetailActionId[]; more: MailDetailActionId[] } {
  const outside: MailDetailActionId[] = ['reply', 'replyAll', 'forward', 'flag']
  if (avail.trash) outside.push('trash')
  if (avail.restore) outside.push('restore')
  const more: MailDetailActionId[] = ['markUnread']
  if (avail.archive) more.push('archive')
  if (avail.move) more.push('move')
  if (avail.category) more.push('category')
  if (avail.zoom) more.push('zoom')
  if (avail.ai) more.push('aiReplyDraft', 'aiIssue')
  if (avail.permanentDelete) more.push('permanentDelete')
  return { outside, more }
}
