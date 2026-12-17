import { fireEvent, render, screen } from '@testing-library/react'
import type { ChangeEvent } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { WorkflowSelect } from './WorkflowSelect'

describe('WorkflowSelect', () => {
  it('workflowSelect_rendersChevronAndAppearanceNone', () => {
    render(
      <WorkflowSelect aria-label="고르기" className="border-warning" wrapperClassName="flex-1">
        <option value="a">가</option>
      </WorkflowSelect>,
    )
    const select = screen.getByRole('combobox', { name: '고르기' })
    for (const cls of ['appearance-none', 'pr-8', 'h-8', 'pointer-coarse:h-10', 'border-warning', 'disabled:cursor-not-allowed']) {
      expect(select.className).toContain(cls)
    }
    const wrapper = select.parentElement!
    expect(wrapper.className).toContain('relative')
    expect(wrapper.className).toContain('flex-1')
    // 비활성 흐림은 감싸개가 맡는다(select·화살표 함께)
    expect(wrapper.className).toContain('has-[>select:disabled]:opacity-50')
    expect(wrapper.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1)
  })

  it('workflowSelect_forwardsPropsAndChange', () => {
    const onChange = vi.fn((e: ChangeEvent<HTMLSelectElement>) => e.target.value)
    render(
      <WorkflowSelect aria-label="고르기" value="a" onChange={onChange}>
        <option value="a">가</option>
        <option value="b">나</option>
      </WorkflowSelect>,
    )
    const select = screen.getByRole('combobox', { name: '고르기' }) as HTMLSelectElement
    expect(select.value).toBe('a')
    fireEvent.change(select, { target: { value: 'b' } })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.results[0].value).toBe('b')
  })

  it('workflowSelect_forwardsDisabled', () => {
    render(<WorkflowSelect aria-label="고르기" disabled><option value="a">가</option></WorkflowSelect>)
    expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true)
  })
})
