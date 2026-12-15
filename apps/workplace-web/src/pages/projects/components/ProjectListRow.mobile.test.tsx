// 프로젝트 목록 행(모바일) — 화면 밖 렌더 건너뛰기 클래스(WP-2533). mockViewport 는 파일 단위라 따로 둔다.
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'
import { mockViewport } from '@/test/viewport'

import { createProject } from '../../../../e2e/factories/project.factory'
import { ProjectListRow } from './ProjectListRow'

mockViewport()

describe('ProjectListRow (모바일)', () => {
  it('행은 화면 밖일 때 렌더를 건너뛴다(WP-2533)', () => {
    renderWithProviders(<ProjectListRow project={createProject({ key: 'EX' })} fav={false} onToggleFav={() => {}} />)
    const row = screen.getByTestId('project-row-EX')
    expect(row).toHaveClass('h-16')
    expect(row).toHaveClass('[content-visibility:auto]')
    expect(row).toHaveClass('[contain-intrinsic-size:auto_64px]')
  })

  it('프로젝트명 span 에 전체 이름 title 이 있다(WP-2731)', () => {
    const name = '가나다라마바사'.repeat(16)
    renderWithProviders(<ProjectListRow project={createProject({ key: 'EX', name })} fav={false} onToggleFav={() => {}} />)
    // 잘림(truncate)과 툴팁이 같은 span 에 함께 있어야 의미가 있다 — 한쪽만 바뀌면 깨지게 묶는다.
    expect(screen.getByText(name)).toHaveClass('truncate')
    expect(screen.getByText(name)).toHaveAttribute('title', name)
  })

  it('setSize 와 posInSet 을 주면 모바일 행에도 aria-setsize·aria-posinset 이 붙는다(WP-2881)', () => {
    renderWithProviders(
      <ProjectListRow project={createProject({ key: 'EX' })} fav={false} onToggleFav={() => {}} setSize={300} posInSet={5} />,
    )
    const row = screen.getByTestId('project-row-EX')
    expect(row).toHaveAttribute('aria-setsize', '300')
    expect(row).toHaveAttribute('aria-posinset', '5')
  })
})
