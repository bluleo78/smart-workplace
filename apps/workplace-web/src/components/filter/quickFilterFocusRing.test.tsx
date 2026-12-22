// 빠른 필터 줄 직접 만든 단추의 포커스 링(WP-2470) — shadcn Button 은 키보드 포커스에 3px 링(ring-[3px] ring-ring — 알파 없음, WP-3186)을 그리는데,
// QuickFilterBar 의 직접 만든 <button> 들은 이게 없어 브라우저 기본 1px outline 이 남아 같은 줄의 다른 단추와 포커스 모양이 달랐다.
// jsdom 은 링을 그리지 않으니(box-shadow 계산 불가) 링을 만드는 클래스가 단추에 붙었는지로 판정한다.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { QuickFilterBar } from './QuickFilterBar'
import type { FacetDef } from './types'

const facets: FacetDef[] = [
  {
    key: 'status',
    label: '상태',
    options: [
      { value: 'open', label: '열림' },
      { value: 'done', label: '완료' },
    ],
  },
  { key: 'priority', label: '우선순위', options: [{ value: 'high', label: '높음' }] },
]

/** shadcn Button 과 같은 3px 포커스 링을 만드는 클래스 묶음. */
const RING_CLASSES = ['focus-visible:ring-[3px]', 'focus-visible:ring-ring', 'outline-none']

describe('빠른 필터 칩 테두리 (WP-3110)', () => {
  it('칩 테두리는 안쪽 outline 이라 트리거·✕ 가 32px 상자를 다 채운다 (WP-3110)', () => {
    renderWithProviders(
      <QuickFilterBar
        facets={facets}
        value={{ priority: ['high'] }}
        onChange={vi.fn()}
        defaultChips={['status', 'priority']}
        storageKey="t"
      />,
    )
    const idle = screen.getByTestId('quick-filter-status')
    expect(idle).toHaveClass('h-8', 'outline-1', '-outline-offset-1', 'outline-border')
    expect(idle).not.toHaveClass('border')
    const active = screen.getByTestId('quick-filter-priority')
    expect(active).toHaveClass('outline-1', 'outline-primary/40')
    expect(active).not.toHaveClass('border')
    expect(screen.getByTestId('quick-filter-status-trigger')).toHaveClass('h-full')
    expect(screen.getByTestId('quick-filter-priority-trigger')).toHaveClass('h-full')
    expect(screen.getByTestId('quick-filter-priority-remove')).toHaveClass('h-full')
  })
})

describe('빠른 필터 단추 포커스 링', () => {
  it('값이 없는 칩 트리거와 「더 보기」는 3px 포커스 링을 가진다(트리거는 hover 배경 유지)', () => {
    renderWithProviders(
      <QuickFilterBar facets={facets} value={{}} onChange={vi.fn()} defaultChips={['status']} storageKey="t" />,
    )
    const trigger = screen.getByTestId('quick-filter-status-trigger')
    expect(trigger).toHaveClass(...RING_CLASSES)
    expect(trigger).toHaveClass('hover:bg-accent')
    expect(screen.getByTestId('quick-filter-more')).toHaveClass(...RING_CLASSES)
  })

  it('값이 걸린 칩의 트리거(pr-1 유지)와 제거 단추는 3px 포커스 링을 가진다', () => {
    renderWithProviders(
      <QuickFilterBar
        facets={facets}
        value={{ status: ['open'] }}
        onChange={vi.fn()}
        defaultChips={['status']}
        storageKey="t"
      />,
    )
    const trigger = screen.getByTestId('quick-filter-status-trigger')
    expect(trigger).toHaveClass('pr-1', ...RING_CLASSES)
    expect(screen.getByTestId('quick-filter-status-remove')).toHaveClass(...RING_CLASSES)
  })

  it('팝오버 안의 「선택 해제」 와 「더 보기」 목록 항목도 3px 포커스 링을 가진다', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <QuickFilterBar
        facets={facets}
        value={{ status: ['open'] }}
        onChange={vi.fn()}
        defaultChips={['status']}
        storageKey="t"
      />,
    )
    await user.click(screen.getByTestId('quick-filter-status-trigger'))
    expect(await screen.findByTestId('quick-filter-clear-status')).toHaveClass(...RING_CLASSES)
    await user.keyboard('{Escape}')
    await user.click(screen.getByTestId('quick-filter-more'))
    expect(await screen.findByTestId('quick-filter-more-facet-priority')).toHaveClass(...RING_CLASSES)
  })

  it('「더 보기」 안의 뒤로 단추는 3px 포커스 링을 가진다', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <QuickFilterBar facets={facets} value={{}} onChange={vi.fn()} defaultChips={['status']} storageKey="t" />,
    )
    await user.click(screen.getByTestId('quick-filter-more'))
    await user.click(await screen.findByTestId('quick-filter-more-facet-priority'))
    // 뒤로 단추는 data-testid 로 잡는다 — DOM 순서(첫 button)로 찾으면 단추 순서가 바뀔 때 엉뚱한 단추를 검사한다(WP-2470 리뷰 후속).
    const back = await screen.findByTestId('quick-filter-back')
    expect(back.querySelector('svg.lucide-arrow-left')).not.toBeNull()
    expect(back).toHaveClass('rounded-sm', ...RING_CLASSES)
  })
})
