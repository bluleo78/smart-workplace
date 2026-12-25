// AI 위임 작업에서 이슈 상세를 닫고 돌아오면 열었던 행·에픽 머리(이슈별), 링크·맡은 일 칩(AI별)에 초점이 돌아오는지(WP-3344) — 페이지 테스트.
// 목록 → 상세 → 뒤로 가기는 라우트를 넘나들며 화면이 새로 마운트되는 흐름이라 App 전체(renderPage)를 띄운다.
// 클릭으로 처음 여는 lazy 라우트는 미리 불러 둔다(WP-1874).
import '@/pages/me/AiDelegatedTasksPage'
import '@/pages/projects/IssueDetailPage'

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { AiAgentStatus } from '@/api/aiAgents'
import { resetIssueOriginForTest } from '@/hooks/useIssueOrigin'
import { resetIssueReturnFocusForTest } from '@/pages/projects/hooks/useIssueReturnFocus'
import { stubFirstVisitSentinel } from '@/test/firstVisitSentinel'
import { settleHistory } from '@/test/history'
import { issueChatHandlers, issueDetailSubHandlers } from '@/test/kits/projects/issueDetailStubs'
import { projectScreen } from '@/test/kits/projects/projectScreens'
import { gate } from '@/test/loadErrorRetry'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import { mockResizableViewport } from '@/test/viewport'
import type { AgentWorkState, IssueResponse } from '@/types/issue'

import { createAiTaskCounts, minutesAgo } from '../../../e2e/factories/agentWork.factory'
import { createAiAgentsResponse, createAiAgentStatus, createAiAgentWork } from '../../../e2e/factories/aiAgent.factory'
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { GROUPED_ROWS } from '../../../e2e/fixtures/ai-tasks-groups'

// 데스크톱 폭에서 시작하고, 표 ↔ 카드 전환 테스트만 폭을 바꾼다.
const DESKTOP_WIDTH = 1280
const viewport = mockResizableViewport({ width: DESKTOP_WIDTH, height: 800, pointer: 'fine' })

const WP = createProject({ id: 1, key: 'WP', name: '팀 프로젝트', type: 'TEAM' })
const issue = (number: number, title: string) => createIssue({ id: number, number, projectKey: 'WP', title })
const FIRST = issue(1, '첫째 이슈')
const SECOND = issue(2, '둘째 이슈')
const THIRD = issue(3, '셋째 이슈')

/**
 * AI 위임 작업 화면과 상세를 함께 주는 API. db 를 바꾸면 다음 조회부터 반영되고, hold 가 있으면 목록 응답(이슈별·AI별)을 붙잡는다.
 * agents 는 AI별 보기(?view=agents)의 명단이다.
 */
function api(initial: IssueResponse[] = [FIRST, SECOND], agents: AiAgentStatus[] = []) {
  const db = { rows: initial, agents, hold: null as Promise<void> | null }
  /** 다음 페이지(cursor=p2) 행 — 비어 있으면 한 페이지로 끝난다. */
  const nextPage: IssueResponse[] = []
  /** 목록 요청 수 — 돌아온 화면이 다시 조회했는지 본다. */
  const seen = { list: 0 }
  // 상세를 여는 번호 — 2는 2페이지 테스트의 SECOND(처음 행에 없음), 412·420은 에픽 머리(420은 행 목록에 없음).
  const numbers = [...initial.map((i) => i.number), ...agents.flatMap((a) => a.works.map((w) => w.number)), 2, 412, 420]
  const details = [...new Set(numbers)].flatMap((n) =>
    issueDetailSubHandlers({ key: 'WP', number: n, detail: createIssueDetail({ summary: issue(n, `${n}번 이슈`) }) }),
  )
  const handlers = [
    http.get('/api/v1/me/ai-tasks', async ({ request }) => {
      seen.list += 1
      await db.hold
      if (new URL(request.url).searchParams.get('cursor')) return HttpResponse.json(createIssueSearchResponse(nextPage, null))
      return HttpResponse.json(createIssueSearchResponse(db.rows, nextPage.length ? 'p2' : null))
    }),
    http.get('/api/v1/me/ai-agents', async () => {
      await db.hold
      return HttpResponse.json(createAiAgentsResponse(db.agents))
    }),
    http.get('/api/v1/me/ai-tasks/counts', () => HttpResponse.json(createAiTaskCounts({ all: initial.length }))),
    ...details,
    ...projectScreen('WP', { project: WP }).handlers,
    http.get('/api/v1/projects', () => HttpResponse.json({ content: [WP], page: 0, size: 100, totalElements: 1, totalPages: 1 })),
    http.get('/api/v1/projects/:key/members', () => HttpResponse.json([])),
    http.get('/api/v1/me/saved-views', () => HttpResponse.json([])),
    http.get('/api/v1/me/issue-filter-options', () => HttpResponse.json({ labels: [], statuses: [], types: [], members: [] })),
  ]
  return { db, nextPage, seen, handlers }
}

