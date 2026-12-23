/**
 * SharePoint 라이브러리에 파일 올리기(WP-3310).
 *
 * 드라이브와 같은 나눠 올리기 핵심(chunkedUploadCore)에 라이브러리 API 어댑터를 붙인다. 크기와 상관없이 세션으로 올리고,
 * 0바이트만 세션을 열 수 없어 빈 파일 만들기로 보낸다. 세션 토큰은 localStorage 에 파일 지문으로 남겨 같은 파일을 다시 고르면 잇는다.
 */
import axios from 'axios'

import { m365DriveApi } from '../../api/m365Drive'
import type { M365UploadPlace, M365UploadSession, SharePointItem, UploadConflict } from '../../types/m365Drive'
import { sleep, waitForOnline } from '../abortableWait'
import { extractApiErrorCode } from '../api-error'
import { type ChunkedAdapter, type ChunkedCoreDeps, runChunkedUpload, statusOf } from '../chunkedUploadCore'
import { safeLocalStorage } from '../safeLocalStorage'

/** 바깥 의존성 — 기본값은 실제 API·localStorage·타이머·online 이벤트. 테스트는 가짜를 넣는다. */
export interface M365UploadDeps extends ChunkedCoreDeps {
  api: Pick<
    typeof m365DriveApi,
    | 'startUploadSession'
    | 'getUploadSession'
    | 'putUploadChunk'
    | 'completeUploadSession'
    | 'cancelUploadSession'
    | 'createEmptyFile'
  >
}

/** 사용자가 원인을 풀면 같은 세션으로 이어 갈 수 있는 실패 — 편집 중인 파일(423)·저장 공간 부족(507). 자동으로 다시 보내지는 않는다. */
const RESUMABLE_CODES = new Set(['SHAREPOINT_FILE_LOCKED', 'SHAREPOINT_QUOTA_EXCEEDED'])

/** 서버가 뜻을 정해 준 SharePoint 실패인가(이름 충돌·권한·용량 등) — 일시 실패(502 등)는 이 코드가 없다. */
const isSharePointFailure = (err: unknown): boolean => extractApiErrorCode(err)?.startsWith('SHAREPOINT_') === true

const defaultDeps: M365UploadDeps = { api: m365DriveApi, storage: safeLocalStorage, sleep, waitForOnline }

/**
 * 세션 토큰을 남기는 키 — 처리 방법(conflict)은 세션을 열 때 서버에 굳으므로 키에 넣어,
 * 같은 파일을 다른 방법으로 다시 고르면 앞선 세션을 이어 쓰지 않게 한다.
 */
export function m365UploadSessionKey(root: M365UploadPlace, conflict: UploadConflict, file: File): string {
  return `m365-upload:${root.accountId}:${root.driveId}:${root.itemId ?? 'root'}:${conflict}:${file.name}:${file.size}:${file.lastModified}`
}

/**
 * 라이브러리 폴더에 파일 하나를 올리고 만들어진 항목을 돌려준다.
 * 취소(signal)면 진행 중 요청을 끊고 서버 세션을 지운 뒤 axios 취소 오류를 그대로 던진다.
 */
export async function uploadM365File(
  root: M365UploadPlace,
  file: File,
  conflict: UploadConflict,
  options: { signal?: AbortSignal; onProgress?: (percent: number) => void } = {},
  deps: M365UploadDeps = defaultDeps,
): Promise<SharePointItem> {
  const { signal, onProgress } = options
  const { api } = deps
  const target = {
    accountId: root.accountId,
    ...(root.itemId != null ? { itemId: root.itemId } : {}),
    fileName: file.name,
  }
  if (file.size === 0) return api.createEmptyFile(root.driveId, { ...target, conflict }, signal)

  // 어댑터(클로저)가 바꾸는 값은 객체에 담는다 — 취소 때 지울 토큰과, 마지막 조각 응답으로 받은 완성 항목.
  const state: { token: string | null; item: SharePointItem | null } = { token: null, item: null }
  const toSession = ({ token, chunkSize, receivedBytes, size }: M365UploadSession) => ({
    id: token,
    chunkSize,
    receivedBytes,
    size,
  })

  const adapter: ChunkedAdapter<string, SharePointItem> = {
    // 남긴 세션이 살아 있으면 그 상태로, 아니면(404·크기 다름) 새로 연다.
    async open(savedToken) {
      if (savedToken) {
        // 상태 조회 중 취소돼도 이 세션을 DELETE 하도록 먼저 잡아 둔다.
        state.token = savedToken
        try {
          const saved = await api.getUploadSession(savedToken, signal)
          if (saved.size === file.size) return toSession(saved)
        } catch (err) {
          // 만료(404)뿐 아니라 서버가 뜻을 정해 준 실패(잠김·용량 부족 등)로 상태도 못 읽으면 새로 연다 —
          // 그런 세션을 남기면 「다시 시도」가 매번 여기서 같은 실패로 끝난다.
          if (statusOf(err) !== 404 && !isSharePointFailure(err)) throw err
        }
        state.token = null
      }
      const started = await api.startUploadSession(root.driveId, { ...target, size: file.size, conflict }, signal)
      state.token = started.token
      return toSession(started)
    },
    status: (token) => api.getUploadSession(token, signal),
    async put(token, offset, blob, onLoaded, putSignal) {
      const result = await api.putUploadChunk(token, offset, blob, putSignal, onLoaded)
      if (result.item) state.item = result.item
      return result
    },
    // 마지막 조각에서 이미 끝났으면 요청 없이 그 항목을 돌려준다 — 끝난 세션에 complete 를 부르면 안 된다.
    complete: async (token) => state.item ?? api.completeUploadSession(token, signal),
    // SHAREPOINT_* 는 서버가 뜻을 정해 준 실패다(이름 충돌·권한·용량 등) — 같은 세션으로 다시 보내지 않는다. 일시 실패는 502 로 온다.
    isFinal: isSharePointFailure,
    // 그중 잠김·용량 부족은 세션을 남겨, 「다시 시도」가 큰 파일을 처음부터 올리지 않고 받은 곳(다 받았으면 확정)부터 잇는다.
    keepsSession: (err) => RESUMABLE_CODES.has(extractApiErrorCode(err) ?? ''),
  }

  try {
    return await runChunkedUpload(file, m365UploadSessionKey(root, conflict, file), adapter, { signal, onProgress }, deps)
  } catch (err) {
    // 취소 — 서버 세션을 지운다. 지우기 실패는 세션 만료가 맡으니 무시한다.
    if (axios.isCancel(err) && state.token) await api.cancelUploadSession(state.token).catch(() => undefined)
    throw err
  }
}
