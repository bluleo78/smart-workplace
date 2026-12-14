// 목록 행의 의도 시점 미리 받기 핸들러 묶음(WP-2816) — 인박스·홈 알림·이슈 목록 행이 함께 쓴다.
// 왜: 호버 즉시 받으면 긴 목록 위로 포인터를 쓸 때 지나친 행마다 GET 2건(상세·워크플로우)이 나간다.
// 호버는 잠깐 머문 뒤에만 받고(스치면 취소), 포커스·누름은 곧 열겠다는 신호가 확실하니 바로 받는다.
import { useQueryClient } from '@tanstack/react-query'
import { type FocusEvent, type PointerEvent, type RefObject, useEffect, useMemo, useRef } from 'react'

import { type IssueRef, prefetchIssueOnIntent } from './prefetchIssueOnIntent'

/** 호버로 미리 받기를 시작하기까지 머물러야 하는 시간(ms) — 이보다 짧게 스치면 요청하지 않는다. */
export const INTENT_PREFETCH_DELAY_MS = 80

/** 미리 받을 이슈 — prefetchIssueOnIntent 의 IssueRef 그대로. */
export type IssueIntentPrefetchTarget = IssueRef

export interface IssueIntentPrefetchHandlers {
  onPointerEnter: (e: PointerEvent<Element>) => void
  onPointerLeave: () => void
  onFocus: (e: FocusEvent<Element>) => void
  onPointerDown: (e: PointerEvent<Element>) => void
}

/**
 * 누름·호버가 「곧 연다」는 신호인지 — 터치는 아니다: 터치의 pointerdown·pointerenter 는 손가락이 닿는 순간(스크롤인지 모를 때) 나와,
 * 목록을 넘기기만 해도 닿은 행마다 요청이 나간다. 왼쪽 버튼이 아닌 누름(우클릭 메뉴 등)도 이슈를 열지 않는다.
 */
function isOpenIntentPointer(e: PointerEvent<Element>): boolean {
  return e.pointerType !== 'touch' && e.button <= 0
}

/**
 * 포커스가 「행을 연다」는 신호인지 — 행 자신이나 행 안의 링크(제목)에 온 포커스만 센다.
 * React 의 onFocus 는 안쪽 요소에서 올라오므로, 체크박스·⋯ 메뉴 버튼에 포커스가 갈 때(일괄 선택 등)는 받지 않는다.
 */
function isOpenIntentFocus(e: FocusEvent<Element>): boolean {
  return e.target === e.currentTarget || e.target instanceof HTMLAnchorElement
}

/**
 * 행 하나의 미리 받기 핸들러를 돌려준다. target 이 null 이면(열어도 이슈 화면으로 가지 않는 행) 모든 핸들러가 아무 일도 하지 않는다.
 * - onPointerEnter: INTENT_PREFETCH_DELAY_MS 뒤에 받는 타이머를 건다(이미 있으면 다시 건다).
 * - onPointerLeave: 대기 중인 타이머를 취소한다 — 스치기만 한 행은 요청하지 않는다.
 * - onFocus·onPointerDown: 대기 타이머를 취소하고 바로 받는다.
 * - 터치 포인터·왼쪽 아닌 버튼의 누름과, 행 안 다른 컨트롤(체크박스·메뉴 버튼)에 온 포커스는 무시한다(isOpenIntentPointer·isOpenIntentFocus).
 * 언마운트 때 타이머를 지운다 — 사라진 행이 뒤늦게 요청하지 않게. 이미 받았거나 진행 중이면 prefetchIssueOnIntent 가 건너뛴다.
 */
/** 대기 중인 호버 타이머를 지운다 — 핸들러와 언마운트 정리가 함께 쓴다. */
function cancelTimer(timer: RefObject<ReturnType<typeof setTimeout> | null>): void {
  if (timer.current !== null) {
    clearTimeout(timer.current)
    timer.current = null
  }
}

export function useIssueIntentPrefetch(target: IssueIntentPrefetchTarget | null): IssueIntentPrefetchHandlers {
  const qc = useQueryClient()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const projectKey = target?.projectKey
  const number = target?.number
  const issueId = target?.issueId

  // 언마운트 때 대기 중인 타이머를 지운다 — 사라진 행이 뒤늦게 요청하지 않게.
  useEffect(() => () => cancelTimer(timer), [])

  return useMemo<IssueIntentPrefetchHandlers>(() => {
    if (projectKey === undefined || number === undefined || issueId === undefined) {
      const noop = () => {}
      return { onPointerEnter: noop, onPointerLeave: noop, onFocus: noop, onPointerDown: noop }
    }
    const fire = () => prefetchIssueOnIntent(qc, { projectKey, number, issueId })
    const cancel = () => cancelTimer(timer)
    const now = () => {
      cancel()
      fire()
    }
    return {
      onPointerEnter: (e) => {
        if (e.pointerType === 'touch') return
        cancel()
        timer.current = setTimeout(() => {
          timer.current = null
          fire()
        }, INTENT_PREFETCH_DELAY_MS)
      },
      onPointerLeave: cancel,
      onFocus: (e) => {
        if (isOpenIntentFocus(e)) now()
      },
      onPointerDown: (e) => {
        if (isOpenIntentPointer(e)) now()
      },
    }
  }, [qc, projectKey, number, issueId])
}
