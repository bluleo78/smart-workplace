// HTML 범례 (WP-2808) — Recharts <Legend>+ChartLegendContent 와 같은 순서·견본 색·글자·자리·접근성을 지키는지 본다.
import { act, render, screen, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { stubChartResize } from '@/test/kits/chartResize'

import { HtmlChartLegend } from './chartLegend'
import StackedBarChartImpl from './StackedBarChart.impl'
import TrendChartImpl from './TrendChart.impl'
import { legendOrder, useHtmlLegend } from './useHtmlLegend'

beforeAll(() => stubChartResize())
afterAll(() => vi.unstubAllGlobals())

type Row = { day: string; mail: number; chat: number; 'ai.tokens': number }
const rows: Row[] = [
  { day: '1', mail: 1, chat: 2, 'ai.tokens': 3 },
  { day: '2', mail: 3, chat: 1, 'ai.tokens': 2 },
]
const series = [
  { key: 'mail', label: 'MAIL', colorIndex: 1 as const },
  { key: 'chat', label: 'CHAT', colorIndex: 2 as const },
  { key: 'ai.tokens', label: '기타 3종', colorIndex: 'other' as const },
]
const MARGIN = { top: 8, right: 8, bottom: 0, left: 0 }

describe('legendOrder', () => {
  it('Recharts 기본 itemSorter 처럼 이름 오름차순(글자 코드), 같은 이름은 원래 순서', () => {
    expect(legendOrder(series).map((s) => s.label)).toEqual(['CHAT', 'MAIL', '기타 3종'])
    const same = [
      { key: 'b', label: 'X', colorIndex: 1 as const },
      { key: 'a', label: 'X', colorIndex: 2 as const },
    ]
    expect(legendOrder(same).map((s) => s.key)).toEqual(['b', 'a'])
  })
})

describe('HtmlChartLegend', () => {
  it('항목마다 견본(계열 색 변수)과 이름 — ChartLegendContent 와 같은 클래스·자리(left=여백, right=여백, bottom=여백)', () => {
    const { container } = render(<HtmlChartLegend series={series} margin={MARGIN} legendRef={null} />)
    const box = container.querySelector('[data-slot="chart-legend"]') as HTMLElement
    expect(box).toHaveClass('absolute')
    expect(box).toHaveStyle({ left: '0px', right: '8px', bottom: '0px' })
    const list = box.firstElementChild as HTMLElement
    expect(list.getAttribute('class')).toBe('flex items-center justify-center gap-4 pt-3 flex-wrap gap-y-1')
    const items = [...list.children] as HTMLElement[]
    expect(items.map((i) => i.textContent)).toEqual(['CHAT', 'MAIL', '기타 3종'])
    const swatches = items.map((i) => i.firstElementChild as HTMLElement)
    expect(swatches.map((s) => s.style.backgroundColor)).toEqual(['var(--color-chat)', 'var(--color-mail)', 'var(--color-ai_tokens)'])
    for (const s of swatches) expect(s.getAttribute('class')).toBe('h-2 w-2 shrink-0 rounded-[2px]')
  })

  it('표시 전용 — 누를 수 있는 요소·초점 요소가 없다(원래 범례와 같다)', () => {
    const { container } = render(<HtmlChartLegend series={series} margin={MARGIN} legendRef={null} />)
    expect(container.querySelectorAll('button, a, [tabindex], [role="button"]')).toHaveLength(0)
  })
})

describe('차트 안의 HTML 범례', () => {
  it('막대 차트: 계열 2개 이상이면 루트(relative) 안에 범례, 색 변수가 정의된 data-chart 안이다', () => {
    const { container } = render(
      <StackedBarChartImpl<Row> data={rows} xKey="day" series={series} aria-label="분포" width={400} height={200} />,
    )
    const root = screen.getByRole('img', { name: '분포' })
    expect(root).toHaveClass('relative')
    expect(root).toHaveAttribute('data-chart')
    const legend = within(root).getByText('CHAT').closest('[data-slot="chart-legend"]')
    expect(legend).not.toBeNull()
    // Recharts 범례는 더 그리지 않는다(측정 → 막대 다시 그리기의 원인)
    expect(container.querySelector('.recharts-legend-wrapper')).toBeNull()
  })

  it('막대 차트: 그림 영역은 범례 높이(첫 추정 28px)만큼 아래가 비어 원래 Recharts 범례 때와 같다', () => {
    const { container } = render(
      <StackedBarChartImpl<Row> data={rows} xKey="day" series={series} aria-label="분포" width={400} height={200} />,
    )
    // 200 - top 8 - x 축 30 - 범례 28 = 134 (Recharts 범례가 있던 때의 clip 높이와 같다)
    expect(container.querySelector('clipPath rect')).toHaveAttribute('height', '134')
  })

  it('실제 범례 높이가 추정(28px)과 다르면 그림 영역 아래 여백이 그 높이로 고쳐진다', () => {
    // jsdom 은 레이아웃이 없어 높이가 0 이다 — 범례 상자만 44px 로 재도록 getBoundingClientRect 를 가짜로 둔다(줄바꿈으로 두 줄이 된 경우)
    const original = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const height = this.getAttribute('data-slot') === 'chart-legend' ? 44 : 0
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect
    }
    try {
      const { container } = render(
        <StackedBarChartImpl<Row> data={rows} xKey="day" series={series} aria-label="분포" width={400} height={200} />,
      )
      // 200 - top 8 - x 축 30 - 실제 범례 44 = 118 (추정 28 이었다면 134)
      expect(container.querySelector('clipPath rect')).toHaveAttribute('height', '118')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original
    }
  })

  it('선 차트도 같은 범례를 쓰고, 계열 1개면 범례가 없다', () => {
    const { container, unmount } = render(
      <TrendChartImpl<Row> data={rows} xKey="day" series={series} aria-label="추이" width={400} height={200} />,
    )
    expect(container.querySelector('[data-slot="chart-legend"]')).not.toBeNull()
    expect(container.querySelector('.recharts-legend-wrapper')).toBeNull()
    unmount()
    const one = render(
      <TrendChartImpl<Row> data={rows} xKey="day" series={[series[0]]} aria-label="추이" width={400} height={200} />,
    )
    expect(one.container.querySelector('[data-slot="chart-legend"]')).toBeNull()
  })
})

