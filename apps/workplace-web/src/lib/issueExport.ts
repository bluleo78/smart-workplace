// 이슈 목록 내보내기(WP-2313) — 요청 파라미터를 만드는 순수 함수와 상수.

import { applyListOrderParams, issueFilterParams } from '../api/issues'
import type { IssueFilters } from '../types/issue'
import { type IssueListColumnKey,serializeColumns } from './issueListColumns'

/** 내보내기 대상 — 지금 필터에 걸리는 이슈 전체 / 목록에서 고른 이슈. */
export type IssueExportTarget = 'filter' | 'selected'
/** 열 범위 — 화면에 보이는 열만 / 모든 필드. */
export type IssueExportFields = 'visible' | 'all'
/** 파일 형식. */
export type IssueExportFormat = 'xlsx' | 'csv'

/** 서버의 한 번 내보내기 상한(건) — 넘으면 서버가 앞 5000건만 담고 X-Export-Truncated 로 알린다. */
export const ISSUE_EXPORT_LIMIT = 5000

/** 「고른 이슈」로 한 번에 보낼 수 있는 상한(건) — 서버 IssueExportService.IDS_LIMIT 과 같다(넘으면 서버가 400). GET 주소 길이 때문. */
export const ISSUE_EXPORT_IDS_LIMIT = 500

/**
 * 내보내기 요청 쿼리를 만든다. 목록 검색과 같은 필터·정렬 규칙(applyListOrderParams)을 써 화면 순서와 파일 순서가 같다.
 * - cols 는 「보이는 열만」일 때만(모든 필드는 서버가 전체 열을 정한다).
 * - ids 는 「고른 이슈」일 때만 — 서버가 필터·정렬을 무시하고 ids 순서 그대로 읽으므로 필터·정렬은 보내지 않는다(화면 순서로 넘길 것).
 */
export function issueExportParams(
  filters: IssueFilters,
  opts: {
    target: IssueExportTarget
    fields: IssueExportFields
    format: IssueExportFormat
    /** null 이면(보드처럼 표의 열이 없는 화면) cols 를 싣지 않아 서버 기본 열을 쓴다. */
    columns: IssueListColumnKey[] | null
    selected: number[]
  },
): URLSearchParams {
  const selectedOnly = opts.target === 'selected'
  let params: URLSearchParams
  if (selectedOnly) {
    params = new URLSearchParams()
    params.set('ids', opts.selected.join(','))
  } else {
    params = issueFilterParams(filters)
    applyListOrderParams(params, filters, false)
  }
  params.set('format', opts.format)
  params.set('fields', opts.fields)
  if (opts.fields === 'visible' && opts.columns !== null) params.set('cols', serializeColumns(opts.columns))
  return params
}
