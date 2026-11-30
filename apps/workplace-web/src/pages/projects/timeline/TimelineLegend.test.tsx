// 타임라인 범례(WP-2201) — 여섯 항목이 정한 순서·문구·testid 로 보이고, 견본 막대가 막대 규칙 클래스를 쓰는지.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { TimelineLegend } from './TimelineLegend'

describe('TimelineLegend', () => {
  it('진행률·하위 일정 범위·기간 초과·지연·오늘·마일스톤 순서로 보인다', () => {
    render(<TimelineLegend />)
    const legend = screen.getByTestId('timeline-legend')
    const items = [...legend.querySelectorAll<HTMLElement>('[data-testid^="timeline-legend-"]')]
    expect(items.map((el) => [el.dataset.testid, el.textContent])).toEqual([
      ['timeline-legend-progress', '진행률'],
      ['timeline-legend-rollup', '하위 일정 범위'],
      ['timeline-legend-overdue', '기간 초과'],
      ['timeline-legend-delayed', '지연'],
      ['timeline-legend-today', '오늘'],
      ['timeline-legend-milestone', '마일스톤'],
    ])
  })

  it('진행률·지연 견본은 막대와 같은 CSS 규칙(클래스)을 쓴다', () => {
    render(<TimelineLegend />)
    // 범례 뿌리는 채움 비율 변수(--epic-fill)를 받는 클래스다.
    expect(screen.getByTestId('timeline-legend')).toHaveClass('timeline-legend')
    const progressBar = screen.getByTestId('timeline-legend-progress').querySelector<HTMLElement>('.timeline-legend-bar')
    expect(progressBar?.style.getPropertyValue('--epic-progress')).toBe('50%')
    expect(screen.getByTestId('timeline-legend-delayed').querySelector('.timeline-legend-bar.timeline-legend-delayed')).not.toBeNull()
  })
})
