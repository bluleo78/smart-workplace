// MobilePickerSheet — 옵션 이름에 labelClassName 을 입히고 검색은 label 로 거른다(WP-2101: 끝난 에픽 제목 흐림·삭선).
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

import { MobilePickerSheet, type PickerOption } from './MobilePickerSheet'

const options: PickerOption[] = [
  { value: 'a', label: '진행 에픽' },
  { value: 'b', label: '취소된 에픽', labelClassName: 'line-through' },
]

function renderSheet() {
  return render(
    <MobilePickerSheet open onClose={vi.fn()} title="에픽" options={options} value={null} onSelect={vi.fn()} searchable />,
  )
}

test('labelClassName 이 있는 옵션의 이름 요소만 그 클래스를 갖는다', () => {
  renderSheet()
  expect(screen.getByText('취소된 에픽')).toHaveClass('line-through')
  expect(screen.getByText('진행 에픽')).not.toHaveClass('line-through')
})

test('검색어는 label 로 옵션을 거른다', () => {
  renderSheet()
  fireEvent.change(screen.getByTestId('mobile-picker-sheet-search'), { target: { value: '취소' } })
  expect(screen.getByText('취소된 에픽')).toBeInTheDocument()
  expect(screen.queryByText('진행 에픽')).not.toBeInTheDocument()
})

test('group 이 이어지는 옵션은 머리를 한 번만 그리고 sub 는 이름 아래에 나온다(WP-2357)', () => {
  render(
    <MobilePickerSheet
      open onClose={vi.fn()} title="템플릿" value={null} onSelect={vi.fn()}
      options={[
        { value: 'n', label: '없음' },
        { value: 'a', label: 'A', group: '버그', sub: '김개발' },
        { value: 'b', label: 'B', group: '버그' },
        { value: 'c', label: 'C', group: '다른 유형' },
      ]}
    />,
  )
  expect(screen.getAllByTestId('picker-group').map((e) => e.textContent)).toEqual(['버그', '다른 유형'])
  expect(screen.getByTestId('picker-option-a')).toHaveTextContent('김개발')
  expect(screen.getByTestId('picker-option-n')).toHaveTextContent('없음')
})

test('앞 묶음 항목이 검색으로 걸러져 위치가 바뀌어도 뒤 묶음 머리 DOM 노드는 그대로다(WP-2357 key 고정)', () => {
  render(
    <MobilePickerSheet
      open onClose={vi.fn()} title="템플릿" value={null} onSelect={vi.fn()} searchable
      options={[
        { value: 'a', label: 'Alpha', group: '버그' },
        { value: 'b', label: 'Beta', group: '버그' },
        { value: 'c', label: 'Cee', group: '다른 유형' },
      ]}
    />,
  )
  // 묶음 머리 중 「다른 유형」 노드와 그 행 노드를 잡는다.
  const headBefore = screen.getAllByTestId('picker-group').find((e) => e.textContent === '다른 유형')
  const rowBefore = screen.getByTestId('picker-option-c')
  fireEvent.change(screen.getByTestId('mobile-picker-sheet-search'), { target: { value: 'cee' } })
  const headAfter = screen.getAllByTestId('picker-group').find((e) => e.textContent === '다른 유형')
  expect(headAfter).toBe(headBefore)
  expect(screen.getByTestId('picker-option-c')).toBe(rowBefore)
})

// WP-2918 — 담당자 시트: 검색이 없으면 group 머리, 검색 중에는 머리를 걷고 searchHint 를 보이며 searchText 로도 맞는다.
// 그룹명(검수팀)이 어떤 label 에도 없어야 「그룹명으로 맞는다」가 searchText 경로만 검증한다.
const assigneeOptions: PickerOption[] = [
  { value: '1', label: '나', group: '사람' },
  { value: '9', label: '리뷰봇', group: 'AI · 검수팀', hint: undefined, searchText: 'devbot 검수팀', searchHint: <span data-testid="search-hint">배지</span> },
]

test('검색이 없으면 group 머리가 보이고 searchHint 는 숨는다', () => {
  render(<MobilePickerSheet open onClose={vi.fn()} title="담당자" options={assigneeOptions} value={null} onSelect={vi.fn()} searchable />)
  expect(screen.getAllByTestId('picker-group').map((e) => e.textContent)).toEqual(['사람', 'AI · 검수팀'])
  expect(screen.queryByTestId('search-hint')).not.toBeInTheDocument()
})

test('검색 중에는 group 머리가 사라지고 searchHint 가 보이며 searchText(그룹명)로도 맞는다', () => {
  render(<MobilePickerSheet open onClose={vi.fn()} title="담당자" options={assigneeOptions} value={null} onSelect={vi.fn()} searchable />)
  fireEvent.change(screen.getByTestId('mobile-picker-sheet-search'), { target: { value: '검수팀' } })
  expect(screen.queryAllByTestId('picker-group')).toHaveLength(0)
  expect(screen.getByTestId('picker-option-9')).toBeInTheDocument()
  expect(screen.queryByTestId('picker-option-1')).not.toBeInTheDocument()
  expect(screen.getByTestId('search-hint')).toBeInTheDocument()
  // 이름(label)에 없는 username 으로도 맞는다.
  fireEvent.change(screen.getByTestId('mobile-picker-sheet-search'), { target: { value: 'devbot' } })
  expect(screen.getByTestId('picker-option-9')).toBeInTheDocument()
})
