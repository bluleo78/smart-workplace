// mailRowBadges — 메일 목록 행의 배지 줄에 무엇이 보이는가(WP-3280). 행(MailMessageRow)과 어림 높이(mailRowHeight)가 같은 판정을 쓴다.
import { isNeedsReply } from '@/lib/mailNeedsReply'
import type { EmailMessageSummary, MailCategory } from '@/types/mailMessage'

/** 보기에 따라 달라지는 배지 조건. */
export type MailRowBadgeView = {
  /** AI 분류·답장필요 배지를 보이는가. */
  aiSignalsVisible: boolean
  /** 지금 보는 분류 보기의 분류 — 같은 분류 배지는 숨긴다(WP-1348). */
  viewCategory: MailCategory | null
  /** 「분류 전」 배지를 보이는가. */
  pendingVisible: boolean
}

/** 메일 한 통의 행에 보일 배지를 보기 조건으로 가린다. */
export function mailRowBadges(m: EmailMessageSummary, { aiSignalsVisible, viewCategory, pendingVisible }: MailRowBadgeView) {
  return {
    category: aiSignalsVisible && m.aiCategory && m.aiCategory !== viewCategory ? m.aiCategory : null,
    needsReply: aiSignalsVisible && isNeedsReply(m),
    confidential: !!m.confidential,
    pending: pendingVisible && !!m.categoryPending,
  }
}

export type MailRowBadges = ReturnType<typeof mailRowBadges>

/** 배지 줄을 그리는가 — 하나라도 보이면 참. */
export function hasMailRowBadges({ category, needsReply, confidential, pending }: MailRowBadges): boolean {
  return !!category || needsReply || confidential || pending
}
