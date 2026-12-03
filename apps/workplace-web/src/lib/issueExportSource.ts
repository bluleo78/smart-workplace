// 이슈 내보내기 대화상자의 입력(source) 타입과 프로젝트용 source 생성(WP-2314) — 순수 파라미터 빌더(issueExport.ts)와 API 호출을 가르려고 따로 둔다.

import { type ExportedFile, type SavedExport } from '../api/exportFile'
import { exportIssues, getIssueGroupCounts, saveIssueExportToDrive } from '../api/issues'
import type { IssueFilters } from '../types/issue'
import {
  type IssueExportFields,
  type IssueExportFormat,
  issueExportParams,
  type IssueExportTarget,
} from './issueExport'
import { type IssueListColumnKey } from './issueListColumns'

/** 대화상자가 고른 선택지(대상·열 범위·형식). */
export type IssueExportOptions = { target: IssueExportTarget; fields: IssueExportFields; format: IssueExportFormat }

/**
 * 내보내기 대화상자가 보는 유일한 입력 — 프로젝트 목록·보드·「내 작업」이 같은 대화상자를 source 만 바꿔 쓴다(WP-2314).
 */
export type IssueExportSource = {
  /** 건수 조회 키·함수 — 없으면 대화상자가 건수 없이 「지금 조건의 이슈」로 보이고 상한 안내를 미리 띄우지 않는다. */
  count?: { queryKey: readonly unknown[]; fetch: () => Promise<number> }
  /** 고른 이슈(화면 순서) — 생략하면 빈 배열. */
  selected?: number[]
  /** 고른 선택지 → 요청 쿼리. */
  params: (opts: IssueExportOptions) => URLSearchParams
  /** 요청 → 받은 파일. */
  run: (params: URLSearchParams) => Promise<ExportedFile>
  /** 요청 → 내 드라이브 「내보낸 파일」에 저장한 결과(WP-2315). */
  save: (params: URLSearchParams) => Promise<SavedExport>
}

/**
 * 프로젝트 이슈 내보내기 source. filters 는 목록이 실제로 서버에 보내는 필터(기본 범위·정렬 반영).
 * columns 가 null 이면(보드) cols 를 싣지 않는다. 건수는 상태별 그룹 총계의 합.
 */
export function projectExportSource(
  projectKey: string,
  filters: IssueFilters,
  columns: IssueListColumnKey[] | null,
  selected: number[] = [],
): IssueExportSource {
  return {
    count: {
      queryKey: ['issue-export-count', projectKey, filters],
      fetch: async () => (await getIssueGroupCounts(projectKey, filters, 'status')).groups.reduce((sum, g) => sum + g.count, 0),
    },
    selected,
    params: (opts) => issueExportParams(filters, { ...opts, columns, selected }),
    run: (params) => exportIssues(projectKey, params),
    save: (params) => saveIssueExportToDrive(projectKey, params),
  }
}
