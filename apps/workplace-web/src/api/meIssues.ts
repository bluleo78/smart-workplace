// 프로젝트 횡단 "내 이슈" 검색 — /me/issues. assignee/reporter 등 필터를 쿼리스트링으로 전달.
import type { IssueSearchResponse } from '../types/issue'
import { client } from './client'
import { type ExportedFile, fetchExportFile, type SavedExport, saveExportToDrive } from './exportFile'

export async function fetchMeIssues(
  params: Record<string, string>,
  cursor: string | null,
  size = 30,
  // 버려진 요청 취소(TanStack Query signal) — 입력을 이어 쓰면 앞선 검색을 끊어 서버가 헛돌지 않게(WP-1324).
  signal?: AbortSignal,
): Promise<IssueSearchResponse> {
  const sp = new URLSearchParams(params)
  if (cursor) sp.set('cursor', cursor)
  sp.set('size', String(size))
  const { data } = await client.get<IssueSearchResponse>(`/me/issues?${sp.toString()}`, { signal })
  return data
}

/**
 * 내 작업 이슈 내보내기(WP-2314) — exportIssues 와 같은 모양. 파일명은 Content-Disposition(없으면 「내-작업.<확장자>」),
 * 상한에 걸려 잘렸는지는 X-Export-Truncated 헤더로 읽는다.
 */
export async function exportMeIssues(params: URLSearchParams): Promise<ExportedFile> {
  return fetchExportFile('/me/issues/export', params, '내-작업')
}

/** 내 작업 이슈 내보내기를 내 드라이브 「내보낸 파일」에 저장한다(WP-2315) — 쿼리는 exportMeIssues 와 같다. */
export async function saveMeIssueExportToDrive(params: URLSearchParams): Promise<SavedExport> {
  return saveExportToDrive('/me/issues/export', params)
}
