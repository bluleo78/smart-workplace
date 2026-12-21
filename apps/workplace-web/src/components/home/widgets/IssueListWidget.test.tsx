// 홈 「이슈」 위젯 — 끝난 이슈 제목의 흐림·삭선 표시(WP-2101). previewData 로 그려 조회 없이 클래스만 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { gate } from '@/test/loadErrorRetry'
import { nextFrames } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { IssueSearchResponse } from '@/types/issue'
import type { AccessibleSavedView } from '@/types/savedView'

import IssueListWidget from './IssueListWidget'

const data = {
  items: [
    { id: 1, projectKey: 'WP', number: 1, title: '끝난 일', status: 'DONE', statusName: '완료' },
    { id: 2, projectKey: 'WP', number: 2, title: '접은 일', status: 'CANCELED', statusName: '취소' },
    { id: 3, projectKey: 'WP', number: 3, title: '할 일', status: 'TODO', statusName: '할 일' },
  ],
  nextCursor: null,
  hasMore: false,
} as unknown as IssueSearchResponse

test('DONE 제목은 흐리고 CANCELED 는 삭선, 열린 이슈는 그대로이며 키에는 삭선이 없다', () => {
  renderScreen(<IssueListWidget previewData={data} />)
  const titles = screen.getAllByTestId('issuelist-title')
  expect(titles[0]).toHaveTextContent('끝난 일')
  expect(titles[0]).toHaveClass('text-muted-foreground', 'group-hover:text-ai-accent')
  // 호버 색은 열린 행(Link 의 hover:text-ai-accent)과 같다 — 전경색 호버가 남지 않는다.
  expect(titles[0]).not.toHaveClass('group-hover:text-foreground')
  expect(titles[0]).not.toHaveClass('line-through')
  expect(titles[1]).toHaveClass('line-through')
  expect(titles[2].className).toBe('')
  // 키 텍스트 요소에는 삭선이 없다.
  expect(screen.getByText('WP-2')).not.toHaveClass('line-through')
  // 호버로 제목이 또렷해지려면 Link 가 group 이어야 한다.
  expect(titles[0].closest('a')).toHaveClass('group')
})

// ── 저장한 뷰 모드(WP-2319) ─────────────────────────────────────────────

const API = '/api/v1'

/** 볼 수 있는 저장 뷰 목록 응답 한 건. */
function view(over: Partial<AccessibleSavedView> & { id: number }): AccessibleSavedView {
  return { name: '뷰', query: '', visibility: 'PRIVATE', mine: true, projectId: null, projectKey: null, projectName: null, ...over }
}

/** 프로젝트 목록 응답(전부 한 쪽) — 볼 수 있는 프로젝트 판정에 쓴다. */
function projectsPage(keys: string[]) {
  const content = keys.map((key, i) => ({ id: i + 1, key, name: key, viewerIsMember: true, viewerRole: 'MEMBER' }))
  return { content, page: 0, size: content.length, totalElements: content.length, totalPages: 1 }
}

const one = {
  items: [{ id: 1, projectKey: 'CLA', number: 5, title: '뷰 결과 이슈', status: 'TODO', statusName: '할 일' }],
  nextCursor: null,
  hasMore: false,
}

/** 요청 URL 을 모으는 핸들러 묶음. */
function viewHandlers(views: AccessibleSavedView[], seen: { me: URL[]; project: URL[]; options: URL[] }, projectKeys = ['CLA']) {
  return [
    http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json(views)),
    http.get(`${API}/projects`, () => HttpResponse.json(projectsPage(projectKeys))),
    http.get(`${API}/me/issues`, ({ request }) => {
      seen.me.push(new URL(request.url))
      return HttpResponse.json(one)
    }),
    http.get(`${API}/projects/CLA/issues`, ({ request }) => {
      seen.project.push(new URL(request.url))
      return HttpResponse.json(one)
    }),
    http.get(`${API}/me/issue-filter-options`, ({ request }) => {
      seen.options.push(new URL(request.url))
      return HttpResponse.json({ labels: [{ name: '버그', colorToken: null }], statuses: [], types: [], members: [] })
    }),
  ]
}

