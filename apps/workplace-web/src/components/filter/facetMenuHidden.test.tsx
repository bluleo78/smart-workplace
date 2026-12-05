// menuHidden facet(WP-2403) — 값이 걸린 동안 칩으로만 보이고, 「＋ 필터」·「더 보기」 목록에는 빈 항목으로 올라오지 않는다.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { AddFilterButton } from './AddFilterButton'
import { QuickFilterBar } from './QuickFilterBar'
import type { FacetDef } from './types'

const facets: FacetDef[] = [
  { key: 'status', label: '상태', options: [{ value: 'open', label: '열림' }] },
  { key: 'assignee', label: '담당자', options: [], menuHidden: true },
]

describe('menuHidden facet', () => {
  it('「＋ 필터」 항목 목록에 올라오지 않는다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AddFilterButton facets={facets} value={{ assignee: [99] }} onToggle={vi.fn()} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    expect(await screen.findByTestId('add-filter-facet-status')).toBeInTheDocument()
    expect(screen.queryByTestId('add-filter-facet-assignee')).not.toBeInTheDocument()
  })

  it('값이 걸려 있으면 칩으로 보이고, 「더 보기」 목록·칩 고정 목록에는 없다', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <QuickFilterBar facets={facets} value={{ assignee: [99] }} onChange={vi.fn()} defaultChips={[]} storageKey="t" />,
    )
    expect(screen.getByTestId('quick-filter-assignee-trigger')).toBeInTheDocument()
    await user.click(screen.getByTestId('quick-filter-more'))
    expect(await screen.findByTestId('quick-filter-more-facet-status')).toBeInTheDocument()
    expect(screen.queryByTestId('quick-filter-more-facet-assignee')).not.toBeInTheDocument()
    expect(screen.queryByTestId('quick-filter-pin-assignee')).not.toBeInTheDocument()
  })
})