describe('범례 요소가 바뀔 때 높이 다시 재기', () => {
  /** 범례 훅만 쓰는 최소 차트 — legendKey 가 바뀌면 범례 요소가 새로 만들어진다(0 크기 컨테이너에서 나중에 다시 붙는 경우와 같다) */
  function Harness({ legendKey }: { legendKey: number }) {
    const { hasLegend, legendRef, margin } = useHtmlLegend(series, MARGIN)
    return (
      <div data-testid="root" data-bottom={margin.bottom}>
        {hasLegend && <HtmlChartLegend key={legendKey} series={series} margin={MARGIN} legendRef={legendRef} />}
      </div>
    )
  }

  it('새 범례 요소의 높이(44)로 여백이 고쳐지고 옛 관찰자는 끊긴다', () => {
    let legendHeight = 0
    const original = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const height = this.getAttribute('data-slot') === 'chart-legend' ? legendHeight : 0
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect
    }
    // 관찰자 수명을 추적하는 ResizeObserver — 관찰 대상과 끊김 여부를 남긴다
    const observers: { target: Element | null; disconnected: boolean }[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private rec = { target: null as Element | null, disconnected: false }
        constructor() {
          observers.push(this.rec)
        }
        observe(target: Element) {
          this.rec.target = target
        }
        unobserve() {}
        disconnect() {
          this.rec.disconnected = true
        }
      },
    )
    try {
      const { rerender } = render(<Harness legendKey={1} />)
      // jsdom 높이 0 은 무시 — 첫 추정 28 그대로
      expect(screen.getByTestId('root')).toHaveAttribute('data-bottom', '28')
      const first = observers[0]
      expect(first.disconnected).toBe(false)

      // 범례가 새 요소로 다시 붙고 이번엔 두 줄(44px)이다
      legendHeight = 44
      act(() => rerender(<Harness legendKey={2} />))
      expect(screen.getByTestId('root')).toHaveAttribute('data-bottom', '44')
      expect(first.disconnected).toBe(true)
      const latest = observers[observers.length - 1]
      expect(latest.disconnected).toBe(false)
      expect(latest.target).toBe(document.querySelector('[data-slot="chart-legend"]'))
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original
      stubChartResize()
    }
  })
})
