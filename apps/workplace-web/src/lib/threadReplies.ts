// 스레드 답글 캐시의 표시 규칙 (WP-3678). 답글은 오래된 것부터 쪽으로 받고, 보낸 답글·실시간 답글은 받아 둔 쪽에 끼워져
// 쪽을 그대로 이으면 순서가 어긋나거나 같은 답글이 두 번 보일 수 있다.
import type { MessageResponse } from '../types/messaging'
import { parseUtcDate } from './formatters'

/** 받은 쪽들을 화면 순서(오래된→최신)로 합친다. */
export function orderThreadReplies(pages: { items: MessageResponse[] }[]): MessageResponse[] {
  // 같은 id 는 한 번만 — 뒤쪽 쪽의 것이 앞의 것을 덮는다.
  const byId = new Map<number, MessageResponse>()
  for (const page of pages) for (const m of page.items) byId.set(m.id, m)
  return [...byId.values()].sort((a, b) => {
    // 보내는 중(음수 id) 답글은 맨 끝에, 서로는 받은 순서대로(정렬이 안정적이라 0 이면 그대로다).
    if (a.id < 0 || b.id < 0) return Number(a.id < 0) - Number(b.id < 0)
    return parseUtcDate(a.createdAt).getTime() - parseUtcDate(b.createdAt).getTime() || a.id - b.id
  })
}
