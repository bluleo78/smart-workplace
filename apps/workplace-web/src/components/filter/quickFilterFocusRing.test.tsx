// 빠른 필터 줄 직접 만든 단추의 포커스 링(WP-2470) — shadcn Button 은 키보드 포커스에 3px 링(ring-[3px] ring-ring/50)을 그리는데,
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
const RING_CLASSES = ['focus-visible:ring-[3px]', 'focus-visible:ring-ring/50', 'outline-none']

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
    // 뒤로 단추는 ArrowLeft 아이콘이 든 단추다(이름은 facet 라벨이라 목록 항목과 겹치지 않게 아이콘으로 잡는다).
    const back = (await screen.findByTestId('quick-filter-panel-priority')).parentElement?.querySelector('button')
    expect(back?.querySelector('svg.lucide-arrow-left')).not.toBeNull()
    expect(back).toHaveClass('rounded-sm', ...RING_CLASSES)
  })
})
