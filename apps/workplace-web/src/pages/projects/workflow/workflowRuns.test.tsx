// 워크플로우 실행 보기 — 목록 | 그래프 | 이동 기록 세 칸(WP-2237). 글자 탭·노드 칩이 요청 쿼리로 가는지, 다음 쪽·줄 선택이 주소와 맞물리는지(WP-1991).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'

import { mkModel } from '@/test/kits/projects/workflowRunFixtures'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'

import { warmWorkflowGraph } from './graphWarm'
import { WorkflowRuns } from './WorkflowRuns'

// 예열(WP-2810) — 실제 dagre 를 돌리지 않고 어떤 원문으로 불렀는지만 본다(예열 자체는 graphWarm.test.ts).
vi.mock('./graphWarm', () => ({ warmWorkflowGraph: vi.fn() }))

const base = '/api/v1'

// jsdom 에는 ReactFlow 가 쓰는 DOMMatrixReadOnly 가 없다 — 상세 캔버스용 최소 스텁
beforeAll(() => {
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

/** 게시본·실행 버전 원문 — 시작 → a(작성) → b(검토) → end */
const YAML = `schema: genia/workflow@1
roles: {}
nodes:
  start: { type: start }
  a:
    type: agent_task
    name: 작성
    outcomes:
      done: { to: b }
  b:
    type: human_task
    name: 검토
    outcomes:
      ok: { to: end }
  end: { type: end }
start:
  - { when: { label: go }, to: a }
`
const kim = { id: 3, username: 'kim', name: '김', kind: 'HUMAN' as const }
const item = (runId: number, extra: object = {}) => ({
  runId, issueId: runId * 10, issueNumber: runId * 10, issueKey: 'WP-' + runId, title: '제목 ' + runId, status: 'WAITING', currentNode: 'b',
  currentNodeName: '검토', assignees: [kim], enteredAt: new Date(Date.now() - 3600_000).toISOString(),
  startedAt: '2026-11-20T00:00:00Z', versionNo: 2, ...extra,
})

/** id 1(WP-1) 실행 상세 응답 — 워크플로우 42 의 실행. */
const runDetailBody = () => ({
  run: {
    runId: 1, workflowId: 42, versionNo: 2, issueId: 10, issueNumber: 10, issueKey: 'WP-1', title: '제목 1', status: 'WAITING', revision: 1,
    currentNode: 'b', startedBy: kim, startedAt: '2026-11-20T00:00:00Z', endedAt: null, context: {},
  },
  nodeRuns: [],
  events: [],
  model: mkModel(),
})

/** 요청 URL 을 모으며 응답하는 공통 핸들러. */
function setup(
  respond: (url: URL) => object = () => ({ items: [item(1)], nextCursor: null }),
  opts: { activeVersionNo?: number | null; search?: string; counts?: object; countsFail?: boolean; model?: object } = {},
) {
  const urls: URL[] = []
  const screenRun = renderScreen(
    <WorkflowRuns workflowId={42} projectKey="WP" activeVersionNo={opts.activeVersionNo === undefined ? 2 : opts.activeVersionNo} canManage canRecover meId={1} runningCount={4} runningFailed={false} onRetryRunning={() => {}} />,
    {
      path: '/projects/WP/workflow?view=runs' + (opts.search ?? ''),
      handlers: [
        http.get(base + '/workflows/42/runs', ({ request }) => {
          const url = new URL(request.url)
          urls.push(url)
          return HttpResponse.json(respond(url))
        }),
        http.get(base + '/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: YAML, model: opts.model ?? mkModel() })),
        // id 1 만 상세가 있고 나머지는 404 — 열림 안내(WP-2053)와 없는 실행 분기를 함께 본다.
        http.get(base + '/workflow-runs/:id', ({ params }) => (params.id === '1'
          ? HttpResponse.json(runDetailBody())
          : HttpResponse.json({ code: 'NOT_FOUND', message: 'x' }, { status: 404 }))),
        http.get(base + '/workflows/42/run-counts', () => (opts.countsFail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(opts.counts ?? { counts: { b: 2 } }))),
      ],
    },
  )
  return { ...screenRun, urls }
}

// 사람 차례 줄은 칩 없이 메타 줄이 경고색(WP-2157). sr-only 로 상태 이름은 남긴다.
it('runsList_rowMetaAndWaitingTone', async () => {
  setup(() => ({ items: [item(1, { currentNodeName: '개발 질문 답변', assignees: [{ ...kim, name: '양동희' }] })], nextCursor: null }))
  const row = (await screen.findByText('제목 1')).closest('li')!
  expect(within(row).getByText('사람 차례')).toHaveClass('sr-only')
  const meta = within(row).getByText(/^WP-1 · 개발 질문 답변 · 양동희 · /)
  expect(meta).toHaveClass('text-warning-text')
})

// 담당이 비어 있는 실행(라벨·유형 시작 뒤 대기)은 메타에 「담당 없음」이 보인다(WP-2186).
it('runsList_emptyAssigneesShowsNoAssignee', async () => {
  setup(() => ({ items: [item(1, { currentNodeName: '개발 질문 답변', assignees: [] })], nextCursor: null }))
  const row = (await screen.findByText('제목 1')).closest('li')!
  expect(within(row).getByText(/^WP-1 · 개발 질문 답변 · 담당 없음 · /)).toBeVisible()
})

it('runsList_selectedRowHasLeftBar', async () => {
  setup(() => ({ items: [item(1), item(2)], nextCursor: null }), { search: '&run=1' })
  const sel = (await screen.findByRole('button', { name: /제목 1/ }))
  expect(sel).toHaveAttribute('aria-current', 'true')
  expect(sel).toHaveClass('border-primary')
  expect(screen.getByRole('button', { name: /제목 2/ })).not.toHaveAttribute('aria-current')
})

it('runsList_defaultActiveTabSendsActiveStatus', async () => {
  const { urls } = setup()
  await screen.findByText('제목 1')
  expect(urls[0].searchParams.get('status')).toBe('ACTIVE')
})

const byStatus = { RUNNING: 1, WAITING: 1, SUSPENDED: 0, COMPLETED: 1, CANCELED: 0 }

it('runsList_tabCountsFromByStatus', async () => {
  setup(undefined, { counts: { counts: {}, byStatus } })
  expect(await screen.findByRole('button', { name: '진행 중 2' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: '완료 1' })).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByRole('button', { name: '전체' })).toBeVisible()
})

it('runsList_completedTabSendsCompleted', async () => {
  const { user, urls } = setup(undefined, { counts: { counts: {}, byStatus } })
  await user.click(await screen.findByRole('button', { name: '완료 1' }))
  await waitFor(() => expect(urls.at(-1)!.searchParams.get('status')).toBe('COMPLETED'))
})

it('runsList_allTabSendsNoStatus', async () => {
  const { user, urls } = setup(undefined, { counts: { counts: {}, byStatus } })
  await user.click(await screen.findByRole('button', { name: '전체' }))
  await waitFor(() => expect(urls.at(-1)!.searchParams.has('status')).toBe(false))
})

// WP-2157 리뷰: 목록을 다시 불러오면 탭 숫자(run-counts)도 다시 읽는다.
it('runsListRetry_refetchesCountsToo', async () => {
  let listFail = true
  let countCalls = 0
  const { user } = setup(undefined, { counts: { counts: {}, byStatus } })
  server.use(
    http.get(base + '/workflows/42/runs', () => (listFail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ items: [item(1)], nextCursor: null }))),
    http.get(base + '/workflows/42/run-counts', () => {
      countCalls += 1
      return HttpResponse.json({ counts: {}, byStatus })
    }),
  )
  const retry = await screen.findByRole('button', { name: '다시 불러오기' })
  await waitFor(() => expect(countCalls).toBeGreaterThan(0))
  const before = countCalls
  listFail = false
  await user.click(retry)
  await waitFor(() => expect(countCalls).toBeGreaterThan(before))
})

