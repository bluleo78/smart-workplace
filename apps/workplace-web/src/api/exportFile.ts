// 내보내기 파일 응답 공용 처리(WP-2314) — 프로젝트 내보내기(exportIssues)와 내 작업 내보내기(exportMeIssues)가 함께 쓴다.
import { dispositionFileName } from '../lib/download'
import { client } from './client'

/** 내보내기로 받은 파일 — 본문, 파일명, 상한에 걸려 잘렸는지. */
export type ExportedFile = { blob: Blob; filename: string; truncated: boolean }

/**
 * 내보내기 URL 을 blob 으로 받는다. 파일명은 Content-Disposition(없으면 「<fallbackBase>.<확장자>」),
 * 잘림은 X-Export-Truncated 헤더로 읽는다. 확장자는 params 의 format 을 따른다.
 */
export async function fetchExportFile(url: string, params: URLSearchParams, fallbackBase: string): Promise<ExportedFile> {
  const res = await client.get<Blob>(`${url}?${params.toString()}`, { responseType: 'blob' })
  const ext = params.get('format') === 'csv' ? 'csv' : 'xlsx'
  return {
    blob: res.data,
    filename: dispositionFileName(res.headers?.['content-disposition'], `${fallbackBase}.${ext}`),
    truncated: res.headers?.['x-export-truncated'] === 'true',
  }
}
