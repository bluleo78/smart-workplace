// 통합 검색 팔레트(WP-1353)의 공용 상태 조각 — 스켈레톤·실패(다시 시도)·빈 결과.
import { type RefObject, useLayoutEffect, useRef } from 'react'

import { Skeleton } from '@/components/ui/skeleton'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { cn } from '@/lib/utils'

/** 결과 줄 모양의 스켈레톤 — 로딩 중 레이아웃이 튀지 않게. */
export function RowSkeletons({ count }: { count: number }) {
  return (
    <div className="flex flex-col gap-1 px-2 py-1" aria-hidden data-testid="global-search-loading">
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="h-7 w-full" />
      ))}
    </div>
  )
}

/** 초점이 갈 곳을 잃었으면 target 으로 — target.current 는 부르는 때에 읽는다(그새 닫혔으면 비어 있다). */
function focusIfLost(target: RefObject<HTMLElement | null> | undefined) {
  if (focusLostOrDetached()) target?.current?.focus({ preventScroll: true })
}

/**
 * 한 쪽(또는 한 묶음)을 못 불러왔을 때 — 그 조회만 다시 시도한다.
 * pausedLabel 을 주면 연결 끊김 문구(WP-3401)를 흐린 색으로 보인다. paused 는 지금 실제로 멈췄는가 —
 * 끊겼다 다시 연결돼 받는 동안에는 문구·색은 남기고 paused 만 거짓으로 준다(WP-3473).
 * 멈췄거나 받는 중(retrying)이면 같은 단추를 남겨 초점을 지키고 누름은 무시한다(멈춘 조회는 다시 연결되면 스스로 이어진다).
 * returnFocus: 단추가 초점을 가진 채 안내가 사라질 때(받기 성공) 초점을 보낼 곳.
 */
export function RetryNotice({
  onRetry,
  testId,
  pausedLabel,
  paused = pausedLabel !== undefined,
  retrying = false,
  returnFocus,
}: {
  onRetry: () => void
  testId: string
  pausedLabel?: string
  paused?: boolean
  retrying?: boolean
  returnFocus?: RefObject<HTMLElement | null>
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const locked = paused || retrying
  // layout effect 정리는 단추를 DOM 에서 떼기 전에 돌아, 그때 초점이 단추에 있었는지 알 수 있다.
  useLayoutEffect(() => {
    const button = buttonRef.current
    return () => {
      if (document.activeElement !== button) return
      // 떼어 낸 뒤에도 초점이 갈 곳을 잃었을 때만 — 그 사이 다른 곳이 가져갔으면 빼앗지 않는다. 팔레트가 닫혔으면 ref 가 비어 아무 일도 없다.
      requestAnimationFrame(() => focusIfLost(returnFocus))
    }
  }, [returnFocus])
  return (
    <p
      className={cn('flex items-center gap-1 px-2 py-2 text-xs', pausedLabel !== undefined ? 'text-muted-foreground' : 'text-destructive')}
      data-testid={testId}
    >
      {pausedLabel ?? '불러오지 못했습니다'} ·
      <button
        ref={buttonRef}
        type="button"
        aria-disabled={locked || undefined}
        aria-busy={retrying || undefined}
        onClick={() => {
          if (!locked) onRetry()
        }}
        className="underline hover:no-underline"
      >
        다시 시도
      </button>
    </p>
  )
}
