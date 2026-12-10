// 내보내기 파일 응답 공용 처리(WP-2314) — 프로젝트 내보내기(exportIssues)와 내 작업 내보내기(exportMeIssues)가 함께 쓴다.
import { dispositionFileName } from '../lib/download'
import { client } from './client'

/** 내보내기로 받은 파일 — 본문, 파일명, 상한에 걸려 잘렸는지. */
export type ExportedFile = { blob: Blob; filename: string; truncated: boolean }

/** 드라이브 「내보낸 파일」에 저장한 결과(WP-2315) — path 는 저장된 파일을 여는 웹 경로(/drive/spaces/…). */
export type SavedExport = {
  driveFileId: number
  spaceId: number
  folderId: number
  name: string
  /** 공개 웹 주소가 설정된 배포에서만 오는 절대 주소 — 화면 이동은 path 를 쓴다. */
  url?: string
  path: string
  count: number
  truncated: boolean
}

/** 내보내기를 내 드라이브 「내보낸 파일」에 저장한다(WP-2315) — url 은 GET 내보내기 경로, 서버 저장 경로는 그 뒤 /drive. */
export async function saveExportToDrive(url: string, params: URLSearchParams): Promise<SavedExport> {
  const { data } = await client.post<SavedExport>(`${url}/drive?${params.toString()}`)
  return data
}

/**
 * 내보내기 URL 을 blob 으로 받는다. 파일명은 Content-Disposition(없으면 「<fallbackBase>.<확장자>」),
 * 잘림은 X-Export-Truncated 헤더로 읽는다. 확장자는 ext 로 정하고, 없으면 params 의 format 을 따른다.
 */
export async function fetchExportFile(
  url: string,
  params: URLSearchParams,
  fallbackBase: string,
  ext: 'csv' | 'xlsx' = params.get('format') === 'csv' ? 'csv' : 'xlsx',
): Promise<ExportedFile> {
  const res = await client.get<Blob>(`${url}?${params.toString()}`, { responseType: 'blob' })
  return {
    blob: res.data,
    filename: dispositionFileName(res.headers?.['content-disposition'], `${fallbackBase}.${ext}`),
    truncated: res.headers?.['x-export-truncated'] === 'true',
  }
}
