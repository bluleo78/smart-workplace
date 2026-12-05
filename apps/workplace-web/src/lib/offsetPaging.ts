// offset(page 번호) 페이징 API 를 무한 스크롤(useInfiniteQuery)로 이어 붙일 때 쓰는 공통 규칙 (WP-182).
import type { PageResponse } from '../types/common'

/** 다음 페이지 번호 — 마지막 페이지면 undefined(hasNextPage=false). */
export function nextOffsetPage<T>(last: PageResponse<T>) {
  return last.page + 1 < last.totalPages ? last.page + 1 : undefined
}

/**
 * 페이지 합본을 id 기준 중복 제거해 평탄화한다.
 * offset 페이징은 페이지 사이에 새 행이 끼면(예: 최신순 감사 로그) 경계 행이 다음 페이지에 다시 오므로
 * 그대로 이어 붙이면 같은 행이 두 번 보이고 React key 가 충돌한다.
 */
export function flattenUniquePages<T>(pages: PageResponse<T>[] | undefined, idOf: (item: T) => unknown): T[] {
  const seen = new Set<unknown>()
  const out: T[] = []
  for (const p of pages ?? []) {
    for (const item of p.content) {
      const id = idOf(item)
      if (seen.has(id)) continue
      seen.add(id)
      out.push(item)
    }
  }
  return out
}

/** fetchAllPages 가 한 번에 받는 페이지 크기 기본값. */
const FETCH_ALL_PAGE_SIZE = 100
/** fetchAllPages 가 따라갈 페이지 수 상한 — 비정상 totalPages 로 요청이 폭주하지 않게 막는다. */
const FETCH_ALL_MAX_PAGES = 100

/**
 * 모든 페이지를 받아 한 목록으로 합친다(WP-863·WP-2316) — 프로젝트·구성원 「전부」 조회가 함께 쓴다.
 * 첫 페이지의 totalPages 로 나머지를 한꺼번에(병렬) 요청하고, 받는 사이 순서가 바뀌어 두 페이지에 걸친 행은 keyOf 로 한 번만 남긴다.
 * 페이지 수는 상한(100)으로 자른다.
 */
export async function fetchAllPages<T>(
  fetchPage: (page: number, size: number) => Promise<{ content: T[]; totalPages?: number }>,
  keyOf: (item: T) => unknown,
  pageSize: number = FETCH_ALL_PAGE_SIZE,
): Promise<T[]> {
  const first = await fetchPage(0, pageSize)
  const pageCount = Math.min(first.totalPages ?? 1, FETCH_ALL_MAX_PAGES)
  const rest = await Promise.all(Array.from({ length: Math.max(pageCount - 1, 0) }, (_, i) => fetchPage(i + 1, pageSize)))
  const seen = new Set<unknown>()
  return [first, ...rest].flatMap((p) => p.content).filter((item) => {
    const key = keyOf(item)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
