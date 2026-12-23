// 메시지 행으로 가기(WP-3282) — 채널·DM 의 긴 목록은 먼 행을 껍데기로 접으므로, 주변을 먼저 펼쳐야 대상이
// 제 높이로 가운데에 온다. 링크 이동 강조와 캐치업의 「원문 보기·최신으로」가 함께 쓴다.
import { MESSAGE_ROW_REVEAL_EVENT, type MessageRowRevealDetail } from '@/lib/messageRowWindow'
import { scrollIntoViewCentered } from '@/lib/scrollIntoViewCentered'

/**
 * 행을 가운데로 옮긴다. 창이 켜진 목록이면 주변을 펼친 뒤 바로 간다 — 펼쳐진 행이어도 부드럽게 가면 그동안 위쪽 접힌 행이
 * 펼쳐지며 목표가 어긋난다. 창이 꺼진 목록이면 접힌 행이 없으니 부드럽게(움직임 줄이기면 바로).
 */
export function revealMessageRow(row: HTMLElement): void {
  const event = new CustomEvent<MessageRowRevealDetail>(MESSAGE_ROW_REVEAL_EVENT, {
    bubbles: true,
    cancelable: true,
    detail: {
      messageId: Number(row.dataset.messageId),
      onReady: () => row.scrollIntoView({ block: 'center', behavior: 'auto' }),
    },
  })
  // 창이 켜진 목록이 받으면(preventDefault) 펼친 커밋 뒤 onReady 를 부른다. 아무도 받지 않으면 여기서 옮긴다.
  if (row.dispatchEvent(event)) scrollIntoViewCentered(row)
}

/** 캐치업 카드의 「원문 보기·최신으로」 — 화면에 있는 그 메시지 행으로 간다. 행이 없으면 아무것도 하지 않는다. */
export function revealMessageById(messageId: number): void {
  const row = document.querySelector<HTMLElement>(`[data-testid="message-${messageId}"]`)
  if (row) revealMessageRow(row)
}
