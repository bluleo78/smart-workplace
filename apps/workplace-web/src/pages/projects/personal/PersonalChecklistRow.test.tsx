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