type View = ReturnType<typeof renderPage>

/** 링크를 Enter 로 연다. */
async function openByEnter(view: View, link: HTMLElement) {
  link.focus()
  await view.user.keyboard('{Enter}')
  await settleHistory()
}

const detailShown = () => screen.findByTestId('issue-title-heading', {}, { timeout: PAGE_LOAD_TIMEOUT })

/** 팀 이슈 풀페이지가 뜬 뒤 Esc 로 닫는다. */
async function escapeFromDetail(view: View) {
  await detailShown()
  await view.user.keyboard('{Escape}')
  await settleHistory()
}

/** 상세가 뜬 뒤, 돌아온 화면이 옛 목록을 보이며 재조회하게 한다 — 캐시를 낡게 만들고 응답을 붙잡는다. 푸는 문을 돌려준다. */
async function holdNextFetch(view: View, db: ReturnType<typeof api>['db']) {
  await detailShown()
  const held = gate()
  db.hold = held.promise
  await view.queryClient.invalidateQueries({ refetchType: 'none' })
  return held
}

const findRow = (testId: string) => screen.findByTestId(testId, {}, { timeout: PAGE_LOAD_TIMEOUT })

/** 그 행(또는 에픽 머리)의 제목 링크 — 상태 배지 링크와 이름으로 가른다. */
const titleLink = (testId: string, title: string) => within(screen.getByTestId(testId)).getByRole('link', { name: title })

beforeEach(() => {
  resetIssueReturnFocusForTest()
  resetIssueOriginForTest()
  localStorage.clear()
})
afterEach(() => {
  viewport.setWidth(DESKTOP_WIDTH)
  vi.unstubAllGlobals()
})

