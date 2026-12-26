// 프로젝트 목록(모니터링 리스트) — 화면 테스트(WP-971, WP-1002 에서 작업 모듈 레이아웃·목록 화면만 띄우게 바꿈).
// 배지·유형 칩, 즐겨찾기 핀·서버 저장(WP-1001), 예전 브라우저 저장 값 무시(WP-701), 행 클릭 이동, 빈 상태, 여러 페이지 이어 받기·이름순(WP-863)은
// 브라우저 없이 판정되므로 e2e/pages/projects/project-list.spec.ts 에서 옮겼다. 그 spec 에는 목록 API → 행 배선 1건(@wiring)이 남는다.
import { screen, waitFor, within } from '@testing-library/react'
import type { RequestHandler } from 'msw'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { IssueModuleLayout } from '@/components/issue/IssueModuleLayout'
import { AvatarMapContext } from '@/hooks/avatar-map-context'
import { presenceStyle } from '@/lib/collab/presence'
import ProjectListPage from '@/pages/projects/ProjectListPage'
import { projectFavoriteHandlers } from '@/test/kits/projects/projectFavorites'
import { renderScreen } from '@/test/renderScreen'

import { createProject } from '../../../e2e/factories/project.factory'
import { createPageResponse } from '../../../e2e/fixtures/api-mock'

// 프로젝트마다 id 를 다르게 준다 — 목록 행 키가 project.id 라(WP-2881) 같은 기본 id 면 키가 겹쳐 행이 중복으로 그려진다.
const projects = [
  createProject({ id: 1, key: 'EX', name: '예제', type: 'TEAM', issueTotal: 18, issueDone: 11, memberCount: 4, memberIds: [1, 2, 3], memberNames: ['김하나', '이둘', '박셋'] }),
  createProject({ id: 2, key: 'EMP', name: '빈 프로젝트', type: 'TEAM', issueTotal: 0, issueDone: 0, memberCount: 1, memberIds: [4], memberNames: ['최멤버'] }),
  createProject({ id: 3, key: 'DONE1', name: '완료 프로젝트', type: 'TEAM', issueTotal: 12, issueDone: 12, memberCount: 2, memberIds: [5, 6], memberNames: ['한', '서'] }),
]

// 이름이 같은 두 사람과 표시 수(3)를 넘는 멤버가 있는 프로젝트.
const sameNames = createProject({ id: 4, key: 'SAME', name: '동명이인', type: 'TEAM', memberCount: 5, memberIds: [11, 12, 13], memberNames: ['김하나', '김하나', '박셋'] })

/**
 * /projects 를 작업 모듈 레이아웃(사이드바)과 목록 화면만으로 띄운다 — 즐겨찾기는 사이드바에도 반영되므로 둘 다 둔다.
 * 행을 눌러 가는 상세는 띄우지 않고 주소로 본다. 화면이 부르는 조회는 프로젝트 목록·즐겨찾기(서버, WP-1001)·고정한 뷰(사이드바)다.
 */
function renderProjects(handlers: RequestHandler[], favorites = projectFavoriteHandlers(), avatars = new Map<number, string>()) {
  return renderScreen(
    // 아바타 주소 표(WP-1222) — 앱에서는 셸이 주는 값을 여기서는 테스트가 준다.
    <AvatarMapContext value={avatars}>
      <Routes>
        <Route element={<IssueModuleLayout />}>
          <Route path="/projects" element={<ProjectListPage />} />
        </Route>
      </Routes>
    </AvatarMapContext>,
    { path: '/projects', handlers: [...handlers, ...favorites.handlers, http.get('/api/v1/me/pinned-views', () => HttpResponse.json([]))] },
  )
}

/** 목록을 연다 — 기본은 세 프로젝트 한 페이지. */
async function open(list = projects, favorites = projectFavoriteHandlers(), avatars?: Map<number, string>) {
  return renderProjects([http.get('/api/v1/projects', () => HttpResponse.json(createPageResponse(list)))], favorites, avatars)
}

