// 프로젝트 목록 정렬 순서 회귀 고정(WP-2761).
// 이름순 비교기를 한 번 만든 Collator 로, 최근순을 시각을 한 번씩만 읽는 방식으로, 목록 순서를 늦춰 그리는 값으로 바꿔도
// 동률은 받은 순서·즐겨찾기 핀 우선·토글 왕복 복원이 그대로임을 지킨다. 지연 값이라 눌러 곧바로 단언하지 않고 최종 순서를 기다려 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import ProjectListPage from '@/pages/projects/ProjectListPage'
import { projectFavoriteHandlers } from '@/test/kits/projects/projectFavorites'
import { API } from '@/test/kits/projects/projectScreens'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'

import { createProject } from '../../../e2e/factories/project.factory'

type Project = ReturnType<typeof createProject>

/** 목록 화면을 띄운다 — 프로젝트는 주어진 순서(= 서버가 준 순서)대로 받는다. */
function open(projects: Project[], favorites: string[] = []) {
  const fav = projectFavoriteHandlers(favorites)
  return renderScreen(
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
        ...fav.handlers,
        ...shellHandlers,
      ],
    },
  )
}

/** 화면에 그려진 순서대로 「★ 즐겨찾기」 머리글(`fav-group`)과 행의 프로젝트 키를 읽는다. */
async function layout() {
  await screen.findAllByTestId(/^project-row-/)
  const nodes = document.querySelectorAll('[data-testid="fav-group"], [data-testid^="project-row-"]')
  return Array.from(nodes).map((n) => {
    const id = n.getAttribute('data-testid')!
    return id === 'fav-group' ? id : id.replace('project-row-', '')
  })
}

/** 화면 순서가 기대와 같아질 때까지 기다린다(늦춰 그리는 값이라 토글 글자보다 한 박자 늦다). */
async function expectLayout(expected: string[]) {
  await waitFor(async () => expect(await layout()).toEqual(expected))
}

describe('프로젝트 목록 정렬 순서(WP-2761)', () => {
  test('이름순에서 같은 이름은 받은 순서를 유지한다', async () => {
    const { user } = open([
      createProject({ id: 1, key: 'DDD', name: '다', updatedAt: '2026-01-04T00:00:00Z' }),
      createProject({ id: 2, key: 'GA1', name: '가', updatedAt: '2026-01-03T00:00:00Z' }),
      createProject({ id: 3, key: 'NNN', name: '나', updatedAt: '2026-01-02T00:00:00Z' }),
      createProject({ id: 4, key: 'GA2', name: '가', updatedAt: '2026-01-01T00:00:00Z' }),
    ])
    expect(await layout()).toEqual(['DDD', 'GA1', 'NNN', 'GA2'])

    await user.click(screen.getByTestId('project-sort-toggle'))

    // 같은 이름 「가」 두 건은 받은 순서(GA1 → GA2)대로 붙는다.
    await expectLayout(['GA1', 'GA2', 'NNN', 'DDD'])
  })

  test('최근 활동순에서 갱신 시각이 같은 두 건은 받은 순서를 유지한다', async () => {
    open([
      createProject({ id: 1, key: 'OLD', name: '가', updatedAt: '2026-01-01T00:00:00Z' }),
      createProject({ id: 2, key: 'TIE1', name: '나', updatedAt: '2026-01-02T00:00:00Z' }),
      createProject({ id: 3, key: 'NEW', name: '다', updatedAt: '2026-01-03T00:00:00Z' }),
      createProject({ id: 4, key: 'TIE2', name: '라', updatedAt: '2026-01-02T00:00:00Z' }),
    ])

    // 최신 → 오래된 순, 같은 시각(TIE1·TIE2)은 받은 순서.
    expect(await layout()).toEqual(['NEW', 'TIE1', 'TIE2', 'OLD'])
  })

  test('정렬을 바꿔도 즐겨찾기 핀이 위에 있고 핀 안·나머지 안에서 각각 정렬된다', async () => {
    const { user } = open(
      [
        createProject({ id: 1, key: 'DDD', name: '다', updatedAt: '2026-01-01T00:00:00Z' }),
        createProject({ id: 2, key: 'GA1', name: '가', updatedAt: '2026-01-02T00:00:00Z' }),
        createProject({ id: 3, key: 'NNN', name: '나', updatedAt: '2026-01-03T00:00:00Z' }),
        createProject({ id: 4, key: 'RRR', name: '라', updatedAt: '2026-01-04T00:00:00Z' }),
      ],
      ['DDD', 'NNN'],
    )
    // 최근순 — 핀(NNN·DDD) 안에서 최신 순, 나머지(RRR·GA1) 안에서 최신 순.
    await expectLayout(['fav-group', 'NNN', 'DDD', 'RRR', 'GA1'])

    await user.click(screen.getByTestId('project-sort-toggle'))

    // 이름순 — 핀은 여전히 머리글 아래만, 핀 안(나·다)·나머지 안(가·라)이 각각 이름순.
    await expectLayout(['fav-group', 'NNN', 'DDD', 'GA1', 'RRR'])
  })

  test('토글을 두 번 눌러 최근 활동순으로 돌아오면 처음 순서와 글자로 돌아온다', async () => {
    const { user } = open([
      createProject({ id: 1, key: 'AAA', name: '가', updatedAt: '2026-01-01T00:00:00Z' }),
      createProject({ id: 2, key: 'BBB', name: '다', updatedAt: '2026-01-02T00:00:00Z' }),
      createProject({ id: 3, key: 'CCC', name: '나', updatedAt: '2026-01-03T00:00:00Z' }),
    ])
    const initial = await layout()
    expect(initial).toEqual(['CCC', 'BBB', 'AAA'])
    const toggle = screen.getByTestId('project-sort-toggle')
    expect(toggle).toHaveTextContent('정렬: 최근 활동순')

    await user.click(toggle)
    expect(toggle).toHaveTextContent('정렬: 이름순')
    await expectLayout(['AAA', 'CCC', 'BBB'])

    await user.click(toggle)
    await expectLayout(initial)
    expect(toggle).toHaveTextContent('정렬: 최근 활동순')
  })
})
