// 전체 화면 시트의 열림 상태를 히스토리 항목 하나에 묶는 훅(WP-222).
// 시트 open 은 부모 useState 소유라 URL 이 없다 — 그래서 시스템 back 이 시트가 아닌 이전 페이지로 가 작성 내용이 사라졌다.
// 열리면 URL 변경 없이 항목을 push(공용 useHistoryParam state 모드)하고, back 으로 그 항목이 빠지면 시트를 닫거나(내용 없음)
// 항목을 다시 push 한 뒤 호출부의 확인창을 띄운다(내용 있음). 다른 경로로 닫히면 남은 항목을 되돌려 다음 back 이 헛돌지 않게 한다.
// 되돌리기는 상위 창 기록 기준이다(goInAppHistory, WP-3454) — iframe 안 `#` 이동이 쌓은 칸만 되돌고 항목이 남지 않게.
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { useHistoryParam, useStripStaleStateMark } from '@/hooks/useHistoryParam'
import {
  currentHistoryIdx,
  currentHistoryState,
  goInAppHistory,
  hasLiveStateMark,
  liveHistoryKey,
  readOpenMark,
} from '@/lib/historyParam'

/**
 * 지금 브라우저 항목이 이 시트가 쌓은 것인지 — 표식은 위에 겹친 오버레이의 항목도 이어받으므로 마크 값(열 때 idx)으로 가른다.
 * 표식이 없으면 null === null 이 될 수 있어, 표식이 있는 것을 확인한 뒤에 부른다.
 */
function isOwnEntry(historyKey: string): boolean {
  return readOpenMark(currentHistoryState(), historyKey) === currentHistoryIdx()
}

// 언마운트된 시트의 걷기 기다림(취소 함수) — 훅이 사라진 뒤에도 살아야 해 모듈에 둔다.
const pendingWithdrawals = new Map<string, () => void>()
const withdrawalId = (historyKey: string, openIdx: number | null) => `${historyKey}:${openIdx}`

/** openIdx 항목을 걷으려던 기다림이 있으면 그만둔다. */
function cancelWithdrawal(historyKey: string, openIdx: number | null): void {
  pendingWithdrawals.get(withdrawalId(historyKey, openIdx))?.()
}

/**
 * 이 시트의 항목(openIdx)으로 돌아올 때마다 goBack 으로 걷는다. 위의 창이 뒤로 가기를 막고 항목을 다시 넣을 수 있어,
 * 그 아래로 지나치거나 항목이 바뀔 때까지 계속 듣는다.
 */
function withdrawWhenBack(historyKey: string, openIdx: number, goBack: () => void): void {
  cancelWithdrawal(historyKey, openIdx)
  const id = withdrawalId(historyKey, openIdx)
  const stop = () => {
    window.removeEventListener('popstate', onPop)
    pendingWithdrawals.delete(id)
  }
  const onPop = () => {
    const idx = currentHistoryIdx()
    if (idx != null && idx > openIdx) return
    if (idx === openIdx && isOwnEntry(historyKey)) goBack()
    else stop()
  }
  window.addEventListener('popstate', onPop)
  pendingWithdrawals.set(id, stop)
}

interface Options {
  /** state 모드 표식 키(시트마다 고유). */
  historyKey: string
  open: boolean
  /** 작성 중인 내용이 있는지 — 있으면 back 으로 바로 닫지 않고 onBlockedBack 으로 확인을 요청한다. */
  hasContent: boolean
  onClose: () => void
  /** 내용이 있는 채로 back 이 왔을 때(표식은 훅이 다시 심는다) — 버림 확인창을 띄운다. */
  onBlockedBack: () => void
}

