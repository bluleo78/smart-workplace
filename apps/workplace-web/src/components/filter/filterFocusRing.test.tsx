// 필터 막대의 남은 단추·빠른 필터 검색 입력이 키보드 포커스 링(3px)을 가진다(WP-2471).
// 배경: 칩 본문·제거 단추·「＋ 필터」 항목·뒤로 단추·모바일 칩/시트 단추가 outline-none 만 있거나 아무 링이 없었다.
// jsdom 은 :focus-visible 을 그리지 않으니 렌더된 요소의 클래스로 판정한다(링 문자열 자체는 focusRing.ts 한 곳).
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { type MobileQuickFilterControls, MobileQuickFilterRow } from '@/pages/projects/components/mobile/MobileQuickFilterRow'
import { renderWithProviders } from '@/test/renderWithProviders'

import { AddFilterButton } from './AddFilterButton'
import { FilterChip } from './FilterChip'
import { FILTER_FOCUS_RING, FILTER_FOCUS_RING_INSET, FILTER_FOCUS_WITHIN_RING } from './focusRing'
import { QuickFilterBar } from './QuickFilterBar'
import type { FacetDef } from './types'

const facets: FacetDef[] = [
  { key: 'status', label: '상태', options: [{ value: 'open', label: '열림' }, { value: 'done', label: '완료' }] },
  { key: 'assignee', label: '담당자', options: [{ value: 1, label: '김' }, { value: 2, label: '이' }] },
]

/** 링 클래스 단언 — 공용 상수의 토큰이 전부 붙었는지. */
function expectRing(el: HTMLElement) {
  for (const token of FILTER_FOCUS_RING.split(' ')) expect(el).toHaveClass(token)
  expect(el).toHaveClass('outline-none', 'focus-visible:ring-[3px]')
}

/** 안쪽 링 단언 — 공용 상수(FILTER_FOCUS_RING_INSET)의 토큰이 전부 붙었는지(잘리는 자리용, 리뷰 후속). */
function expectInsetRing(el: HTMLElement) {
  for (const token of FILTER_FOCUS_RING_INSET.split(' ')) expect(el).toHaveClass(token)
  expect(el).toHaveClass('focus-visible:ring-inset')
}

/** 입력 label 용 단언 — focus-within 토큰이 전부 붙었는지. */
function expectWithinRing(el: HTMLElement) {
  for (const token of FILTER_FOCUS_WITHIN_RING.split(' ')) expect(el).toHaveClass(token)
}

describe('공용 포커스 링 상수', () => {
  it('shadcn Button 과 같이 border-ring·ring-ring/50·3px 를 모두 갖는다(테두리 있는 칩에서도 테두리 색이 따라간다)', () => {
    expect(FILTER_FOCUS_RING.split(' ')).toEqual(
      expect.arrayContaining(['outline-none', 'focus-visible:border-ring', 'focus-visible:ring-ring/50', 'focus-visible:ring-[3px]']),
    )
    expect(FILTER_FOCUS_RING_INSET.split(' ')).toContain('focus-visible:ring-inset')
    expect(FILTER_FOCUS_RING.split(' ')).not.toContain('focus-visible:ring-inset')
  })
})

