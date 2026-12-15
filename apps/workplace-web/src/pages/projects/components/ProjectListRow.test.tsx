// 프로젝트 목록 행(데스크톱) — 화면 밖 렌더 건너뛰기 클래스(WP-2533), aria-setsize·aria-posinset(WP-2881).
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { createProject } from '../../../../e2e/factories/project.factory'
import { ProjectListRow } from './ProjectListRow'

describe('ProjectListRow', () => {
  it('행은 화면 밖일 때 렌더를 건너뛴다(WP-2533)', () => {
    renderWithProviders(<ProjectListRow project={createProject({ key: 'EX' })} fav={false} onToggleFav={() => {}} />)
    const row = screen.getByTestId('project-row-EX')
    expect(row).toHaveClass('[content-visibility:auto]')
    // 내용 상자 36px + py-3·border-b 25px = 건너뛴 행 자리 높이 61px(WP-2881).
    expect(row).toHaveClass('[contain-intrinsic-size:auto_36px]')
  })

  it('창 렌더링 목록의 행(windowed)은 렌더 건너뛰기를 끈다 — 덧그림 행도 실제 높이를 내야 창 렌더링이 높이를 바로 잰다(WP-2881)', () => {
    renderWithProviders(<ProjectListRow project={createProject({ key: 'EX' })} fav={false} onToggleFav={() => {}} windowed />)
    const row = screen.getByTestId('project-row-EX')
    expect(row).not.toHaveClass('[content-visibility:auto]')
    expect(row).not.toHaveClass('[contain-intrinsic-size:auto_36px]')
  })

  it('프로젝트명 span 에 전체 이름 title 이 있다(WP-2731)', () => {
    const name = '가나다라마바사'.repeat(16)
    renderWithProviders(<ProjectListRow project={createProject({ key: 'EX', name })} fav={false} onToggleFav={() => {}} />)
    // 잘림(truncate)과 툴팁이 같은 span 에 함께 있어야 의미가 있다 — 한쪽만 바뀌면 깨지게 묶는다.
    expect(screen.getByText(name)).toHaveClass('truncate')
    expect(screen.getByText(name)).toHaveAttribute('title', name)
  })
})

// aria-setsize·aria-posinset 전달(WP-2881) — 창 렌더링으로 일부 행만 DOM 에 있어도 스크린리더가 전체 개수와 현재 위치를 알도록,
// 행이 받은 값을 루트(role="listitem")에 그대로 붙인다.
describe('ProjectListRow aria-setsize·aria-posinset', () => {
  it('setSize 와 posInSet 을 주면 행에 aria-setsize·aria-posinset 이 붙는다', () => {
    renderWithProviders(
      <ProjectListRow project={createProject({ key: 'AAA' })} fav={false} onToggleFav={() => {}} setSize={300} posInSet={5} />,
    )
    const row = screen.getByTestId('project-row-AAA')
    expect(row).toHaveAttribute('aria-setsize', '300')
    expect(row).toHaveAttribute('aria-posinset', '5')
  })

  it('주지 않으면 aria-setsize 가 없다', () => {
    renderWithProviders(<ProjectListRow project={createProject({ key: 'AAA' })} fav={false} onToggleFav={() => {}} />)
    const row = screen.getByTestId('project-row-AAA')
    expect(row.hasAttribute('aria-setsize')).toBe(false)
    expect(row.hasAttribute('aria-posinset')).toBe(false)
  })
})