const emptySeen = () => ({ me: [] as URL[], project: [] as URL[], options: [] as URL[] })

test('프로젝트 뷰는 그 프로젝트 이슈 목록을 뷰 조건(priority)으로 부른다', async () => {
  const seen = emptySeen()
  const views = [view({ id: 3, name: '높음', query: 'priority=HIGH', projectId: 1, projectKey: 'CLA', projectName: 'CLA' })]
  renderScreen(<IssueListWidget params={{ savedViewId: 3 }} />, { handlers: viewHandlers(views, seen) })
  expect(await screen.findByText('뷰 결과 이슈')).toBeInTheDocument()
  expect(seen.project[0].searchParams.get('priority')).toBe('HIGH')
  expect(seen.me).toHaveLength(0)
})

test('모든 이슈 뷰는 /me/issues 를 project·priority 조건으로 부른다', async () => {
  const seen = emptySeen()
  const views = [view({ id: 7, name: 'CLA 높음', query: 'project=CLA&priority=HIGH' })]
  renderScreen(<IssueListWidget params={{ savedViewId: 7 }} />, { handlers: viewHandlers(views, seen) })
  expect(await screen.findByText('뷰 결과 이슈')).toBeInTheDocument()
  expect(seen.me[0].searchParams.get('project')).toBe('CLA')
  expect(seen.me[0].searchParams.get('priority')).toBe('HIGH')
  // 내 이슈 모드의 assignee=me 는 실리지 않는다.
  expect(seen.me[0].searchParams.get('assignee')).toBeNull()
})

test('조건 프로젝트가 모두 볼 수 없으면 /me/issues 를 부르지 않고 빈 결과', async () => {
  const seen = emptySeen()
  const views = [view({ id: 7, name: '남의 것', query: 'project=SECRET' })]
  renderScreen(<IssueListWidget params={{ savedViewId: 7 }} />, { handlers: viewHandlers(views, seen) })
  expect(await screen.findByTestId('issuelist-empty')).toBeInTheDocument()
  expect(seen.me).toHaveLength(0)
})

test('이름 필터 뷰는 선택지를 받은 뒤에만 /me/issues 를 부르고 선택지 표기로 보낸다', async () => {
  // 요청 도착 순서를 한 배열에 기록한다 — 선택지가 검색보다 먼저여야 한다.
  const order: string[] = []
  const seen = emptySeen()
  const views = [view({ id: 8, name: '버그만', query: 'label=bug' })]
  const handlers = [
    http.get(`${API}/me/issue-filter-options`, () => {
      order.push('options')
      // 주소의 토큰(bug)과 선택지 표기(Bug)가 다르다 — 해석 결과가 요청에 실려야 한다.
      return HttpResponse.json({ labels: [{ name: 'Bug', colorToken: null }], statuses: [], types: [], members: [] })
    }),
    http.get(`${API}/me/issues`, ({ request }) => {
      order.push('search')
      seen.me.push(new URL(request.url))
      return HttpResponse.json(one)
    }),
    // 먼저 놓인 핸들러가 이긴다 — 위 둘이 기본 핸들러를 덮는다.
    ...viewHandlers(views, seen),
  ]
  renderScreen(<IssueListWidget params={{ savedViewId: 8 }} />, { handlers })
  expect(await screen.findByText('뷰 결과 이슈')).toBeInTheDocument()
  expect(order[0]).toBe('options')
  expect(order).toContain('search')
  expect(seen.me.every((u) => u.searchParams.get('label') === 'Bug')).toBe(true)
})

