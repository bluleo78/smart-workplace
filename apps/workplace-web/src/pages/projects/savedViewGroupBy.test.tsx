// 저장 뷰 그룹 기준(#58·WP-472) — 화면 테스트(WP-980, WP-1002 에서 목록 화면(ProjectDetailPage)만 띄우게 바꿈).
// 우선순위 그룹 섹션 배치·빈 그룹 숨김, 서버 그룹 총계와 같은 필터로 센 요청(쿼리), 그룹 셀렉터 → URL,
// 뷰 저장 POST query 의 group 은 브라우저 없이 판정되므로 e2e/pages/projects/saved-view-group-by.spec.ts 에서 옮겼다(그 spec 은 모두 옮겨 지웠다).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { expect, test } from 'vitest'

import { issueListHandlers, recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { renderProjectScreen } from '@/test/kits/projects/projectDetailScreen'
import { SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'

import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'

const KEY = 'WP'

test('우선순위 그룹 목록 — 그룹 섹션별 행 배치 + 헤더 라벨 + 빈 그룹 숨김', async () => {
  const issues = [
    createIssue({ id: 1, number: 1, title: 'High one', priority: 'HIGH' }),
    createIssue({ id: 2, number: 2, title: 'Low one', priority: 'LOW' }),
  ]
  renderProjectScreen(`/projects/${KEY}?group=priority`, { handlers: issueListHandlers({ issues: () => createIssueSearchResponse(issues) }) })
  const high = await screen.findByTestId('list-group-HIGH')
  expect(within(high).getByTestId('issue-row-1')).toBeInTheDocument()
  expect(within(screen.getByTestId('list-group-LOW')).getByTestId('issue-row-2')).toBeInTheDocument()
  expect(high).toHaveTextContent('높음')
  expect(screen.queryByTestId('list-group-MID')).not.toBeInTheDocument()
})

// 첫 페이지엔 TODO 2건만 왔지만 서버 총계는 32 — 헤더 수는 불러온 행 수가 아니라 서버 그룹 총계(WP-472).
test('그룹 헤더 수는 서버 그룹 총계이고, 목록과 같은 필터로 요청한다 (WP-472)', async () => {
  const requests = recordRequests()
  const issues = [
    createIssue({ id: 1, number: 1, title: 'Todo one', status: 'TODO' }),
    createIssue({ id: 2, number: 2, title: 'Todo two', status: 'TODO' }),
  ]
  renderProjectScreen(`/projects/${KEY}?group=status&q=todo`, {
    handlers: [
      http.get(`/api/v1/projects/${KEY}/issues/group-counts`, () =>
        // 상태 그룹 총계는 프로젝트 상태(statusId)별 — 시드 「할 일」 id 1, 「완료」 id 3 (WP-808).
        HttpResponse.json({ groupBy: 'statusId', groups: [{ key: '1', count: 32 }, { key: '3', count: 3 }] }),
      ),
      ...issueListHandlers({ issues: () => createIssueSearchResponse(issues, 'c1') }),
    ],
  })
  // 헤더 수는 서버 총계가 온 뒤에만 그려진다(IssueListView headerCount) — 목록 캐시에서 행이 먼저 와도
  // 잠깐 행 수(2)로 찍히지 않는다(WP-1929 리뷰). 총계 스팬이 아예 없다가 32 로 뜨므로 이 단언이 그걸 함께 본다.
  expect(await screen.findByTestId('list-group-count-1')).toHaveTextContent(/^32$/)
  const counts = requests.last('GET', `/api/v1/projects/${KEY}/issues/group-counts`)!
  expect(counts.search.get('groupBy')).toBe('statusId')
  expect(counts.search.get('q')).toBe('todo')
  // 하위 태스크는 기본으로 보인다(WP-2346) — 숨김이 아니면 그룹 총계 요청에도 excludeSubtasks 가 없다.
  expect(counts.search.get('excludeSubtasks')).toBeNull()
  expect(counts.search.has('cursor')).toBe(false)
})

test('그룹 셀렉터 → URL group 동기화(view 유지), 「없음」은 group=none 을 명시한다 (#878)', async () => {
  const { user, location } = renderProjectScreen(`/projects/${KEY}?view=board`, { handlers: issueListHandlers({ issues: () => createIssueSearchResponse([]) }) })
  await user.click(await screen.findByTestId('group-by-trigger'))
  await user.click(await screen.findByTestId('group-by-assignee'))
  await waitFor(() => expect(location()).toMatch(/group=assignee/))
  expect(location()).toMatch(/view=board/)
  // 키를 지우면 사이클이 있는 프로젝트는 기본 사이클 그룹으로 돌아가므로 「없음」은 group=none 으로 남긴다.
  await waitFor(() => expect(screen.getByTestId('group-by-trigger')).toHaveTextContent('담당자'))
  await user.click(screen.getByTestId('group-by-trigger'))
  await user.click(await screen.findByTestId('group-by-none'))
  await waitFor(() => expect(location()).toMatch(/group=none/))
  expect(location()).not.toMatch(/group=assignee/)
})

test('group 설정 상태에서 뷰 저장 → POST query 에 group 이 실린다', async () => {
  const posts: { query: string; name: string }[] = []
  const { user } = renderProjectScreen(`/projects/${KEY}?group=assignee`, {
    handlers: [
      http.post(`/api/v1/projects/${KEY}/saved-views`, async ({ request }) => {
        const body = (await request.json()) as { query: string; name: string }
        posts.push(body)
        return HttpResponse.json(
          { id: 1, name: body.name, query: body.query, visibility: 'PRIVATE', ownerId: 1, mine: true, pinned: false, createdAt: '', updatedAt: '' },
          { status: 201 },
        )
      }),
      ...issueListHandlers({ issues: () => createIssueSearchResponse([]) }),
    ],
  })
  await user.click(await screen.findByTestId('save-view-button'))
  await user.click(await screen.findByTestId('save-view-name'))
  await user.paste('담당자 그룹')
  await user.click(screen.getByTestId('save-view-submit'))
  await waitFor(() => expect(posts).toHaveLength(1))
  expect(posts[0].query).toContain('group=assignee')
  expect(posts[0].name).toBe('담당자 그룹')
})

// WP-1929 리뷰 1 — 그룹 총계 요청이 실패(4xx/5xx·오프라인)해도 헤더 수가 영영 사라지지 않는다.
// 로딩 중에만 수를 비우고, 실패한 뒤에는 불러온 행 수로 남는다(IssueListView headerCount).
test('그룹 총계 요청이 실패하면 헤더 수는 불러온 행 수로 남는다 (WP-1929 리뷰)', async () => {
  const issues = [
    createIssue({ id: 1, number: 1, title: 'Todo one', status: 'TODO' }),
    createIssue({ id: 2, number: 2, title: 'Todo two', status: 'TODO' }),
  ]
  renderProjectScreen(`/projects/${KEY}?group=status`, {
    handlers: [
      http.get(`/api/v1/projects/${KEY}/issues/group-counts`, () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
      ...issueListHandlers({ issues: () => createIssueSearchResponse(issues) }),
    ],
  })
  // 로딩이 끝난 뒤(실패)에도 수는 그대로 뜬다 — 500 응답이라 서버 총계가 없으니 불러온 행 수 2.
  expect(await screen.findByTestId('list-group-count-1', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toHaveTextContent(/^2$/)
})

// WP-1929 리뷰 2 — 서버는 0건 그룹을 내려주지 않으므로, 낙관적 변경으로 새로 생긴 그룹(총계에 키가 없는 그룹)도
// 총계가 다시 올 때까지 수가 비면 안 된다 — 로드됐는데 키가 없으면 불러온 행 수로 대체한다.
test('총계가 로드됐는데 그룹 키가 없으면 헤더 수는 불러온 행 수다 (WP-1929 리뷰)', async () => {
  const issues = [
    createIssue({ id: 1, number: 1, title: 'Todo one', status: 'TODO' }),
    createIssue({ id: 2, number: 2, title: 'Todo two', status: 'TODO' }),
  ]
  renderProjectScreen(`/projects/${KEY}?group=status`, {
    handlers: [
      // 「할 일」(id 1) 키가 없는 총계 — 새 상태 그룹·낙관적 변경으로 생긴 그룹이 이 모양이다.
      http.get(`/api/v1/projects/${KEY}/issues/group-counts`, () =>
        HttpResponse.json({ groupBy: 'statusId', groups: [{ key: '3', count: 3 }] }),
      ),
      ...issueListHandlers({ issues: () => createIssueSearchResponse(issues) }),
    ],
  })
  expect(await screen.findByTestId('list-group-count-1', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toHaveTextContent(/^2$/)
})

// WP-1929 리뷰 3 — 필터·검색을 바꿀 때마다 헤더 수가 모두 사라졌다가 다시 뜨지 않는다(useIssueGroupCounts
// placeholderData) — 다음 총계가 올 때까지 이전 총계를 그대로 두고, 새 총계가 오면 값만 바꾼다.
test('필터를 바꿔도 이전 총계가 다음 총계가 올 때까지 남는다 (WP-1929 리뷰)', async () => {
  let releaseCounts: () => void = () => {}
  const secondCounts = new Promise<void>((r) => (releaseCounts = r))
  let countsRequests = 0
  let issueRequests = 0
  const issues = [
    createIssue({ id: 1, number: 1, title: 'Todo one', status: 'TODO' }),
    createIssue({ id: 2, number: 2, title: 'Todo two', status: 'TODO' }),
  ]
  const { user } = renderProjectScreen(`/projects/${KEY}?group=status&q=todo`, {
    handlers: [
      http.get(`/api/v1/projects/${KEY}/issues/group-counts`, async () => {
        countsRequests += 1
        const attempt = countsRequests
        // 첫 요청 이후(검색어 변경으로 갈아탄 총계 쿼리)는 전부 게이트에 묶어 — 그동안 이전 총계가 남아 있는지 본다.
        if (attempt >= 2) await secondCounts
        return HttpResponse.json({ groupBy: 'statusId', groups: [{ key: '1', count: attempt === 1 ? 32 : 7 }] })
      }),
      // 행도 함께 게이트에 묶는다 — 실제로는 목록·총계 쿼리가 같이 나가 이전 결과가 남아 있을 때 이전 총계를 보이기
      // 때문이다(headerCount 는 행이 이미 새 결과로 바뀌었는데 총계만 이전 필터 값이면 어긋나 보여 비운다,
      // WP-1929 리뷰 3차 nit 1). 행을 바꾸지 않아야 이 테스트가 겨냥한 「이전 총계 유지」 조건이 만들어진다.
      http.get(`/api/v1/projects/${KEY}/issues`, async () => {
        issueRequests += 1
        if (issueRequests >= 2) await secondCounts
        return HttpResponse.json(createIssueSearchResponse(issues) as never)
      }),
      ...issueListHandlers({ issues: () => createIssueSearchResponse(issues) }),
    ],
  })
  expect(await screen.findByTestId('list-group-count-1', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toHaveTextContent(/^32$/)

  // 검색어를 바꾸면 총계 쿼리 키가 바뀌어 새 요청이 나간다 — 그 응답이 오기 전에도 헤더 수는 32 로 남아 있어야 한다.
  await user.type(screen.getByPlaceholderText('제목·키'), 'x')
  await waitFor(() => expect(countsRequests).toBeGreaterThanOrEqual(2), { timeout: SCREEN_LOAD_TIMEOUT })
  expect(screen.getByTestId('list-group-count-1')).toHaveTextContent(/^32$/)

  releaseCounts()
  await waitFor(() => expect(screen.getByTestId('list-group-count-1')).toHaveTextContent(/^7$/), {
    timeout: SCREEN_LOAD_TIMEOUT,
  })
})
