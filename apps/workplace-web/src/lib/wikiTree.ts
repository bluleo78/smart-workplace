// 노트 페이지 트리의 순수 helper — 사이드바(WikiSidebar.flattenTree)와 프로젝트 노트 탭(첫 페이지 이동)이 같은 루트·정렬 규칙을 쓰게 한다.
import type { WikiPageSummary } from '@/types/wiki'

/**
 * 부모별 자식 목록(형제는 position 순). 키 null 이 최상위다.
 * parentId 가 목록에 없는(고아) 페이지는 최상위로 취급한다 — 사이드바가 보여 주는 루트와 같다.
 */
export function childrenByParent(pages: WikiPageSummary[]): Map<number | null, WikiPageSummary[]> {
  const ids = new Set(pages.map((p) => p.id))
  const byParent = new Map<number | null, WikiPageSummary[]>()
  for (const p of pages) {
    const key = p.parentId != null && ids.has(p.parentId) ? p.parentId : null
    const arr = byParent.get(key) ?? []
    arr.push(p)
    byParent.set(key, arr)
  }
  for (const arr of byParent.values()) arr.sort((a, b) => a.position - b.position)
  return byParent
}

/** 최상위 페이지들 — position 순(사이드바 첫 줄이 곧 첫 원소). */
export function topLevelPages(pages: WikiPageSummary[]): WikiPageSummary[] {
  return childrenByParent(pages).get(null) ?? []
}

/** 한 부모 아래에서 처음 보여 줄 자식 수. */
export const INITIAL_VISIBLE_CHILDREN = 10
/** 「더 보기」를 한 번 누를 때 늘리는 자식 수. */
export const SHOW_MORE_STEP = 20

/**
 * 한 부모의 자식 목록을 어디까지 보일지 계산한다.
 * - shownLimit: 사용자가 더 보기로 늘린 한도(없으면 처음 10개)
 * - requiredCount: 반드시 보여야 하는 자식까지의 개수(선택된 페이지가 숨겨지지 않게)
 * 반환: 실제 보일 개수(limit), 숨은 개수(hiddenCount), 다음 더 보기로 펼칠 개수(moreCount).
 */
export function visibleChildLimit(
  total: number,
  shownLimit: number | undefined,
  requiredCount: number,
): { limit: number; hiddenCount: number; moreCount: number } {
  const limit = Math.min(total, Math.max(shownLimit ?? INITIAL_VISIBLE_CHILDREN, requiredCount))
  const hiddenCount = total - limit
  return { limit, hiddenCount, moreCount: Math.min(SHOW_MORE_STEP, hiddenCount) }
}
