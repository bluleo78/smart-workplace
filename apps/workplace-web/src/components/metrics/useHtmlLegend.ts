/**
 * 차트 HTML 범례의 순서·높이·여백 (WP-2808). 그리는 쪽은 chartLegend.tsx — Recharts <Legend>+ChartLegendContent 가 그리던 것과 같은 자리·간격·견본·글자를 일반 HTML 로 그린다.
 *
 * 왜: Recharts 범례는 그린 뒤 크기를 재(useElementOffset) store 에 알리고, 그 높이만큼 그림 영역이 줄어 막대·선 전체를
 * 같은 태스크 안에서 다시 그렸다(막대 125개짜리 처리량 차트는 첫 렌더에 막대 패스가 2번 늘었다).
 * 여기서는 범례 높이만큼 차트 아래 여백(margin.bottom)을 미리 주고, 범례는 차트 루트(relative) 바닥에 절대 위치로 놓는다 —
 * 원래 범례 상자(left=margin.left, 폭=차트폭-좌우 여백, bottom=margin.bottom)와 같은 자리·같은 그림 영역이다.
 * 원래 범례도 누르기·호버 동작이 없었다(표시 전용).
 */
import { useLayoutEffect, useMemo, useState } from 'react'
import type { Margin } from 'recharts'

import type { ChartSeries } from './chartTypes'

/** 차트 바깥 여백 — 두 impl 이 같은 값을 쓴다(매 렌더 새 객체가 되지 않게 모듈 상수로 둔다) */
export const CHART_MARGIN: Margin = { top: 8, right: 8, bottom: 0, left: 0 }

/**
 * 범례 높이 첫 추정 — pt-3(12px) + text-xs 한 줄(16px). 실제 높이는 그린 뒤 재서 다르면(줄바꿈·글자 크기 설정) 고친다.
 * 맞으면 다시 그리기가 없다.
 */
export const LEGEND_HEIGHT_ESTIMATE = 28

/** 범례 순서 — Recharts <Legend> 기본 itemSorter('value' = 계열 이름 오름차순, 글자 코드 비교·안정 정렬)와 같게 둔다 */
export function legendOrder(series: ChartSeries[]): ChartSeries[] {
  return [...series].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
}

/**
 * 범례를 쓸지와, 범례 높이를 뺀 차트 여백을 준다. 계열 2개 이상일 때만 범례(원래 규칙과 같다).
 * 높이는 Recharts 범례와 같은 기준(getBoundingClientRect, 1px 넘게 달라질 때만 반영)으로 재고, 크기가 바뀌면 다시 잰다.
 * 범례 요소는 콜백 ref + state 로 붙잡는다 — ResponsiveContainer 가 0 크기에서 자식을 그리지 않다가 나중에 새 요소로 다시 붙여도
 * (또는 컨테이너가 바뀌어 범례가 새로 만들어져도) 측정·ResizeObserver 가 새 요소로 다시 시작하고 옛 관찰자는 끊는다.
 */
export function useHtmlLegend(series: ChartSeries[], baseMargin: Margin) {
  const hasLegend = series.length >= 2
  const [legendEl, legendRef] = useState<HTMLDivElement | null>(null)
  const [legendHeight, setLegendHeight] = useState(LEGEND_HEIGHT_ESTIMATE)
  useLayoutEffect(() => {
    const el = legendEl
    if (!hasLegend || !el) return
    const measure = () => {
      const next = el.getBoundingClientRect().height
      if (next > 0) setLegendHeight((prev) => (Math.abs(prev - next) > 1 ? next : prev))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasLegend, legendEl])
  const margin = useMemo(
    () => (hasLegend ? { ...baseMargin, bottom: baseMargin.bottom + legendHeight } : baseMargin),
    [hasLegend, legendHeight, baseMargin],
  )
  return { hasLegend, legendRef, margin }
}