describe('필터 단추 포커스 링', () => {
  it('FilterChip — 본문 트리거와 제거 단추가 안쪽 링을 갖고 기존 모양을 유지한다', () => {
    renderWithProviders(
      <FilterChip facet={facets[0]} selected={['open']} onToggle={vi.fn()} onClear={vi.fn()} />,
    )
    const chip = screen.getByTestId('filter-chip-status')
    const trigger = within(chip).getAllByRole('button')[0]
    // 안쪽(ring-inset)이라야 링이 글자에 붙거나 칩 테두리·옆 × 단추와 겹치지 않는다. 트리거에 자체 여백이 있어 링이 글자와 떨어진다.
    expectInsetRing(trigger)
    // 칩 높이(30px)·글자 위치·글자–× 간격은 링을 넣기 전과 같다 — 컨테이너 py-0.5, 트리거 self-stretch(세로 여백 4px ≥ 링 3px)·-mr-1(pr-1 상쇄).
    expect(trigger).toHaveClass('inline-flex', 'items-center', 'gap-1', 'self-stretch', 'pl-1.5', 'pr-1', '-mr-1')
    expect(trigger).not.toHaveClass('py-0.5')
    expect(chip).toHaveClass('py-0.5', 'pl-0.5', 'pr-1', 'gap-1')
    const remove = screen.getByTestId('filter-chip-status-remove')
    expectInsetRing(remove)
    expect(remove).toHaveClass('rounded-full', 'p-1.5')
  })

  it('AddFilterButton — facet 항목과 2단계 뒤로 단추가 링을 갖는다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AddFilterButton facets={facets} value={{}} onToggle={vi.fn()} />)
    await user.click(screen.getByTestId('add-filter-trigger'))
    const item = await screen.findByTestId('add-filter-facet-status')
    expectRing(item)
    expect(item).toHaveClass('flex', 'rounded')
    await user.click(item)
    const back = await screen.findByRole('button', { name: /← 상태/ })
    expectRing(back)
  })

  it('QuickFilterBar — 값 검색 입력의 부모 label 이 focus-within 링을 갖는다', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <QuickFilterBar facets={facets} value={{}} onChange={vi.fn()} defaultChips={['status']} storageKey="t-ring" />,
    )
    await user.click(screen.getByTestId('quick-filter-status-trigger'))
    const input = await screen.findByTestId('quick-filter-search-status')
    const label = input.closest('label')!
    expectWithinRing(label)
    expect(label).toHaveClass('h-8', 'rounded-md', 'border')
  })
})

describe('모바일 빠른 필터 줄 포커스 링', () => {
  const controls: MobileQuickFilterControls = {
    facets,
    filterValue: { assignee: [1] },
    onFilterChange: vi.fn(),
    quickChips: ['status', 'assignee'],
    quickFilterStorageKey: 't-ring-mobile',
    hasActiveFilters: true,
    reset: vi.fn(),
  }

  it('칩·제거·더 보기·필터 지우기 단추가 링을 갖는다', () => {
    renderWithProviders(<MobileQuickFilterRow controls={controls} />)
    // 칩 줄이 overflow-x-auto 라 바깥 링은 잘린다 — 안쪽(ring-inset)으로 그린다. 테두리 있는 칩은 border-ring 도 따라간다.
    expectInsetRing(screen.getByTestId('mobile-quick-filter-status'))
    expectInsetRing(screen.getByTestId('mobile-quick-filter-more'))
    expectInsetRing(screen.getByTestId('mobile-quick-filter-assignee-remove'))
    const activeBody = within(screen.getByTestId('mobile-quick-filter-assignee')).getAllByRole('button')[0]
    expectInsetRing(activeBody)
    expectInsetRing(screen.getByTestId('mobile-quick-filter-clear-all'))
    expect(screen.getByTestId('mobile-quick-filter-status')).toHaveClass('rounded-full', 'h-8')
    // 음수 여백(-mt-1/-ml-1)으로 링 자리를 만들지 않는다 — 위 툴바 줄의 아래 4px 를 투명 스크롤 상자로 덮어 터치를 가로챘다.
    const scroller = screen.getByTestId('mobile-quick-filter-status').parentElement!
    expect(scroller).toHaveClass('overflow-x-auto', 'pb-2', 'pr-6')
    for (const cls of ['-mt-1', '-ml-1', 'pt-1', 'pl-1']) expect(scroller).not.toHaveClass(cls)
  })

  it('시트 — 선택 해제 단추와 검색 label 이 링을 갖는다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<MobileQuickFilterRow controls={controls} />)
    await user.click(within(screen.getByTestId('mobile-quick-filter-assignee')).getAllByRole('button')[0])
    expectInsetRing(await screen.findByTestId('mobile-quick-filter-sheet-clear'))
    const label = screen.getByTestId('mobile-quick-filter-search-assignee').closest('label')!
    expectWithinRing(label)
  })

  it('시트 「더 보기」 — 다른 필터 행 단추가 링을 갖는다', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <MobileQuickFilterRow controls={{ ...controls, quickChips: ['status'], filterValue: {} }} />,
    )
    await user.click(screen.getByTestId('mobile-quick-filter-more'))
    expectInsetRing(await screen.findByTestId('mobile-quick-filter-more-facet-assignee'))
    // 포커스를 못 받는 핀 label 행에는 링 클래스를 주지 않는다.
    expect(screen.getByTestId('mobile-quick-filter-pin-status')).not.toHaveClass('outline-none')
  })
})