// WP-2238: 실행 목록도 열어 둔 동안 30초 주기로 다시 읽어, 머리 「진행 중 N」과 함께 낡지 않는다.
it('runsList_pollsEvery30Seconds', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    let calls = 0
    setup(undefined, { counts: { counts: {}, byStatus } })
    server.use(http.get(base + '/workflows/42/runs', () => {
      calls += 1
      return HttpResponse.json({ items: [item(calls === 1 ? 1 : 7)], nextCursor: null })
    }))
    expect(await screen.findByText('제목 1')).toBeVisible()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await screen.findByText('제목 7')).toBeVisible()
  } finally {
    vi.useRealTimers()
  }
})

it('tabsWithoutCountsWhenCountsFail', async () => {
  setup(undefined, { countsFail: true })
  expect(await screen.findByText('제목 1')).toBeVisible()
  expect(screen.getByRole('button', { name: '진행 중' })).toBeVisible()
  expect(screen.getByRole('button', { name: '완료' })).toBeVisible()
})

// WP-2157 리뷰: 탭 숫자(run-counts) 조회가 실패하면 안내와 다시 불러오기를 보이고, 누르면 다시 조회한다.
it('countsFail_showsRetryAndRefetches', async () => {
  let calls = 0
  let fail = true
  const { user } = setup(undefined, { countsFail: true })
  server.use(http.get(base + '/workflows/42/run-counts', () => {
    calls += 1
    return fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ counts: {}, byStatus: { RUNNING: 2, WAITING: 0, SUSPENDED: 0, COMPLETED: 5, CANCELED: 0 } })
  }))
  const retry = await screen.findByRole('button', { name: '다시 불러오기' })
  const before = calls
  fail = false
  await user.click(retry)
  await waitFor(() => expect(calls).toBeGreaterThan(before))
  expect(await screen.findByRole('button', { name: '완료 5' })).toBeVisible()
})

