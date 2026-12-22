import { type RefObject, useLayoutEffect, useState } from 'react'

import { WIKI_BODY_COLUMN_WIDTH } from '../wikiBodyWidth'

/** WP-3209: 목차를 보이는 모양 — 오른쪽 고정 패널·머리 단추의 펼침 목록(Popover)·모바일 아래 시트. */
export type TocLayout = 'panel' | 'popover' | 'sheet'

/** 본문 768 + 패널 240 + 여백 80 — 이 폭부터 본문 옆에 패널을 둘 수 있다. */
export const TOC_PANEL_MIN_WIDTH = WIKI_BODY_COLUMN_WIDTH + 240 + 80

/**
 * 폭 판정 순수 함수 — 모바일은 시트, 전체 폭 노트는 본문이 이미 끝까지 차 패널 자리가 없어 펼침 목록,
 * 그 밖에는 폭이 충분할 때만 패널(모자라면 펼침 목록).
 */
export function tocLayoutFor({ isMobile, fullWidth, width }: { isMobile: boolean; fullWidth: boolean; width: number }): TocLayout {
  if (isMobile) return 'sheet'
  if (fullWidth) return 'popover'
  return width >= TOC_PANEL_MIN_WIDTH ? 'panel' : 'popover'
}

/**
 * WP-3209: 목차 모양을 정한다 — boxRef(본문 스크롤 영역과 패널을 함께 담는 줄)의 폭을 ResizeObserver 로 지켜본다.
 * 패널이 자리를 차지해도 줄 폭은 변하지 않아야 패널을 켜고 끄는 것만으로 모양이 깜빡이지 않으므로, 스크롤 영역이 아니라 이 줄을 잰다.
 * 폭 숫자가 아니라 패널을 둘 만큼 넓은지(boolean)만 state 로 두어 경계를 넘을 때만 다시 그린다.
 * enabled 가 false(목차를 쓸 수 없는 화면)면 관찰하지 않는다.
 */
export function useTocLayout(
  boxRef: RefObject<HTMLElement | null>,
  { isMobile, fullWidth }: { isMobile: boolean; fullWidth: boolean },
  enabled = true,
): TocLayout {
  const [wide, setWide] = useState(false)

  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || !enabled) return
    setWide(box.clientWidth >= TOC_PANEL_MIN_WIDTH)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w != null) setWide(w >= TOC_PANEL_MIN_WIDTH)
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [boxRef, enabled])

  return tocLayoutFor({ isMobile, fullWidth, width: wide ? TOC_PANEL_MIN_WIDTH : 0 })
}
