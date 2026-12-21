// PeriodToggle — 묶음 이름, 선택 표시, 클릭, 32px 클릭 타겟(WP-3124).
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { PeriodToggle } from './PeriodToggle'

const OPTIONS = [
  { value: '7d', label: '7일' },
  { value: '30d', label: '30일' },
]

describe('PeriodToggle', () => {
  it('선택된 단추만 aria-pressed 다', () => {
    render(<PeriodToggle options={OPTIONS} value="7d" onChange={() => {}} aria-label="기간" />)
    expect(screen.getByRole('group', { name: '기간' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '7일' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '30일' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('라벨이 글자 중간에서 줄바꿈되지 않는다(좁은 모바일 팝오버)', () => {
    render(<PeriodToggle options={OPTIONS} value="7d" onChange={() => {}} aria-label="기간" />)
    for (const name of ['7일', '30일']) expect(screen.getByRole('button', { name })).toHaveClass('whitespace-nowrap')
  })

  it('누르면 onChange(value)', async () => {
    const onChange = vi.fn()
    render(<PeriodToggle options={OPTIONS} value="7d" onChange={onChange} aria-label="기간" />)
    await userEvent.click(screen.getByRole('button', { name: '30일' }))
    expect(onChange).toHaveBeenCalledWith('30d')
  })

  it('단추가 최소 32×32 타겟(min-h-8·min-w-8)을 라벨과 무관하게 갖는다 (WP-3124)', () => {
    render(<PeriodToggle options={OPTIONS} value="7d" onChange={() => {}} aria-label="기간" />)
    for (const button of screen.getAllByRole('button')) {
      expect(button).toHaveClass('min-h-8', 'min-w-8', 'inline-flex', 'items-center')
    }
  })

  it('컨테이너 바깥 높이는 36px 기준(p-px)이다 (WP-3124)', () => {
    render(<PeriodToggle options={OPTIONS} value="7d" onChange={() => {}} aria-label="기간" />)
    expect(screen.getByRole('group', { name: '기간' })).toHaveClass('p-px')
  })
})
