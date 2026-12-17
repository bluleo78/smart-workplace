// 메일 목록 대화 묶음 판정(WP-2982) — 「목록 보기」가 「대화로 묶기」일 때 어느 보기에서 묶어 받을지, 어느 행이 묶음 행인지,
// 묶음 행의 보낸 사람 자리에 쓸 참여자 글, 목록이 새로 고쳐질 때 펼침 상태를 남은 행으로 줄이는 것을 정한다.
import type { EmailMessageSummary, MailConversationParticipant } from '@/types/mailMessage'
import type { MailListView } from '@/types/mailSettings'

/**
 * 목록을 view=conversation 으로 받을지.
 * 별표 모아 보기(여러 메일함의 별표 메일)·휴지통(지운 메일 하나하나를 되살린다)·검색(맞는 메일 하나하나가 결과)은
 * 대화로 묶으면 뜻이 흐려져 「대화로 묶기」여도 한 통씩 받는다.
 */
export function shouldGroup(listView: MailListView, opts: { flaggedView: boolean; trashView: boolean; search: string }): boolean {
  return listView === 'CONVERSATION' && !opts.flaggedView && !opts.trashView && opts.search === ''
}

/** 묶음 행인가 — 대화에 2통 이상 있을 때만 묶음으로 보인다(1통짜리 대화는 보통 행과 같다). */
export function isConversationRow(m: EmailMessageSummary): boolean {
  return (m.conversation?.messageCount ?? 0) >= 2
}

/**
 * 대화 기준 안 읽음 — 묶음 행은 대화에 안 읽은 메일이 있는지(conversation.unread), 그 값이 없으면(보통 행·옛 서버) 이 메일의 읽음으로 정한다.
 * 읽음 전환 방향·메뉴 글자·굵게 표시가 모두 같은 규칙을 쓰게 한 곳에 둔다.
 */
export function conversationUnread(m: EmailMessageSummary): boolean {
  return m.conversation?.unread ?? !m.seen
}

/**
 * 묶음 행 보낸 사람 자리 글 — 참여자를 서버 순서대로 「, 」로 잇는다. 이름이 없으면 주소, 내 주소는 「나」.
 * 내 주소가 여럿(별칭)이어도 「나」는 한 번만 쓴다.
 */
export function participantLabel(ps: MailConversationParticipant[]): string {
  const out: string[] = []
  let meAdded = false
  for (const p of ps) {
    if (p.me) {
      if (meAdded) continue
      meAdded = true
      out.push('나')
    } else {
      out.push(p.name || p.address)
    }
  }
  return out.join(', ')
}

/**
 * 펼친 묶음 집합을 지금 목록에 남은 대표 id 로 줄인다 — 새로 고침(60초 폴링 등)으로 대표가 바뀌거나 사라지면 그 펼침을 버린다.
 * 빠진 것이 없으면 같은 집합을 그대로 돌려준다(렌더 중 상태 맞추기가 같은 값으로 끝없이 돌지 않게).
 */
export function pruneExpanded(expanded: Set<number>, rowIds: ReadonlySet<number>): Set<number> {
  if (expanded.size === 0) return expanded
  const kept = [...expanded].filter((id) => rowIds.has(id))
  return kept.length === expanded.size ? expanded : new Set(kept)
}

/**
 * 고른 행 id 를 실제로 처리할 메일 id 로 푼다(WP-2982 대화 단위 작업) — 묶음 행 id 는 그 대화의 지금 메일함 메일 전부(folderMessageIds)로,
 * 보통 행·목록에 없는 id 는 그대로. 고른 순서를 지키고 겹치는 id 는 처음 나온 자리에 한 번만 둔다(Shift 범위 선택에 같은 메일이 두 번 들지 않게).
 * 서버가 id 를 상한까지만 준 묶음(folderMessageTruncated)이 하나라도 들면 truncated — 부른 쪽이 「일부만 처리됩니다」로 알린다.
 * 선택은 화면의 행 id 로 두고(범위·전체 선택이 보이는 행 순서로 돈다) 실행 직전에만 푼다.
 */
export function expandRowIds(ids: number[], rows: EmailMessageSummary[]): { ids: number[]; truncated: boolean } {
  const byId = new Map(rows.map((m) => [m.id, m]))
  const out = new Set<number>()
  let truncated = false
  for (const id of ids) {
    const row = byId.get(id)
    if (row && isConversationRow(row) && row.conversation) {
      for (const x of row.conversation.folderMessageIds) out.add(x)
      if (row.conversation.folderMessageTruncated) truncated = true
    } else {
      out.add(id)
    }
  }
  return { ids: [...out], truncated }
}

/**
 * 행 하나를 처리할 메일 id 로 푼다 — expandRowIds 의 한 행짜리. 이미 손에 쥔 행이라 목록 전체로 찾기 표를 만들지 않는다.
 * 묶음 행이면 그 대화의 지금 메일함 메일 전부(겹치는 id 는 한 번), 아니면 그 메일 한 통.
 */
export function expandRow(m: EmailMessageSummary): { ids: number[]; truncated: boolean } {
  if (isConversationRow(m) && m.conversation) {
    return { ids: [...new Set(m.conversation.folderMessageIds)], truncated: m.conversation.folderMessageTruncated }
  }
  return { ids: [m.id], truncated: false }
}