describe('AI 위임 작업 이슈별 보기 — 상세를 닫은 뒤 초점 복귀', () => {
  test('Enter 로 연 행을 Esc 로 닫으면 그 제목 링크에 초점이 돌아온다', async () => {
    const { handlers } = api()
    const view = renderPage('/me/ai-tasks', { handlers })
    await findRow('ai-row-2')
    await openByEnter(view, titleLink('ai-row-2', '둘째 이슈'))
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(titleLink('ai-row-2', '둘째 이슈')))
  })

  test.each([
    ['에픽 행이 목록에 없는 묶음', 420, '알림 설정 화면'],
    ['에픽 행이 목록에 있는 묶음', 412, '결제 모듈 개편'],
  ])('%s의 머리 링크로 돌아온다', async (_name, number, title) => {
    const { handlers } = api(GROUPED_ROWS)
    const view = renderPage('/me/ai-tasks', { handlers })
    await findRow(`ai-epic-${number}`)
    await openByEnter(view, titleLink(`ai-epic-${number}`, title))
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(titleLink(`ai-epic-${number}`, title)))
  })

  test('나눠 붙이는 첫 40행 밖의 행도 재조회 없이 돌아온 화면에서 초점이 돌아온다', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => issue(i + 1, `이슈 ${i + 1}`))
    const { handlers, seen } = api(rows)
    const view = renderPage('/me/ai-tasks', { handlers })
    await findRow('ai-row-55')
    await openByEnter(view, titleLink('ai-row-55', '이슈 55'))
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(titleLink('ai-row-55', '이슈 55')))
    expect(seen.list).toBe(1)
  })

  // 창 렌더링(WP-3574) — 창 밖에 있는 행은 표에 고정을 부탁해 그리게 한 뒤 초점을 준다.
  test('150행에서 연 행이 창 밖으로 옮겨 가도 그 제목 링크로 돌아온다', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => issue(i + 1, `이슈 ${i + 1}`))
    const { handlers, db } = api(rows)
    const view = renderPage('/me/ai-tasks', { handlers })
    await findRow('ai-row-2')
    await openByEnter(view, titleLink('ai-row-2', '이슈 2'))
    await detailShown()
    db.rows = [...rows.filter((r) => r.number !== 2), rows[1]]
    view.queryClient.removeQueries({ queryKey: ['ai-tasks'] })
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(titleLink('ai-row-2', '이슈 2')))
  })

  test('돌아온 뒤 연 행만 목록에서 빠지면 다른 행은 남고 목록 영역에 초점이 간다', async () => {
    const { handlers, db } = api([FIRST, SECOND, THIRD])
    const view = renderPage('/me/ai-tasks', { handlers })
    await findRow('ai-row-2')
    await openByEnter(view, titleLink('ai-row-2', '둘째 이슈'))
    const held = await holdNextFetch(view, db)
    db.rows = [FIRST, THIRD]
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(titleLink('ai-row-2', '둘째 이슈')))
    await act(async () => held.release())
    await waitFor(() => expect(screen.queryByTestId('ai-row-2')).not.toBeInTheDocument())
    expect(screen.getByTestId('ai-row-1')).toBeInTheDocument()
    expect(screen.getByTestId('ai-row-3')).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-tasks-list')))
  })

  test('연 행이 하나뿐이었고 빠지면 빈 상태를 품은 목록 영역에 초점이 간다', async () => {
    const { handlers, db } = api([SECOND])
    const view = renderPage('/me/ai-tasks', { handlers })
    await findRow('ai-row-2')
    await openByEnter(view, titleLink('ai-row-2', '둘째 이슈'))
    const held = await holdNextFetch(view, db)
    db.rows = []
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(titleLink('ai-row-2', '둘째 이슈')))
    await act(async () => held.release())
    const empty = await screen.findByTestId('ai-row-empty')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-tasks-list')))
    expect(document.activeElement).toContainElement(empty)
  })

  test('캐시가 비어 첫 페이지만 돌아오면 이어 받아 2페이지 행에 초점이 돌아온다', async () => {
    const stopScrolling = stubFirstVisitSentinel()
    const { handlers, nextPage } = api([FIRST])
    nextPage.push(SECOND)
    const view = renderPage('/me/ai-tasks', { handlers })
    await findRow('ai-row-2')
    stopScrolling()
    await openByEnter(view, titleLink('ai-row-2', '둘째 이슈'))
    await detailShown()
    view.queryClient.removeQueries({ queryKey: ['ai-tasks'] })
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(titleLink('ai-row-2', '둘째 이슈')))
  })

  test('첫 조회 실패 뒤 다시 시도한 결과가 비어도 초점이 화면 안에 남는다', async () => {
    // jsdom 은 배치가 없어 모든 요소가 안 보이는 것으로 읽힌다 — 오류 안내가 다음 초점을 고를 수 있게 보이는 것으로 둔다.
    const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList)
    try {
      const { handlers } = api([])
      let failing = true
      const view = renderPage('/me/ai-tasks?state=DONE', {
        handlers: [
          http.get('/api/v1/me/ai-tasks', () => (failing ? HttpResponse.json({ message: 'x' }, { status: 500 }) : undefined)),
          ...handlers,
        ],
      })
      const retry = await findRow('ai-tasks-error-retry')
      failing = false
      retry.focus()
      await view.user.keyboard('{Enter}')
      await screen.findByTestId('ai-row-empty')
      // 빈 완료 목록에는 누를 것이 없어 본문의 첫 조작 요소(범위 단추)로 간다 — body 로 떨어지지 않는다.
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-scope-mine')))
    } finally {
      rects.mockRestore()
    }
  })
})

/** 한 AI 가 여러 일을 맡을 때의 일 하나 — minutes 가 클수록 오래돼 대표가 된다. */
const work = (number: number, minutes: number, state: AgentWorkState = 'WORKING') =>
  createAiAgentWork({ number, title: `${number}번 일`, state, stateChangedAt: minutesAgo(minutes) })