describe('프로젝트 목록', () => {
  // WP-701 — 같은 브라우저의 다른 사용자(또는 예전 브라우저 단위 키)가 고른 즐겨찾기는 내 목록에 보이지 않는다.
  test('다른 사용자·예전 브라우저 단위로 저장된 즐겨찾기는 보이지 않는다 (WP-701)', async () => {
    localStorage.setItem('project-favorites', JSON.stringify(['DONE1']))
    localStorage.setItem('project-favorites:99:1', JSON.stringify(['DONE1']))
    await open()
    expect(await screen.findByTestId('project-row-DONE1')).toBeInTheDocument()
    expect(screen.queryByTestId('fav-group')).not.toBeInTheDocument()
    expect(screen.getByTestId('fav-toggle-DONE1')).toHaveAttribute('aria-pressed', 'false')
  })

  test('행에 프로젝트 키 컬러 배지와 유형 칩(TEAM → 팀)이 보인다', async () => {
    await open()
    const row = await screen.findByTestId('project-row-EX')
    // 사이드바에도 같은 testid 배지가 있어 행 안에서 찾는다.
    expect(within(row).getByTestId('project-badge-EX')).toHaveTextContent(/^EX$/)
    expect(row).toHaveTextContent('팀')
  })

  // WP-1157 — 데스크톱 칩이 개인/팀 두 갈래뿐이라 공개 접수함(OPEN)이 「팀」으로 보였다. 설정·모바일과 같은 이름을 쓴다.
  test('유형 칩은 유형마다 설정과 같은 이름이다 — 팀·개인·접수함 (WP-1157)', async () => {
    await open([
      createProject({ key: 'TA', name: '팀A', type: 'TEAM' }),
      createProject({ key: 'ME', name: '내 프로젝트', type: 'PERSONAL' }),
      createProject({ key: 'OP', name: '오픈', type: 'OPEN' }),
    ])
    const chip = async (key: string) => within(await screen.findByTestId(`project-row-${key}`)).getByTestId('project-type-chip')
    expect(await chip('TA')).toHaveTextContent(/^팀$/)
    expect(await chip('ME')).toHaveTextContent(/^개인$/)
    expect(await chip('OP')).toHaveTextContent(/^접수함$/)
  })

  // WP-3643 — 이름 해시가 아니라 다른 화면과 같은 사람 색(사용자 id)이라, 이름이 같은 두 사람도 색이 갈린다.
  test('멤버 아바타는 이름이 아니라 사용자 id 로 색이 정해진다 (WP-3643)', async () => {
    await open([sameNames])
    const row = await screen.findByTestId('project-row-SAME')
    const avatars = within(row).getAllByTestId(/^user-avatar-\d+$/)
    expect(avatars.map((a) => a.dataset.testid)).toEqual(['user-avatar-11', 'user-avatar-12', 'user-avatar-13'])
    const colors = avatars.map((a) => a.style.getPropertyValue('--presence-color'))
    expect(colors).toEqual([11, 12, 13].map((id) => (presenceStyle(id) as Record<string, string>)['--presence-color']))
    expect(colors[0]).not.toBe(colors[1])
    expect(avatars.map((a) => a.title)).toEqual(['김하나', '김하나', '박셋'])
    expect(row).toHaveTextContent('+2')
  })

  test('프로필 이미지를 올린 멤버는 목록에서도 이미지로 보인다 (WP-3643)', async () => {
    await open([sameNames], projectFavoriteHandlers(), new Map([[11, '/api/v1/avatars/11/h1']]))
    const row = await screen.findByTestId('project-row-SAME')
    expect(within(within(row).getByTestId('user-avatar-11')).getByTestId('avatar-img')).toHaveAttribute('src', '/api/v1/avatars/11/h1/64')
    expect(within(within(row).getByTestId('user-avatar-12')).queryByTestId('avatar-img')).not.toBeInTheDocument()
  })

  // 롤링 배포 중 옛 서버 응답에는 memberIds 가 없다 — 이름 해시 색으로 되돌아가지 않고 인원수만 보인다.
  test('memberIds 가 없는 응답이면 아바타 없이 인원수만 보인다 (WP-3643)', async () => {
    await open([createProject({ id: 5, key: 'OLDAPI', name: '옛 서버', type: 'TEAM', memberCount: 4, memberIds: undefined, memberNames: ['김하나', '이둘', '박셋'] })])
    const row = await screen.findByTestId('project-row-OLDAPI')
    expect(within(row).queryAllByTestId(/^user-avatar-/)).toHaveLength(0)
    expect(row).toHaveTextContent('+4')
  })

  test('목록이 비면 빈 상태를 보인다', async () => {
    await open([])
    expect(await screen.findByTestId('projects-empty')).toBeInTheDocument()
  })

  test('행의 링크를 누르면 그 프로젝트 상세로 이동한다', async () => {
    const { user, location } = await open()
    const row = await screen.findByTestId('project-row-EX')
    await user.click(within(row).getByRole('link'))
    await waitFor(() => expect(location()).toMatch(/^\/projects\/EX(\?|$)/))
  })

  // WP-1001 — 즐겨찾기는 서버에 저장한다(브라우저 저장소에는 쓰지 않는다). 다시 조회해도 남는다.
  test('즐겨찾기를 켜면 핀 그룹이 생기고 서버에 저장되며 브라우저 저장소에는 쓰지 않는다 (WP-1001)', async () => {
    const favorites = projectFavoriteHandlers()
    const { user, queryClient } = await open(projects, favorites)
    const star = await screen.findByTestId('fav-toggle-DONE1')
    expect(star).toHaveAccessibleName('완료 프로젝트 즐겨찾기')
    await user.click(star)
    expect(await screen.findByTestId('fav-group')).toBeInTheDocument()
    await waitFor(() => expect(favorites.requests).toEqual(['PUT DONE1']))
    expect(favorites.keys()).toEqual(['DONE1'])
    expect(Object.keys(localStorage).filter((k) => k.startsWith('project-favorites'))).toEqual([])
    // 서버에 남아 있어 다시 조회해도 핀된다(새로고침과 같다).
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByTestId('fav-toggle-DONE1')).toHaveAttribute('aria-pressed', 'true'))
    // 켜져도 이름은 같다 — 상태는 눌림이 말한다(WP-3707).
    expect(screen.getByTestId('fav-toggle-DONE1')).toHaveAccessibleName('완료 프로젝트 즐겨찾기')
  })

  // WP-863 — 첫 페이지(20개)만 받아 21번째부터 목록·이름순 정렬·즐겨찾기에서 사라졌다. 끝 페이지까지 이어 받는다.
  test('한 페이지를 넘어도 마지막 페이지까지 받아 목록·이름순·즐겨찾기 사이드바에 모두 보인다 (WP-863)', async () => {
    // 최근 생성순 130개 — 가장 오래된 「가나다 기획실」(OLD)은 두 번째 페이지 끝에 있다.
    const many = [
      ...Array.from({ length: 129 }, (_, i) =>
        createProject({ id: 1000 + i, key: `T${String(i + 1).padStart(3, '0')}`, name: `팀 프로젝트 ${i + 1}`, type: 'TEAM' }),
      ),
      createProject({ id: 2000, key: 'OLD', name: '가나다 기획실 — 오래전에 만든 프로젝트', type: 'TEAM' }),
    ]
    const requested: string[] = []
    const { user } = renderProjects([
        http.get('/api/v1/projects', ({ request }) => {
          const url = new URL(request.url)
          const p = Number(url.searchParams.get('page') ?? 0)
          const size = Number(url.searchParams.get('size') ?? 20)
          requested.push(`${p}/${size}`)
          return HttpResponse.json(createPageResponse(many.slice(p * size, (p + 1) * size), { page: p, size, totalElements: many.length }))
        }),
    ])
    expect(await screen.findByTestId('project-row-OLD')).toBeInTheDocument()
    const rows = () => document.querySelectorAll('[data-testid^="project-row-"]')
    expect(rows()).toHaveLength(130)
    expect(requested).toEqual(expect.arrayContaining(['0/100', '1/100']))

    // 이름순은 받은 전체 기준 — 「가나다…」가 맨 위.
    await user.click(screen.getByTestId('project-sort-toggle'))
    await waitFor(() => expect(rows()[0]).toHaveAttribute('data-testid', 'project-row-OLD'))

    // 즐겨찾기하면 사이드바 프로젝트 묶음에도 나온다(전에는 사이드바도 20개 안에서만 골랐다).
    await user.click(screen.getByTestId('fav-toggle-OLD'))
    expect(await screen.findByTestId('team-project-OLD')).toBeInTheDocument()
  })
})
