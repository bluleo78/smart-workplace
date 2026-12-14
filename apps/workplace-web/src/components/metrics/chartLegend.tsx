/**
 * 차트 HTML 범례 (WP-2808) — 순서·높이 계산과 배경 설명은 useHtmlLegend.ts.
 */
import { type Ref, useMemo } from 'react'
import type { Margin } from 'recharts'

import { seriesColorVar } from './chartColors'
import type { ChartSeries } from './chartTypes'
import { legendOrder } from './useHtmlLegend'

/**
 * 차트 루트 바닥의 HTML 범례 — 마크업·클래스는 shadcn ChartLegendContent(className="flex-wrap gap-y-1") 그대로.
 * ChartLegendContent 는 차트 컨텍스트(useChart)가 필요해 직접 쓰지 못하고 복제했다 — components/ui/chart.tsx 의 ChartLegendContent 가 바뀌면 여기도 맞출 것.
 */
export function HtmlChartLegend({
  series,
  margin,
  legendRef,
}: {
  series: ChartSeries[]
  /** 원래 여백(범례 높이를 더하기 전) — 범례 상자의 좌우·바닥 위치 */
  margin: Margin
  legendRef: Ref<HTMLDivElement>
}) {
  const ordered = useMemo(() => legendOrder(series), [series])
  return (
    <div
      ref={legendRef}
      data-slot="chart-legend"
      className="absolute"
      style={{ left: margin.left, right: margin.right, bottom: margin.bottom }}
    >
      <div className="flex items-center justify-center gap-4 pt-3 flex-wrap gap-y-1">
        {ordered.map((s) => (
          <div key={s.key} className="flex items-center gap-1.5 [&>svg]:h-3 [&>svg]:w-3 [&>svg]:text-muted-foreground">
            <div className="h-2 w-2 shrink-0 rounded-[2px]" style={{ backgroundColor: seriesColorVar(s.key) }} />
            {s.label}
          </div>
        ))}
      </div>
    </div>
  )
}
