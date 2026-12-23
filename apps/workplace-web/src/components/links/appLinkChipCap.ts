// 본문 하나의 앱 링크 칩 상한(WP-3174) — 링크가 아주 많은 본문이 카드 요청을 쏟아내지 않게.
import { appLinkCardPath } from '@/api/appLinks'
import { type AppHosts, parseAppLink } from '@/lib/appLinks'

/** 본문 하나에서 칩 카드를 받는 최대 대상 수 — 노트 칩(wikiAppLinkChips)도 이 값을 쓴다. 넘는 링크는 원래 링크로 남는다. */
export const MAX_APP_LINK_CHIPS = 50

/**
 * 본문 하나를 위한 칩 문지기 — 주소를 문서 순서로 물으면, 앱 링크이고 상한 안의 대상일 때만 true.
 * 대상은 카드 요청 경로로 센다. 이미 고른 대상은 상한 뒤에 다시 나와도 true(요청이 늘지 않는다).
 */
export function createAppLinkChipGate(appHosts: AppHosts): (href: string) => boolean {
  const targets = new Set<string>()
  return (href) => {
    const link = parseAppLink(href, appHosts)
    if (!link) return false
    const target = appLinkCardPath(link)
    if (targets.has(target)) return true
    if (targets.size >= MAX_APP_LINK_CHIPS) return false
    targets.add(target)
    return true
  }
}