it('runs_noFilterNoRuns_showsEmptyMessage', async () => {
  const { user } = setup(() => ({ items: [], nextCursor: null }))
  // 진행 중 탭에서는 「조건에 맞는…」, 전체 탭·필터 없음에서만 「아직…」.
  expect(await screen.findByText('조건에 맞는 실행이 없습니다')).toBeVisible()
  await user.click(screen.getByRole('button', { name: '전체' }))
  expect(await screen.findByText('아직 실행이 없습니다')).toBeVisible()
})

// WP-3114: counts 합계가 0(실행 자체가 없음)이면 글자 탭이 「진행 중」이어도 「아직 실행이 없습니다」 — 필터 결과 0건과 갈라 둔다.
it('runs_noRunsTotal_showsNoRunsCopyEvenWhenFiltered', async () => {
  const { user } = setup(() => ({ items: [], nextCursor: null }), {
    counts: { counts: {}, byStatus: { RUNNING: 0, WAITING: 0, SUSPENDED: 0, COMPLETED: 0, CANCELED: 0 } },
  })
  const empty = await screen.findByTestId('runs-empty')
  expect(within(empty).getByText('아직 실행이 없습니다')).toBeVisible()
  expect(within(empty).queryByText('조건에 맞는 실행이 없습니다')).toBeNull()
  // 「전체」 탭으로 바꿔도 실행은 0건이므로 같은 문구여야 한다.
  await user.click(screen.getByRole('button', { name: '전체' }))
  const allEmpty = await screen.findByTestId('runs-empty')
  expect(within(allEmpty).getByText('아직 실행이 없습니다')).toBeVisible()
  expect(within(allEmpty).queryByText('조건에 맞는 실행이 없습니다')).toBeNull()
})

// WP-3114: 실행은 있는데(합 7) 글자 탭 필터 결과만 없으면 「조건에 맞는 실행이 없습니다」.
it('runs_hasRunsButFilteredEmpty_showsNoMatchCopy', async () => {
  setup(() => ({ items: [], nextCursor: null }), {
    counts: { counts: {}, byStatus: { RUNNING: 2, WAITING: 0, SUSPENDED: 0, COMPLETED: 5, CANCELED: 0 } },
  })
  const empty = await screen.findByTestId('runs-empty')
  expect(within(empty).getByText('조건에 맞는 실행이 없습니다')).toBeVisible()
  expect(within(empty).queryByText('아직 실행이 없습니다')).toBeNull()
})

// WP-3114: counts 가 아직 오지 않으면(로딩) 합계를 모를 땐 지금 규칙(글자 탭)을 그대로 쓴다 — 필터 문구가 로딩 중에 달라지지 않는다.
it('runs_countsLoading_keepsTabBasedCopy', async () => {
  const hold = gate()
  onTestFinished(() => hold.release())
  setup(() => ({ items: [], nextCursor: null }))
  server.use(http.get(base + '/workflows/42/run-counts', async () => {
    await hold.promise
    return HttpResponse.json({ counts: {}, byStatus: { RUNNING: 2, WAITING: 0, SUSPENDED: 0, COMPLETED: 5, CANCELED: 0 } })
  }))
  const empty = await screen.findByTestId('runs-empty')
  expect(within(empty).getByText('조건에 맞는 실행이 없습니다')).toBeVisible()
  expect(within(empty).queryByText('아직 실행이 없습니다')).toBeNull()
})

