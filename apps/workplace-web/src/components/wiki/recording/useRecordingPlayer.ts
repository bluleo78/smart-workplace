// 노트 녹음 재생기(WP-3232) — 노트마다 <audio> 하나를 두고 여러 녹음이 번갈아 쓴다(다른 녹음을 재생하면 앞의 것은 저절로 멈춘다).
// 소리 주소는 봉인 주소라 1시간 동안 캐시해 같은 녹음을 다시 눌러도 발급을 반복하지 않는다(감사는 내려받기 주소 발급에만 남는다).
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { wikiRecordingApi } from '@/api/wikiRecording'
import { useAuth } from '@/hooks/useAuth'
import { extractApiErrorCode, handleApiError } from '@/lib/api-error'

/** 재생 주소를 다시 쓰는 시간(1시간) — 서버 수명보다 짧게 둔다(드라이브 재생 주소와 같은 규칙). */
const PLAYBACK_URL_STALE_MS = 60 * 60 * 1000

/** 재생기 상태 — id 는 화면이 가리키는 녹음(없으면 null. 주소를 받는 중이거나 못 받았으면 소리는 아직 올라가지 않았다), positionMs 는 그 녹음의 재생 위치. */
export interface RecordingPlayerState {
  id: number | null
  playing: boolean
  positionMs: number
}

export interface RecordingPlayer {
  /** recordingId 를 atMs(생략하면 그 녹음의 지금 자리, 처음 올리면 0)부터 재생한다. */
  play(recordingId: number, atMs?: number): void
  pause(): void
  seek(ms: number): void
  /** 지금의 재생 차례를 적어 둔다 — 돌려준 함수는 그 뒤 재생·정지가 없었을 때만 true 다. 도는 중인 재생 요청은 건드리지 않는다. */
  snapshot(): () => boolean
  /** 주소를 기다리는 재생 요청을 버린다 — 이미 소리가 나는 재생은 그대로 둔다. */
  cancelPending(): void
  state: RecordingPlayerState
}

/** 섹션이 <audio> 에 달아 훅이 요소를 들게 하는 ref(콜백 — 요소가 생기면 이벤트를 단다). */
export type AudioRef = (el: HTMLAudioElement | null) => void

/**
 * 재생기 훅. onAudioDeleted 는 소리가 이미 지워진 녹음(409 RECORDING_AUDIO_DELETED)일 때 불린다 — 호출부가 목록을 다시 받는다.
 * atMs 는 자리를 지정한 재생(근거 칩·전문 시각)이었으면 그 자리, 아니면 null 이다 — 호출부가 전문의 그 자리를 대신 연다(WP-3234).
 */
