// 노트 녹음 재생기(WP-3232) — 노트마다 <audio> 하나를 두고 여러 녹음이 번갈아 쓴다(다른 녹음을 재생하면 앞의 것은 저절로 멈춘다).
// 소리 주소는 봉인 주소라 1시간 동안 캐시해 같은 녹음을 다시 눌러도 발급을 반복하지 않는다(감사는 내려받기 주소 발급에만 남는다).
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { wikiRecordingApi } from '@/api/wikiRecording'
import { useAuth } from '@/hooks/useAuth'
import { extractApiErrorCode, handleApiError } from '@/lib/api-error'

/** 재생 주소를 다시 쓰는 시간(1시간) — 서버 수명보다 짧게 둔다(드라이브 재생 주소와 같은 규칙). */
const PLAYBACK_URL_STALE_MS = 60 * 60 * 1000

/** 재생기 상태 — id 는 지금 올려 둔 녹음(없으면 null), positionMs 는 재생 위치. */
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
  /** 곧 재생할 차례를 잡는다 — 돌려준 함수는 그 뒤 다른 재생·정지·차례 잡기가 없었을 때만 true 다. */
  reserve(): () => boolean
  state: RecordingPlayerState
}

/** 섹션이 <audio> 에 달아 훅이 요소를 들게 하는 ref(콜백 — 요소가 생기면 이벤트를 단다). */
export type AudioRef = (el: HTMLAudioElement | null) => void

/**
 * 재생기 훅. onAudioDeleted 는 소리가 이미 지워진 녹음(409 RECORDING_AUDIO_DELETED)일 때 불린다 — 호출부가 목록을 다시 받는다.
 */
export function useRecordingPlayer(onAudioDeleted?: (recordingId: number) => void): RecordingPlayer & { audioRef: AudioRef } {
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
  /** 지금 audio.src 가 가리키는 녹음. */
  const loadedIdRef = useRef<number | null>(null)
  /** 주소 다시 받기를 이미 쓴 녹음 — 재생이 실제로 시작(playing)되면 풀린다. 연속 실패가 요청을 되풀이하지 않게 한다. */
  const reissuedRef = useRef(new Set<number>())
  /** 가장 나중에 낸 재생 요청 번호 — 늦게 도착한 앞 요청의 응답을 버린다. */
  const requestRef = useRef(0)
  const onDeletedRef = useRef(onAudioDeleted)
  useEffect(() => {
    onDeletedRef.current = onAudioDeleted
  })

  const userId = user?.id ?? null
  const tenantId = activeTenant?.tenantId ?? null

  /** 봉인 주소 — fresh 면 캐시를 쓰지 않고 새로 받는다(만료 뒤 다시 받기). */
  const issueUrl = useCallback(
    (id: number, fresh: boolean) =>
      qc.fetchQuery({
        queryKey: ['wiki-recording-playback-url', userId, tenantId, id],
        queryFn: () => wikiRecordingApi.playbackUrl(id).then((r) => r.data),
        staleTime: fresh ? 0 : PLAYBACK_URL_STALE_MS,
        // 캐시를 1시간 쥐어 둔다 — 기본 5분이면 지워져 다시 눌러 들을 때마다 새 봉인 주소(감사 1건)를 받는다.
        gcTime: PLAYBACK_URL_STALE_MS,
      }),
    [qc, userId, tenantId],
  )

  /** 주소를 받아 audio 에 물리고 atMs 부터 재생한다. */
  const start = useCallback(
    async (id: number, atMs: number, fresh: boolean) => {
      const audio = elRef.current
      if (!audio) return
      const req = ++requestRef.current
      setState({ id, playing: false, positionMs: atMs })
      let url: string
      try {
        url = (await issueUrl(id, fresh)).url
      } catch (err) {
        if (req !== requestRef.current) return
        setState((s) => ({ ...s, playing: false }))
        // 소리가 이미 지워진 녹음이면 호출부가 목록을 다시 받아 줄이 만료로 바뀌게 한다.
        if (extractApiErrorCode(err) === 'RECORDING_AUDIO_DELETED') onDeletedRef.current?.(id)
        else handleApiError(err, '소리를 불러오지 못했습니다')
        return
      }
      if (req !== requestRef.current) return
      audio.src = url
      loadedIdRef.current = id
      audio.currentTime = atMs / 1000
      try {
        await audio.play()
        if (req === requestRef.current) setState((s) => ({ ...s, playing: true }))
      } catch {
        // 자동 재생 차단·중간에 다른 재생으로 바뀜 — 멈춘 상태로 둔다.
        if (req === requestRef.current) setState((s) => ({ ...s, playing: false }))
      }
    },
    [issueUrl],
  )

  // 요소 이벤트 → 상태. 주소 만료 등 미디어 오류는 녹음마다 한 번만 새 주소를 받아 듣던 자리에서 잇는다.
  useEffect(() => {
    const audio = audioEl
    if (!audio) return
    const onTime = () => setState((s) => (s.id == null ? s : { ...s, positionMs: audio.currentTime * 1000 }))
    const onPlaying = () => {
      if (loadedIdRef.current != null) reissuedRef.current.delete(loadedIdRef.current)
      setState((s) => ({ ...s, playing: true }))
    }
    const onPaused = () => setState((s) => ({ ...s, playing: false }))
    const onError = () => {
      const id = loadedIdRef.current
      if (id == null) return
      if (reissuedRef.current.has(id)) {
        setState((s) => ({ ...s, playing: false }))
        return
      }
      reissuedRef.current.add(id)
      void start(id, audio.currentTime * 1000, true)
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
  }, [audioEl, start])

  const play = useCallback(
    (id: number, atMs?: number) => {
      const audio = elRef.current
      if (!audio) return
      reissuedRef.current.delete(id)
      if (loadedIdRef.current === id && audio.src) {
        // 이미 올려 둔 녹음 — 자리만 옮겨 이어 재생한다. 다른 녹음의 주소를 받는 중이었으면 그 요청이 돌아와 가로채지 못하게 무효로 만든다.
        requestRef.current++
        if (atMs != null) audio.currentTime = atMs / 1000
        setState({ id, playing: true, positionMs: audio.currentTime * 1000 })
        void audio.play().catch(() => setState((s) => ({ ...s, playing: false })))
        return
      }
      void start(id, atMs ?? 0, false)
    },
    [start],
  )

  const pause = useCallback(() => {
    // 주소를 받는 중이면 그 요청이 돌아와 재생을 시작하지 못하게 번호를 올려 무효로 만든다.
    requestRef.current++
    elRef.current?.pause()
    setState((s) => ({ ...s, playing: false }))
  }, [])

  const seek = useCallback((ms: number) => {
    if (elRef.current) elRef.current.currentTime = ms / 1000
    setState((s) => ({ ...s, positionMs: ms }))
  }, [])

  const reserve = useCallback(() => {
    const req = ++requestRef.current
    return () => req === requestRef.current
  }, [])

  return useMemo(() => ({ play, pause, seek, reserve, state, audioRef: setAudio }), [play, pause, seek, reserve, state, setAudio])
}
