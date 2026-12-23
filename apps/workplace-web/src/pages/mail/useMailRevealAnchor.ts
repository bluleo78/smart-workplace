// 메일 목록의 창 렌더링에서 공용 useScrollAnchor 가 앵커를 갖지 못하는 두 때를 메우는 훅(WP-3280) — 숨었다 다시 보일 때와 창이 막 켜질 때.
// useMailRevealAnchor — 숨은 동안 바뀐 메일 목록을 다시 보일 때 보던 행에 맞춘다.
// 휴대폰에서 상세를 열면 목록이 숨는다. 그 사이 새 메일이 오면 공용 useScrollAnchor 는 숨은 영역의 scrollTop(0)을 앵커로 적어 버려,
// 다시 보일 때 끼어든 행만큼 밀린다. 그래서 마지막으로 보였던 목록을 기억했다가, 브라우저가 되살린 스크롤 위치의 행을 새 좌표에서 찾는다.
import { useLayoutEffect, useRef } from 'react'

import { SCROLL_EPSILON_PX } from '@/hooks/useScrollAnchor'
import { anchorScrollTop, firstVisibleEntry } from '@/lib/rowWindow'

/** 마지막으로 보인 채 그려진 목록. */
type Shown = { keys: readonly string[]; offsets: readonly number[]; resetKey: string }

/** 이전 목록에서 top 위치의 맨 위에 보이던 행을 새 목록의 같은 화면 위치에 둔다. 오프셋은 모두 스크롤 내용 좌표다. */
function alignToShown(
  scrollEl: HTMLElement,
  top: number,
  shown: { keys: readonly string[]; offsets: readonly number[] },
  keys: readonly string[],
  offsets: readonly number[],
): void {
  const anchor = firstVisibleEntry(shown.offsets, top, 0)
  // 맨 위에 보이던 행이 사라졌으면(옮김·삭제) 그 아래로 살아남은 첫 행을 보던 화면 위치에 둔다.
  for (let i = anchor?.index ?? shown.keys.length; i < shown.keys.length; i++) {
    const index = keys.indexOf(shown.keys[i])
    if (index < 0) continue
    const next = anchorScrollTop(offsets, index, shown.offsets[i] - top, 0)
    if (next !== null && Math.abs(next - scrollEl.scrollTop) > SCROLL_EPSILON_PX) scrollEl.scrollTo({ top: next, behavior: 'instant' })
    return
  }
}

/**
 * useScrollAnchor 보다 먼저 호출한다 — 다시 보이는 커밋에서 목록이 또 바뀌면 그 훅이 맞춘 위치로 앵커를 기록한다.
 * @param offsets 스크롤 내용 좌표의 누적 오프셋(useScrollAnchor 에 넘기는 것과 같다).
 */
export function useMailRevealAnchor(
  scrollEl: HTMLElement | null,
  enabled: boolean,
  keys: readonly string[],
  offsets: readonly number[],
  resetKey: string,
): void {
  const shownRef = useRef<Shown | null>(null)
  // 직전 커밋까지 숨어 있었는가.
  const hiddenRef = useRef(false)

  // 숨고 보이는 것은 의존값에 드러나지 않아 커밋마다(의존성 없이) 본다.
  useLayoutEffect(() => {
    if (!enabled || !scrollEl) {
      shownRef.current = null
      hiddenRef.current = false
      return
    }
    const shown = shownRef.current
    if (scrollEl.clientHeight === 0) {
      hiddenRef.current = true
      return
    }
    // 숨은 동안 바뀌지 않았으면 되살아난 위치가 그대로 맞다. 맨 위에 있었으면 맨 위에 둔다(useScrollAnchor 와 같다).
    const changed = shown !== null && (shown.keys !== keys || shown.offsets !== offsets)
    if (hiddenRef.current && changed && shown.resetKey === resetKey && scrollEl.scrollTop > SCROLL_EPSILON_PX) {
      alignToShown(scrollEl, scrollEl.scrollTop, shown, keys, offsets)
    }
    shownRef.current = { keys, offsets, resetKey }
    // 다시 보인 커밋 — 되살아난 위치는 scroll 을 내지 않을 수 있어 직접 알린다. 안 하면 useScrollAnchor 는 숨은 동안 잃은 앵커를,
    // useRowWindow 는 맨 위로 어림한 범위를 다음 스크롤까지 들고 있다(새 메일에 밀림·빈 목록이 한 번 그려짐).
    if (hiddenRef.current) scrollEl.dispatchEvent(new Event('scroll'))
    hiddenRef.current = false
  })
}

