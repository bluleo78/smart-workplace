// 모든 이슈(/issues) 화면 테스트(WP-2316) — MSW.
// 진입 시 /me/issues 에 project 가 없고 기본 그룹이 프로젝트, 프로젝트 칩 고르기·해제가 주소와 요청의 project 로 이어지는지,
// 주소의 project·정렬이 그대로 요청에 실리는지, 사이드바에 「모든 이슈」 링크가 있는지 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, type HttpHandler, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { IssueSidebar } from '@/components/issue/IssueSidebar'
import { projectFavoriteHandlers } from '@/test/kits/projects/projectFavorites'
import { openQuickFacet } from '@/test/kits/projects/quickFilter'
import { renderScreen } from '@/test/renderScreen'

import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import AllIssuesPage from './AllIssuesPage'

const CLA = createProject({ id: 1, key: 'CLA', name: '고객 지원' })
const IMS = createProject({ id: 2, key: 'IMS', name: '재고 관리' })
const projectsPage = { content: [CLA, IMS], page: 0, size: 100, totalElements: 2, totalPages: 1 }

/** /me/issues 요청 파라미터를 모아 두고 CLA·IMS 이슈 한 건씩을 준다. */
function renderAllIssues(path: string, extra: HttpHandler[] = []) {
  const seen: URLSearchParams[] = []
  const view = renderScreen(
    <Routes>
      <Route path="/issues" element={<AllIssuesPage />} />
      <Route path="*" element={null} />
    </Routes>,
    {
      path,
      handlers: [
        // 앞에 둔 핸들러가 이긴다 — 테스트가 프로젝트·구성원 응답을 바꿔 끼운다.
        ...extra,
        http.get('/api/v1/projects', () => HttpResponse.json(projectsPage)),
        http.get('/api/v1/members', () => HttpResponse.json({ content: [], page: 0, size: 100, totalElements: 0, totalPages: 0 })),
        http.get('/api/v1/me/issues/group-counts', () =>
          HttpResponse.json({ groupBy: 'project', groups: [{ key: 'CLA', count: 1 }, { key: 'IMS', count: 1 }] }),
        ),
        http.get('/api/v1/me/issues', ({ request }) => {
          const sp = new URL(request.url).searchParams
          seen.push(sp)
          // 서버처럼 project(CSV)로 거른다 — 주소를 비웠을 때 전체 목록이 돌아오는지 화면으로 본다.
          const keys = sp.get('project')?.split(',')
          const all = [
            createIssue({ id: 11, projectKey: 'CLA', number: 1, title: '고객 문의' }),
            createIssue({ id: 21, projectKey: 'IMS', number: 7, title: '재고 점검' }),
          ]
          return HttpResponse.json(createIssueSearchResponse(keys ? all.filter((i) => keys.includes(i.projectKey)) : all))
        }),
      ],
    },
  )
  return { ...view, seen }
}

const search = (location: string) => new URL(location, 'http://x').searchParams

