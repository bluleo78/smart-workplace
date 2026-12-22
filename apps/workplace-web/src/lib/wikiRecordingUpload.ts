/**
 * 노트 회의 녹음 올리기(WP-3232) — 나눠 올리기 핵심(chunkedUploadCore)에 녹음 API 어댑터를 붙이고, 진행 상태를 모듈 저장소에 둔다.
 *
 * 왜 모듈 저장소인가: 회의 녹음은 수백 MB 라 올리는 데 몇 분이 걸린다. 그 사이 다른 노트로 옮겨도 올리기가 이어져야 하므로
 * 진행 상태·취소 손잡이를 화면(컴포넌트) 밖 모듈 변수에 두고, 녹음 칸은 useSyncExternalStore 로 읽기만 한다.
 * 앱 루트에 Provider 를 더하지 않아도 된다.
 *
 * 녹음은 크기와 무관하게 늘 나눠 올린다(드라이브처럼 20MB 이하 한 번 올리기 경로가 없다 — 서버가 세션 API 만 연다).
 * 로그아웃·계정 전환(onIdentityChange) 때는 진행 중 요청을 끊고 진행률·세션 기억을 비워, 다음 사용자가 남의 올리기를 잇지 않게 한다.
 */
import { useMemo, useSyncExternalStore } from 'react'

import { wikiRecordingApi } from '@/api/wikiRecording'
import type { Recording } from '@/types/wikiRecording'

import { sleep, waitForOnline } from './abortableWait'
import { onIdentityChange } from './auth/identityChange'
import { type ChunkedAdapter, type ChunkedCoreDeps, forgetSessionsByPrefix, runChunkedUpload, statusOf } from './chunkedUploadCore'
import { safeLocalStorage } from './safeLocalStorage'

/** 녹음 파일 크기 상한(1GB) — 서버 workplace.wiki.recording.max-bytes 와 같다. 넘으면 화면이 요청 없이 막는다. */
export const RECORDING_MAX_BYTES = 1024 * 1024 * 1024

/** 녹음 파일 고르기의 accept — 서버 AudioSniffer 가 최종 판정하니 확장자·audio/* 로 느슨하게 거른다. */
export const RECORDING_ACCEPT = '.mp3,.m4a,.wav,.webm,.ogg,.flac,.aac,audio/*'

/** 세션 기억 키의 머리 — 신원이 바뀌면 이 머리로 시작하는 키를 모두 지운다. */
const SESSION_KEY_PREFIX = 'wiki-recording:'

/** 올리는 중인 녹음 하나의 진행 — recordingId 는 서버가 녹음을 연 뒤에야 생긴다. */
export interface RecordingUploadProgress {
  pageId: number
  recordingId: number | null
  percent: number
}

/** 진행 중 올리기 한 건 — 진행(바깥에 보이는 값)과 끊기 손잡이. */
interface ActiveUpload {
  progress: RecordingUploadProgress
  controller: AbortController
}

const coreDeps: ChunkedCoreDeps = {
  // localStorage 접근 자체가 던질 수 있다 — 그땐(null) 이어 올리기 없이 올린다.
  storage: safeLocalStorage,
  sleep,
  waitForOnline,
}

/** 진행 중 올리기 — 넣은 순서대로(먼저 시작한 것이 앞). */
const active = new Set<ActiveUpload>()
const listeners = new Set<() => void>()
/** 바깥에 내주는 스냅샷 — 바뀔 때만 새 배열로 바꿔 useSyncExternalStore 가 쓸데없이 다시 그리지 않게 한다. */
let snapshot: readonly RecordingUploadProgress[] = []
let identityHooked = false

/** 스냅샷을 새로 만들고 구독자에게 알린다. */
function publish(): void {
  snapshot = [...active].map((u) => u.progress)
  for (const listener of [...listeners]) listener()
}

/** 진행 항목 하나를 바꾼다 — 이미 치운(취소·신원 바뀜) 항목이면 무시한다. */
function update(upload: ActiveUpload, patch: Partial<RecordingUploadProgress>): void {
  if (!active.has(upload)) return
  upload.progress = { ...upload.progress, ...patch }
  publish()
}

/** 저장소에서 녹음 세션 키를 지운다 — recordingId 를 주면 그 녹음을 가리키는 키만. 저장소 오류는 삼킨다(이어 올리기만 못 한다). */
function forgetSessions(recordingId?: number): void {
  try {
    const store = safeLocalStorage()
    if (!store) return
    forgetSessionsByPrefix(store, SESSION_KEY_PREFIX, recordingId)
  } catch {
    // 저장소가 막혀 있으면 지울 것도 없다.
  }
}

/** 진행 중 올리기를 모두 끊고 진행·세션 기억을 비운다 — 신원 바뀜·테스트 정리가 쓴다. 서버 녹음은 지우지 않는다(토큰이 바뀌는 중이다). */
function abortAll(): void {
  for (const upload of active) upload.controller.abort()
  active.clear()
  forgetSessions()
  publish()
}