export function useRecordingPlayer(onAudioDeleted?: (recordingId: number, atMs: number | null) => void): RecordingPlayer & { audioRef: AudioRef } {
  const qc = useQueryClient()
  const { user, activeTenant } = useAuth()
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null)
  // 요소를 고치는 곳(주소·위치·재생)은 state 값이 아니라 ref 로 든다 — 같은 요소지만 렌더 값을 직접 바꾸지 않게.
  const elRef = useRef<HTMLAudioElement | null>(null)
  const setAudio = useCallback((el: HTMLAudioElement | null) => {
    elRef.current = el
    setAudioEl(el)
  }, [])
  const [state, setState] = useState<RecordingPlayerState>({
    id: null,
    playing: false,
    positionMs: 0,
  })
  // 이벤트 안에서 「화면이 가리키는 녹음·자리」를 바로 읽도록 같은 값을 ref 로도 든다 — 상태는 update 로만 바꾼다.
  const stateRef = useRef(state)
  const update = useCallback((patch: Partial<RecordingPlayerState>) => {
    stateRef.current = { ...stateRef.current, ...patch }
    setState(stateRef.current)
  }, [])
  /** 지금 audio.src 가 가리키는 녹음 — 주소를 받는 중이거나 못 받았으면 화면의 녹음(state.id)과 다를 수 있다. */
  const loadedIdRef = useRef<number | null>(null)
  /** 주소 다시 받기를 이미 쓴 녹음 — 재생이 실제로 시작(playing)되면 풀린다. 연속 실패가 요청을 되풀이하지 않게 한다. */
  const reissuedRef = useRef(new Set<number>())
  /** 올려 둔 소리가 깨졌는가 — 이어 재생하지 않고 새 주소를 받는다. 멈춘 자리는 새 주소를 물리기 전까지 요소에 남는다. */
  const brokenRef = useRef(false)
  /** 가장 나중에 낸 재생 요청 번호 — 늦게 도착한 앞 요청의 응답을 버린다. */
  const requestRef = useRef(0)
  /** 마지막 재생이 지정한 자리 — 쥐고 있던 주소가 거절돼 다시 받을 때도 같은 자리를 알리려고 둔다(지정 없으면 null). */
  const targetRef = useRef<number | null>(null)
  const onDeletedRef = useRef(onAudioDeleted)
  useEffect(() => {
    onDeletedRef.current = onAudioDeleted
  })

  const userId = user?.id ?? null
  const tenantId = activeTenant?.tenantId ?? null

  /** 녹음마다의 주소 캐시 키 — 받는 곳과 버리는 곳이 같은 키를 쓴다. */
  const urlKey = useCallback((id: number) => ['wiki-recording-playback-url', userId, tenantId, id], [userId, tenantId])

  /** 봉인 주소 — 캐시에 있으면 다시 쓴다(깨진 주소는 오류 때 캐시에서 지운다). */
  const issueUrl = useCallback(
    (id: number) =>
      qc.fetchQuery({
        queryKey: urlKey(id),
        queryFn: () => wikiRecordingApi.playbackUrl(id).then((r) => r.data),
        staleTime: PLAYBACK_URL_STALE_MS,
        // 캐시를 1시간 쥐어 둔다 — 기본 5분이면 지워져 다시 눌러 들을 때마다 새 봉인 주소(감사 1건)를 받는다.
        gcTime: PLAYBACK_URL_STALE_MS,
      }),
    [qc, urlKey],
  )

  /**
   * 버린 요청이 화면 상태를 바꿔 놓았으면 실제로 올려 둔 녹음으로 되돌린다 — 요청할 때 앞 소리를 멈췄으니 대개 멈춘 모양이다.
   * 지정한 자리도 버린 요청의 것이라 지운다.
   */
  const restoreLoaded = useCallback(() => {
    const loaded = loadedIdRef.current
    const audio = elRef.current
    targetRef.current = null
    if (stateRef.current.id === loaded) return
    update({ id: loaded, playing: !!audio && !audio.paused, positionMs: (audio?.currentTime ?? 0) * 1000 })
  }, [update])

  /** 주소를 받아 audio 에 물리고 atMs 부터 재생한다. */
  const start = useCallback(
    async (id: number, atMs: number) => {
      const audio = elRef.current
      if (!audio) return
      const req = ++requestRef.current
      // 다른 녹음이면 주소를 요청하기 전에 앞 소리를 멈춘다 — 늦거나 실패해도 화면과 소리가 같다. 앞 녹음의 자리는 요소에 남는다.
      if (loadedIdRef.current !== id) audio.pause()
      update({ id, playing: false, positionMs: atMs })
      let url: string
      try {
        url = (await issueUrl(id)).url
      } catch (err) {
        if (req !== requestRef.current) return
        // 앞 소리는 이미 멈췄으니 이 녹음이 멈춘 것으로 둔다 — 다시 누르면 화면의 자리에서 시작한다.
        update({ playing: false })
        // 소리가 이미 지워진 녹음이면 호출부가 목록을 다시 받아 줄이 만료로 바뀌게 한다.
        if (extractApiErrorCode(err) === 'RECORDING_AUDIO_DELETED') onDeletedRef.current?.(id, targetRef.current)
        else handleApiError(err, '소리를 불러오지 못했습니다')
        return
      }
      // 기다리는 사이 노트를 떠났으면(요소가 사라짐) 틀지 않는다 — 떼어 낸 요소도 소리가 나는데 멈출 단추가 없다.
      if (req !== requestRef.current || elRef.current !== audio) return
      audio.src = url
      loadedIdRef.current = id
      brokenRef.current = false
      // 받는 동안 막대를 옮겼을 수 있어 지금 화면의 자리에서 시작한다.
      audio.currentTime = stateRef.current.positionMs / 1000
      try {
        await audio.play()
        if (req === requestRef.current) update({ playing: true })
      } catch {
        // 자동 재생 차단·중간에 다른 재생으로 바뀜 — 멈춘 상태로 둔다.
        if (req === requestRef.current) update({ playing: false })
      }
    },
    [issueUrl, update],
  )

  // 요소 이벤트 → 상태. 주소 만료 등 미디어 오류는 녹음마다 한 번만 새 주소를 받아 듣던 자리에서 잇는다.
  useEffect(() => {
    const audio = audioEl
    if (!audio) return
    // 올려 둔 녹음이 화면의 녹음과 다르면 그 소리의 이벤트는 화면에 섞지 않는다.
    const isShown = () => loadedIdRef.current != null && loadedIdRef.current === stateRef.current.id
    const onTime = () => {
      if (isShown()) update({ positionMs: audio.currentTime * 1000 })
    }
    const onPlaying = () => {
      if (loadedIdRef.current != null) reissuedRef.current.delete(loadedIdRef.current)
      if (isShown()) update({ playing: true })
    }
    const onPaused = () => update({ playing: false })
    const onError = () => {
      const id = loadedIdRef.current
      if (id == null || brokenRef.current) return
      // 깨진 소리는 이어 재생하지 않고 주소도 버린다 — 다시 누르면 새 주소를 받는다.
      brokenRef.current = true
      qc.removeQueries({ queryKey: urlKey(id), exact: true })
      // 화면이 이미 다른 녹음이면 여기서 끝낸다 — 다시 받으면 그 녹음을 가로챈다.
      if (id !== stateRef.current.id) return
      // 듣던 자리를 화면에 남긴다 — 다시 받기가 실패해도 다음에 누를 때 여기서 잇는다.
      const positionMs = audio.currentTime * 1000
      update({ playing: false, positionMs })
      if (reissuedRef.current.has(id)) return
      reissuedRef.current.add(id)
      void start(id, positionMs)
    }
    audio.addEventListener('timeupdate', onTime)
    audio.addEventListener('playing', onPlaying)
    audio.addEventListener('pause', onPaused)
    audio.addEventListener('ended', onPaused)
    audio.addEventListener('error', onError)
    return () => {
      audio.removeEventListener('timeupdate', onTime)
      audio.removeEventListener('playing', onPlaying)
      audio.removeEventListener('pause', onPaused)
      audio.removeEventListener('ended', onPaused)
      audio.removeEventListener('error', onError)
    }
  }, [audioEl, qc, urlKey, start, update])

  const play = useCallback(
    (id: number, atMs?: number) => {
      const audio = elRef.current
      if (!audio) return
      reissuedRef.current.delete(id)
      targetRef.current = atMs ?? null
      if (loadedIdRef.current === id && !brokenRef.current) {
        // 이미 올려 둔 녹음 — 자리만 옮겨 이어 재생한다. 다른 녹음의 주소를 받는 중이었으면 그 요청이 돌아와 가로채지 못하게 무효로 만든다.
        requestRef.current++
        if (atMs != null) audio.currentTime = atMs / 1000
        update({ id, playing: true, positionMs: audio.currentTime * 1000 })
        void audio.play().catch(() => update({ playing: false }))
        return
      }
      // 자리를 주지 않으면 화면이 가리키던 녹음은 화면의 자리에서, 바꾸는 사이 깨진 녹음은 요소에 남은 자리에서, 처음 올리는 녹음은 0 부터.
      const shownMs = stateRef.current.id === id ? stateRef.current.positionMs : undefined
      const heldMs = loadedIdRef.current === id ? audio.currentTime * 1000 : 0
      void start(id, atMs ?? shownMs ?? heldMs)
    },
    [start, update],
  )

  const pause = useCallback(() => {
    // 주소를 받는 중이면 그 요청이 돌아와 재생을 시작하지 못하게 번호를 올려 무효로 만든다.
    requestRef.current++
    elRef.current?.pause()
    update({ playing: false })
  }, [update])

  const seek = useCallback(
    (ms: number) => {
      // 화면의 녹음이 아직 올라가지 않았으면 앞 녹음의 자리를 건드리지 않고 화면의 자리만 바꾼다.
      if (elRef.current && loadedIdRef.current === stateRef.current.id) elRef.current.currentTime = ms / 1000
      update({ positionMs: ms })
    },
    [update],
  )

  const snapshot = useCallback(() => {
    const req = requestRef.current
    return () => req === requestRef.current
  }, [])

  const cancelPending = useCallback(() => {
    requestRef.current++
    restoreLoaded()
  }, [restoreLoaded])

  return useMemo(
    () => ({ play, pause, seek, snapshot, cancelPending, state, audioRef: setAudio }),
    [play, pause, seek, snapshot, cancelPending, state, setAudio],
  )
}
