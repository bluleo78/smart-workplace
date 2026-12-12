// 「+ 새 프로젝트」 다이얼로그를 열고 닫아도 프로젝트 목록 행이 다시 그려지지 않는다(WP-2533).
// 모듈 mock 은 파일 단위라 렌더 수를 세는 이 테스트만 별도 파일로 둔다. 다이얼로그를 한 곳에 둔 구조 확인(빈 상태)도 여기 둔다.
import { act, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { createElement } from 'react'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import ProjectListPage from '@/pages/projects/ProjectListPage'
import { API } from '@/test/kits/projects/projectScreens'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'

import { createProject } from '../../../e2e/factories/project.factory'

// 실제 ProjectListRow 를 그대로 그리되 렌더 횟수만 센다.
const rowRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('./components/ProjectListRow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./components/ProjectListRow')>()
  return {
    ...actual,
    ProjectListRow: (props: Parameters<typeof actual.ProjectListRow>[0]) => {
      rowRenders.count += 1
      return createElement(actual.ProjectListRow, props)
    },
  }
})

describe('프로젝트 목록 다이얼로그 열기', () => {
  test('다이얼로그를 열고 닫아도 목록 행은 다시 그려지지 않는다(WP-2533)', async () => {
    const projects = [createProject({ id: 1, key: 'AAA' }), createProject({ id: 2, key: 'BBB' }), createProject({ id: 3, key: 'CCC' })]
    const { user, queryClient } = renderScreen(
      <main>
        <Routes>
          <Route path="/projects" element={<ProjectListPage />} />
        </Routes>
      </main>,
      {
        path: '/projects',
        handlers: [
          http.get(`${API}/projects`, () =>
            HttpResponse.json({ content: projects, page: 0, size: 10, totalElements: 3, totalPages: 1 }),
          ),
          ...shellHandlers,
        ],
      },
    )
    await screen.findAllByRole('listitem')
    // 프로젝트·즐겨찾기 등 모든 조회가 끝나고 그 결과로 다시 그리기까지 마친 뒤 기준을 잡는다 — 늦게 온 응답이 기준 뒤에 행을 다시 그리지 않게.
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0))
    await act(async () => {})
    const openButton = screen.getByRole('button', { name: '+ 새 프로젝트' })
    const before = rowRenders.count
    expect(before).toBeGreaterThanOrEqual(3)

    await user.click(openButton)
    expect(await screen.findByRole('dialog', { name: '새 프로젝트' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    expect(rowRenders.count).toBe(before)
  })

  test('빈 상태에서 연 다이얼로그는 목록이 다시 받아져 프로젝트가 생겨도 입력과 함께 남는다(WP-2533 리뷰)', async () => {
    let projects: ReturnType<typeof createProject>[] = []
    const { user, queryClient } = renderScreen(
      <main>
        <Routes>
          <Route path="/projects" element={<ProjectListPage />} />
        </Routes>
      </main>,
      {
        path: '/projects',
        handlers: [
          http.get(`${API}/projects`, () =>
            HttpResponse.json({ content: projects, page: 0, size: 10, totalElements: projects.length, totalPages: 1 }),
          ),
          ...shellHandlers,
        ],
      },
    )
    const empty = await screen.findByTestId('projects-empty')
    await user.click(within(empty).getByRole('button', { name: '새 프로젝트 만들기' }))
    const dialog = await screen.findByRole('dialog', { name: '새 프로젝트' })
    // 양식은 첫 페인트 뒤에 붙으므로(WP-2761) 이름 칸이 생길 때까지 기다린다.
    await user.type(await within(dialog).findByRole('textbox', { name: /^이름/ }), '입력 중')

    // 다른 사람이 나를 프로젝트에 넣어 목록을 다시 받으면 빈 상태가 사라지고 행이 생긴다.
    projects = [createProject({ id: 1, key: 'AAA' })]
    await act(() => queryClient.invalidateQueries())
    // 모달이 열려 있어 바깥은 aria-hidden — 역할 대신 test id 로 행을 찾는다.
    await screen.findByTestId('project-row-AAA')

    expect(screen.queryByTestId('projects-empty')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^이름/ })).toHaveValue('입력 중')
  })
})