test('결과 조회가 실패해 다시 시도하면 뷰 목록도 다시 받아 사라진 뷰는 「뷰를 찾을 수 없음」', async () => {
  let listCalls = 0
  let issueCalls = 0
  const views = [view({ id: 3, name: '높음', query: '', projectId: 1, projectKey: 'CLA', projectName: 'CLA' })]
  const handlers = [
    // 처음엔 뷰가 있고, 다시 받으면 프로젝트를 잃어 목록에서 빠져 있다.
    http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json(listCalls++ === 0 ? views : [])),
    http.get(`${API}/projects/CLA/issues`, () => {
      issueCalls++
      return new HttpResponse(null, { status: 403 })
    }),
  ]
  const { user } = renderScreen(<IssueListWidget params={{ savedViewId: 3 }} />, { handlers })
  expect(await screen.findByTestId('issuelist-error')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /다시 시도/ }))
  expect(await screen.findByText('뷰를 찾을 수 없음')).toBeInTheDocument()
  expect(listCalls).toBeGreaterThan(1)
  expect(issueCalls).toBeGreaterThan(0)
})

test('뷰 결과가 첫 쪽보다 더 있으면 건수에 +를 붙인다', async () => {
  const seen = emptySeen()
  const views = [view({ id: 7, name: 'CLA 높음', query: 'project=CLA' })]
  const handlers = [
    http.get(`${API}/me/issues`, () => HttpResponse.json({ ...one, hasMore: true, nextCursor: 'c' })),
    ...viewHandlers(views, seen),
  ]
  renderScreen(<IssueListWidget params={{ savedViewId: 7 }} />, { handlers })
  expect(await screen.findByTestId('issuelist-summary')).toHaveTextContent('총 1건+')
})

test('뷰가 목록에 없으면 「뷰를 찾을 수 없음」과 설정 안내', async () => {
  const seen = emptySeen()
  renderScreen(<IssueListWidget params={{ savedViewId: 99 }} />, { handlers: viewHandlers([], seen) })
  expect(await screen.findByText('뷰를 찾을 수 없음')).toBeInTheDocument()
  expect(screen.getByText('설정에서 다른 뷰를 고르세요')).toBeInTheDocument()
  expect(seen.me).toHaveLength(0)
  expect(seen.project).toHaveLength(0)
})

test('savedViewId 가 없으면 기존처럼 /me/issues(assignee=me) 를 부른다', async () => {
  const seen = emptySeen()
  renderScreen(<IssueListWidget params={{ assignee: 'me' }} />, { handlers: viewHandlers([], seen) })
  expect(await screen.findByText('뷰 결과 이슈')).toBeInTheDocument()
  expect(seen.me[0].searchParams.get('assignee')).toBe('me')
})

test('모든 이슈 뷰를 바꾸면 이전 뷰의 행을 새 뷰 결과로 보이지 않는다', async () => {
  const views = [
    view({ id: 7, name: '첫째', query: 'project=CLA' }),
    view({ id: 8, name: '둘째', query: 'project=CLA&priority=LOW' }),
  ]
  const row = (title: string) => ({ ...one, items: [{ ...one.items[0], title }] })
  const handlers = [
    http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json(views)),
    http.get(`${API}/projects`, () => HttpResponse.json(projectsPage(['CLA']))),
    http.get(`${API}/me/issues`, async ({ request }) => {
      if (new URL(request.url).searchParams.get('priority') === 'LOW') {
        await new Promise((r) => setTimeout(r, 300))
        return HttpResponse.json(row('둘째 뷰 이슈'))
      }
      return HttpResponse.json(row('첫째 뷰 이슈'))
    }),
  ]
  function Harness() {
    const [id, setId] = useState(7)
    return (
      <>
        <button type="button" onClick={() => setId(8)}>뷰 바꾸기</button>
        <IssueListWidget params={{ savedViewId: id }} />
      </>
    )
  }
  const { user } = renderScreen(<Harness />, { handlers })
  expect(await screen.findByText('첫째 뷰 이슈')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '뷰 바꾸기' }))
  // 새 결과가 오기 전에는 이전 뷰의 행이 남지 않는다.
  expect(screen.queryByText('첫째 뷰 이슈')).not.toBeInTheDocument()
  expect(await screen.findByText('둘째 뷰 이슈')).toBeInTheDocument()
})