it('runs_nextPage_appendsWithCursor', async () => {
  const { user, urls } = setup((url) => (url.searchParams.get('cursor') === 'c1'
    ? { items: [item(2)], nextCursor: null } : { items: [item(1)], nextCursor: 'c1' }))
  await screen.findByText(/^WP-1 · /)
  await user.click(screen.getByRole('button', { name: '더 보기' }))
  expect(await screen.findByText(/^WP-2 · /)).toBeVisible()
  expect(screen.getByText(/^WP-1 · /)).toBeVisible()
  expect(urls.at(-1)!.searchParams.get('cursor')).toBe('c1')
})

it('runs_selectRow_setsRunParam', async () => {
  const { user, location } = setup()
  await user.click((await screen.findByText(/^WP-1 · /)).closest('button')!)
  await waitFor(() => expect(location()).toContain('run=1'))
  expect(location()).toContain('view=runs')
  window.history.back()
  await waitFor(() => expect(location()).not.toContain('run='))
})

it('runs_selectRow_announcesOpenedDetail', async () => {
  const { user } = setup()
  const status = await screen.findByTestId('run-detail-status')
  await screen.findByText(/^WP-1 · /)
  expect(status).toHaveTextContent('')
  await user.click(screen.getByText(/^WP-1 · /).closest('button')!)
  await waitFor(() => expect(screen.getByTestId('run-detail-status')).toHaveTextContent('WP-1 실행 상세를 열었습니다'))
  const region = await screen.findByRole('region', { name: 'WP-1 제목 1' })
  const heading = within(region).getByRole('heading', { level: 2 })
  expect(heading.textContent).toBe('WP-1 제목 1')
})

it('runs_selectMissingRun_noOpenedStatus', async () => {
  const { user } = setup(() => ({ items: [item(2)], nextCursor: null }))
  await user.click((await screen.findByText(/^WP-2 · /)).closest('button')!)
  expect(await screen.findByText('실행을 찾을 수 없습니다')).toBeVisible()
  expect(screen.getByTestId('run-detail-status')).toHaveTextContent('')
})

// 다른 워크플로우의 실행이면 상세가 그 안내를 보이니 「열었습니다」를 알리지 않는다(WP-2053 최종 리뷰).
it('runs_selectOtherWorkflowRun_noOpenedStatus', async () => {
  const { user } = setup(() => ({ items: [item(3)], nextCursor: null }))
  const body = runDetailBody()
  server.use(http.get(base + '/workflow-runs/3', () => HttpResponse.json({ ...body, run: { ...body.run, runId: 3, workflowId: 99, issueKey: 'WP-3' } })))
  await user.click((await screen.findByText(/^WP-3 · /)).closest('button')!)
  expect(await screen.findByText('이 실행은 다른 워크플로우의 실행입니다')).toBeVisible()
  expect(screen.getByTestId('run-detail-status')).toHaveTextContent('')
})

it('runDetail_404_showsNotFound_keepsList', async () => {
  const screenRun = setup()
  server.use(http.get(base + '/workflow-runs/999', () => HttpResponse.json({ code: 'NOT_FOUND', message: 'x' }, { status: 404 })))
  window.history.replaceState(null, '', '/projects/WP/workflow?view=runs&run=999')
  window.dispatchEvent(new PopStateEvent('popstate'))
  expect(await screen.findByText('실행을 찾을 수 없습니다')).toBeVisible()
  expect(screen.getByText(/^WP-1 · /)).toBeVisible()
  void screenRun
})

// 줄은 점+sr-only 상태 이름과 메타 한 줄(이슈 키·노드·담당).
it('runsList_rowShowsStatusAndMeta', async () => {
  setup(() => ({ items: [item(1, { status: 'SUSPENDED' })], nextCursor: null }))
  const row = (await screen.findByText('제목 1')).closest('li')!
  expect(within(row).getByText('조치 필요')).toHaveClass('sr-only')
  expect(row).toHaveTextContent('WP-1 · 검토 · 김')
})

// WP-2237: 필터 팝오버·「그래프에 모아 보기」는 없다 — 목록 머리는 글자 탭(과 노드 칩)뿐.
it('runs_noFilterOrGraphButtons', async () => {
  setup()
  await screen.findByText('제목 1')
  expect(screen.queryByRole('button', { name: /^필터/ })).toBeNull()
  expect(screen.queryByRole('button', { name: '그래프에 모아 보기' })).toBeNull()
  expect(screen.queryByLabelText('상태')).toBeNull()
})