/** 일 하나를 맡은 AI — 시작이 이를수록(minutes 가 클수록) 명단 위에 선다. */
const agent = (id: number, number: number, state: AgentWorkState = 'WORKING', minutes = 5) =>
  createAiAgentStatus(id, `AI ${id}`, { works: [work(number, minutes, state)] })

/** 「지금 하는 일」의 링크. */
const leadLink = (agentId: number) => within(screen.getByTestId(`ai-agent-${agentId}-lead`)).getByRole('link')
/** 「맡은 일」의 칩 링크. */
const workChip = (agentId: number, number: number) => screen.getByTestId(`ai-agent-${agentId}-work-WP-${number}`)

/** AI별 보기를 띄우고 그 AI 의 줄이 그려질 때까지 기다린다. */
async function renderAgents(handlers: ReturnType<typeof api>['handlers'], agentId: number, query = '') {
  const view = renderPage(`/me/ai-tasks?view=agents${query}`, { handlers })
  await findRow(`ai-agent-${agentId}`)
  return view
}

describe('AI 위임 작업 AI별 보기 — 상세를 닫은 뒤 초점 복귀', () => {
  test('「지금 하는 일」 링크로 열고 닫으면 같은 링크로 돌아온다', async () => {
    const { handlers } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    await openByEnter(view, leadLink(7))
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(leadLink(7)))
  })

  // 같은 이슈가 「지금 하는 일」에도 보인다 — 연 자리를 가리지 못하면 DOM 에서 앞선 그 링크로 간다.
  test.each<[string, AgentWorkState]>([
    ['작업 중', 'WORKING'],
    ['기다림', 'WAITING'],
  ])('%s 칩으로 열고 닫으면 그 칩으로 돌아온다', async (_name, state) => {
    const { handlers } = api([], [agent(7, 1, state)])
    const view = await renderAgents(handlers, 7)
    await openByEnter(view, workChip(7, 1))
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(workChip(7, 1)))
  })

  test('답변 필요 칩은 챗 서랍과 상세를 차례로 닫으면 그 칩으로 돌아온다', async () => {
    const { handlers } = api([], [agent(7, 1, 'INPUT_REQUIRED')])
    const chat = issueChatHandlers({ number: 1, thread: { threadId: 11, recentMessages: [] } })
    const view = await renderAgents([...handlers, ...chat], 7)
    await openByEnter(view, workChip(7, 1))
    await screen.findByTestId('issue-chat-drawer', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(view.location()).toBe('/projects/WP/issues/1?chat=1')
    // 첫 Esc 는 서랍만 닫는다.
    await view.user.keyboard('{Escape}')
    await settleHistory()
    await waitFor(() => expect(screen.queryByTestId('issue-chat-drawer')).not.toBeInTheDocument())
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(workChip(7, 1)))
  })

  test.each([
    ['「지금 하는 일」 링크', leadLink],
    ['맡은 일 칩', (id: number) => workChip(id, 1)],
  ])('두 AI 가 같은 이슈를 맡으면 둘째 AI 의 %s로 돌아온다', async (_name, target) => {
    const { handlers } = api([], [agent(7, 1, 'WORKING', 30), agent(8, 1, 'WORKING', 5)])
    const view = await renderAgents(handlers, 8)
    expect(screen.getByTestId('ai-agent-7').compareDocumentPosition(screen.getByTestId('ai-agent-8'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    await openByEnter(view, target(8))
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(target(8)))
  })

  test('돌아온 뒤 연 이슈만 빠지면 다른 AI 의 일은 남고 목록 영역에 초점이 간다', async () => {
    const { handlers, db } = api([], [agent(7, 2, 'WORKING', 30), agent(8, 1)])
    const view = await renderAgents(handlers, 7)
    await openByEnter(view, leadLink(7))
    const held = await holdNextFetch(view, db)
    db.agents = [createAiAgentStatus(7, 'AI 7'), agent(8, 1)]
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(leadLink(7)))
    await act(async () => held.release())
    await waitFor(() => expect(screen.queryByTestId('ai-agent-7-work-WP-2')).not.toBeInTheDocument())
    expect(workChip(8, 1)).toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-agents-list')))
  })

  test('돌아온 뒤 「지금 하는 일」이 다른 이슈로 바뀌면 그 링크에 남지 않고 열었던 이슈의 칩으로 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    await openByEnter(view, leadLink(7))
    const held = await holdNextFetch(view, db)
    // 상태가 같으면 가장 오래 있은 작업이 대표가 된다(lib/aiRoster).
    db.agents = [createAiAgentStatus(7, 'AI 7', { works: [work(2, 60), work(1, 30)] })]
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(leadLink(7)))
    await act(async () => held.release())
    await waitFor(() => expect(leadLink(7)).toHaveTextContent('2번 일'))
    await waitFor(() => expect(document.activeElement).toBe(workChip(7, 1)))
  })

  test('상세를 열지 않은 평소에는 「지금 하는 일」이 다른 이슈로 바뀌어도 초점이 그 링크에 남는다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    act(() => leadLink(7).focus())
    db.agents = [createAiAgentStatus(7, 'AI 7', { works: [work(2, 60), work(1, 30)] })]
    await act(async () => void (await view.queryClient.invalidateQueries()))
    await waitFor(() => expect(leadLink(7)).toHaveTextContent('2번 일'))
    expect(document.activeElement).toBe(leadLink(7))
  })

  test('명단이 비면 빈 상태를 품은 목록 영역에 초점이 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    await openByEnter(view, leadLink(7))
    const held = await holdNextFetch(view, db)
    db.agents = []
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(leadLink(7)))
    await act(async () => held.release())
    const empty = await screen.findByTestId('ai-agents-empty')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-agents-list')))
    expect(document.activeElement).toContainElement(empty)
  })
})

