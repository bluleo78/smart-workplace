// 정렬을 바꿔도 프로젝트 목록 행이 다시 그려지지 않는다(WP-2761).
// 행 렌더 수는 행이 렌더마다 한 번 부르는 progressLabel 호출 수로 센다(jsdom 은 데스크톱 폭이라 데스크톱 행이 그려진다).
// 모듈 mock 은 파일 단위라 이 테스트만 별도 파일로 둔다.
import { act, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import ProjectListPage from '@/pages/projects/ProjectListPage'
import { API } from '@/test/kits/projects/projectScreens'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'

import { createProject } from '../../../e2e/factories/project.factory'

// 실제 progressLabel 을 그대로 부르되 호출 수만 센다.
const labelCalls = vi.hoisted(() => ({ count: 0 }))
vi.mock('./components/projectProgress', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./components/projectProgress')>()
  return {
    ...actual,
    progressLabel: (...args: Parameters<typeof actual.progressLabel>) => {
      labelCalls.count += 1
      return actual.progressLabel(...args)
    },
  }
})

/** 화면에 그려진 행의 프로젝트 키를 위에서부터 읽는다. */
async function rowKeys() {
  const rows = await screen.findAllByTestId(/^project-row-/)
  return rows.map((row) => row.getAttribute('data-testid')!.replace('project-row-', ''))
}

describe('프로젝트 목록 정렬', () => {
  test('정렬을 바꿔도 프로젝트 행은 다시 그려지지 않는다(WP-2761)', async () => {
    // 최근 활동순은 CCC → BBB → AAA, 이름순은 AAA(가) → CCC(나) → BBB(다) — 두 정렬의 순서가 달라야 토글이 실제로 순서를 바꾼다.
    const projects = [
      createProject({ id: 1, key: 'AAA', name: '가', updatedAt: '2026-01-01T00:00:00Z' }),
      createProject({ id: 2, key: 'BBB', name: '다', updatedAt: '2026-01-02T00:00:00Z' }),
      createProject({ id: 3, key: 'CCC', name: '나', updatedAt: '2026-01-03T00:00:00Z' }),
    ]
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
    expect(await rowKeys()).toEqual(['CCC', 'BBB', 'AAA'])
    // 모든 조회가 끝나고 그 결과로 다시 그리기까지 마친 뒤 기준을 잡는다 — 늦게 온 응답이 기준 뒤에 행을 다시 그리지 않게.
    await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0))
    await act(async () => {})
    expect(labelCalls.count).toBeGreaterThanOrEqual(3)
    const before = labelCalls.count

    await user.click(screen.getByTestId('project-sort-toggle'))
    await vi.waitFor(async () => expect(await rowKeys()).toEqual(['AAA', 'CCC', 'BBB']))

    expect(labelCalls.count).toBe(before)
  })
})
