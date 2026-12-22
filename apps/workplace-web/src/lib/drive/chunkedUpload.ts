/**
 * 드라이브 나눠 올리기(이어 올리기, WP-1520).
 *
 * 큰 파일을 요청 하나로 올리면 연결이 잠깐만 끊겨도 처음부터 다시 올려야 하고, 프록시 본문 한도에도 걸린다.
 * 그래서 20MB 를 넘는 파일은 서버 세션을 열어 조각(chunkSize) 단위로 보내고, 실패한 조각만 다시 보낸다.
 * 세션 id 는 localStorage 에 파일 지문(공간·폴더·이름·크기·수정 시각)으로 남겨, 창을 닫았다가 같은 파일을 다시 고르면
 * 서버가 받은 바이트(receivedBytes)부터 잇는다. 20MB 이하는 지금까지처럼 요청 하나(driveApi.uploadFile)로 올린다.
 */
import axios from 'axios'

import { driveApi } from '../../api/drive'
import type { DriveFile, DriveUploadSession } from '../../types/drive'
import { sleep, waitForOnline } from '../abortableWait'
import { type ChunkedAdapter, type ChunkedCoreDeps, runChunkedUpload, type SessionStore, statusOf } from '../chunkedUploadCore'
import { safeLocalStorage } from '../safeLocalStorage'

/** 이 크기를 넘는 파일만 나눠 올린다 — 작은 파일은 왕복을 늘릴 이유가 없다. */
export const CHUNKED_UPLOAD_THRESHOLD_BYTES = 20 * 1024 * 1024

/** 나눠 올리기에 쓰는 API — 테스트가 가짜로 바꿔 끼울 수 있게 driveApi 에서 필요한 것만 고른다. */
export type ChunkedUploadApi = Pick<
  typeof driveApi,
  | 'uploadFile'
  | 'startUploadSession'
  | 'getUploadSession'
  | 'putUploadChunk'
  | 'completeUploadSession'
  | 'cancelUploadSession'
>

export type { SessionStore }

/** 바깥 의존성 — 기본값은 실제 API·localStorage·타이머·online 이벤트. 테스트는 가짜를 넣는다. */
export interface ChunkedUploadDeps extends ChunkedCoreDeps {
  api: ChunkedUploadApi
}

export interface UploadDriveFileOptions {
  signal?: AbortSignal
  /** 전체 진행률(0~100 정수). */
  onProgress?: (percent: number) => void
}

const defaultDeps: ChunkedUploadDeps = {
  api: driveApi,
  // localStorage 접근 자체가 던질 수 있다(사파리 사생활 보호·저장소 차단) — 그땐(null) 이어 올리기 없이 올린다.
  storage: safeLocalStorage,
  sleep,
  waitForOnline,
}

/** 세션 id 를 남기는 키 — 같은 자리에 같은 파일을 다시 고를 때만 이어 올리도록 파일 지문을 넣는다. */
export function uploadSessionKey(spaceId: number, folderId: number | null, file: File): string {
  return `drive-upload:${spaceId}:${folderId ?? 'root'}:${file.name}:${file.size}:${file.lastModified}`
}

/**
 * 드라이브에 파일 하나를 올린다 — 20MB 이하는 요청 하나, 넘으면 세션을 열어 조각으로 이어 올린다.
 * 취소(signal)면 진행 중 요청을 끊고 서버 세션을 지운 뒤 axios 취소 오류를 그대로 던진다.
 * 재시도를 다 써서 실패하면 세션 키를 남겨, 같은 파일을 다시 고르면 끊긴 자리부터 잇는다.
 */
export async function uploadDriveFile(
  spaceId: number,
  folderId: number | null,
  file: File,
  options: UploadDriveFileOptions = {},
  deps: ChunkedUploadDeps = defaultDeps,
): Promise<DriveFile> {
  const { signal, onProgress } = options
  const { api } = deps

  if (file.size <= CHUNKED_UPLOAD_THRESHOLD_BYTES) {
    const { data } = await api.uploadFile(spaceId, folderId, file, signal, onProgress)
    return data
  }

  // 취소 때 DELETE 할 세션 — 상태 조회 중 취소돼도 지우도록 open 이 남긴 세션 id 를 먼저 넣어 둔다.
  // 어댑터(클로저)가 바꾸므로 객체에 담는다 — 지역 변수면 TS 가 null 로 좁혀 catch 에서 못 읽는다.
  const opened: { session: Pick<DriveUploadSession, 'id'> | null } = { session: null }

  /** 드라이브 업로드 세션 API 를 나눠 올리기 핵심에 잇는 어댑터. */
  const adapter: ChunkedAdapter<string, DriveFile> = {
    // 남긴 세션이 살아 있으면 그 상태로, 아니면(404·크기 다름) 새 세션을 연다.
    async open(savedId) {
      if (savedId) {
        // 상태 조회 중 취소돼도 이 세션을 DELETE 하도록 먼저 잡아 둔다.
        opened.session = { id: savedId }
        try {
          const { data } = await api.getUploadSession(savedId, signal)
          // 같은 지문인데 크기가 다르면(있어선 안 되지만) 믿지 않고 새로 시작한다.
          if (data.size === file.size) return data
        } catch (err) {
          if (statusOf(err) !== 404) throw err
        }
        opened.session = null
      }
      const { data } = await api.startUploadSession(
        spaceId,
        {
          ...(folderId != null ? { folderId } : {}),
          fileName: file.name,
          ...(file.type ? { contentType: file.type } : {}),
          size: file.size,
        },
        signal,
      )
      opened.session = data
      return data
    },
    status: async (id) => (await api.getUploadSession(id, signal)).data,
    put: async (id, offset, blob, onLoaded, putSignal) => (await api.putUploadChunk(id, offset, blob, putSignal, onLoaded)).data,
    complete: async (id) => (await api.completeUploadSession(id, signal)).data,
  }

  try {
    return await runChunkedUpload(file, uploadSessionKey(spaceId, folderId, file), adapter, { signal, onProgress }, deps)
  } catch (err) {
    // 취소 — 서버 임시 파일을 남기지 않게 세션을 지운다. 지우기 실패는 만료 정리가 맡으니 무시한다.
    if (axios.isCancel(err) && opened.session) await api.cancelUploadSession(opened.session.id).catch(() => undefined)
    throw err
  }
}
