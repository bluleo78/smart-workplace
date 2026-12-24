// Microsoft 365 드라이브 API(WP-2992) — 조회·다운로드·통합 뷰어 출처, 라이브러리에 올리기(WP-3310)·정리(WP-3356)·이동·복사(WP-3357).
import axios from 'axios'

import type { ViewerItem, ViewerItemSource } from '@/components/viewer/types'
import { dispositionFileName, downloadBlob } from '@/lib/download'
import { M365_VIEWER_KEY_PREFIX, officeEditUrl } from '@/lib/m365Drive'
import { canonicalMime } from '@/lib/mimeFromFilename'
import type {
  M365CopyBody,
  M365CopyStatus,
  M365EmptyFileBody,
  M365FolderCreateBody,
  M365LibrariesResponse,
  M365MoveBody,
  M365RenameBody,
  M365UploadChunkResult,
  M365UploadNameConflict,
  M365UploadSession,
  M365UploadStartBody,
  SharePointFolderResponse,
  SharePointItem,
  SharePointItemResponse,
} from '@/types/m365Drive'

import { fetchBlobByPath, stripApiPrefix } from './blobContent'
import { client } from './client'

const BASE = '/drive/m365'

/** 열린 업로드 세션 주소 — 어느 세션인지는 주소가 아니라 토큰 헤더로 가른다(토큰이 접근 기록에 남지 않게). */
const SESSION = `${BASE}/upload-sessions/current`

/** 이름 확인 한 번에 보낼 수 있는 이름 수(서버 상한). */
const NAME_CHECK_BATCH = 100

/**
 * 복사 상태 확인 한 번의 제한 시간 — 매달린 요청이 추적을 붙잡지 않게. 서버가 Microsoft 를 기다리는 30초보다 길어야 한다. 같으면 서버가
 * 실패를 감사에 남긴 뒤 화면이 끊고 다시 물어 같은 실패가 또 남는다.
 */
const COPY_STATUS_TIMEOUT_MS = 45_000

