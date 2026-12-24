// WP-2728 개인 체크리스트 행 — 말줄임 제목 버튼에 전체 제목 툴팁(title)이 달린다.
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { createIssue } from '../../../../e2e/factories/issue.factory'
import { PersonalChecklistRow } from './PersonalChecklistRow'

const LONG = '아주 긴 제목의 작업이라 한 줄 말줄임으로 잘려서 끝까지 보이지 않는 개인 체크리스트 항목입니다'

describe('PersonalChecklistRow 제목 툴팁(WP-2728)', () => {
  it('긴 제목 버튼은 title 로 전체 제목을 보인다(WP-2728)', () => {
    renderWithProviders(<PersonalChecklistRow projectKey="PME" issue={createIssue({ projectKey: 'PME', number: 7, title: LONG })} />)
    const btn = screen.getByTestId('personal-task-open-7')
    expect(btn).toHaveAttribute('title', LONG)
    expect(btn).toHaveClass('truncate')
  })

  it('접근 이름은 제목 텍스트 그대로다', () => {
    renderWithProviders(<PersonalChecklistRow projectKey="PME" issue={createIssue({ projectKey: 'PME', number: 7, title: LONG })} />)
    expect(screen.getByRole('button', { name: LONG })).toBe(screen.getByTestId('personal-task-open-7'))
  })
})

// WP-3383 취소한 작업 행 — 앞 버튼은 완료 토글이 아니라 「할 일로 되돌리기」이고, 닫힌 작업 모양이다.
describe('PersonalChecklistRow 취소 행(WP-3383)', () => {
  const row = (status: 'TODO' | 'CANCELED') =>
    renderWithProviders(
      <PersonalChecklistRow
        projectKey="PME"
        issue={createIssue({ projectKey: 'PME', number: 7, title: '작업', status, dueDate: '2020-01-10' })}
      />,
    )

  it('취소 행은 되돌리기 버튼(눌림 상태 없음) + 취소선, 지난 마감도 경고색이 아니다', () => {
    row('CANCELED')
    const check = screen.getByTestId('personal-task-check-7')
    expect(check).toHaveAccessibleName('할 일로 되돌리기')
    expect(check).not.toHaveAttribute('aria-pressed')
    expect(screen.getByTestId('personal-task-open-7')).toHaveClass('line-through', 'text-muted-foreground')
    expect(screen.getByText('2020. 1. 10')).not.toHaveClass('text-destructive')
  })

  it('할 일 행은 눌리지 않은 완료 토글이다', () => {
    row('TODO')
    const check = screen.getByTestId('personal-task-check-7')
    expect(check).toHaveAccessibleName('완료 토글')
    expect(check).toHaveAttribute('aria-pressed', 'false')
  })
})