type EnableOptions = {
  scrollEl: HTMLElement | null
  /** 창이 켜져야 하는가(100행 초과). */
  enabled: boolean
  /** 켜진 뒤 행을 한 번 재었는가 — 그 전의 좌표는 어림이라 맞추지 않는다. */
  measured: boolean
  keys: readonly string[]
  /** 스크롤 내용 좌표의 누적 오프셋. */
  offsets: readonly number[]
  /** 스크롤 내용에서 목록이 시작하는 위치. */
  headOffset: number
  /** 이 렌더의 목록을 부른 시점까지 잰 높이로 계산한 오프셋(목록 시작 = 0). 창이 꺼진 동안 잰 높이는 렌더에 올라오지 않아 필요할 때 부른다. 목록이 바뀔 때만 새 함수를 준다. */
  latestOffsets: () => readonly number[]
  resetKey: string
}

/**
 * 창이 켜지는 커밋에 새 메일이 앞에 함께 와도 보던 행을 제자리에 둔다(100통 → 101통).
 * 꺼진 동안은 useScrollAnchor 가 앵커를 두지 않고, 켜지는 순간 브라우저의 스크롤 앵커링도 꺼져 아무도 위치를 맞추지 않는다.
 * 그래서 꺼진 동안의 마지막 목록과 스크롤 위치를 기억했다가, 켜지고 행을 잰 커밋에서 한 번 맞춘다.
 * useMailRevealAnchor·useScrollAnchor 와 행을 재는 effect 보다 먼저 호출한다 — 그 훅들은 맞춘 위치로 앵커를 기록하고, 다시 잰 높이가 옛 목록에 섞이면 안 된다.
 */
export function useMailEnableAnchor({ scrollEl, enabled, measured, keys, offsets, headOffset, latestOffsets, resetKey }: EnableOptions): void {
  // 꺼진 동안 마지막으로 보인 목록 — offsets 는 켜지는 첫 커밋에서 채운다. 한 번 맞추면 비운다.
  const offRef = useRef<{ keys: readonly string[]; latestOffsets: () => readonly number[]; offsets: readonly number[] | null; resetKey: string } | null>(null)
  // 꺼진 동안의 마지막 스크롤 위치 — 켜지는 커밋에서는 어림 높이로 줄어든 목록에 scrollTop 이 이미 잘렸을 수 있어 미리 적어 둔다.
  const topRef = useRef(0)

  useLayoutEffect(() => {
    if (enabled || !scrollEl) return
    // 숨은 동안(clientHeight 0)의 0 은 보던 위치가 아니다.
    const record = () => {
      if (scrollEl.clientHeight > 0) topRef.current = scrollEl.scrollTop
    }
    record()
    scrollEl.addEventListener('scroll', record, { passive: true })
    return () => scrollEl.removeEventListener('scroll', record)
  }, [scrollEl, enabled])

  // 숨고 보이는 것은 의존값에 드러나지 않아 커밋마다(의존성 없이) 본다.
  useLayoutEffect(() => {
    if (!enabled) {
      // 숨은 동안 온 목록은 담지 않는다 — topRef 는 마지막으로 보인 목록의 위치라 함께 맞아야 한다.
      // 목록이 그대로면 먼저 끝낸다 — clientHeight 를 읽으면 선택·메뉴 같은 커밋마다 레이아웃이 강제된다.
      const last = offRef.current
      if (last?.keys === keys && last.latestOffsets === latestOffsets && last.resetKey === resetKey) return
      if (scrollEl && scrollEl.clientHeight > 0) offRef.current = { keys, latestOffsets, offsets: null, resetKey }
      return
    }
    const off = offRef.current
    // 켜지는 첫 커밋 — 이 커밋이 행을 다시 재기 전에 옛 높이로 굳힌다(같은 갱신에 위쪽 행이 커져도 그만큼 맞춘다).
    if (off) off.offsets ??= off.latestOffsets()
    if (!off?.offsets || !measured || !scrollEl || scrollEl.clientHeight === 0) return
    offRef.current = null
    // 다른 목록이거나 맨 위에 있었으면 맞추지 않는다(useScrollAnchor 와 같다).
    if (off.resetKey !== resetKey || topRef.current <= SCROLL_EPSILON_PX) return
    alignToShown(scrollEl, topRef.current, { keys: off.keys, offsets: off.offsets.map((o) => o + headOffset) }, keys, offsets)
  })
}
