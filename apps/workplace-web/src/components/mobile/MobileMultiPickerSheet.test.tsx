// MobileMultiPickerSheet — 담당자 다중 시트의 구역 머리·검색 중 머리 제거·searchText/searchHint(WP-2918).
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import { MobileMultiPickerSheet } from './MobileMultiPickerSheet'
import type { PickerOption } from './MobilePickerSheet'

const options: PickerOption[] = [
  { value: '1', label: '나', group: '사람' },
  { value: '9', label: '리뷰봇', group: 'AI · 검수팀', searchText: 'devbot 검수팀', searchHint: <span data-testid="search-hint">배지</span> },
]

function renderSheet() {
  return render(<MobileMultiPickerSheet open onClose={vi.fn()} title="담당자" countUnit="명" options={options} value={[]} searchable />)
}

test('검색이 없으면 group 머리가 보이고 searchHint 는 숨는다', () => {
  renderSheet()
  expect(screen.getAllByTestId('picker-group').map((e) => e.textContent)).toEqual(['사람', 'AI · 검수팀'])
  expect(screen.queryByTestId('search-hint')).not.toBeInTheDocument()
})

test('검색 중에는 머리가 사라지고 searchHint 가 보이며 searchText(그룹명)로도 맞는다', () => {
  renderSheet()
  const search = screen.getByTestId('mobile-multi-picker-sheet-search')
  fireEvent.change(search, { target: { value: '검수팀' } })
  expect(screen.queryAllByTestId('picker-group')).toHaveLength(0)
  expect(screen.getByTestId('multi-option-9')).toBeInTheDocument()
  expect(screen.queryByTestId('multi-option-1')).not.toBeInTheDocument()
  expect(screen.getByTestId('search-hint')).toBeInTheDocument()
  fireEvent.change(search, { target: { value: 'devbot' } })
  expect(screen.getByTestId('multi-option-9')).toBeInTheDocument()
})
