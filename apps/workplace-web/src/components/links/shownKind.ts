// 앱 링크 칩이 보일 종류(WP-3173) — 메일 작성창과 읽기 화면(WP-3174)이 함께 쓴다.
import type { AppLinkCard } from '@/api/appLinks'
import type { AppLink } from '@/lib/appLinks'

/** 화면에 보일 종류 — 폴더를 공유한 링크(SHARE)는 아이콘·이름 모두 폴더로 본다. */
export function shownKind(link: AppLink, card: AppLinkCard): AppLink['kind'] {
  return link.kind === 'SHARE' && card.shareTarget === 'FOLDER' ? 'FOLDER' : link.kind
}
