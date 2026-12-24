// 노트 녹음 재생기(WP-3232) — 노트마다 <audio> 하나를 두고 여러 녹음이 번갈아 쓴다(다른 녹음을 재생하면 앞의 것은 저절로 멈춘다).
// 소리 주소는 봉인 주소라 1시간 동안 캐시해 같은 녹음을 다시 눌러도 발급을 반복하지 않는다(감사는 내려받기 주소 발급에만 남는다).
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { wikiRecordingApi } from '@/api/wikiRecording'
import { useAuth } from '@/hooks/useAuth'
import { extractApiErrorCode, handleApiError } from '@/lib/api-error'

import { focusAfterListening, type FocusPosition } from './currentLine'

/** 재생 주소를 다시 쓰는 시간(1시간) — 서버 수명보다 짧게 둔다(드라이브 재생 주소와 같은 규칙). */
const PLAYBACK_URL_STALE_MS = 60 * 60 * 1000

/** 다시 받은 뒤 이만큼 넘게 들었거나 그 자리를 이만큼 넘게 지나면 새 주소가 멀쩡하다고 보고 다시 받기를 또 허용한다 — 재생 시작(playing)만으로는 같은 자리에서 깨지는 소리를 거르지 못한다. */
const REISSUE_RESET_MS = 5000

/**
 * 재생기 상태 — id 는 화면이 가리키는 녹음(없으면 null. 주소를 받는 중이거나 못 받았으면 소리는 아직 올라가지 않았다), positionMs 는 그 녹음의 재생 위치.
 * loading 은 소리 주소를 요청한 때부터 재생이 시작되거나 실패·취소될 때까지 true — 그동안에도 멈출 수 있게 playing 과 따로 둔다(WP-3369).
 */
export interface RecordingPlayerState {
  id: number | null
  playing: boolean
  loading: boolean
  positionMs: number
  /** 화면이 떠난 녹음(아직 올리지 못한 것)의 고른 자리 — 미디어 키로 앞 녹음을 틀어 화면이 돌아가도, 다시 누르면 거기서 시작한다(WP-3377). */
  kept: { id: number; positionMs: number } | null
}

export interface RecordingPlayer {
  /** recordingId 를 atMs(생략하면 그 녹음의 지금 자리, 처음 올리면 0)부터 재생한다. */
  play(recordingId: number, atMs?: number): void
  /** 멈춘다. onlyId 를 주면 그 녹음을 재생하거나 받는 중일 때만 — 요청이 끝난 뒤 부르는 곳이 다른 녹음을 멈추거나, 멈춰 있는데도 사람의 조작으로 세어 기다리던 근거를 버리지 않게. */
  pause(onlyId?: number): void
  seek(ms: number): void
  /** 지금의 재생 차례를 적어 둔다 — 돌려준 함수는 그 뒤 재생·정지(미디어 키 등 단추 밖 포함)가 없었을 때만 true 다(깨진 소리를 스스로 다시 받는 것과 cancelPending 은 세지 않는다). 도는 중인 재생 요청은 건드리지 않는다. */
  snapshot(): () => boolean
  /** 주소를 기다리는 재생 요청을 버린다 — 이미 소리가 나는 재생은 그대로 둔다. */
  cancelPending(): void
  /** 주소를 받는 중인 녹음을 재생할 수 없게 된 것을 호출부가 먼저 알았을 때 — 받기를 버리고, 서버가 지워졌다고 답한 것과 같게 onAudioDeleted 로 알린다(WP-3377). */
  giveUpLoading(): void
  state: RecordingPlayerState
}

/** 섹션이 <audio> 에 달아 훅이 요소를 들게 하는 ref(콜백 — 요소가 생기면 이벤트를 단다). */
export type AudioRef = (el: HTMLAudioElement | null) => void

/**
 * 재생기 훅. onAudioDeleted 는 소리가 이미 지워진 녹음(409 RECORDING_AUDIO_DELETED)일 때 불린다 — 호출부가 목록을 다시 받는다.
 * at 은 자리를 지정한 재생(근거 칩·전문 시각)이었으면 듣던 자리, 아니면 null 이다 — 호출부가 전문의 그 자리를 대신 연다(WP-3234).
 * 지정한 자리에서 거의 움직이지 않았으면 지정한 자리다(focusAfterListening).
 */
