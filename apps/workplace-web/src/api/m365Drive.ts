// Microsoft 365 드라이브 API(WP-2992) — 조회·다운로드·통합 뷰어 출처.
import axios from 'axios'

import type { ViewerItem, ViewerItemSource } from '@/components/viewer/types'
import { dispositionFileName, downloadBlob } from '@/lib/download'
import { M365_VIEWER_KEY_PREFIX } from '@/lib/m365Drive'
import { canonicalMime } from '@/lib/mimeFromFilename'
import type {
  M365LibrariesResponse,
  SharePointFolderResponse,
  SharePointItem,
  SharePointItemResponse,
} from '@/types/m365Drive'

import { fetchBlobByPath, stripApiPrefix } from './blobContent'
import { client } from './client'

const BASE = '/drive/m365'

/** 값이 있는 쿼리만 담는다. */
function params(accountId: number | null, extra: Record<string, unknown> = {}) {
  return { ...(accountId != null ? { accountId } : {}), ...extra }
}

export const m365DriveApi = {
  /** 연결된 계정별 팀·사이트 라이브러리 목록. */
  libraries: async (): Promise<M365LibrariesResponse> => {
    const { data } = await client.get<M365LibrariesResponse>(`${BASE}/libraries`)
    return data
  },

  /** 폴더 목록 — itemId 가 null 이면 라이브러리 루트. */
  children: async (
    driveId: string,
    itemId: string | null,
    accountId: number | null,
  ): Promise<SharePointFolderResponse> => {
    const { data } = await client.get<SharePointFolderResponse>(
      `${BASE}/drives/${encodeURIComponent(driveId)}/children`,
      { params: params(accountId, itemId != null ? { itemId } : {}) },
    )
    return data
  },

  /** 항목 하나(파일 링크 이동용 — 경로 포함). */
  item: async (driveId: string, itemId: string, accountId: number | null): Promise<SharePointItemResponse> => {
    const { data } = await client.get<SharePointItemResponse>(
      `${BASE}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}`,
      { params: params(accountId) },
    )
    return data
  },

    
}

/** 파일 본문 경로 — extra 로 PDF 변환·다운로드 변형. */
export function m365ContentPath(
  driveId: string,
  itemId: string,
  accountId: number,
  extra?: 'pdf' | 'download',
): string {
  const suffix = extra === 'pdf' ? '&format=pdf' : extra === 'download' ? '&download=true' : ''
  return `/drive/m365/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/content?accountId=${accountId}${suffix}`
}

/**
 * M365 뷰어 출처 — 기본 출처와 같은 앱 인증 클라이언트로 받되, 변환 PDF 경로에서 꼬리 `?start=true` 를 뗀다.
 * previewPath 에 이미 쿼리가 있어 useConvertedPreview 가 덧붙인 `?start=true` 가 잘못된 주소가 되기 때문이다.
 * 변환은 서버가 즉시 PDF 로 답하므로 202·422 상태 없이 성공/오류만 돌린다.
 */
export const m365ViewerSource: ViewerItemSource = {
  fetchBlob: fetchBlobByPath,
  fetchConverted: async (path, signal) => {
    try {
      const { data } = await client.get<Blob>(stripApiPrefix(path.replace(/\?start=true$/, '')), {
        responseType: 'blob',
        signal,
        validateStatus: (s) => s === 200,
      })
      return { status: 200, blob: data }
    } catch (e) {
      if (axios.isCancel(e)) throw e
      return { status: 'error' }
    }
  },
  download: async (item) => {
    const { data, headers } = await client.get<Blob>(stripApiPrefix(item.downloadPath), { responseType: 'blob' })
    downloadBlob(dispositionFileName(headers['content-disposition'], item.name), data)
  },
}

/** SharePoint 파일 → 통합 뷰어 항목 — 요약·참조·가져오기 같은 드라이브 전용 필드는 두지 않는다(읽기 전용). */
export function m365ViewerItem(driveId: string, accountId: number, item: SharePointItem): ViewerItem {
  return {
    key: `${M365_VIEWER_KEY_PREFIX}${item.id}`,
    name: item.name,
    mimeType: canonicalMime(item.mimeType ?? 'application/octet-stream'),
    sizeBytes: item.size,
    contentPath: m365ContentPath(driveId, item.id, accountId),
    downloadPath: m365ContentPath(driveId, item.id, accountId, 'download'),
    previewPath: m365ContentPath(driveId, item.id, accountId, 'pdf'),
    source: m365ViewerSource,
  }
}
