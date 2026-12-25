// 노트 페이지 트리의 순수 helper — 사이드바(WikiSidebar.flattenTree)와 프로젝트 노트 탭(첫 페이지 이동)이 같은 루트·정렬 규칙을 쓰게 한다.
import type { WikiPageSummary } from '@/types/wiki'

import { MAX_INDENT_DEPTH, treeIndentPx } from './treeIndent'

/** 노트 트리 들여쓰기 1단계 폭(px) — 행 표시와 끌어 옮기기의 단계 계산(getProjection)이 같이 쓴다. */
export const TREE_INDENT = 16

/**
 * 노트 트리 행의 왼쪽 들여쓰기(px) — 페이지 행·날짜 묶음 행·「더 보기」 행이 같은 상한으로 줄을 맞춘다(WP-3534).
 * 상한은 다른 사이드바 트리와 함께 쓰는 lib/treeIndent 가 정한다(WP-3591). 더 깊은 단계까지 밀면 좁은 사이드바에서
 * 제목 폭이 0 이 되므로 거기서 멈추고, 실제 단계는 행의 aria-level(depth + 1)이 그대로 알린다.
 */
export function wikiTreeIndentPx(depth: number): number {
  return treeIndentPx(depth, 0, TREE_INDENT)
}

/** 들여쓰기가 상한에 닿아 화면만으로는 단계를 알 수 없는 depth 인지(상한 자신도 더 깊은 행과 같은 자리라 넣는다) — 끄는 행에 놓일 부모 안내를 띄울지 정한다(WP-3534 리뷰 후속). */
export function isTreeIndentCapped(depth: number): boolean {
  return depth >= MAX_INDENT_DEPTH
}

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

/** 날짜 묶음을 켜는 최소 자식 수 — 이보다 적으면 묶지 않는다. */
export const DATE_GROUP_MIN_CHILDREN = 8
/** 날짜 묶음을 켜는 날짜형 자식 비율(이상일 때 묶는다). */
export const DATE_GROUP_MIN_RATIO = 0.8

/**
 * 제목이 YYYY-MM-DD 로 시작하면 연·월·일을 돌려준다(월 1~12, 일 1~31). 아니면 null.
 * 일기·회의록처럼 날짜를 제목으로 쓰는 페이지를 가려내는 데 쓴다.
 */
export function parseDateTitle(title: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(title)
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year, month, day }
}

/** 한 달 묶음 — pages 는 최신 날짜(일) 먼저, 같은 날은 position 큰 순. */
export interface DateMonthGroup {
  key: string // 'm:<parentId>:<YYYY-MM>'
  year: number
  month: number
  pages: WikiPageSummary[]
}

/** 한 해 묶음 — months 는 최신 달 먼저, count 는 이 해의 전체 페이지 수. */
export interface DateYearGroup {
  key: string // 'y:<parentId>:<YYYY>'
  year: number
  count: number
  months: DateMonthGroup[]
}

/**
 * 날짜 제목 자식이 대부분인 부모의 자식을 연 → 월로 묶는다.
 * 자식이 DATE_GROUP_MIN_CHILDREN 미만이거나 날짜형 비율이 DATE_GROUP_MIN_RATIO 미만이면 null(묶지 않음).
 * rest 는 날짜가 아닌 자식(입력 순서 유지) — 묶음 위에 그대로 보인다.
 */
export function groupDateChildren(
  parentId: number,
  children: WikiPageSummary[],
): { rest: WikiPageSummary[]; years: DateYearGroup[] } | null {
  if (children.length < DATE_GROUP_MIN_CHILDREN) return null
  const rest: WikiPageSummary[] = []
  const dated: { page: WikiPageSummary; year: number; month: number; day: number }[] = []
  for (const page of children) {
    const d = parseDateTitle(page.title)
    if (d) dated.push({ page, ...d })
    else rest.push(page)
  }
  if (dated.length / children.length < DATE_GROUP_MIN_RATIO) return null

  // 최신 날짜 먼저, 같은 날은 position 큰 순으로 정렬한 뒤 연 → 월로 차례로 모은다(삽입 순서가 곧 최신 먼저).
  dated.sort((a, b) => b.year - a.year || b.month - a.month || b.day - a.day || b.page.position - a.page.position)
  const years: DateYearGroup[] = []
  for (const { page, year, month } of dated) {
    let y = years[years.length - 1]
    if (!y || y.year !== year) {
      y = { key: `y:${parentId}:${year}`, year, count: 0, months: [] }
      years.push(y)
    }
    let mo = y.months[y.months.length - 1]
    if (!mo || mo.month !== month) {
      mo = { key: `m:${parentId}:${year}-${String(month).padStart(2, '0')}`, year, month, pages: [] }
      y.months.push(mo)
    }
    mo.pages.push(page)
    y.count += 1
  }
  return { rest, years }
}