export function useSheetHistory({ historyKey, open, hasContent, onClose, onBlockedBack }: Options) {
  const { value, open: pushMark, close: popMark } = useHistoryParam(historyKey, { mode: 'state' })

  const navigate = useNavigate()
  const { key: locationKey } = useLocation()

  // 이벤트 핸들러·이펙트가 호출 시점 최신 값을 읽도록 ref 에 둔다(리스너를 렌더마다 갈아끼우지 않게).
  const latest = useRef({ open, hasContent, onClose, onBlockedBack, pushMark, popMark, navigate, locationKey })
  useLayoutEffect(() => {
    latest.current = { open, hasContent, onClose, onBlockedBack, pushMark, popMark, navigate, locationKey }
  })

  // 열리는 순간 표식이 없으면 push. live 확인은 StrictMode 이중 실행 중복 push 방지.
  // 표식이 이미 있으면 이어받은 것이라, 그 항목을 걷으려던 기다림을 취소한다(남겨 두면 새 시트를 닫는다).
  useEffect(() => {
    if (!open) return
    if (!hasLiveStateMark(historyKey)) latest.current.pushMark('1')
    else cancelWithdrawal(historyKey, readOpenMark(currentHistoryState(), historyKey))
  }, [open, historyKey])

  // 시트가 (back 이 아닌 경로로) 닫혔는데 현재 항목에 표식이 남아 있으면 되돌린다. back 으로 닫힌 경우는 이미 표식이 없다.
  // 열렸다 닫힌 전이에서만 — 닫힌 채 마운트(새로고침 뒤 남은 표식)에서는 뒤로 가면 안 된다.
  // 열린 직후에 닫히면 라우터 위치가 아직 브라우저를 못 따라와 popMark 가 무시된다(false, WP-3321). 「걷는 중」을 기억해 두면
  // 위치가 따라오며 popMark 가 새로 만들어질 때 이 이펙트가 다시 돈다. 다시 열렸거나, 걷었거나, 표식이 없어졌으면 그만둔다.
  // 다시 시도할 때는 지금 항목이 이 시트가 쌓은 것일 때만 걷는다 — 표식은 위에 겹친 오버레이의 항목도 이어받아, 그대로 걷으면
  // 그 오버레이까지 닫힌다. 겹친 것이 닫혀 이 시트의 항목으로 돌아오면 그때 걷는다.
  const wasOpen = useRef(false)
  const withdrawing = useRef(false)
  useEffect(() => {
    const justClosed = !open && wasOpen.current
    wasOpen.current = open
    if (open) withdrawing.current = false
    else if (justClosed) withdrawing.current = true
    if (!withdrawing.current) return
    if (!hasLiveStateMark(historyKey) || ((justClosed || isOwnEntry(historyKey)) && popMark())) withdrawing.current = false
  }, [open, historyKey, popMark])

  // 열린 채로 언마운트되면(SendToChatMobileFrame 처럼 열 때만 마운트하는 호출부는 닫기 = 언마운트), 또는 닫고 걷기를 미룬 채
  // 언마운트되면 남은 표식을 되돌린다. 지금 항목이 이 시트가 쌓은 것이면 바로 걷는다 — 그려진 위치가 낡았으면(라우터가 브라우저를
  // 못 따라옴) popMark 가 듣지 않아 라우터로 한 칸 뒤로 간다(WP-3340). 위에 겹친 창의 항목이면 그 창까지 닫지 않도록, 겹친 것이
  // 닫혀 이 시트의 항목으로 돌아올 때 걷는다(WP-3388). 화면을 옮기며 언마운트될 때 새 항목은 표식이 없어 걸러진다
  // (표식을 남긴 채 다른 화면으로 replace 하지 않는다는 전제).
  // StrictMode 이중 실행(언마운트→즉시 재마운트)은 마이크로태스크에서 재마운트 여부를 보고 거른다.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const wasOpenOnUnmount = latest.current.open
      void Promise.resolve().then(() => {
        if (mounted.current || !hasLiveStateMark(historyKey)) return
        if (!wasOpenOnUnmount && !withdrawing.current) return
        const { popMark, navigate, locationKey } = latest.current
        // 되돌아가지 못했을 때의 대안은 두지 않는다 — 시트는 이미 사라졌고, 여기서 주소를 바꾸면 보고 있는 화면이 옮겨진다.
        if (isOwnEntry(historyKey)) {
          if (liveHistoryKey() === locationKey) popMark()
          else goInAppHistory(-1, navigate)
          return
        }
        const openIdx = readOpenMark(currentHistoryState(), historyKey)
        if (openIdx != null) withdrawWhenBack(historyKey, openIdx, () => goInAppHistory(-1, navigate))
      })
    }
  }, [historyKey])

  // 시스템 back/forward 로 표식이 사라지면 동기화. location 대신 popstate 시점 history.state 를 읽는 이유는 AIAssistantContext 와 같다(WP-209).
  // 내용이 있어 시트를 유지할 때는 표식을 다시 push 한다. 라우터가 이 리스너보다 먼저 위치를 갱신했으면 바로 push 되고,
  // 아직이면(push 가 낡은 위치라 무동작) 위치가 갱신된 뒤 아래 이펙트가 이어서 push 한다(repush 플래그).
  const repush = useRef(false)
  useEffect(() => {
    const onPop = () => {
      // 걷기를 기다리는 사이 사용자가 뒤로 가 표식이 빠졌으면 그만둔다 — 위치가 그대로라 위 이펙트가 다시 안 돌 수 있고,
      // 남겨 두면 나중에 앞으로 가기로 표식 항목에 왔을 때 걷어 버린다(WP-3321).
      if (!hasLiveStateMark(historyKey)) withdrawing.current = false
      const cur = latest.current
      if (!cur.open || hasLiveStateMark(historyKey)) return
      if (cur.hasContent) {
        repush.current = true
        cur.pushMark('1')
        cur.onBlockedBack()
      } else {
        cur.onClose()
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [historyKey])
  useEffect(() => {
    if (!repush.current) return
    if (hasLiveStateMark(historyKey)) repush.current = false
    else if (open && value == null) pushMark('1')
  }, [value, open, historyKey, pushMark])

  // 새로고침 뒤 남은 표식 정리(마운트 1회) — 시트는 닫힌 채 시작하므로 남은 표식은 back 이 한 번 헛돌게 만든다.
  useStripStaleStateMark(historyKey, open)
}
