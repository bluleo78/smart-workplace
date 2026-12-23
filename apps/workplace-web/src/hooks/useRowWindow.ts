// useRowWindow — 스크롤 영역에서 보이는 행 범위를 구독하는 훅 (WP-2241).
// 이슈 목록처럼 행이 많은 표를 보이는 행만 그리기 위해, 스크롤 위치·영역 크기에서 [start,end) 를 계산한다.
// 계산 자체는 lib/rowWindow 의 순수 함수가 맡고, 이 훅은 scroll·resize 구독과 상태 유지만 한다.
import { useLayoutEffect, useState } from 'react'

import {
  computeRowWindow,
  ROW_WINDOW_OVERSCAN_PX,
  type RowWindowRange,
} from '@/lib/rowWindow'

/** 두 범위가 같은지 — 같으면 상태를 바꾸지 않아 스크롤 중 불필요한 리렌더를 막는다. */
function sameRange(a: RowWindowRange | null, b: RowWindowRange | null): boolean {
  if (a === b) return true
  return a !== null && b !== null && a.start === b.start && a.end === b.end
}

/**
 * 스크롤 영역(scrollEl)에서 보이는 행 범위를 돌려준다.
 * - enabled 가 false 이거나 scrollEl 이 없거나 clientHeight 가 0(아직 레이아웃 전·숨김)이면 null — 호출 측은 전부 그린다.
 * - offsets 는 행 높이의 누적 오프셋(prefixOffsets). scrollTop 에서 headOffset(스크롤 안의 sticky thead 높이)을 뺀 값이
 *   행 영역 기준 스크롤 위치다.
 * - resetKey(선택) 가 바뀌면 다시 계산한다(WP-3293) — 스크롤을 맨 위로 올린 커밋에 offsets 가 그대로면(행 수가 같은 다른 폴더)
 *   scroll 이벤트가 올 때까지 옛 범위가 남아 맨 위에 빈칸이 보인다.
 * - scroll 은 passive 로, 영역 크기 변화는 ResizeObserver 로 구독한다. 범위가 같으면 이전 객체를 그대로 유지한다.
 */
export function useRowWindow(
  scrollEl: HTMLElement | null,
  offsets: readonly number[],
  enabled: boolean,
  headOffset: number,
  resetKey = '',
): RowWindowRange | null {
  const [range, setRange] = useState<RowWindowRange | null>(null)

  // 페인트 전에 범위를 맞춰야 처음 그릴 때 전체 행이 한 번 그려졌다가 줄어드는 깜빡임이 없다.
  useLayoutEffect(() => {
    // 꺼졌거나 영역이 없으면 구독하지 않는다(반환값이 null 로 게이트되므로 상태를 비울 필요 없음).
    if (!enabled || !scrollEl) return
    const el = scrollEl

    /** 현재 스크롤 위치·영역 높이로 범위를 다시 계산한다. */
    const update = () => {
      const viewport = el.clientHeight
      const next =
        viewport > 0
          ? computeRowWindow(offsets, el.scrollTop - headOffset, viewport, ROW_WINDOW_OVERSCAN_PX)
          : null
      setRange((prev) => (sameRange(prev, next) ? prev : next))
    }

    update()
    el.addEventListener('scroll', update, { passive: true })
    // jsdom 등 ResizeObserver 가 없는 환경에서는 크기 구독만 건너뛴다.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [scrollEl, offsets, enabled, headOffset, resetKey])

  // 꺼졌거나 영역이 없으면 이전 상태가 남아 있어도 전부 그리도록 null 을 돌려준다.
  return enabled && scrollEl ? range : null
}
