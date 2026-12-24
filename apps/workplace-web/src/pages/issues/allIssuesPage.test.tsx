// 모든 이슈(/issues) 화면 테스트(WP-2316) — MSW.
// 진입 시 /me/issues 에 project 가 없고 기본 그룹이 프로젝트, 프로젝트 칩 고르기·해제가 주소와 요청의 project 로 이어지는지,
// 주소의 project·정렬이 그대로 요청에 실리는지, 사이드바에 「모든 이슈」 링크가 있는지 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, type HttpHandler, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { IssueSidebar } from '@/components/issue/IssueSidebar'
import type { AuthContextValue } from '@/hooks/auth-context-value'
import { buildAllIssuesContext } from '@/lib/aiScreenContext/builders/allIssues'
import { currentScreenContext, ScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { withAppProviders } from '@/test/kits/appProviders'
import { projectFavoriteHandlers } from '@/test/kits/projects/projectFavorites'
import { openQuickFacet } from '@/test/kits/projects/quickFilter'
import { gate } from '@/test/loadErrorRetry'
import { recordAnnouncements } from '@/test/recordAnnouncements'
import { renderScreen } from '@/test/renderScreen'

import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import AllIssuesPage from './AllIssuesPage'

const CLA = createProject({ id: 1, key: 'CLA', name: '고객 지원' })
const IMS = createProject({ id: 2, key: 'IMS', name: '재고 관리' })
const projectsPage = { content: [CLA, IMS], page: 0, size: 100, totalElements: 2, totalPages: 1 }

/** 이름 필터 선택지 기본 응답(WP-2317) — 두 프로젝트의 같은 이름은 서버가 하나로 합쳐 준 모양. */
const OPTIONS = {
  labels: [
    { name: '개선', colorToken: 'BLUE' },
    { name: '버그', colorToken: 'RED' },
  ],
  statuses: [
    { name: '진행 중', category: 'IN_PROGRESS' },
    { name: '할 일', category: 'TODO' },
  ],
  types: [{ name: '작업', icon: 'Circle', colorToken: 'GRAY', system: true }],
  members: [{ userId: 5, username: 'kim', name: '김담당', kind: 'HUMAN', active: true }],
}

/** /me/issues 요청 파라미터를 모아 두고 CLA·IMS 이슈 한 건씩을 준다. */
function renderAllIssues(path: string, extra: HttpHandler[] = [], auth?: Partial<AuthContextValue>, withProbe = false) {
  const seen: URLSearchParams[] = []
  const seenCounts: URLSearchParams[] = []
  const routes = (
    <Routes>
      <Route path="/issues" element={<AllIssuesPage />} />
      <Route path="*" element={null} />
    </Routes>
  )
  // withProbe(WP-2489) — AI 화면 맥락 탐침을 Routes 옆에 붙인다(AiScreenContextProvider 는 withAppProviders 가 둔다).
  const view = renderScreen(
    withProbe ? withAppProviders(<>{routes}<ScreenContextProbe /></>) : routes,
    {
      path,
      auth,
      handlers: [
        // 앞에 둔 핸들러가 이긴다 — 테스트가 프로젝트·구성원 응답을 바꿔 끼운다.
        ...extra,
        http.get('/api/v1/projects', () => HttpResponse.json(projectsPage)),
        // 저장 뷰(WP-2318) — 기본은 없음. 뷰 테스트가 extra 로 바꿔 끼운다.
        http.get('/api/v1/me/saved-views', () => HttpResponse.json([])),
        http.get('/api/v1/me/issue-filter-options', () => HttpResponse.json(OPTIONS)),
        http.get('/api/v1/me/issues/group-counts', ({ request }) => {
          const by = new URL(request.url).searchParams.get('groupBy')
          seenCounts.push(new URL(request.url).searchParams)
          if (by === 'status') return HttpResponse.json({ groupBy: 'status', groups: [{ key: '진행 중', count: 42 }, { key: '할 일', count: 7 }] })
          return HttpResponse.json({ groupBy: 'project', groups: [{ key: 'CLA', count: 1 }, { key: 'IMS', count: 1 }] })
        }),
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
  return { ...view, seen, seenCounts }
}

const search = (location: string) => new URL(location, 'http://x').searchParams

describe('모든 이슈 화면 — 결과 건수 안내(WP-2486, 4.1.3)', () => {
  const region = () => screen.getByTestId('all-issues-result-status')

  test('첫 진입은 읽지 않고, 검색으로 조건이 바뀌면 건수를 status 영역에 알린다', async () => {
    const { user } = renderAllIssues('/issues')
    await screen.findByTestId('list-group-CLA')
    expect(region()).toHaveAttribute('role', 'status')
    expect(region()).toHaveAttribute('aria-live', 'polite')
    expect(region().textContent).toBe('')
    await user.type(screen.getByLabelText('이슈 필터: 제목·키'), '고객')
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
  })

  test('결과가 없으면 없음 문구를 알린다', async () => {
    const { user } = renderAllIssues('/issues', [
      http.get('/api/v1/me/issues', ({ request }) =>
        HttpResponse.json(createIssueSearchResponse(new URL(request.url).searchParams.get('q') ? [] : [createIssue({ id: 11, projectKey: 'CLA', number: 1, title: '고객 문의' })])),
      ),
    ])
    await screen.findByTestId('list-group-CLA')
    await user.type(screen.getByLabelText('이슈 필터: 제목·키'), 'zzz')
    await waitFor(() => expect(region().textContent).toBe('조건에 맞는 이슈가 없습니다'))
  })

  // 정렬 메뉴로 실제 sort 를 바꾼다 — 정렬은 건수와 무관하므로 새로 안내하지 않는다.
  test('정렬만 바꾸면 안내를 새로 채우지 않는다', async () => {
    const { user, location, seen } = renderAllIssues('/issues')
    await screen.findByTestId('list-group-CLA')
    await user.click(screen.getByTestId('issue-sort-chip'))
    await user.click(await screen.findByTestId('issue-sort-key-priority'))
    await waitFor(() => expect(search(location()).get('sort')).toBe('priority'))
    // 정렬된 목록 요청이 나가 응답을 받을 때까지 기다린다.
    await waitFor(() => expect(seen.some((sp) => sp.get('sort')?.includes('priority'))).toBe(true))
    await screen.findByTestId('list-group-CLA')
    // 안내가 비어 있음은 「일어나지 않음」의 부재 확인이라 고정 시간을 둔다(재조회 뒤 늦게 채워지는지 보기 위해).
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(region().textContent).toBe('')
  })

  // 검색 a → b → a 에서 a 재조회 응답을 붙잡는다 — 응답 전엔 이전 문구가 비어 있어야 하고, 응답 뒤 새 건수를 읽는다.
  test('A→B→A 에서 A 재조회 응답 전에는 비어 있고, 응답 뒤 새 건수를 알린다', async () => {
    const hold = gate()
    let aCalls = 0
    const { user, queryClient } = renderAllIssues('/issues', [
      http.get('/api/v1/me/issues', async ({ request }) => {
        const q = new URL(request.url).searchParams.get('q')
        if (q === 'a') {
          aCalls += 1
          if (aCalls === 2) await hold.promise
          return HttpResponse.json(createIssueSearchResponse(aCalls === 1 ? [createIssue({ id: 11, projectKey: 'CLA', number: 1 }), createIssue({ id: 21, projectKey: 'IMS', number: 7 })] : [createIssue({ id: 11, projectKey: 'CLA', number: 1 })]))
        }
        return HttpResponse.json(createIssueSearchResponse([createIssue({ id: 12, projectKey: 'CLA', number: 2 })]))
      }),
    ])
    await screen.findByTestId('list-group-CLA')
    const input = screen.getByLabelText('이슈 필터: 제목·키')
    await user.type(input, 'a')
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
    await user.clear(input)
    await user.type(input, 'b')
    await waitFor(() => expect(region().textContent).toBe('이슈 1건'))
    // staleTime 안의 캐시는 재조회가 없으므로 무효화해 A 를 stale 로 만든다 — 돌아올 때 캐시를 보이며 다시 불러오는 경로.
    await queryClient.invalidateQueries()
    await user.clear(input)
    await user.type(input, 'a')
    await waitFor(() => expect(aCalls).toBe(2))
    // 응답 전 — 이전 문구가 남지 않고 비어 있다(고정 시간 대기는 부재 확인용).
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(region().textContent).toBe('')
    hold.release()
    await waitFor(() => expect(region().textContent).toBe('이슈 1건'))
  })

  test('목록 조회가 500 이면 실패 문구를 알린다', async () => {
    renderAllIssues('/issues', [http.get('/api/v1/me/issues', () => HttpResponse.json({ message: 'x' }, { status: 500 }))])
    await waitFor(() => expect(region().textContent).toBe('이슈 목록을 불러오지 못했습니다'))
  })

  // 첫 조회 500 → 다시 시도 성공 — 같은 조건 키에서 실패 문구가 건수로 바뀐다.
  test('목록 조회가 실패했다가 다시 시도로 성공하면 실패 문구가 건수로 바뀐다', async () => {
    let fail = true
    const { user } = renderAllIssues('/issues', [
      http.get('/api/v1/me/issues', () =>
        fail
          ? HttpResponse.json({ message: 'x' }, { status: 500 })
          : HttpResponse.json(createIssueSearchResponse([createIssue({ id: 11, projectKey: 'CLA', number: 1 })])),
      ),
    ])
    await waitFor(() => expect(region().textContent).toBe('이슈 목록을 불러오지 못했습니다'))
    fail = false
    await user.click(await screen.findByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(region().textContent).toBe('이슈 1건'))
  })

  // 다시 시도가 또 실패해도 failed 는 계속 true — 실패마다 문구를 비웠다 다시 채워 낭독기가 다시 읽게 한다(WP-2486 후속).
  test('다시 시도가 또 실패하면 실패 문구를 비웠다 다시 채운다', async () => {
    let calls = 0
    const { user } = renderAllIssues('/issues', [
      http.get('/api/v1/me/issues', () => {
        calls += 1
        return HttpResponse.json({ message: 'x' }, { status: 500 })
      }),
    ])
    await waitFor(() => expect(region().textContent).toBe('이슈 목록을 불러오지 못했습니다'))
    // 문구가 바뀐 기록 — 비워졌다 다시 채워진 때를 센다.
    const texts: string[] = []
    const observer = new MutationObserver(() => texts.push(region().textContent ?? ''))
    observer.observe(region(), { childList: true, characterData: true, subtree: true })
    const before = calls
    await user.click(await screen.findByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(calls).toBeGreaterThan(before))
    await waitFor(() => expect(texts.filter((t) => t === '이슈 목록을 불러오지 못했습니다').length).toBeGreaterThan(0))
    observer.disconnect()
    expect(texts).toContain('')
    expect(region().textContent).toBe('이슈 목록을 불러오지 못했습니다')
  })

  // 필터 선택지 조회 실패 화면은 목록이 언마운트된다 — 다시 시도로 목록이 돌아오면 옛 보고가 아니라 새 결과의 건수를 읽는다.
  test('필터 선택지 실패 뒤 다시 시도로 목록이 돌아오면 새 결과 건수를 알린다', async () => {
    let optionsFail = true
    const { user } = renderAllIssues('/issues?label=버그', [
      http.get('/api/v1/me/issue-filter-options', () =>
        optionsFail ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(OPTIONS),
      ),
    ])
    await waitFor(() => expect(region().textContent).toBe('이슈 목록을 불러오지 못했습니다'))
    optionsFail = false
    await user.click(await screen.findByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
  })

  /** 목록 응답의 건수·실패를 테스트 도중에 바꾼다 — 조건은 그대로 두고 서버 데이터만 달라진 상황. */
  function mutableList(initial: number | 'error') {
    const server = { count: initial, calls: 0 }
    const handler = http.get('/api/v1/me/issues', () => {
      server.calls += 1
      return server.count === 'error'
        ? HttpResponse.json({ message: 'x' }, { status: 500 })
        : HttpResponse.json(
            createIssueSearchResponse(Array.from({ length: server.count }, (_, i) => createIssue({ id: 11 + i, projectKey: 'CLA', number: 1 + i }))),
          )
    })
    return { server, handler }
  }

  /** 검색어를 걸어 「이슈 2건」을 polite 로 알린 상태까지 만든다. */
  async function announceTwo() {
    const { server, handler } = mutableList(2)
    const view = renderAllIssues('/issues', [handler])
    await screen.findByTestId('list-group-CLA')
    await view.user.click(screen.getByLabelText('이슈 필터: 제목·키'))
    await view.user.paste('고객')
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
    expect(region()).toHaveAttribute('aria-live', 'polite')
    return { ...view, server }
  }

  test('조건을 건 채 이슈가 바뀌어 건수가 달라지면 소리 없이 맞춘다(WP-3395)', async () => {
    const { server, queryClient } = await announceTwo()
    const { records, stop } = recordAnnouncements(region())
    server.count = 1
    await queryClient.invalidateQueries()
    await waitFor(() => expect(region().textContent).toBe('이슈 1건'))
    expect(records).toEqual([['이슈 1건', 'off']])
    stop()
  })

  test('다시 받아도 건수가 그대로면 낭독 설정도 그대로다', async () => {
    const { server, queryClient } = await announceTwo()
    const before = server.calls
    await queryClient.invalidateQueries()
    await waitFor(() => expect(server.calls).toBeGreaterThan(before))
    // 「바뀌지 않음」의 부재 확인 — 채우는 타이머가 돌 시간을 둔다.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(region().textContent).toBe('이슈 2건')
    expect(region()).toHaveAttribute('aria-live', 'polite')
  })

  test('조용히 맞춘 뒤 필터를 바꾸면 polite 로 다시 읽는다', async () => {
    const { server, queryClient, user } = await announceTwo()
    server.count = 1
    await queryClient.invalidateQueries()
    await waitFor(() => expect(region()).toHaveAttribute('aria-live', 'off'))
    const { records, stop } = recordAnnouncements(region())
    await user.type(screen.getByLabelText('이슈 필터: 제목·키'), '객')
    await waitFor(() => expect(records.at(-1)).toEqual(['이슈 1건', 'polite']))
    expect(records.every(([, live]) => live === 'polite')).toBe(true)
    stop()
  })

  test('첫 진입 실패를 다시 시도로 회복한 뒤 건수가 달라져도 조용히 맞춘다', async () => {
    const { server, handler } = mutableList('error')
    const { user, queryClient } = renderAllIssues('/issues', [handler])
    await waitFor(() => expect(region().textContent).toBe('이슈 목록을 불러오지 못했습니다'))
    expect(region()).toHaveAttribute('aria-live', 'polite')
    server.count = 2
    await user.click(await screen.findByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(region().textContent).toBe('이슈 2건'))
    expect(region()).toHaveAttribute('aria-live', 'polite')
    const { records, stop } = recordAnnouncements(region())
    server.count = 1
    await queryClient.invalidateQueries()
    await waitFor(() => expect(region().textContent).toBe('이슈 1건'))
    expect(records).toEqual([['이슈 1건', 'off']])
    stop()
  })

  // 캐시가 있는 재조회 실패와, 목록이 실패 화면으로 바뀌는 실패(정렬만 바꿔 새 요청이 실패 — 조건 키는 같다) 둘 다 본다.
  test('건수를 알린 뒤 다시 받기가 실패하면 건수 문구를 두고, 회복하면 새 건수로 조용히 맞춘다', async () => {
    const { server, queryClient, user } = await announceTwo()
    const { records, stop } = recordAnnouncements(region())
    server.count = 'error'
    await queryClient.invalidateQueries()
    await user.click(screen.getByTestId('issue-sort-chip'))
    await user.click(await screen.findByTestId('issue-sort-key-priority'))
    // 열린 정렬 메뉴를 닫아야 「다시 시도」가 눌린다.
    await user.keyboard('{Escape}')
    const retry = await screen.findByRole('button', { name: '다시 시도' })
    // 「덮지 않음」의 부재 확인 — 실패 문구 타이머가 돌 시간을 둔다.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(records).toEqual([])
    server.count = 1
    await user.click(retry)
    await waitFor(() => expect(region().textContent).toBe('이슈 1건'))
    expect(records).toEqual([['이슈 1건', 'off']])
    stop()
  })

  test('검색 입력의 aria-controls 가 결과 영역 id 와 같다', async () => {
    renderAllIssues('/issues')
    await screen.findByTestId('list-group-CLA')
    const controls = screen.getByLabelText('이슈 필터: 제목·키').getAttribute('aria-controls')
    expect(controls).toBeTruthy()
    expect(document.getElementById(controls as string)).toContainElement(screen.getByTestId('list-group-CLA'))
  })
})

describe('모든 이슈 화면 — AI 화면 맥락(WP-2489)', () => {
  const failing = () => HttpResponse.json({ message: 'x' }, { status: 500 })

  test('목록 조회가 실패하면 AI 맥락에 「불러오지 못함」을 싣고 건수를 싣지 않는다', async () => {
    renderAllIssues('/issues', [http.get('/api/v1/me/issues', failing)], undefined, true)
    await waitFor(() => expect(currentScreenContext()?.scope?.facts).toContainEqual({ label: '목록', value: '불러오지 못함' }))
    expect(currentScreenContext()?.scope).not.toHaveProperty('count')
  })

  // 이름 필터가 없으면 선택지가 실패해도 목록은 뜬다 — 그 정상 목록(2건)을 먼저 보인 뒤,
  // 브라우저 이동(popstate)으로 label 필터를 주소에 붙여 「선택지 실패 → 목록 사라짐」을 만든다(선택지는 처음부터 실패 상태).
  test('필터 선택지가 실패해 목록이 사라지면 AI 맥락은 이전 건수 대신 「불러오지 못함」을 싣고, 다시 시도가 성공하면 새 조건의 건수가 실린다', async () => {
    let fail = true
    // label 목록 응답을 붙잡아 「다시 시도 성공 → 새 목록이 아직 안 옴」 구간을 만든다 — 그 사이 이전 건수(2)가 실리면 안 된다.
    const labelList = gate()
    let labelRequested = false
    const { user } = renderAllIssues(
      '/issues',
      [
        http.get('/api/v1/me/issue-filter-options', () => (fail ? failing() : HttpResponse.json(OPTIONS))),
        // label 필터가 붙으면 1건만 준다 — 실패 전 건수(2)와 달라야 「새 보고로 돌아왔는지」를 가를 수 있다.
        http.get('/api/v1/me/issues', async ({ request }) => {
          const hasLabel = new URL(request.url).searchParams.has('label')
          if (hasLabel) {
            labelRequested = true
            await labelList.promise
          }
          const all = [
            createIssue({ id: 11, projectKey: 'CLA', number: 1, title: '고객 문의' }),
            createIssue({ id: 21, projectKey: 'IMS', number: 7, title: '재고 점검' }),
          ]
          return HttpResponse.json(createIssueSearchResponse(hasLabel ? all.slice(0, 1) : all))
        }),
      ],
      undefined,
      true,
    )
    await screen.findByTestId('list-group-CLA')
    await waitFor(() => expect(currentScreenContext()?.scope?.count).toBe(2))

    window.history.pushState({}, '', '/issues?label=버그')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByText('필터 선택지를 불러오지 못했습니다')).toBeInTheDocument()
    await waitFor(() => expect(currentScreenContext()?.scope?.facts).toContainEqual({ label: '목록', value: '불러오지 못함' }))
    expect(currentScreenContext()?.scope).not.toHaveProperty('count')

    fail = false
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(labelRequested).toBe(true))
    expect(screen.queryByText('필터 선택지를 불러오지 못했습니다')).not.toBeInTheDocument()
    expect(currentScreenContext()?.scope).not.toHaveProperty('count')
    labelList.release()
    await waitFor(() => expect(currentScreenContext()?.scope?.count).toBe(1))
    expect(currentScreenContext()?.scope?.facts?.some((f) => f.label === '목록')).toBe(false)
  })
})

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

  // 리뷰 반영 — 프로젝트 칩은 목록 범위(멤버 프로젝트)만, 담당자 칩은 이름 선택지(options.members) 전부(WP-2317).
  test('프로젝트 칩은 멤버가 아닌(ADMIN 으로만 보이는) 프로젝트를 빼고, 담당자 칩은 선택지(options.members)의 101번째 구성원까지 보인다', async () => {
    const ADM = createProject({ id: 3, key: 'ADM', name: '관리만 보임', viewerRole: null })
    const person = (n: number) => ({ userId: n, username: `u${n}`, name: `사람${n}`, kind: 'HUMAN', active: true })
    const { user } = renderAllIssues('/issues', [
      http.get('/api/v1/projects', () => HttpResponse.json({ ...projectsPage, content: [CLA, IMS, ADM], totalElements: 3 })),
      http.get('/api/v1/me/issue-filter-options', () =>
        HttpResponse.json({ ...OPTIONS, members: Array.from({ length: 101 }, (_, i) => person(i + 1)) }),
      ),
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

describe('모든 이슈 화면 — 이름 필터·그룹(WP-2317)', () => {
  test('라벨 칩에서 버그를 고르면 주소와 목록 요청에 label=버그 가 실린다', async () => {
    const { user, seen, location } = renderAllIssues('/issues')
    await screen.findByTestId('list-group-CLA')
    await openQuickFacet(user, 'label')
    await user.click(await screen.findByLabelText('버그'))
    await waitFor(() => expect(search(location()).getAll('label')).toEqual(['버그']))
    await waitFor(() => expect(seen.at(-1)?.getAll('label')).toEqual(['버그']))
  })

  // 자체 리뷰 반영 — 칩이 없는 옛 상태 범주(status)가 마지막 칩을 해제한 뒤에도 남아 목록을 거르지 않게.
  test('주소의 옛 status 는 마지막 칩을 해제하면 함께 지워진다', async () => {
    const { user, location } = renderAllIssues('/issues?status=TODO&label=버그')
    await screen.findByTestId('list-group-CLA')
    await openQuickFacet(user, 'label')
    await user.click(await screen.findByLabelText('버그'))
    await waitFor(() => expect(search(location()).has('label')).toBe(false))
    expect(search(location()).has('status')).toBe(false)
  })

  test('상태 칩 선택지에는 같은 이름 「진행 중」이 한 번만 있고 고르면 statusName 으로 간다', async () => {
    const { user, seen, location } = renderAllIssues('/issues')
    await screen.findByTestId('list-group-CLA')
    await openQuickFacet(user, 'statusName')
    expect(await screen.findAllByLabelText('진행 중')).toHaveLength(1)
    await user.click(screen.getByLabelText('진행 중'))
    await waitFor(() => expect(search(location()).get('statusName')).toBe('진행 중'))
    await waitFor(() => expect(seen.at(-1)?.get('statusName')).toBe('진행 중'))
  })

  test('그룹을 상태로 바꾸면 group-counts 가 groupBy=status 로 오고 머리 개수가 서버 총계다', async () => {
    const { user, seenCounts, location } = renderAllIssues('/issues', [
      http.get('/api/v1/me/issues', () =>
        HttpResponse.json(createIssueSearchResponse([createIssue({ id: 11, projectKey: 'CLA', number: 1, statusName: '진행 중' })])),
      ),
    ])
    await screen.findByTestId('list-group-CLA')
    await user.click(screen.getByTestId('group-by-trigger'))
    await user.click(await screen.findByTestId('group-by-status'))
    await waitFor(() => expect(search(location()).get('group')).toBe('status'))
    await waitFor(() => expect(seenCounts.some((sp) => sp.get('groupBy') === 'status')).toBe(true))
    await waitFor(() => expect(screen.getByTestId('list-group-count-진행 중')).toHaveTextContent('42'))
  })

  test('주소에 선택지에 없는 라벨 이름이 있으면 목록 요청에 그 이름이 실리지 않는다', async () => {
    const { seen } = renderAllIssues('/issues?label=없는라벨')
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(seen.every((sp) => !sp.has('label'))).toBe(true)
  })

  // 진행 중 처리 — 이름 필터가 있는데 선택지 요청이 실패하면 목록이 영영 대기하지 않고 오류와 다시 시도를 보인다.
  test('선택지 요청이 실패하면 오류와 다시 시도를 보이고, 다시 시도가 성공하면 label=버그 로 목록을 부른다', async () => {
    let fail = true
    const { user, seen } = renderAllIssues('/issues?label=버그', [
      http.get('/api/v1/me/issue-filter-options', () => (fail ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json(OPTIONS))),
    ])
    expect(await screen.findByText('필터 선택지를 불러오지 못했습니다')).toBeInTheDocument()
    expect(seen).toHaveLength(0)
    fail = false
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(seen.at(-1)?.getAll('label')).toEqual(['버그']))
    expect(screen.queryByText('필터 선택지를 불러오지 못했습니다')).not.toBeInTheDocument()
  })

  // WP-2440 — 프로젝트 키에 IMS 가 든 선택지 요청만 gate 로 붙잡아 두는 핸들러(CLA 만 있는 첫 요청은 즉시 응답).
  // 프로젝트를 바꾼 직후 「새 선택지가 아직 안 온」 구간을 만든다 — 선택지는 keepPreviousData 라 그 구간엔 이전 프로젝트 선택지(placeholder)가 남는다.
  function delayedImsOptions() {
    const ims = gate()
    let requested = false
    const handler = http.get('/api/v1/me/issue-filter-options', async ({ request }) => {
      const keys = new URL(request.url).searchParams.get('project')?.split(',') ?? []
      if (keys.includes('IMS')) {
        requested = true
        await ims.promise
      }
      return HttpResponse.json(OPTIONS)
    })
    return { handler, release: ims.release, requested: () => requested }
  }

  // 그 선택지로 푼 이름 필터로 새 프로젝트를 검색하면 잘못된 요청이므로, 새 선택지가 올 때까지 목록·그룹 총계를 부르지 않는다.
  test('프로젝트를 바꾼 직후 새 선택지가 오기 전에는 이전 선택지로 푼 이름 필터로 검색하지 않는다', async () => {
    const ims = delayedImsOptions()
    const { user, seen, seenCounts } = renderAllIssues('/issues?project=CLA&label=버그', [ims.handler])
    // 첫 화면 — CLA 선택지로 label=버그 목록이 나간다.
    await waitFor(() => expect(seen.at(-1)?.getAll('label')).toEqual(['버그']))
    await screen.findByTestId('list-group-CLA')
    const before = seen.length
    const beforeCounts = seenCounts.length

    // 프로젝트 칩에서 IMS 를 더 고른다 → project=CLA,IMS, 선택지는 새 키로 다시 받는다(응답은 지연 중).
    await openQuickFacet(user, 'project')
    await user.click(await screen.findByLabelText('재고 관리'))
    await waitFor(() => expect(ims.requested()).toBe(true))
    // 지연 중에는 새 프로젝트로 목록·그룹 총계 요청이 나가지 않는다(일어나지 않음을 보는 부재 확인이라 고정 시간을 기다린다).
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(seen.slice(before).some((sp) => sp.get('project')?.includes('IMS'))).toBe(false)
    expect(seenCounts.slice(beforeCounts).some((sp) => sp.get('project')?.includes('IMS'))).toBe(false)

    // 새 선택지가 오면 IMS 범위로 label=버그 검색이 나간다.
    ims.release()
    await waitFor(() => expect(seen.at(-1)?.get('project')).toBe('CLA,IMS'))
    expect(seen.at(-1)?.getAll('label')).toEqual(['버그'])
  })

  // WP-2440 자체 리뷰 반영 — 이름 필터가 없으면 선택지가 검색 파라미터에 영향이 없으므로, 새 선택지를 기다리지 않고 바로 검색한다(과잉 차단 방지).
  test('이름 필터가 없으면 프로젝트를 바꿔도 새 선택지를 기다리지 않고 바로 검색한다', async () => {
    const ims = delayedImsOptions()
    const { user, seen } = renderAllIssues('/issues?project=CLA', [ims.handler])
    await screen.findByTestId('list-group-CLA')
    await openQuickFacet(user, 'project')
    await user.click(await screen.findByLabelText('재고 관리'))
    // 선택지 응답은 아직 지연 중인데도 project=CLA,IMS 목록 요청이 나간다.
    await waitFor(() => expect(seen.some((sp) => sp.get('project') === 'CLA,IMS')).toBe(true))
    ims.release()
  })

  test('AI 맥락 builder 는 라벨·유형·상태 이름과 완료일을 싣는다', () => {
    const ctx = buildAllIssuesContext({
      projectKeys: [],
      facets: { status: 'TODO' },
      names: { labels: ['버그', '개선'], types: ['작업'], statuses: ['진행 중'] },
      closedIn: 'this-week',
    })
    const facts = Object.fromEntries((ctx.scope?.facts ?? []).map((f) => [f.label, f.value]))
    expect(facts['라벨']).toBe('버그, 개선')
    expect(facts['유형']).toBe('작업')
    expect(facts['상태']).toContain('진행 중')
    expect(facts['완료일']).toBeTruthy()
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

// ─── 저장 뷰(WP-2318) ───

const VIEW_MINE = { id: 101, name: 'CLA 만', query: 'project=CLA', visibility: 'PRIVATE', ownerId: 1, mine: true, pinned: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
const VIEW_OTHERS = { ...VIEW_MINE, id: 102, name: '팀 공유', query: 'project=IMS', visibility: 'SHARED', ownerId: 9, mine: false }

describe('모든 이슈 저장 뷰', () => {
  test('저장 뷰가 칩으로 보이고 누르면 주소가 뷰 query 로 바뀌며 지금 주소와 맞는 칩만 활성이다', async () => {
    const { user, location } = renderAllIssues('/issues?project=IMS', [http.get('/api/v1/me/saved-views', () => HttpResponse.json([VIEW_MINE, VIEW_OTHERS]))])
    const mine = await screen.findByTestId('view-chip-101')
    expect(screen.getByTestId('view-chip-102')).toHaveAttribute('aria-pressed', 'true')
    expect(mine).toHaveAttribute('aria-pressed', 'false')
    await user.click(mine)
    await waitFor(() => expect(search(location()).get('project')).toBe('CLA'))
    await waitFor(() => expect(screen.getByTestId('view-chip-101')).toHaveAttribute('aria-pressed', 'true'))
    expect(screen.getByTestId('view-chip-102')).toHaveAttribute('aria-pressed', 'false')
  })

  test('뷰 저장은 현재 주소 query(view 제외)로 createAllIssuesView 를 부른다', async () => {
    let body: unknown
    const { user } = renderAllIssues('/issues?project=CLA&view=5', [
      http.get('/api/v1/me/saved-views', () => HttpResponse.json([])),
      http.post('/api/v1/me/saved-views', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ ...VIEW_MINE, id: 103, name: '내 뷰' })
      }),
    ])
    await user.click(await screen.findByTestId('save-view-button'))
    await user.type(await screen.findByTestId('save-view-name'), '내 뷰')
    await user.click(screen.getByTestId('save-view-submit'))
    await waitFor(() => expect(body).toEqual({ name: '내 뷰', query: 'project=CLA', visibility: 'PRIVATE' }))
  })

  test('내 뷰 ⋯ 메뉴의 사이드바에 고정은 pin 을 부르고, 남의 공유 뷰에는 메뉴가 없다', async () => {
    let pinBody: unknown
    const { user } = renderAllIssues('/issues', [
      http.get('/api/v1/me/saved-views', () => HttpResponse.json([VIEW_MINE, VIEW_OTHERS])),
      http.patch('/api/v1/me/saved-views/101/pin', async ({ request }) => {
        pinBody = await request.json()
        return HttpResponse.json({ ...VIEW_MINE, pinned: true })
      }),
    ])
    await screen.findByTestId('view-chip-101')
    expect(screen.queryByTestId('view-chip-menu-102')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('view-chip-menu-101'))
    await user.click(await screen.findByTestId('view-pin-101'))
    await waitFor(() => expect(pinBody).toEqual({ pinned: true }))
  })

  test('볼 수 없는 프로젝트 키는 서버 요청·칩에서 빠지고 안내가 보인다', async () => {
    const { seen } = renderAllIssues('/issues?project=CLA,ZZZ', [http.get('/api/v1/me/saved-views', () => HttpResponse.json([]))])
    const notice = await screen.findByTestId('all-issues-hidden-projects')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent('볼 수 없는 프로젝트 1개(ZZZ)는 빠졌습니다')
    // 프로젝트 목록을 받기 전 첫 요청은 주소 그대로일 수 있다 — 목록이 오면 CLA 만 보낸다.
    await waitFor(() => expect(seen.at(-1)?.get('project')).toBe('CLA'))
    expect(screen.getByTestId('quick-filter-project')).not.toHaveTextContent('ZZZ')
  })

  test('프로젝트 목록을 받는 동안에는 볼 수 없는 프로젝트 안내를 보이지 않는다', async () => {
    renderAllIssues('/issues?project=CLA,ZZZ', [
      http.get('/api/v1/me/saved-views', () => HttpResponse.json([])),
      http.get('/api/v1/projects', async () => {
        await new Promise((r) => setTimeout(r, 300))
        return HttpResponse.json(projectsPage)
      }),
    ])
    await screen.findByTestId('all-issues-view-chips')
    expect(screen.queryByTestId('all-issues-hidden-projects')).not.toBeInTheDocument()
    expect(await screen.findByTestId('all-issues-hidden-projects')).toHaveTextContent('ZZZ')
  })

  test('주소의 프로젝트가 모두 볼 수 없는 것이면 전체 범위로 목록을 부르지 않고 빈 결과와 안내를 보인다', async () => {
    const { seen } = renderAllIssues('/issues?project=ZZZ', [http.get('/api/v1/me/saved-views', () => HttpResponse.json([]))])
    expect(await screen.findByTestId('empty-filter')).toBeInTheDocument()
    expect(await screen.findByTestId('all-issues-hidden-projects')).toHaveTextContent('볼 수 없는 프로젝트 1개(ZZZ)는 빠졌습니다')
    // 목록 요청이 있었더라도 프로젝트 목록 로딩 중의 주소 그대로(project=ZZZ)일 뿐, 범위 없는(전체) 요청은 없다.
    expect(seen.every((sp) => sp.get('project') === 'ZZZ')).toBe(true)
  })

  // 서버 범위에는 OPEN 프로젝트에 내가 올린 이슈의 프로젝트도 든다 — 멤버가 아니어도 프로젝트 목록(OPEN 전체)에 있으면 숨기지 않는다.
  test('멤버가 아닌 OPEN 프로젝트 키는 숨기지 않고 서버에 보낸다', async () => {
    const OSS = createProject({ id: 3, key: 'OSS', name: '오픈소스', type: 'OPEN', viewerIsMember: false, viewerRole: null })
    const { seen } = renderAllIssues('/issues?project=OSS', [
      http.get('/api/v1/projects', () => HttpResponse.json({ ...projectsPage, content: [CLA, IMS, OSS], totalElements: 3 })),
    ])
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    await screen.findByTestId('all-issues-view-chips')
    expect(screen.queryByTestId('all-issues-hidden-projects')).not.toBeInTheDocument()
    // 목 서버에는 OSS 이슈가 없어 빈 목록이다 — 중요한 것은 숨기지 않고 project=OSS 로 보낸다는 점.
    expect(seen.at(-1)?.get('project')).toBe('OSS')
  })

  test('볼 수 없는 키가 있을 때 다른 필터를 바꿔도 주소의 project 와 안내가 그대로다', async () => {
    const { user, location } = renderAllIssues('/issues?project=CLA,ZZZ&priority=HIGH')
    await screen.findByTestId('all-issues-hidden-projects')
    await openQuickFacet(user, 'priority')
    await user.click(await screen.findByLabelText('낮음'))
    await waitFor(() => expect(search(location()).get('priority')).not.toBe('HIGH'))
    expect(search(location()).get('project')).toBe('CLA,ZZZ')
    expect(screen.getByTestId('all-issues-hidden-projects')).toHaveTextContent('ZZZ')
  })

  // 리뷰 후속(WP-2318) — 프로젝트 칩을 바꾸면 그 선택이 프로젝트 조건 전체다. 숨긴 키를 다시 붙이면 CLA 를 지울 때 project=ZZZ 가 남아 빈 목록에 갇힌다.
  test('볼 수 없는 키가 있을 때 프로젝트 칩을 바꾸면 숨긴 키도 주소에서 빠진다', async () => {
    const { user, location } = renderAllIssues('/issues?project=CLA,ZZZ')
    await screen.findByTestId('all-issues-hidden-projects')
    await openQuickFacet(user, 'project')
    await user.click(await screen.findByLabelText('고객 지원'))
    await waitFor(() => expect(search(location()).get('project')).toBeNull())
    expect(screen.queryByTestId('all-issues-hidden-projects')).not.toBeInTheDocument()
  })

  test('전부 볼 수 없는 상태에서는 필터 선택지를 부르지 않고 AI 컨텍스트가 전체 범위가 아니다', async () => {
    const optionCalls: URLSearchParams[] = []
    renderAllIssues('/issues?project=ZZZ', [
      http.get('/api/v1/me/issue-filter-options', ({ request }) => {
        optionCalls.push(new URL(request.url).searchParams)
        return HttpResponse.json(OPTIONS)
      }),
    ])
    await screen.findByTestId('empty-filter')
    // 프로젝트 목록 로딩 중 주소 그대로(project=ZZZ)의 요청은 있을 수 있어도, 범위 없는(전체) 요청은 없다.
    expect(optionCalls.every((sp) => sp.get('project') === 'ZZZ')).toBe(true)
    const ctx = buildAllIssuesContext({ projectKeys: [], hiddenProjectKeys: ['ZZZ'], allHidden: true, facets: {}, count: 0, hasMore: false })
    expect(JSON.stringify(ctx)).toContain('볼 수 있는 프로젝트 없음')
  })

  test('테넌트 ADMIN 은 남의 공유 뷰에 삭제가 보이고 일반 사용자는 메뉴가 없다', async () => {
    const views = [http.get('/api/v1/me/saved-views', () => HttpResponse.json([VIEW_OTHERS]))]
    const admin = renderAllIssues('/issues', views, { isAdmin: true })
    await admin.user.click(await screen.findByTestId('view-chip-menu-102'))
    expect(await screen.findByTestId('view-delete-102')).toBeInTheDocument()
    expect(screen.queryByTestId('view-pin-102')).not.toBeInTheDocument()
    admin.unmount()
    renderAllIssues('/issues', views)
    await screen.findByTestId('view-chip-102')
    expect(screen.queryByTestId('view-chip-menu-102')).not.toBeInTheDocument()
  })
})