it('runs_noRunSelected_showsGuide', async () => {
  setup()
  await screen.findByText('제목 1')
  expect(screen.getByText('실행을 고르면 여기에 상세가 보입니다.')).toBeInTheDocument()
  expect(screen.queryByTestId('run-detail')).toBeNull()
})

// 서랍 「모두 보기」가 넘긴 ?node= — 칩 「노드: <이름>」과 「전체」 탭으로 열고, ✕ 로 거르기를 푼다(WP-2179·WP-2237).
it('runs_nodeChip_fromUrl_clearRemovesNode', async () => {
  const develop = { key: 'develop', type: 'agent_task', name: '개발', use: [], requires: [], outputs: [], outcomes: [], conditions: [] }
  const { user, urls, location } = setup(undefined, { search: '&node=develop', model: { ...mkModel(), nodes: [...mkModel().nodes, develop] } })
  expect(await screen.findByText('노드: 개발')).toBeVisible()
  expect(screen.getByRole('button', { name: '전체' })).toHaveAttribute('aria-pressed', 'true')
  await waitFor(() => expect(urls.at(-1)!.searchParams.get('node')).toBe('develop'))
  expect(urls.at(-1)!.searchParams.has('status')).toBe(false)
  const before = urls.length
  await user.click(screen.getByRole('button', { name: '노드 거르기 풀기' }))
  await waitFor(() => expect(location()).not.toContain('node='))
  await waitFor(() => expect(urls.length).toBeGreaterThan(before))
  expect(urls.at(-1)!.searchParams.has('node')).toBe(false)
  expect(screen.queryByText(/^노드:/)).toBeNull()
})

// 게시본에 없는 노드 키도 그 키로 거르고 칩은 키 글자로 보인다.
it('runs_nodeChip_unknownKey_showsKey', async () => {
  const { urls } = setup(undefined, { search: '&node=nope' })
  expect(await screen.findByText('노드: nope')).toBeVisible()
  expect(urls.every((u) => u.searchParams.get('node') === 'nope')).toBe(true)
})

it('runs_noNodeParam_noChip', async () => {
  setup()
  await screen.findByText('제목 1')
  expect(screen.queryByRole('button', { name: '노드 거르기 풀기' })).toBeNull()
})

// 줄을 고르면 run= 이 붙고, 좁은 폭의 「‹ 실행 목록」은 run 을 지운다(push — 뒤로 가기로 돌아온다).
it('runs_backToList_clearsRun', async () => {
  const { user, location } = setup()
  await user.click((await screen.findByText(/^WP-1 · /)).closest('button')!)
  await waitFor(() => expect(location()).toContain('run=1'))
  // 고르면 좁은 폭에서 목록 칸이 숨는다(넓은 폭은 보인다)
  expect(screen.getByTestId('runs-list-pane')).toHaveClass('hidden', '@3xl/runs:block')
  await user.click(await screen.findByRole('button', { name: '‹ 실행 목록' }))
  await waitFor(() => expect(location()).not.toContain('run='))
  expect(screen.getByText('실행을 고르면 여기에 상세가 보입니다.')).toBeInTheDocument()
  window.history.back()
  await waitFor(() => expect(location()).toContain('run=1'))
})

// 옛 주소(?runsView=graph)여도 모아 보기 없이 목록을 보인다.
it('runs_legacyRunsViewParam_showsList', async () => {
  setup(undefined, { search: '&runsView=graph' })
  expect(await screen.findByText('제목 1')).toBeVisible()
  expect(screen.queryByRole('button', { name: '그래프에 모아 보기' })).toBeNull()
})

// 게시본은 칩 이름과 그래프 예열(WP-2810)이 함께 쓴다 — 노드 거르기가 없어도 한 번 읽어 목록이 열려 있는 동안 배치를 데운다.
// WorkflowTab 이 같은 쿼리 키로 이미 읽었으면 캐시를 공유해 이 요청은 생기지 않는다(여기서는 단독 렌더라 한 번).
it('runs_publishedVersion_warmsGraphOnce', async () => {
  let versionCalls = 0
  vi.mocked(warmWorkflowGraph).mockClear()
  setup()
  server.use(http.get(base + '/workflows/42/versions/2', () => {
    versionCalls += 1
    return HttpResponse.json({ versionNo: 2, sourceYaml: YAML, model: mkModel() })
  }))
  await screen.findByText('제목 1')
  await waitFor(() => expect(warmWorkflowGraph).toHaveBeenCalledWith(YAML))
  expect(warmWorkflowGraph).toHaveBeenCalledTimes(1)
  expect(versionCalls).toBe(1)
})