describe('모든 이슈 화면', () => {
  // (a) 진입 — project 없이 전체 범위, 기본 그룹은 프로젝트(묶음 머리가 보인다).
  test('/issues 진입은 project 없이 조회하고 기본 그룹이 프로젝트다', async () => {
    const { seen } = renderAllIssues('/issues')
    expect(await screen.findByTestId('list-group-CLA')).toBeInTheDocument()
    expect(screen.getByTestId('list-group-IMS')).toBeInTheDocument()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[0].has('project')).toBe(false)
  })

  // (b)(c) 프로젝트 칩 — 두 개 고르면 주소·요청에 project=CLA,IMS 와 칩 글자, 모두 해제하면 사라진다.
  test('프로젝트 칩에서 둘을 고르면 project=CLA,IMS 가 주소·요청에 실리고 해제하면 빠진다', async () => {
    const { user, seen, location } = renderAllIssues('/issues')
    await screen.findByTestId('list-group-CLA')
    await openQuickFacet(user, 'project')
    await user.click(await screen.findByLabelText('고객 지원'))
    await user.click(await screen.findByLabelText('재고 관리'))
    await waitFor(() => expect(search(location()).get('project')).toBe('CLA,IMS'))
    await waitFor(() => expect(seen.at(-1)?.get('project')).toBe('CLA,IMS'))
    expect(screen.getByTestId('quick-filter-project')).toHaveTextContent(/프로젝트:\s*고객 지원\s*\+1/)

    // 하나 해제 → IMS 만, 마저 해제 → project 가 주소에서 빠지고 전체 범위(두 묶음)로 돌아간다.
    await user.click(await screen.findByLabelText('고객 지원'))
    await waitFor(() => expect(search(location()).get('project')).toBe('IMS'))
    await waitFor(() => expect(screen.queryByTestId('list-group-CLA')).not.toBeInTheDocument())
    await user.click(await screen.findByLabelText('재고 관리'))
    await waitFor(() => expect(search(location()).has('project')).toBe(false))
    expect(await screen.findByTestId('list-group-CLA')).toBeInTheDocument()
    expect(screen.getByTestId('list-group-IMS')).toBeInTheDocument()
    expect(seen.some((sp) => sp.get('project') === 'IMS')).toBe(true)
  })

  // (d) 주소의 project·정렬이 요청에 실린다 — 기본 그룹(프로젝트)에서는 정렬 맨 앞에 프로젝트 키(asc)가 붙는다(WP-2316 리뷰).
  test('주소의 project·sort·direction 이 요청에 실리고, 프로젝트 묶음이면 project 가 맨 앞 정렬 키다', async () => {
    const { seen } = renderAllIssues('/issues?project=CLA&sort=priority&direction=desc')
    await screen.findByTestId('list-group-CLA')
    expect(seen[0].get('project')).toBe('CLA')
    expect(seen[0].get('sort')).toBe('project,priority')
    expect(seen[0].get('direction')).toBe('asc,desc')
  })

  // 리뷰 반영 — 프로젝트 칩은 목록 범위(멤버 프로젝트)만, 담당자 칩은 구성원 전부(100명 넘게 페이지를 이어 받는다).
  test('프로젝트 칩은 멤버가 아닌(ADMIN 으로만 보이는) 프로젝트를 빼고, 담당자 칩은 둘째 페이지 구성원까지 보인다', async () => {
    const ADM = createProject({ id: 3, key: 'ADM', name: '관리만 보임', viewerRole: null })
    const person = (n: number) => ({ userId: n, username: `u${n}`, name: `사람${n}`, kind: 'HUMAN', active: true })
    const { user } = renderAllIssues('/issues', [
      http.get('/api/v1/projects', () => HttpResponse.json({ ...projectsPage, content: [CLA, IMS, ADM], totalElements: 3 })),
      http.get('/api/v1/members', ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? 0)
        const content = page === 0 ? Array.from({ length: 100 }, (_, i) => person(i + 1)) : [person(101)]
        return HttpResponse.json({ content, page, size: 100, totalElements: 101, totalPages: 2 })
      }),
    ])
    await screen.findByTestId('list-group-CLA')
    await openQuickFacet(user, 'project')
    expect(await screen.findByLabelText('고객 지원')).toBeInTheDocument()
    expect(screen.queryByLabelText('관리만 보임')).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    await openQuickFacet(user, 'assignee')
    // 선택지 체크박스와 아바타가 같은 이름을 가져 여럿이 잡힌다 — 101번째 사람이 선택지에 있는지만 본다.
    expect((await screen.findAllByLabelText('사람101')).length).toBeGreaterThan(0)
  })

  // 자체 리뷰 반영 — 프로젝트 칩만으로 비었으면 첫 사용 안내가 아니라 「필터 결과 없음」이고, 「필터 지우기」가 project 도 지운다.
  test('프로젝트만 좁혀 결과가 없으면 필터 결과 없음을 보이고 필터 지우기가 project 를 지운다', async () => {
    const { user, location } = renderAllIssues('/issues?project=IMS', [
      http.get('/api/v1/me/issues/group-counts', () => HttpResponse.json({ groupBy: 'project', groups: [] })),
      http.get('/api/v1/me/issues', () => HttpResponse.json(createIssueSearchResponse([]))),
    ])
    expect(await screen.findByTestId('empty-filter')).toBeInTheDocument()
    expect(screen.queryByTestId('empty-no-issues')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('empty-reset-filter'))
    await waitFor(() => expect(search(location()).has('project')).toBe(false))
  })

  // 그룹 「없음」 — 주소에 group=none 을 쓰고 묶음 머리가 사라진다.
  test('그룹을 없음으로 바꾸면 group=none 이 주소에 실리고 묶음 머리가 사라진다', async () => {
    const { user, location } = renderAllIssues('/issues')
    await screen.findByTestId('list-group-CLA')
    await user.click(screen.getByTestId('group-by-trigger'))
    await user.click(await screen.findByTestId('group-by-none'))
    await waitFor(() => expect(search(location()).get('group')).toBe('none'))
    await waitFor(() => expect(screen.queryByTestId('list-group-CLA')).not.toBeInTheDocument())
    expect(screen.getByTestId("issue-row-1")).toBeInTheDocument()
    expect(screen.getByTestId("issue-row-7")).toBeInTheDocument()
  })
})

// (e) 사이드바 — 「AI 위임 작업」 다음에 「모든 이슈」 링크가 /issues 로 간다.
test('사이드바에 「모든 이슈」 링크가 /issues 로 걸려 있다', async () => {
  renderScreen(<IssueSidebar />, {
    path: '/projects',
    handlers: [
      ...projectFavoriteHandlers([]).handlers,
      http.get('/api/v1/me/pinned-views', () => HttpResponse.json([])),
      http.get('/api/v1/projects', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
    ],
  })
  const link = await screen.findByRole('link', { name: '모든 이슈' })
  expect(link).toHaveAttribute('href', '/issues')
})
