import { Lock } from 'lucide-react'

/**
 * 「잠김」 칩(WP-3210) — 수정 잠금이 켜진 노트·HTML 문서임을 메뉴를 열지 않아도 알린다. 글자와 아이콘을 함께 쓴다(색 단독 금지).
 * 노트 머리(WikiPageHeader)와 HTML 문서 도구줄(WikiHtmlDocumentView)이 같이 쓴다.
 */
export function WikiEditLockBadge() {
  return (
    <span
      data-testid="wiki-page-edit-lock-badge"
      className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
    >
      <Lock className="size-3" aria-hidden="true" />
      잠김
    </span>
  )
}
