// 양식 카드 목록(WP-3399) — 최근·모든 양식 묶음, 이름 필터, 링크·단추 두 가지 고르기, 내장 코드별 아이콘.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { FormPicker } from '@/components/approval-app/FormPicker'
import { createApprovalForm } from '@/test/kits/approval/factories'
import { renderWithProviders } from '@/test/renderWithProviders'

const choices = [
  createApprovalForm({ id: 1, name: '업무 기안', description: '일반 기안에 씁니다', builtInCode: 'DRAFT' }),
  createApprovalForm({ id: 2, name: '휴가 신청서', description: '' }),
  createApprovalForm({ id: 3, name: 'Expense Report', builtInCode: 'EXPENSE' }),
  createApprovalForm({ id: 4, name: '옛 양식', enabled: false }),
]
const hrefOf = (id: number) => `/approval/new?form=${id}`

const all = () => within(screen.getByRole('region', { name: '모든 양식' }))
const names = (region: ReturnType<typeof all>) =>
  region.getAllByRole('link').map((el) => document.getElementById(el.getAttribute('aria-labelledby')!)!.textContent)

describe('FormPicker', () => {
  it('「모든 양식」에 카드를 두고 접근 이름은 양식 이름, 설명은 접근 설명이다', () => {
    renderWithProviders(<FormPicker choices={choices} recentIds={[]} hrefOf={hrefOf} />)
    const card = all().getByRole('link', { name: '업무 기안' })
    expect(card).toHaveAccessibleDescription('일반 기안에 씁니다')
    expect(card).toHaveAttribute('href', '/approval/new?form=1')
    expect(names(all())).toEqual(['업무 기안', '휴가 신청서', 'Expense Report', '옛 양식'])
  })

  it('「최근 쓴 양식」은 있고 켜진 것만 기록 순서로 보인다', () => {
    renderWithProviders(<FormPicker choices={choices} recentIds={[3, 99, 4, 1]} hrefOf={hrefOf} />)
    expect(names(within(screen.getByRole('region', { name: '최근 쓴 양식' })))).toEqual(['Expense Report', '업무 기안'])
  })

  it('보일 최근 양식이 없으면 묶음이 없다', () => {
    renderWithProviders(<FormPicker choices={choices} recentIds={[99, 4]} hrefOf={hrefOf} />)
    expect(screen.queryByRole('region', { name: '최근 쓴 양식' })).not.toBeInTheDocument()
  })

  it('이름으로 좁히면(대소문자·앞뒤 공백 무시) 최근 묶음은 숨는다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<FormPicker choices={choices} recentIds={[1]} hrefOf={hrefOf} />)
    const input = screen.getByRole('textbox', { name: '양식 이름' })
    await user.type(input, '휴가')
    expect(names(all())).toEqual(['휴가 신청서'])
    expect(screen.queryByRole('region', { name: '최근 쓴 양식' })).not.toBeInTheDocument()
    await user.clear(input)
    await user.type(input, '  expense ')
    expect(names(all())).toEqual(['Expense Report'])
  })

  it('맞는 양식이 없으면 빈 상태를 보이고 「필터 지우기」가 모두 되돌린 뒤 입력 칸에 초점을 둔다', async () => {
    const user = userEvent.setup()
    renderWithProviders(<FormPicker choices={choices} recentIds={[1]} hrefOf={hrefOf} />)
    const input = screen.getByRole('textbox', { name: '양식 이름' })
    await user.type(input, '없는 이름')
    expect(screen.getByText('조건에 맞는 양식이 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '필터 지우기' }))
    expect(names(all())).toHaveLength(4)
    expect(screen.getByRole('region', { name: '최근 쓴 양식' })).toBeInTheDocument()
    expect(input).toHaveFocus()
  })

  it('꺼진 양식 카드에는 「사용 중지」를 보인다', () => {
    renderWithProviders(<FormPicker choices={choices} recentIds={[]} hrefOf={hrefOf} />)
    expect(all().getByRole('link', { name: '옛 양식' })).toHaveTextContent('사용 중지')
    expect(all().getByRole('link', { name: '옛 양식' })).toHaveAccessibleDescription('사용 중지')
    expect(all().getByRole('link', { name: '업무 기안' })).not.toHaveTextContent('사용 중지')
  })

  it('onPick 이면 단추로 고른 양식을 넘기고 지금 양식은 aria-current 다', async () => {
    const onPick = vi.fn()
    const user = userEvent.setup()
    renderWithProviders(<FormPicker choices={choices} recentIds={[]} currentId={2} onPick={onPick} />)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(all().getByRole('button', { name: '휴가 신청서' })).toHaveAttribute('aria-current', 'true')
    expect(all().getByRole('button', { name: '업무 기안' })).not.toHaveAttribute('aria-current')
    await user.click(all().getByRole('button', { name: 'Expense Report' }))
    expect(onPick).toHaveBeenCalledWith(choices[2])
  })

  it.each([
    ['DRAFT', 'lucide-file-text'],
    ['LEAVE', 'lucide-calendar'],
    ['EXPENSE', 'lucide-receipt'],
    ['PURCHASE', 'lucide-shopping-cart'],
    ['TRIP', 'lucide-plane'],
    ['UNKNOWN', 'lucide-file-text'],
    [null, 'lucide-file-text'],
  ])('아이콘은 이름이 아니라 내장 코드 %s 로 고른다', (builtInCode, icon) => {
    const form = createApprovalForm({ name: '휴가 신청서', builtInCode })
    renderWithProviders(<FormPicker choices={[form]} recentIds={[]} hrefOf={hrefOf} />)
    expect(screen.getByRole('link').querySelector('svg')).toHaveClass(icon)
  })
})
