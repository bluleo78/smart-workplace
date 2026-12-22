// 미읽음 구분선 — "여기까지 읽음" 경계에 삽입. DateDivider 패턴 미러(좌우 선 + 중앙 라벨).
// id 는 진입 시 스크롤 앵커(chatEntryAnchor → useStickToBottom, center 정렬)로 쓰인다.
// WP-3164: 메시지 목록(role=list)의 직계 자식이므로 listitem 으로 읽히고, 라벨 글자는 그대로 읽히니 aria-label 은 두지 않는다.
// 강조를 위해 destructive 시맨틱 컬러 사용(날짜선과 시각 구분).

import { UNREAD_DIVIDER_ANCHOR_ID } from '@/lib/chatEntryAnchor'

export function UnreadDivider() {
  return (
    <div
      id={UNREAD_DIVIDER_ANCHOR_ID}
      className="flex items-center gap-2 py-1"
      data-testid="unread-divider"
      role="listitem"
    >
      <div className="flex-1 border-t border-destructive/50" aria-hidden="true" />
      <span className="text-xs font-semibold text-destructive">여기까지 읽음</span>
      <div className="flex-1 border-t border-destructive/50" aria-hidden="true" />
    </div>
  )
}
