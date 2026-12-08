// 프로젝트 목록 행(데스크톱) — 화면 밖 렌더 건너뛰기 클래스(WP-2533).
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
    expect(row).toHaveClass('[contain-intrinsic-size:auto_61px]')
  })
})
