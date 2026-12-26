// WP-3644 — 머리 줄 폭 단계: 사이드 패널이 좁힌 머리 줄이 어떤 단추를 접을지 정하는 훅.
import { useLayoutEffect, useState } from 'react'

import { useActiveDensityHeader } from './HeaderDensityContext'

/** 머리 줄 단계 — full 은 모든 단추, compact 는 아이콘으로 줄인 단추, narrow 는 ⋯ 메뉴로 옮긴 단추. */
export type HeaderTier = 'full' | 'compact' | 'narrow'

/** 단계 한계값 — 폭이 값보다 작으면 그 단계(compact 가 narrow 보다 크다). */
export interface HeaderTierLimits {
  compact: number
  narrow: number
}

/**
 * 폭 판정 순수 함수 — 폭이 narrow 보다 작으면 narrow, compact 보다 작으면 compact, 그 밖은 full.
 * 폭 0 은 아직 배치 전(jsdom 포함)이라 full 로 둔다 — 배치 뒤 ResizeObserver 가 다시 잰다.
 */
export function headerTierFor(width: number, limits: HeaderTierLimits): HeaderTier {
  if (width === 0) return 'full'
  if (width < limits.narrow) return 'narrow'
  if (width < limits.compact) return 'compact'
  return 'full'
}

/**
 * WP-3644: 현재 머리 줄의 단계를 돌려준다. 머리 줄 요소 자신의 폭만 ResizeObserver 로 잰다 —
 * 내용(단추 줄)의 폭을 재면 단추가 접히고 펼쳐지는 되먹임으로 단계가 깜빡이므로 재지 않는다.
 * 단계 문자열만 state 로 두어 경계를 넘을 때만 다시 그린다. 제공자 밖이거나 헤더가 없으면 full.
 */
export function useHeaderTier(limits: HeaderTierLimits): HeaderTier {
  const header = useActiveDensityHeader()
  const [tier, setTier] = useState<HeaderTier>('full')
  const { compact, narrow } = limits

  useLayoutEffect(() => {
    if (!header) return
    const measure = () => setTier(headerTierFor(header.clientWidth, { compact, narrow }))
    // 첫 배치 직후(그리기 전)에 한 번 정해 단계가 잠깐 잘못 보이지 않게 한다.
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [header, compact, narrow])

  // 헤더가 없어진 뒤의 옛 단계는 물려주지 않는다.
  return header ? tier : 'full'
}