// 노드 거르기(칩)와 예열이 같은 쿼리를 쓴다 — 요청은 한 번이다.
it('runs_nodeFilter_sharesVersionQueryWithWarm', async () => {
  let versionCalls = 0
  vi.mocked(warmWorkflowGraph).mockClear()
  setup(undefined, { search: '&node=b' })
  server.use(http.get(base + '/workflows/42/versions/2', () => {
    versionCalls += 1
    return HttpResponse.json({ versionNo: 2, sourceYaml: YAML, model: mkModel() })
  }))
  expect(await screen.findByText('노드: 검토')).toBeVisible()
  await waitFor(() => expect(warmWorkflowGraph).toHaveBeenCalledWith(YAML))
  expect(versionCalls).toBe(1)
})

// 게시본이 없으면(활성 버전 없음) 버전도 요청하지 않고 예열도 하지 않는다.
it('runs_noActiveVersion_noWarmNoVersionRequest', async () => {
  let versionCalls = 0
  vi.mocked(warmWorkflowGraph).mockClear()
  setup(undefined, { activeVersionNo: null })
  server.use(http.get(base + '/workflows/42/versions/:no', () => {
    versionCalls += 1
    return HttpResponse.json({ versionNo: 2, sourceYaml: YAML, model: mkModel() })
  }))
  await screen.findByText('제목 1')
  expect(versionCalls).toBe(0)
  expect(warmWorkflowGraph).not.toHaveBeenCalled()
})

/** 실행 2(WP-2) — 버전 3 에 걸린 실행. 버전 3 원문에는 실행 1 의 버전에 없는 노드 c(정리)가 있다. */
const YAML_V3 = YAML.replace('      ok: { to: end }', '      ok: { to: c }\n  c:\n    type: human_task\n    name: 정리\n    outcomes:\n      done: { to: end }')

// 실행을 바꾸면 상세를 새로 마운트한다(key=runId) — 바꾼 실행의 버전을 읽어 그 노드를 그리고, 캔버스 맞춤·조치 창 같은 화면 상태가 이어지지 않는다(WP-2237 리뷰).
it('runs_switchRun_remountsDetailWithNewVersion', async () => {
  const { user } = setup(() => ({ items: [item(1), item(2)], nextCursor: null }), { search: '&run=1' })
  const versionNos: string[] = []
  const body = runDetailBody()
  server.use(
    http.get(base + '/workflows/42/versions/:no', ({ params }) => {
      versionNos.push(String(params.no))
      return HttpResponse.json({ versionNo: Number(params.no), sourceYaml: params.no === '3' ? YAML_V3 : YAML, model: mkModel() })
    }),
    http.get(base + '/workflow-runs/2', () => HttpResponse.json({ ...body, run: { ...body.run, runId: 2, versionNo: 3, issueKey: 'WP-2', title: '제목 2' } })),
  )
  const canvasA = await screen.findByTestId('workflow-canvas')
  await waitFor(() => expect(canvasA.querySelector('.react-flow__node[data-id="b"]')).not.toBeNull())
  expect(canvasA.querySelector('.react-flow__node[data-id="c"]')).toBeNull()
  const detailA = screen.getByTestId('run-detail')

  await user.click(screen.getByRole('button', { name: /제목 2/ }))
  await waitFor(() => expect(versionNos).toContain('3'))
  await screen.findByRole('region', { name: 'WP-2 제목 2' })
  await waitFor(() => expect(screen.getByTestId('workflow-canvas').querySelector('.react-flow__node[data-id="c"]')).not.toBeNull())
  const detailB = screen.getByTestId('run-detail')
  expect(detailB).not.toBe(detailA)

  // 캐시된 실행 1 로 돌아가도(조회 대기 없이 곧바로 그려져도) 같은 상세를 이어 쓰지 않고 새로 마운트한다
  await user.click(screen.getByRole('button', { name: /제목 1/ }))
  await screen.findByRole('region', { name: 'WP-1 제목 1' })
  expect(screen.getByTestId('run-detail')).not.toBe(detailB)
})