/** 처음 쓰일 때 한 번만 신원 바뀜을 구독한다 — 모듈이 불러와지기만 해서는 구독하지 않는다. */
function hookIdentityOnce(): void {
  if (identityHooked) return
  identityHooked = true
  onIdentityChange(abortAll)
}

/** 세션 기억 키 — 같은 노트에 같은 파일(이름·크기·수정 시각)을 다시 고를 때만 이어 올린다. */
export function recordingSessionKey(pageId: number, file: File): string {
  return `${SESSION_KEY_PREFIX}${pageId}:${file.name}:${file.size}:${file.lastModified}`
}

/** 녹음 API 를 나눠 올리기 핵심에 잇는 어댑터. start 응답엔 size 가 없어 파일 크기로 채운다. */
function recordingAdapter(pageId: number, file: File, signal: AbortSignal): ChunkedAdapter<number, Recording> {
  return {
    // 남긴 녹음이 아직 올리는 중이면 그 상태로, 없어졌으면(404·410) 새 녹음을 연다.
    async open(savedId) {
      if (savedId != null) {
        try {
          const { data } = await wikiRecordingApi.uploadStatus(savedId, signal)
          // 같은 지문인데 크기가 다르면(있어선 안 되지만) 믿지 않고 새로 시작한다.
          if (data.size === file.size) return data
        } catch (err) {
          const status = statusOf(err)
          if (status !== 404 && status !== 410) throw err
        }
      }
      const { data } = await wikiRecordingApi.start(pageId, { fileName: file.name, size: file.size }, signal)
      return { ...data, size: file.size }
    },
    status: async (id) => (await wikiRecordingApi.uploadStatus(id, signal)).data,
    put: async (id, offset, blob, onLoaded, putSignal) => (await wikiRecordingApi.putChunk(id, offset, blob, onLoaded, putSignal)).data,
    complete: async (id) => (await wikiRecordingApi.complete(id, signal)).data,
    // 저장소엔 문자열로 남는다 — 숫자가 아니면 믿지 않고 새로 연다.
    parseSavedId: (raw) => {
      const id = Number(raw)
      return Number.isSafeInteger(id) && id > 0 ? id : null
    },
  }
}

/**
 * 노트에 녹음 파일 하나를 올린다 — 진행은 getRecordingUploads·useRecordingUploads 로 보이고, 화면이 사라져도 이어진다.
 * 끝나면(성공·실패·취소 모두) 진행 항목을 치운다. 취소·신원 바뀜이면 axios 취소 오류로 reject 한다.
 */
export async function startRecordingUpload(pageId: number, file: File): Promise<Recording> {
  hookIdentityOnce()
  const upload: ActiveUpload = { progress: { pageId, recordingId: null, percent: 0 }, controller: new AbortController() }
  active.add(upload)
  publish()
  const { signal } = upload.controller
  try {
    return await runChunkedUpload(
      file,
      recordingSessionKey(pageId, file),
      recordingAdapter(pageId, file, signal),
      {
        signal,
        onProgress: (percent) => update(upload, { percent }),
        onSession: (recordingId) => update(upload, { recordingId }),
      },
      coreDeps,
    )
  } finally {
    if (active.delete(upload)) publish()
  }
}

/**
 * 녹음 올리기를 취소한다 — 진행 중이면 요청을 끊고, 서버 녹음을 지우고(DELETE), 그 녹음을 가리키는 세션 기억을 지운다.
 * 이 화면에서 시작하지 않은(새로고침 전에 시작한) 올리는 중 녹음도 DELETE·기억 지우기는 한다.
 */
export async function cancelRecordingUpload(recordingId: number): Promise<void> {
  for (const upload of [...active]) {
    if (upload.progress.recordingId !== recordingId) continue
    upload.controller.abort()
    active.delete(upload)
  }
  publish()
  forgetSessions(recordingId)
  try {
    await wikiRecordingApi.remove(recordingId)
  } catch (err) {
    // 이미 없는 녹음(404)이면 지운 것과 같다.
    if (statusOf(err) !== 404) throw err
  }
}

/** 진행 변화를 구독한다 — 돌려준 함수로 끊는다. */
export function subscribeRecordingUploads(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 지금 진행 중인 올리기의 스냅샷 — 바뀔 때만 새 배열이다. */
export function getRecordingUploads(): readonly RecordingUploadProgress[] {
  return snapshot
}

/** 이 노트에서 진행 중인 녹음 올리기 — 녹음 칸이 「올리는 중 42%」 줄을 그리는 데 쓴다. */
export function useRecordingUploads(pageId: number): RecordingUploadProgress[] {
  const all = useSyncExternalStore(subscribeRecordingUploads, getRecordingUploads)
  return useMemo(() => all.filter((u) => u.pageId === pageId), [all, pageId])
}

/** 테스트 정리 — 진행 중 올리기를 끊고 진행·세션 기억을 비운다. */
export function __resetRecordingUploadsForTest(): void {
  abortAll()
}