export function useRecordingPlayer(onAudioDeleted?: (recordingId: number, at: FocusPosition | null) => void): RecordingPlayer & { audioRef: AudioRef } {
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
    loading: false,
    positionMs: 0,
    kept: null,
  })
  // 이벤트 안에서 「화면이 가리키는 녹음·자리」를 바로 읽도록 같은 값을 ref 로도 든다 — 상태는 update 로만 바꾼다.
  const stateRef = useRef(state)
  const update = useCallback((patch: Partial<RecordingPlayerState>) => {
    stateRef.current = { ...stateRef.current, ...patch }
    setState(stateRef.current)
  }, [])
  /** 지금 audio.src 가 가리키는 녹음 — 주소를 받는 중이거나 못 받았으면 화면의 녹음(state.id)과 다를 수 있다. */
  const loadedIdRef = useRef<number | null>(null)
  /**
   * 올려 둔 소리의 주소 다시 받기를 이미 썼으면 그 기록 — atMs 는 다시 받은 자리, heardMs 는 그 뒤 실제로 들은 길이, lastMs 는 거기까지 센 자리.
   * 충분히 더 듣거나 사람이 재생·막대를 만지면 풀린다(null). 연속 실패가 요청을 되풀이하지 않게 한다.
   */
  const reissuedRef = useRef<{ atMs: number; heardMs: number; lastMs: number } | null>(null)
  /** 올려 둔 소리가 깨졌는가 — 이어 재생하지 않고 새 주소를 받는다. 멈춘 자리는 새 주소를 물리기 전까지 요소에 남는다. */
  const brokenRef = useRef(false)
  /**
   * 올려 둔 소리를 계속 낼 참인가 — 깨졌을 때 다시 받아 이을지 가른다. 요소의 paused 로는 가르지 못한다: Chrome 은 재생 중에
   * 네트워크 오류로 깨지면 error 를 처리하는 도중에 paused 를 true 로 바꾼다(WP-3299).
   */
  const wantsSoundRef = useRef(false)
  /** 가장 나중에 낸 재생 요청 번호 — 늦게 도착한 앞 요청의 응답을 버린다. */
  const requestRef = useRef(0)
  /** 재생·정지의 차례(단추 밖의 재생·정지도 센다) — 스스로 다시 받기도 올리는 requestRef 와 따로 세어, 그것을 사람의 조작으로 보지 않게 한다(WP-3299). */
  const turnRef = useRef(0)
  /** 마지막 재생이 지정한 자리(지정 없으면 null) — 소리가 지워진 것을 알았을 때 전문을 열지 가른다. 여는 자리는 focusAfterListening 이 정한다. */
  const targetRef = useRef<number | null>(null)
  const onDeletedRef = useRef(onAudioDeleted)
  useEffect(() => {
    onDeletedRef.current = onAudioDeleted
  })

  /** 브라우저가 재생을 막았으면(자동 재생 차단) 낼 참이 아니다 — 주소가 거절된 실패(다른 이름의 오류)는 뒤이은 error 가 새 주소를 받는다. */
  const noteBlocked = useCallback((err: unknown) => {
    if (err instanceof DOMException && err.name === 'NotAllowedError') wantsSoundRef.current = false
  }, [])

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
   * 주소를 이미 물려 곧 소리가 날 재생은 playing 으로 남겨 멈출 수 있게 한다. 지정한 자리도 버린 요청의 것이라 지운다.
   */
  const restoreLoaded = useCallback(() => {
    const loaded = loadedIdRef.current
    const audio = elRef.current
    targetRef.current = null
    const playing = !!audio && !audio.paused && !brokenRef.current
    // 화면의 녹음이 그대로면 자리는 두고 받는 중 표시만 푼다.
    if (stateRef.current.id === loaded) update({ playing, loading: false })
    else update({ id: loaded, playing, loading: false, positionMs: (audio?.currentTime ?? 0) * 1000 })
  }, [update])

  /** 화면의 녹음은 소리가 지워졌다고 알린다 — 자리를 지정한 재생이었어도 그 뒤 더 들었을 수 있어 화면의 자리로 가리킨다(WP-3369). */
  const notifyDeleted = useCallback(() => {
    const { id, positionMs } = stateRef.current
    const target = targetRef.current
    if (id != null) onDeletedRef.current?.(id, target == null ? null : focusAfterListening(target, positionMs))
  }, [])

  /** 주소를 받아 audio 에 물리고 atMs 부터 재생한다. */
  const start = useCallback(
    async (id: number, atMs: number) => {
      const audio = elRef.current
      if (!audio) return
      const req = ++requestRef.current
      // 다른 녹음이면 주소를 요청하기 전에 앞 소리를 멈춘다 — 늦거나 실패해도 화면과 소리가 같다. 앞 녹음의 자리는 요소에 남는다.
      if (loadedIdRef.current !== id) {
        wantsSoundRef.current = false
        audio.pause()
      }
      // 이 녹음을 다시 받기 시작하면 남겨 둔 자리는 다 쓴 것이다.
      const kept = stateRef.current.kept?.id === id ? null : stateRef.current.kept
      update({ id, playing: false, loading: true, positionMs: atMs, kept })
      let url: string
      try {
        url = (await issueUrl(id)).url
      } catch (err) {
        if (req !== requestRef.current) return
        // 미디어 키로 튼 깨진 소리면 요소는 재생 중으로 남아 있다 — 멈춰 두어야 다음 미디어 키가 정지가 아니라 재생이 된다(WP-3377).
        if (loadedIdRef.current === id) {
          wantsSoundRef.current = false
          audio.pause()
        }
        // 앞 소리는 이미 멈췄으니 이 녹음이 멈춘 것으로 둔다 — 다시 누르면 화면의 자리에서 시작한다.
        update({ playing: false, loading: false })
        // 소리가 이미 지워진 녹음이면 호출부가 목록을 다시 받아 줄이 만료로 바뀌게 한다.
        if (extractApiErrorCode(err) === 'RECORDING_AUDIO_DELETED') notifyDeleted()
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
      wantsSoundRef.current = true
      try {
        await audio.play()
        if (req === requestRef.current) update({ playing: true, loading: false })
      } catch (err) {
        // 자동 재생 차단·중간에 다른 재생으로 바뀜 — 멈춘 상태로 둔다.
        if (req !== requestRef.current) return
        update({ playing: false, loading: false })
        noteBlocked(err)
      }
    },
    [issueUrl, noteBlocked, notifyDeleted, update],
  )

  // 요소 이벤트 → 상태. 재생 중에 난 미디어 오류(주소 만료 등)는 같은 자리에서 한 번만 새 주소를 받아 잇는다.
  useEffect(() => {
    const audio = audioEl
    if (!audio) return
    // 올려 둔 녹음이 화면의 녹음과 다르면 그 소리의 이벤트는 화면에 섞지 않는다.
    const isShown = () => loadedIdRef.current != null && loadedIdRef.current === stateRef.current.id
    const onTime = () => {
      const nowMs = audio.currentTime * 1000
      const reissued = reissuedRef.current
      if (reissued) {
        // 자리를 옮기는 중의 거리는 들은 것이 아니다. 뒤로 간 자리도 세지 않는다 — 새 주소를 물리는 순간 위치가 잠깐 0 으로 보일 수 있다.
        if (!audio.seeking) reissued.heardMs += Math.max(0, nowMs - reissued.lastMs)
        reissued.lastMs = nowMs
        // 들은 길이로도 푼다 — 미디어 컨트롤로 앞쪽으로 되돌려 들으면 다시 받은 자리를 지나지 않는다(WP-3299).
        // 자리 조건은 뒤쪽으로 건너뛴 이동을 위해 둔다 — 깨진 자리를 벗어났으니 바로 다시 받아도 되풀이되지 않는다.
        if (reissued.heardMs > REISSUE_RESET_MS || nowMs > reissued.atMs + REISSUE_RESET_MS) reissuedRef.current = null
      }
      if (isShown()) update({ positionMs: nowMs })
    }
    const onSeeking = () => {
      // 옮긴 자리부터 다시 센다 — 훅의 단추·막대를 거치지 않은 이동(미디어 컨트롤)도 여기로 온다.
      if (reissuedRef.current) reissuedRef.current.lastMs = audio.currentTime * 1000
    }
    // 미디어 키처럼 단추 밖에서 튼 것은 사람의 새 재생이다(WP-3377). playing 이 아니라 play 로 잡는다 — 소리가 나기 전에
    // 거절되면 playing 은 오지 않고, 깨진 요소를 틀면 error 가 다시 오지 않아 여기서 잡지 않으면 소리 없이 멈춘다.
    const onPlay = () => {
      const id = loadedIdRef.current
      // 틀자마자 멈춘 것과 훅이 튼 것(낼 참으로 둔 뒤 튼다)은 세지 않는다.
      if (id == null || audio.paused || wantsSoundRef.current) return
      // 차례를 올려, 앞서 근거가 튼 소리로 보고 버리지 않게 한다(WP-3299).
      turnRef.current++
      wantsSoundRef.current = true
      reissuedRef.current = null
      const shown = isShown()
      const { id: screenId, positionMs: screenMs } = stateRef.current
      // 화면을 다른 녹음에서 돌리기 전에 그 녹음의 고른 자리를 적어 둔다(WP-3377).
      if (screenId != null && !shown) update({ kept: { id: screenId, positionMs: screenMs } })
      if (brokenRef.current) {
        // 이미 새 주소를 받는 중이면 그 요청에 맡긴다.
        if (shown && stateRef.current.loading) return
        targetRef.current = null
        void start(id, shown ? stateRef.current.positionMs : audio.currentTime * 1000)
      } else if (shown) update({ playing: true })
      else {
        // 다른 녹음의 주소를 받는 중이거나 받기를 멈춘 채다 — 그 요청을 버리고 화면을 소리가 나는 녹음으로 돌린다(WP-3369).
        requestRef.current++
        restoreLoaded()
      }
    }
    const onPlaying = () => {
      if (isShown()) update({ playing: true })
    }
    const onPaused = () => {
      // 훅은 낼 참을 먼저 끄고 멈춘다 — 낼 참인데 멈췄으면 단추 밖에서 사람이 멈춘 것이다. 끝까지 들었거나 소리가 깨져 멈춘 것은 아니다(WP-3377).
      // 깨질 때는 onError 가 낼 참을 껐으니, 깨진 소리는 사람이 다시 튼 뒤의 정지만 세어진다.
      const byUser = audio.paused && wantsSoundRef.current && !audio.ended
      if (byUser) turnRef.current++
      // 깨진 소리를 틀어 새 주소를 받는 중에 멈췄으면 그 받기도 버린다 — 주소가 와서 소리가 되살아나지 않게.
      const dropPending = byUser && brokenRef.current
      if (dropPending) requestRef.current++
      // 미디어 키처럼 단추 밖에서 멈춘 것도 멈춘 것이다. 멈추자마자 다시 재생했으면 늦게 온 pause 는 세지 않는다.
      if (audio.paused) wantsSoundRef.current = false
      update(dropPending ? { playing: false, loading: false } : { playing: false })
    }
    const onError = () => {
      const id = loadedIdRef.current
      if (id == null || brokenRef.current) return
      // 깨진 소리는 이어 재생하지 않고 주소도 버린다 — 다시 누르면 새 주소를 받는다.
      brokenRef.current = true
      // 낼 참도 여기서 끈다 — 깨질 때 브라우저가 뒤이어 내는 pause 를 사람의 정지로 세지 않고, 그 뒤 사람이 다시 튼 것(onPlay)과 가르게(WP-3377).
      const wanted = wantsSoundRef.current
      wantsSoundRef.current = false
      qc.removeQueries({ queryKey: urlKey(id), exact: true })
      // 화면이 이미 다른 녹음이면 여기서 끝낸다 — 다시 받으면 그 녹음을 가로챈다.
      if (id !== stateRef.current.id) return
      // 듣던 자리를 화면에 남긴다 — 다시 받기가 실패해도 다음에 누를 때 여기서 잇는다.
      const positionMs = audio.currentTime * 1000
      update({ playing: false, loading: false, positionMs })
      // 멈춰 둔 것은 멈춘 채로 둔다 — 다시 누를 때 새 주소를 받는다. 요소는 만지지 않는다 — 막 미디어 키로 틀어 play 가 뒤따라오는 중일 수 있다.
      if (!wanted) return
      if (reissuedRef.current) {
        // 다시 받은 주소까지 깨졌다 — 요소가 재생 중으로 남는 브라우저에서도 다음 미디어 키가 정지가 아니라 재생이 되게 멈춰 둔다(WP-3377).
        audio.pause()
        return
      }
      reissuedRef.current = { atMs: positionMs, heardMs: 0, lastMs: positionMs }
      void start(id, positionMs)
    }
    audio.addEventListener('timeupdate', onTime)
    audio.addEventListener('seeking', onSeeking)
    audio.addEventListener('play', onPlay)
    audio.addEventListener('playing', onPlaying)
    audio.addEventListener('pause', onPaused)
    audio.addEventListener('ended', onPaused)
    audio.addEventListener('error', onError)
    return () => {
      audio.removeEventListener('timeupdate', onTime)
      audio.removeEventListener('seeking', onSeeking)
      audio.removeEventListener('play', onPlay)
      audio.removeEventListener('playing', onPlaying)
      audio.removeEventListener('pause', onPaused)
      audio.removeEventListener('ended', onPaused)
      audio.removeEventListener('error', onError)
    }
  }, [audioEl, qc, urlKey, start, restoreLoaded, update])

  const play = useCallback(
    (id: number, atMs?: number) => {
      const audio = elRef.current
      if (!audio) return
      turnRef.current++
      reissuedRef.current = null
      targetRef.current = atMs ?? null
      if (loadedIdRef.current === id && !brokenRef.current) {
        // 이미 올려 둔 녹음 — 자리만 옮겨 이어 재생한다. 다른 녹음의 주소를 받는 중이었으면 그 요청이 돌아와 가로채지 못하게 무효로 만든다.
        requestRef.current++
        if (atMs != null) audio.currentTime = atMs / 1000
        wantsSoundRef.current = true
        update({ id, playing: true, loading: false, positionMs: audio.currentTime * 1000 })
        void audio.play().catch((err) => {
          update({ playing: false })
          noteBlocked(err)
        })
        return
      }
      // 자리를 주지 않으면 화면이 가리키던 녹음은 화면의 자리에서, 화면이 떠나며 남겨 둔 녹음은 그 자리에서, 바꾸는 사이 깨진 녹음은 요소에 남은 자리에서, 처음 올리는 녹음은 0 부터.
      const shownMs = stateRef.current.id === id ? stateRef.current.positionMs : undefined
      const keptMs = stateRef.current.kept?.id === id ? stateRef.current.kept.positionMs : undefined
      const heldMs = loadedIdRef.current === id ? audio.currentTime * 1000 : 0
      void start(id, atMs ?? shownMs ?? keptMs ?? heldMs)
    },
    [noteBlocked, start, update],
  )

  /** 소리와 도는 요청을 함께 멈춘다 — 주소를 받는 중이면 그 요청이 돌아와 재생을 시작하지 못하게 번호를 올려 무효로 만든다. */
  const stop = useCallback(() => {
    requestRef.current++
    wantsSoundRef.current = false
    elRef.current?.pause()
    update({ playing: false, loading: false })
  }, [update])

  const pause = useCallback(
    (onlyId?: number) => {
      const { id, playing, loading } = stateRef.current
      if (onlyId != null && (id !== onlyId || !(playing || loading))) return
      turnRef.current++
      stop()
    },
    [stop],
  )

  const seek = useCallback(
    (ms: number) => {
      // 사람이 자리를 옮겼으면 거기서 깨졌을 때 한 번 더 다시 받는다.
      reissuedRef.current = null
      // 화면의 녹음이 아직 올라가지 않았으면 앞 녹음의 자리를 건드리지 않고 화면의 자리만 바꾼다.
      if (elRef.current && loadedIdRef.current === stateRef.current.id) elRef.current.currentTime = ms / 1000
      update({ positionMs: ms })
    },
    [update],
  )

  const snapshot = useCallback(() => {
    const turn = turnRef.current
    return () => turn === turnRef.current
  }, [])

  const cancelPending = useCallback(() => {
    requestRef.current++
    restoreLoaded()
  }, [restoreLoaded])

  const giveUpLoading = useCallback(() => {
    // 사람의 정지가 아니라 재생 차례(turnRef)는 올리지 않는다 — 그 뒤 연 근거의 강조를 지키는 판정이 그대로 서게.
    stop()
    notifyDeleted()
  }, [notifyDeleted, stop])

  return useMemo(
    () => ({ play, pause, seek, snapshot, cancelPending, giveUpLoading, state, audioRef: setAudio }),
    [play, pause, seek, snapshot, cancelPending, giveUpLoading, state, setAudio],
  )
}
