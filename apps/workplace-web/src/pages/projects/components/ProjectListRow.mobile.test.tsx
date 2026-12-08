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
})
