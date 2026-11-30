import { Diamond } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'

/**
 * 타임라인 범례(WP-2201) — 간트 위 오른쪽 한 줄. 막대 표시가 무엇을 뜻하는지 실제 막대와 같은 모양의 작은 견본으로 보인다.
 * 견본 막대는 timeline-gantt.css 의 막대 규칙(.timeline-legend-bar·.timeline-legend-delayed)을 그대로 써 막대와 모양이 어긋나지 않는다.
 * 순서: 진행률 · 하위 일정 범위 · 기간 초과 · 지연 · 오늘 · 마일스톤.
 */
export function TimelineLegend() {
  return (
    <div
      data-testid="timeline-legend"
      className="timeline-legend text-muted-foreground flex shrink-0 flex-wrap items-center justify-end gap-x-4 gap-y-1 border-b px-3 py-1.5 text-xs"
    >
      {/* 진행률 — 옅은 바탕 위 절반 채움 + 왼쪽 색 띠(에픽 막대와 같은 규칙). */}
      <LegendItem kind="progress" label="진행률">
        <span className="timeline-legend-bar relative h-3 w-8 rounded-sm" style={{ '--epic-progress': '50%' } as CSSProperties} />
      </LegendItem>
      {/* 하위 일정 범위 — 에픽 막대 아래 얇은 막대(WP-249)와 같은 색·두께. */}
      <LegendItem kind="rollup" label="하위 일정 범위">
        <span className="timeline-legend-rollup h-1 w-8 rounded-sm" />
      </LegendItem>
      {/* 기간 초과 — 얇은 막대 중 에픽 기간 밖으로 나간 끝 구간(destructive). */}
      <LegendItem kind="overdue" label="기간 초과">
        <span className="timeline-legend-overdue h-1 w-8 rounded-sm" />
      </LegendItem>
      {/* 지연 — 마감이 지났는데 미완료인 에픽 막대의 2px 빨간 테두리. */}
      <LegendItem kind="delayed" label="지연">
        <span className="timeline-legend-bar timeline-legend-delayed relative h-3 w-8 rounded-sm" />
      </LegendItem>
      {/* 오늘 — 간트의 오늘 세로선(primary 2px). */}
      <LegendItem kind="today" label="오늘">
        <span className="bg-primary h-3.5 w-0.5" />
      </LegendItem>
      {/* 마일스톤 — 마일스톤 칸 칩과 같은 ◆ + 마감일 세로 점선. */}
      <LegendItem kind="milestone" label="마일스톤">
        <span className="flex items-center gap-0.5">
          <Diamond className="text-primary h-3 w-3" aria-hidden="true" />
          <span className="border-primary h-3.5 w-0 border-l-2 border-dashed" />
        </span>
      </LegendItem>
    </div>
  )
}

/** 범례 한 항목 — 견본 + 문구. 견본은 장식이라 화면 읽기에서 뺀다. */
function LegendItem({ kind, label, children }: { kind: string; label: string; children: ReactNode }) {
  return (
    <span data-testid={`timeline-legend-${kind}`} className="flex items-center gap-1.5">
      <span aria-hidden="true" className="flex items-center">
        {children}
      </span>
      <span>{label}</span>
    </span>
  )
}
