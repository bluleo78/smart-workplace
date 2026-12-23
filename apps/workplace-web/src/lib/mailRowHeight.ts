// mailRowHeight — 메일 목록 행의 어림 높이(WP-3280). 창 렌더링이 아직 재지 않은 행에 쓴다.
// 값은 pages/mail/MailMessageRow 의 클래스에서 계산했다 — 행 모양을 바꾸면 함께 고친다(틀려도 그려지면 잰 값으로 바뀐다).
import { hasMailRowBadges, type MailRowBadges } from './mailRowBadges'

/** py-3(24) + 첫 줄(24 — 글 20px 보다 큰 별·읽음 단추의 순높이) + gap-0.5(2) + 제목 text-sm(20) + border-b(1). */
const BASE_H = 24 + 24 + 2 + 20 + 1
/** 미리보기 줄 — gap-0.5(2) + text-xs(16). */
const SNIPPET_H = 2 + 16
/** 배지 줄 — gap-0.5(2) + mt-0.5(2) + 배지(text-xs 16 + py-0.5 4). */
const BADGES_H = 2 + 2 + 20
/** 테두리 있는 배지(「기밀」·「분류 전」)가 들면 배지 줄이 위아래 1px 씩 커진다(22px). */
const BADGE_BORDER_H = 2

/** 보낸 사람·제목 두 줄에 미리보기 줄·배지 줄을 더한 높이(px). */
export function estimateMailRowHeight({ hasSnippet, badges }: { hasSnippet: boolean; badges: MailRowBadges }): number {
  const badgesH = !hasMailRowBadges(badges) ? 0 : BADGES_H + (badges.confidential || badges.pending ? BADGE_BORDER_H : 0)
  return BASE_H + (hasSnippet ? SNIPPET_H : 0) + badgesH
}