describe('AI 위임 작업 AI별 보기 — 평소 갱신에서 초점 유지', () => {
  /** 30초 갱신처럼 명단을 다시 받는다. */
  async function refresh(view: View, db: ReturnType<typeof api>['db'], agents: AiAgentStatus[]) {
    db.agents = agents
    await act(async () => void (await view.queryClient.invalidateQueries()))
  }

  // 30초 갱신으로 상태가 바뀌면 칩의 모양만 바뀌어야 한다 — 링크가 새로 만들어지면 초점이 body 로 떨어진다(WP-3423).
  test.each<[string, AgentWorkState, AgentWorkState]>([
    ['작업 중 → 기다림', 'WORKING', 'WAITING'],
    ['기다림 → 작업 중', 'WAITING', 'WORKING'],
    ['작업 중 → 차단됨', 'WORKING', 'BLOCKED'],
    ['작업 중 → 답변 필요', 'WORKING', 'INPUT_REQUIRED'],
  ])('칩의 상태가 %s 으로 바뀌어도 같은 칩에 초점이 남는다', async (_name, before, after) => {
    const { handlers, db } = api([], [agent(7, 1, before)])
    const view = await renderAgents(handlers, 7)
    const chip = workChip(7, 1)
    const oldClass = chip.className
    act(() => chip.focus())
    await refresh(view, db, [agent(7, 1, after)])
    await waitFor(() => expect(workChip(7, 1).className).not.toBe(oldClass))
    expect(workChip(7, 1)).toBe(chip)
    expect(document.activeElement).toBe(chip)
  })

  test('마지막 일이 끝나면 그 AI 의 행에 초점이 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    act(() => leadLink(7).focus())
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7')])
    await waitFor(() => expect(screen.queryByTestId('ai-agent-7-work-WP-1')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-agent-7')))
  })

  test('초점 둔 칩만 빠지면 같은 AI 의 「지금 하는 일」로 간다', async () => {
    const two = createAiAgentStatus(7, 'AI 7', { works: [work(1, 60), work(2, 30)] })
    const { handlers, db } = api([], [two])
    const view = await renderAgents(handlers, 7)
    act(() => workChip(7, 2).focus())
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7', { works: [work(1, 60)] })])
    await waitFor(() => expect(screen.queryByTestId('ai-agent-7-work-WP-2')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(leadLink(7)))
  })

  test('상태 필터에서 AI 가 빠지면 같은 자리의 AI 로 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1, 'WORKING', 30), agent(8, 2)])
    const view = await renderAgents(handlers, 7, '&roster=working')
    act(() => leadLink(7).focus())
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7'), agent(8, 2)])
    await waitFor(() => expect(screen.queryByTestId('ai-agent-7')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(leadLink(8)))
  })

  test('필터 결과가 비면 목록 영역으로 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7, '&roster=working')
    act(() => leadLink(7).focus())
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7')])
    const empty = await screen.findByTestId('ai-agents-empty')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-agents-list')))
    expect(document.activeElement).toContainElement(empty)
  })

  test('돌아온 뒤 휠을 굴리고 나서 일이 끝나도 그 AI 의 행에 초점이 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    await openByEnter(view, leadLink(7))
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(leadLink(7)))
    // 휠을 굴리면 상세에서 돌아온 초점 관리가 끝난다 — 그 뒤는 평소 갱신의 구조가 맡는다.
    fireEvent.wheel(document.body)
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7')])
    await waitFor(() => expect(screen.queryByTestId('ai-agent-7-work-WP-1')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-agent-7')))
  })

  test('초점이 목록 밖에 있으면 옮기지 않는다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    act(() => leadLink(7).focus())
    const scope = screen.getByTestId('ai-scope-mine')
    act(() => scope.focus())
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7')])
    await waitFor(() => expect(screen.queryByTestId('ai-agent-7-work-WP-1')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(scope)
  })

  test('빈 곳을 눌러 떠났으면 그 뒤 갱신이 초점을 끌어오지 않는다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    act(() => leadLink(7).focus())
    await view.user.click(document.body)
    expect(document.activeElement).toBe(document.body)
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7')])
    await waitFor(() => expect(screen.queryByTestId('ai-agent-7-work-WP-1')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(document.body)
  })

  // 터치로 굴리면 pointerdown 만 오고 초점은 링크에 남는다 — 누른 것만으로 잊으면 안 된다.
  test('초점을 둔 채 다른 곳을 눌러 굴린 뒤에 일이 끝나도 그 AI 의 행에 초점이 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    act(() => leadLink(7).focus())
    fireEvent.pointerDown(screen.getByTestId('ai-agents-list'))
    expect(document.activeElement).toBe(leadLink(7))
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7')])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-agent-7')))
  })

  test('다른 창에 다녀온 뒤에 일이 끝나도 그 AI 의 행에 초점이 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    act(() => leadLink(7).focus())
    // 창이 초점을 잃으면 activeElement 는 그대로인 채 focusout 만 온다.
    await act(async () => void leadLink(7).dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7')])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-agent-7')))
  })

  test.each([
    ['「지금 하는 일」 링크', () => leadLink(8)],
    ['둘째 칩', () => workChip(8, 3)],
  ])('화면 폭이 바뀌어 표와 카드가 바뀌면 갱신을 기다리지 않고 같은 %s로 간다', async (_name, target) => {
    const two = createAiAgentStatus(8, 'AI 8', { works: [work(2, 20), work(3, 10)] })
    const { handlers } = api([], [agent(7, 1, 'WORKING', 30), two])
    await renderAgents(handlers, 8)
    const inTable = target()
    act(() => inTable.focus())
    act(() => viewport.setWidth(390))
    expect(inTable).not.toBeInTheDocument()
    expect(document.activeElement).toBe(target())
    const inCard = target()
    act(() => viewport.setWidth(DESKTOP_WIDTH))
    expect(inCard).not.toBeInTheDocument()
    expect(document.activeElement).toBe(target())
  })

  test('초점 둔 링크를 다시 눌러 새 탭으로 연 뒤에 일이 끝나도 그 AI 의 행에 초점이 간다', async () => {
    const { handlers, db } = api([], [agent(7, 1)])
    const view = await renderAgents(handlers, 7)
    act(() => leadLink(7).focus())
    // 이미 초점인 링크를 누르면 focusin 이 다시 오지 않는다 — 잊으면 이 뒤로 구하지 못한다.
    fireEvent.pointerDown(leadLink(7))
    await refresh(view, db, [createAiAgentStatus(7, 'AI 7')])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('ai-agent-7')))
  })
})