test('모든 이슈 뷰를 바꾸면 새 뷰의 선택지가 오기 전에는 이전 뷰의 선택지로 이름을 풀어 검색하지 않는다', async () => {
  const views = [
    view({ id: 7, name: '첫째', query: 'project=CLA&label=bug' }),
    view({ id: 8, name: '둘째', query: 'project=XYZ&label=defect' }),
  ]
  // XYZ 선택지 응답을 우리가 풀 때까지 붙잡는다.
  const { promise: optionsGate, release } = gate()
  let released = false
  let xyzOptionsAsked = false
  const xyzSearches: { url: URL; afterRelease: boolean }[] = []
  const handlers = [
    http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json(views)),
    http.get(`${API}/projects`, () => HttpResponse.json(projectsPage(['CLA', 'XYZ']))),
    http.get(`${API}/me/issue-filter-options`, async ({ request }) => {
      if (new URL(request.url).searchParams.get('project') === 'XYZ') {
        xyzOptionsAsked = true
        await optionsGate
        return HttpResponse.json({ labels: [{ name: 'Defect', colorToken: null }], statuses: [], types: [], members: [] })
      }
      return HttpResponse.json({ labels: [{ name: 'Bug', colorToken: null }], statuses: [], types: [], members: [] })
    }),
    http.get(`${API}/me/issues`, ({ request }) => {
      const url = new URL(request.url)
      if (url.searchParams.get('project') === 'XYZ') {
        xyzSearches.push({ url, afterRelease: released })
        return HttpResponse.json({ ...one, items: [{ ...one.items[0], title: '둘째 뷰 이슈' }] })
      }
      return HttpResponse.json({ ...one, items: [{ ...one.items[0], title: '첫째 뷰 이슈' }] })
    }),
  ]
  function Harness() {
    const [id, setId] = useState(7)
    return (
      <>
        <button type="button" onClick={() => setId(8)}>뷰 바꾸기</button>
        <IssueListWidget params={{ savedViewId: id }} />
      </>
    )
  }
  const { user } = renderScreen(<Harness />, { handlers })
  expect(await screen.findByText('첫째 뷰 이슈')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '뷰 바꾸기' }))
  // XYZ 선택지 요청이 실제로 나간 뒤(새 뷰로 넘어간 뒤)에도 검색이 없어야 한다 — 고정 대기 대신 이 신호를 기다린다.
  // 이전 선택지(Bug)로 풀린 검색은 선택지 요청과 같은 렌더에서 나가므로 여기서 잡힌다.
  await waitFor(() => expect(xyzOptionsAsked).toBe(true))
  await nextFrames()
  expect(xyzSearches).toHaveLength(0)
  released = true
  release()
  expect(await screen.findByText('둘째 뷰 이슈')).toBeInTheDocument()
  // 새 선택지가 온 뒤의 검색만 나가고, 이름은 새 선택지 표기(Defect)로 풀린다.
  expect(xyzSearches.every((s) => s.afterRelease)).toBe(true)
  expect(xyzSearches.every((s) => s.url.searchParams.get('label') === 'Defect')).toBe(true)
})

test('필터 값이 잘못돼 400 이 나면 사유와 함께 설정에서 값을 바꾸라는 안내가 보인다 (WP-3126)', async () => {
  const handlers = [
    http.get(`${API}/me/issues`, () =>
      HttpResponse.json({ message: "상태 'DONEE' 은(는) 없는 값입니다" }, { status: 400 }),
    ),
  ]
  renderScreen(<IssueListWidget params={{ assignee: 'me', status: 'DONEE' }} />, { handlers })
  const box = await screen.findByTestId('issuelist-error')
  expect(box).toHaveTextContent('홈 위의 「편집」을 누른 뒤 위젯 머리의 톱니바퀴(설정)에서 값을 바꿔 주세요')
})

test('5xx 오류에는 설정 안내를 붙이지 않는다 (WP-3126)', async () => {
  const handlers = [http.get(`${API}/me/issues`, () => new HttpResponse(null, { status: 500 }))]
  renderScreen(<IssueListWidget params={{ assignee: 'me' }} />, { handlers })
  const box = await screen.findByTestId('issuelist-error')
  expect(box).not.toHaveTextContent('톱니바퀴')
})
