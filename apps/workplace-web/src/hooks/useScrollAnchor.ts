// useScrollAnchor — 창 렌더링 중 앞쪽 항목이 늘거나 높이가 바뀌어도 보던 항목을 같은 자리에 두는 훅 (WP-2241).
// 창 렌더링 중에는 spacer 높이 변화에 브라우저 스크롤 앵커링(overflow-anchor)을 꺼 두므로, 위치 보정은 여기서 직접 한다.
// 계산은 lib/rowWindow 의 순수 함수(firstVisibleEntry·resolveAnchor·anchorScrollTop)가 맡고, 이 훅은 기록·적용 연결만 한다.
import { useLayoutEffect, useRef } from 'react'

import { anchorScrollTop, firstVisibleEntry, resolveAnchor, type ScrollAnchor } from '@/lib/rowWindow'

/** 보정이 무시하는 오차(px) — 소수 픽셀 반올림 차이로 scroll 이 되먹임되지 않게 한다. */
export const SCROLL_EPSILON_PX = 1

/**
 * 스크롤 영역(scrollEl)에서 화면 맨 위 첫 항목의 키와 위치(화면 맨 위에서 떨어진 거리)를 scroll 마다 기록하고,
 * keys·offsets 가 바뀌면 같은 키의 항목이 같은 위치에 오도록 scrollTop 을 맞춘다.
 * - keys[i] 는 i 번째 항목을 유일하게 가리키는 키(항목 배열과 offsets 의 길이는 keys.length+1). 항목이 앞쪽에 끼어도 키로 다시 찾는다.
 * - 앵커나 보이던 항목 대부분이 바로 위 항목들과 같은 만큼 움직였으면 제자리로 본다 — 화면 밖의 많은 항목이 옮겨 가거나 그룹을 펼치고 접어도 보던 자리에 머문다(WP-3301).
 * - 앵커 항목이 다른 자리로 옮겨 갔으면(이름순 목록에서 이름이 바뀜) 혼자든 이웃과 함께든 따라가지 않고, 화면에 보이던 뒤 항목 중 순서를 지킨 가장 가까운 것(없으면 앞 항목)을
 *   기준으로 맞춘다(WP-3278 리뷰 후속, WP-3301). 정렬이 통째로 바뀐 때는 앵커를 따라간다 — 판정은 lib/rowWindow 의 resolveAnchor.
 * - enabled 가 false 이거나 scrollEl 이 없으면 아무것도 하지 않고 옛 앵커도 버린다. 키가 없으면(필터·접힘으로 사라짐) 보정하지 않는다.
 * - resetKey(선택) 가 바뀌면(맨 위로 올라가는 커밋) 옛 앵커를 버리고 맨 위부터 다시 기록한다. 맨 위로 올리는 효과(useScrollTopWhenSettled)를 이 훅보다 먼저 선언해야 한다.
 * - 같은 커밋의 다른 레이아웃 effect(useRowWindow)가 보정된 scrollTop 으로 범위를 계산하도록 useRowWindow 보다 먼저 호출해야 한다.
 */
export function useScrollAnchor(
  scrollEl: HTMLElement | null,
  enabled: boolean,
  keys: readonly string[],
  offsets: readonly number[],
  headOffset: number,
  resetKey = '',
): void {
  // 앵커와 그것을 기록할 때의 목록 — 앵커가 옮겨 갔는지는 이전 순서와 견줘야 알 수 있다.
  const anchorRef = useRef<(ScrollAnchor & { keys: readonly string[]; offsets: readonly number[] }) | null>(null)
  // 마지막으로 처리한 resetKey — 바뀐 커밋이면 옛 앵커를 버린다.
  const resetKeyRef = useRef(resetKey)

  useLayoutEffect(() => {
    if (!enabled || !scrollEl) {
      anchorRef.current = null
      return
    }
    const el = scrollEl

    // 0) resetKey 가 바뀐 커밋(필터·묶음이 바뀌어 새 목록이 맨 위로 올라가는 때)은 옛 앵커를 버린다 — 새 목록에서 옛 앵커 행을 찾아 스크롤했다가
    //    곧바로 맨 위로 가면 scroll 이벤트 전까지 맨 위에 빈 spacer 가 보일 수 있다(WP-2241 리뷰 후속).
    if (resetKeyRef.current !== resetKey) {
      resetKeyRef.current = resetKey
      anchorRef.current = null
    }

    // 1) 이전 앵커를 새 좌표에서 찾아 같은 자리에 오게 맞춘다(레이아웃이 없는 hidden 영역은 건너뛴다).
    const prev = anchorRef.current
    if (prev && el.clientHeight > 0) {
      /** 이전 목록의 i 번째 항목 윗면이 화면 맨 위에서 떨어져 있던 거리. */
      const deltaOf = (i: number) => prev.delta + prev.offsets[i] - prev.offsets[prev.index]
      const base =
        prev.keys === keys
          ? { from: prev.index, to: prev.index }
          : resolveAnchor(prev.keys, keys, prev.index, (i) => deltaOf(i) < el.clientHeight)
      // 기준이 앵커의 이웃이면 delta 도 그 이웃의 화면 위치로 옮긴다.
      const target = base && anchorScrollTop(offsets, base.to, deltaOf(base.from), headOffset)
      // scrollTop 대입 대신 scrollTo — 훅이 받은 요소를 직접 바꾸지 않는 React Compiler 규칙(react-hooks/immutability)과 useScrollTopWhenSettled 와 같은 방식.
      // behavior 를 instant 로 못박아 CSS scroll-behavior 가 smooth 여도 보정이 애니메이션되지 않게 한다.
      if (target !== null && Math.abs(target - el.scrollTop) > SCROLL_EPSILON_PX) el.scrollTo({ top: target, behavior: 'instant' })
    }

    // 2) 지금 위치의 앵커를 기록한다 — 보정 직후에도 불러 새 좌표계로 갱신하고, 이후 scroll 마다 갱신한다.
    const record = () => {
      // 맨 위(scrollTop≈0)에선 앵커를 두지 않는다 — 브라우저 스크롤 앵커링도 맨 위에선 일하지 않는다.
      // 앵커를 두면 새로고침·새 이슈로 앞쪽에 항목이 끼어들 때 맨 위에 있던 사용자가 아래로 밀려난다.
      const a = el.scrollTop <= SCROLL_EPSILON_PX ? null : firstVisibleEntry(offsets, el.scrollTop, headOffset)
      anchorRef.current = a && { ...a, keys, offsets }
    }
    record()
    el.addEventListener('scroll', record, { passive: true })
    return () => el.removeEventListener('scroll', record)
  }, [scrollEl, enabled, keys, offsets, headOffset, resetKey])
}
