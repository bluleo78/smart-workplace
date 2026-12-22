// SimplePagination — 0-based 값을 1-based 로 보이고, 많으면 줄이며, 한 쪽이면 그리지 않는다(WP-3158).
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'

import { SimplePagination } from './simple-pagination'

/** 보이는 번호 버튼·말줄임을 순서대로 읽는다. */
const items = () =>
  within(screen.getByRole('list'))
    .getAllByRole('listitem')
    .map((li) => li.textContent)

describe('SimplePagination', () => {
  test('한 쪽 이하면 아무것도 그리지 않는다', () => {
    const { container } = render(<SimplePagination page={0} totalPages={1} onPageChange={() => {}} totalElements={3} />)
    expect(container).toBeEmptyDOMElement()
  })

  test('7쪽 이하면 모두 보이고 지금 쪽을 표시한다', () => {
    render(<SimplePagination page={1} totalPages={5} onPageChange={() => {}} totalElements={92} />)
    expect(items()).toEqual(['1', '2', '3', '4', '5'])
    expect(screen.getByRole('button', { name: '2쪽' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText('총 92건')).toBeInTheDocument()
  })

  test('많으면 현재 ±2 와 양 끝만 보이고 나머지는 …', () => {
    render(<SimplePagination page={9} totalPages={20} onPageChange={() => {}} />)
    expect(items()).toEqual(['1', '…', '8', '9', '10', '11', '12', '…', '20'])
  })

  test('번호·처음·이전·다음·마지막은 0-based 쪽을 넘긴다', async () => {
    const user = userEvent.setup()
    const onPageChange = vi.fn()
    render(<SimplePagination page={2} totalPages={5} onPageChange={onPageChange} />)
    for (const name of ['첫 쪽', '이전 쪽', '4쪽', '다음 쪽', '마지막 쪽']) {
      await user.click(screen.getByRole('button', { name }))
    }
    expect(onPageChange.mock.calls.map((c) => c[0])).toEqual([0, 1, 3, 3, 4])
  })

  test('첫 쪽에서는 처음·이전이, 마지막 쪽에서는 다음·마지막이 꺼진다', () => {
    const { rerender } = render(<SimplePagination page={0} totalPages={3} onPageChange={() => {}} />)
    expect(screen.getByRole('button', { name: '첫 쪽' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '이전 쪽' })).toBeDisabled()
    rerender(<SimplePagination page={2} totalPages={3} onPageChange={() => {}} />)
    expect(screen.getByRole('button', { name: '다음 쪽' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '마지막 쪽' })).toBeDisabled()
  })
})