/** 업로드 토큰 헤더. */
function uploadToken(token: string) {
  return { 'X-Upload-Token': token }
}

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

  // ── 정리(WP-3356·3357) ── 모두 목록을 읽은 그 계정(accountId)으로만 한다.

  /** 새 폴더 — itemId 가 없으면 라이브러리 루트에 만든다. */
  createFolder: async (driveId: string, body: M365FolderCreateBody, signal?: AbortSignal): Promise<SharePointItem> => {
    const { data } = await client.post<SharePointItem>(`${BASE}/drives/${encodeURIComponent(driveId)}/folders`, body, { signal })
    return data
  },

  /** 파일·폴더 이름 변경. */
  renameItem: async (driveId: string, itemId: string, body: M365RenameBody): Promise<SharePointItem> => {
    const { data } = await client.patch<SharePointItem>(
      `${BASE}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}`,
      body,
    )
    return data
  },

  /** 같은 라이브러리 안에서 파일·폴더 이동 — 옮긴 항목을 돌려준다. */
  moveItem: async (driveId: string, itemId: string, body: M365MoveBody, signal?: AbortSignal): Promise<SharePointItem> => {
    const { data } = await client.post<SharePointItem>(
      `${BASE}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/move`,
      body,
      { signal },
    )
    return data
  },

  /** 파일·폴더 복사 접수 — 다른 라이브러리도 된다. 결과는 돌려받은 토큰으로 확인한다. */
  copyItem: async (driveId: string, itemId: string, body: M365CopyBody, signal?: AbortSignal): Promise<{ token: string }> => {
    const { data } = await client.post<{ token: string }>(
      `${BASE}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/copy`,
      body,
      { signal },
    )
    return data
  },

  /** 접수한 복사의 상태 — 토큰은 접근 기록에 남지 않게 헤더로만 보낸다. 만료·남의 것은 404. */
  copyStatus: async (token: string, signal?: AbortSignal): Promise<M365CopyStatus> => {
    const { data } = await client.get<M365CopyStatus>(`${BASE}/copies/current`, {
      headers: { 'X-Copy-Token': token },
      signal,
      timeout: COPY_STATUS_TIMEOUT_MS,
    })
    return data
  },

  /** 파일·폴더 삭제 — Microsoft 휴지통으로 간다. */
  deleteItem: async (driveId: string, itemId: string, accountId: number): Promise<void> => {
    await client.delete<void>(`${BASE}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}`, {
      params: params(accountId),
    })
  },

  // ── 라이브러리에 올리기(WP-3310) ── 흐름은 lib/drive/m365Upload.ts 가 맡는다.

  /** 올릴 폴더에 이미 있는 이름 찾기 — 100개씩 나눠 차례로 부른다(Graph 호출이 한꺼번에 몰리지 않게). */
  checkUploadNames: async (
    driveId: string,
    itemId: string | null,
    accountId: number,
    names: string[],
    signal: AbortSignal,
  ): Promise<M365UploadNameConflict[]> => {
    const conflicts: M365UploadNameConflict[] = []
    for (let from = 0; from < names.length; from += NAME_CHECK_BATCH) {
      const { data } = await client.post<{ conflicts: M365UploadNameConflict[] }>(
        `${BASE}/drives/${encodeURIComponent(driveId)}/upload-checks`,
        { accountId, ...(itemId != null ? { itemId } : {}), names: names.slice(from, from + NAME_CHECK_BATCH) },
        { signal },
      )
      conflicts.push(...data.conflicts)
    }
    return conflicts
  },

  /** 업로드 세션 열기(1바이트 이상). */
  startUploadSession: async (driveId: string, body: M365UploadStartBody, signal?: AbortSignal): Promise<M365UploadSession> => {
    const { data } = await client.post<M365UploadSession>(
      `${BASE}/drives/${encodeURIComponent(driveId)}/upload-sessions`,
      body,
      { signal },
    )
    return data
  },

  /** 세션 상태 — 이어 올릴 때 받은 바이트를 확인한다. 만료·없음·남의 것은 404. */
  getUploadSession: async (token: string, signal?: AbortSignal): Promise<M365UploadSession> => {
    const { data } = await client.get<M365UploadSession>(SESSION, { headers: uploadToken(token), signal })
    return data
  },

  /** 조각 하나(원시 바이트) 보내기 — onLoaded 는 이 조각에서 보낸 바이트 수. */
  putUploadChunk: async (
    token: string,
    offset: number,
    chunk: Blob,
    signal?: AbortSignal,
    onLoaded?: (loadedBytes: number) => void,
  ): Promise<M365UploadChunkResult> => {
    const { data } = await client.put<M365UploadChunkResult>(`${SESSION}/chunks`, chunk, {
      params: { offset },
      headers: { ...uploadToken(token), 'Content-Type': 'application/octet-stream' },
      signal,
      onUploadProgress: onLoaded ? (e) => onLoaded(e.loaded) : undefined,
    })
    return data
  },

  /** 다 보낸 세션 마치기 — 만들어진 항목을 돌려준다. */
  completeUploadSession: async (token: string, signal?: AbortSignal): Promise<SharePointItem> => {
    const { data } = await client.post<SharePointItem>(`${SESSION}/complete`, undefined, {
      headers: uploadToken(token),
      signal,
    })
    return data
  },

  /** 세션 취소. */
  cancelUploadSession: async (token: string): Promise<void> => {
    await client.delete<void>(SESSION, { headers: uploadToken(token) })
  },

  /** 0바이트 파일 만들기 — 세션은 1바이트부터라 따로 부른다. */
  createEmptyFile: async (driveId: string, body: M365EmptyFileBody, signal?: AbortSignal): Promise<SharePointItem> => {
    const { data } = await client.post<SharePointItem>(
      `${BASE}/drives/${encodeURIComponent(driveId)}/empty-files`,
      body,
      { signal },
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
  // 수정 시각을 v 로 싣는다(WP-3355) — Office 에서 고치고 돌아오면 경로가 달라져 뷰어가 내용을 다시 받는다. 다운로드는 늘 새로 받아 필요 없다.
  const version = item.lastModifiedAt ? `&v=${encodeURIComponent(item.lastModifiedAt)}` : ''
  const editUrl = officeEditUrl(item)
  return {
    key: `${M365_VIEWER_KEY_PREFIX}${item.id}`,
    name: item.name,
    mimeType: canonicalMime(item.mimeType ?? 'application/octet-stream'),
    sizeBytes: item.size,
    contentPath: m365ContentPath(driveId, item.id, accountId) + version,
    downloadPath: m365ContentPath(driveId, item.id, accountId, 'download'),
    previewPath: m365ContentPath(driveId, item.id, accountId, 'pdf') + version,
    source: m365ViewerSource,
    ...(editUrl ? { officeEditUrl: editUrl } : {}),
  }
}
