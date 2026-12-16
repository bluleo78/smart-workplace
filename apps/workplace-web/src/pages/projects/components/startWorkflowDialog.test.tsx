// 「워크플로우 시작」 창(WP-2912) — start-options 기본값 채움, 워크플로우·단계 바꾸기, 일반 구성원 managerOnly 제외, 후보 없음, payload, 오류 문구·409 를 본다.
// 서버 계산(start-options)은 응답 그대로 따르므로 여기는 창이 그 값을 화면·payload 로 옮기는 결과만 확인한다.
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { useIssueWorkflow } from '@/lib/workflow'
import { renderScreen } from '@/test/renderScreen'

import { StartWorkflowDialog } from './StartWorkflowDialog'

const API = '/api/v1'
const user = (id: number, name: string, kind: 'HUMAN' | 'AGENT' = 'HUMAN') => ({ id, username: name, name, kind })
const wf = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, enabled: true, activeVersionNo: 1, draftChanged: false, manualStart: true, assignedStart: false, ...extra,
})
const node = (key: string, name: string, candidates: ReturnType<typeof user>[], extra: Record<string, unknown> = {}) => ({
  key, name, type: 'task', roleKey: 'dev', managerOnly: false, candidates, ...extra,
})
const kim = user(11, '김개발')
const lee = user(12, '이개발')
const park = user(13, '박리뷰')

/** wf 3 — 개발(김·이)·리뷰(박, 관리자 전용). 기본은 개발·김 */
const options3 = (manager = true, overrides: Record<string, unknown> = {}) => ({
  workflowId: 3,
  manager,
  nodes: [node('dev', '개발', [kim, lee]), node('review', '리뷰', [park], { managerOnly: true })],
  defaultNode: 'dev',
  defaultAssigneeIds: [11],
  ...overrides,
})
/** wf 4 — 단계 하나(설계, 최 한 명). */
const options4 = { workflowId: 4, manager: true, nodes: [node('design', '설계', [user(21, '최설계')])], defaultNode: 'design', defaultAssigneeIds: [21] }

interface Posted { workflowId: number; startNode?: string; assigneeIds?: number[] }

function setup({ options = {}, members = [], startHandler, onOpenChange = vi.fn(), list = [wf(3, 'AI 개발 흐름'), wf(4, '설계 흐름')] }: {
  options?: Record<number, unknown>
  members?: unknown[]
  startHandler?: RequestHandler
  onOpenChange?: (o: boolean) => void
  list?: unknown[]
} = {}) {
  const posted: Posted[] = []
  const requested: string[] = []
  const handlers: RequestHandler[] = [
    http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(list)),
    http.get(`${API}/issues/7/workflow/start-options`, ({ request }) => {
      const id = Number(new URL(request.url).searchParams.get('workflowId'))
      requested.push(String(id))
      const body = options[id] ?? (id === 3 ? options3() : options4)
      return HttpResponse.json(body)
    }),
    // 담당 후보의 에이전트 그룹을 덧붙이려고 읽는 프로젝트 구성원(WP-2918)
    http.get(`${API}/projects/WP/members`, () => HttpResponse.json(members)),
    startHandler ??
      http.post(`${API}/issues/7/workflow/start`, async ({ request }) => {
        posted.push((await request.json()) as Posted)
        return HttpResponse.json({})
      }),
  ]
  function Host() {
    const [open, setOpen] = useState(true) // 창은 열린 동안만 마운트한다(카드의 StartAction 과 같다)
    const view = useIssueWorkflow(7)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>다시 열기</button>
        <span data-testid="run-id">{String(view.data?.runId ?? 'none')}</span>
        {open && <StartWorkflowDialog onOpenChange={(o) => { setOpen(o); onOpenChange(o) }} issueId={7} projectKey="WP" projectId={9} />}
      </>
    )
  }
  const extra = [http.get(`${API}/issues/7/workflow`, () => HttpResponse.json({ runId: null, status: null, revision: 0, path: [], outcomes: [], remainingNodeKeys: [], context: {} }))]
  const utils = renderScreen(<Host />, { handlers: [...extra, ...handlers] })
  return { ...utils, posted, requested, onOpenChange }
}

const trigger = (id: string) => screen.findByTestId(id)
/** 선택 칸을 열어 이름으로 고른다 */
async function pick(u: ReturnType<typeof setup>['user'], testId: string, name: string) {
  await u.click(await trigger(testId))
  await u.click(await screen.findByRole('option', { name }))
}
const shown = (testId: string) => screen.getByTestId(testId)

describe('StartWorkflowDialog', () => {
  // WP-2918 — 담당 칸을 열면 후보가 사람 → AI · 그룹 → AI · 그룹 없음 구역 머리 순서로 나뉜다.
  test('담당 칸을 열면 후보가 사람 → AI · 그룹 → AI · 그룹 없음 구역으로 나뉜다', async () => {
    const bot = user(31, '리뷰봇', 'AGENT')
    const free = user(32, '자유봇', 'AGENT')
    const group = { id: 5, name: '검수팀', sortOrder: 0 }
    const { user: u } = setup({
      options: { 3: options3(true, { nodes: [node('dev', '개발', [free, bot, kim])], defaultAssigneeIds: [11] }) },
      members: [
        { userId: 11, username: '김개발', name: '김개발', kind: 'HUMAN' },
        { userId: 31, username: 'rbot', name: '리뷰봇', kind: 'AGENT', agentGroup: group },
        { userId: 32, username: 'fbot', name: '자유봇', kind: 'AGENT', agentGroup: null },
      ],
    })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await u.click(shown('start-assignee-select'))
    await waitFor(() =>
      expect(screen.getAllByTestId(/^assignee-section-/).map((e) => e.textContent)).toEqual(['사람', 'AI · 검수팀', 'AI · 그룹 없음']),
    )
  })

  test('열면 첫 워크플로우의 기본 단계·담당이 채워지고 payload 로 시작한다', async () => {
    const { user: u, posted, onOpenChange } = setup()
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    expect(shown('start-workflow-select')).toHaveTextContent('AI 개발 흐름')
    expect(shown('start-assignee-select')).toHaveTextContent('김개발')
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [11] }]))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  test('워크플로우를 바꾸면 단계·담당이 그 정의의 기본값으로 다시 채워진다', async () => {
    const { user: u, posted } = setup()
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await pick(u, 'start-workflow-select', '설계 흐름')
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('설계'))
    expect(shown('start-assignee-select')).toHaveTextContent('최설계')
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 4, startNode: 'design', assigneeIds: [21] }]))
  })

  // WP-2912 리뷰 후속 — 규칙 시작과 같은 기본값을 그대로 두면 「직접 고른 시작」 검사를 타지 않게 단계·담당을 빼고 보낸다.
  test('서버가 ruleStart 라 하고 기본값을 그대로 두면 workflowId 만 보낸다', async () => {
    const { user: u, posted } = setup({ options: { 3: options3(true, { ruleStart: true }) } })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3 }]))
  })

  test('ruleStart 기본값이 창을 연 사이 바뀌었으면 보내지 않고 새 기본값과 안내를 보인다', async () => {
    let body: Record<string, unknown> = options3(true, { ruleStart: true })
    const { user: u, posted } = setup()
    const { server } = await import('@/test/msw/server')
    server.use(http.get(`${API}/issues/7/workflow/start-options`, () => HttpResponse.json(body)))
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    // 다른 사람이 이슈 담당을 바꿔 규칙 기본 담당이 이개발이 됐다.
    body = options3(true, { ruleStart: true, defaultAssigneeIds: [12] })
    await u.click(shown('start-workflow-submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent('시작 기본값이 바뀌었어요')
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('이개발'))
    expect(posted).toEqual([])
    // 다시 누르면 새 기본값 그대로라 인자 없이 시작한다.
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3 }]))
  })

  test('ruleStart 여도 담당을 바꾸면 고른 단계·담당을 보낸다', async () => {
    const { user: u, posted } = setup({ options: { 3: options3(true, { ruleStart: true }) } })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await pick(u, 'start-assignee-select', '이개발')
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [12] }]))
  })

  test('단계를 바꾸면 담당은 그 단계 후보의 첫 사람이 된다', async () => {
    const { user: u, posted } = setup()
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await pick(u, 'start-node-select', '리뷰')
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('박리뷰'))
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'review', assigneeIds: [13] }]))
  })

  test('담당 칸을 직접 고르면 그 사람으로 시작한다', async () => {
    const { user: u, posted } = setup()
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await pick(u, 'start-assignee-select', '이개발')
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [12] }]))
  })

  test('관리자는 managerOnly 단계까지 모두 보고, 일반 구성원은 뺀다', async () => {
    const admin = setup()
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    await admin.user.click(shown('start-node-select'))
    expect(await screen.findByRole('option', { name: '리뷰' })).toBeInTheDocument()
    admin.unmount()

    const member = setup({ options: { 3: options3(false) } })
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    await member.user.click(shown('start-node-select'))
    expect(await screen.findByRole('option', { name: '개발' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '리뷰' })).not.toBeInTheDocument()
  })

  test('일반 구성원인데 defaultNode 가 managerOnly 라 빠지면 첫 허용 단계로 시작한다', async () => {
    const options = options3(false, {
      nodes: [node('review', '리뷰', [park], { managerOnly: true }), node('dev', '개발', [kim, lee])],
      defaultNode: 'review',
      defaultAssigneeIds: [13],
    })
    const { posted, user: u } = setup({ options: { 3: options } })
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    expect(shown('start-assignee-select')).toHaveTextContent('김개발')
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [11] }]))
  })

  test('후보가 없는 단계는 담당 칸이 「담당 없음」이고 시작이 비활성이다', async () => {
    const options = options3(true, { nodes: [node('dev', '개발', [])], defaultAssigneeIds: [] })
    setup({ options: { 3: options } })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('담당 없음'))
    expect(shown('start-assignee-select')).toBeDisabled()
    expect(shown('start-workflow-submit')).toBeDisabled()
  })

  test('기본 담당이 빈 대기열 기본값이면 담당 없이 시작할 수 있다(assigneeIds 생략)', async () => {
    const { user: u, posted } = setup({ options: { 3: options3(true, { defaultAssigneeIds: [] }) } })
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    expect(shown('start-assignee-select')).not.toHaveTextContent('담당 없음')
    expect(shown('start-assignee-select')).not.toBeDisabled()
    expect(shown('start-workflow-submit')).toBeEnabled()
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev' }]))
  })

  test('닫았다 다시 열면 옛 선택이 남지 않고 기본값으로 돌아온다', async () => {
    const { user: u } = setup()
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await pick(u, 'start-assignee-select', '이개발')
    expect(shown('start-assignee-select')).toHaveTextContent('이개발')
    await u.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await u.click(screen.getByRole('button', { name: '다시 열기' }))
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    expect(shown('start-workflow-select')).toHaveTextContent('AI 개발 흐름')
  })

  test('단계를 바꿨다가 기본 단계로 되돌리면 서버 기본 담당(빈 대기열)이 아니라 그 단계 후보 첫 사람이다', async () => {
    const { user: u, posted } = setup({ options: { 3: options3(true, { defaultAssigneeIds: [] }) } })
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    // 처음에는 서버 기본(빈 대기열) 그대로 — 담당 칸이 비어 있다.
    expect(shown('start-assignee-select')).not.toHaveTextContent('김개발')
    await pick(u, 'start-node-select', '리뷰')
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('박리뷰'))
    await pick(u, 'start-node-select', '개발')
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [11] }]))
  })

  test('고른 담당이 다시 읽은 후보에 없으면 버리고 기본 담당 규칙으로 돌아간다', async () => {
    let body: Record<string, unknown> = options3()
    const { user: u, posted, queryClient } = setup()
    const { server } = await import('@/test/msw/server')
    server.use(http.get(`${API}/issues/7/workflow/start-options`, () => HttpResponse.json(body)))
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await pick(u, 'start-assignee-select', '이개발')
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('이개발'))
    // 다시 읽은 목록에는 이개발이 없고 기본 담당도 비었다 — 보이는 값과 보내는 값이 같아야 한다(대기열).
    body = options3(true, { nodes: [node('dev', '개발', [kim])], defaultAssigneeIds: [] })
    await queryClient.invalidateQueries()
    await waitFor(() => expect(shown('start-assignee-select')).not.toHaveTextContent('이개발'))
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev' }]))
  })

  test('기본 담당이 여럿이면 그대로 시작할 때 모두 보내고 「외 N명」을 보인다, 담당을 바꾸면 그 한 명만', async () => {
    const opts = { 3: options3(true, { defaultAssigneeIds: [11, 12] }) }
    const a = setup({ options: opts })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    expect(await screen.findByText('외 1명')).toBeInTheDocument()
    await a.user.click(shown('start-workflow-submit'))
    await waitFor(() => expect(a.posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [11, 12] }]))
    a.unmount()

    const b = setup({ options: opts })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await pick(b.user, 'start-assignee-select', '이개발')
    expect(screen.queryByText('외 1명')).not.toBeInTheDocument()
    await b.user.click(shown('start-workflow-submit'))
    await waitFor(() => expect(b.posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [12] }]))
  })

  test('고른 단계가 다시 읽은 목록에 없으면 무시하고 기본 단계 규칙으로 돌아간다', async () => {
    let body: Record<string, unknown> = options3()
    const { user: u, posted, queryClient } = setup()
    const { server } = await import('@/test/msw/server')
    server.use(http.get(`${API}/issues/7/workflow/start-options`, () => HttpResponse.json(body)))
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    await pick(u, 'start-node-select', '리뷰')
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('리뷰'))
    body = options3(false)
    await queryClient.invalidateQueries()
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [11] }]))
  })

  test('고른 워크플로우가 다시 읽은 목록에 없으면 무시하고 첫 워크플로우로 돌아간다', async () => {
    let list = [wf(3, 'AI 개발 흐름'), wf(4, '설계 흐름')]
    const { user: u, posted, queryClient } = setup()
    const { server } = await import('@/test/msw/server')
    server.use(http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(list)))
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    await pick(u, 'start-workflow-select', '설계 흐름')
    await waitFor(() => expect(shown('start-workflow-select')).toHaveTextContent('설계 흐름'))
    list = [wf(3, 'AI 개발 흐름')]
    await queryClient.invalidateQueries()
    await waitFor(() => expect(shown('start-workflow-select')).toHaveTextContent('AI 개발 흐름'))
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(posted).toEqual([{ workflowId: 3, startNode: 'dev', assigneeIds: [11] }]))
  })

  test('시작 요청 중에는 취소 단추가 비활성이고 Esc 로도 닫히지 않는다', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const { user: u, onOpenChange } = setup({
      startHandler: http.post(`${API}/issues/7/workflow/start`, async () => {
        await gate
        return HttpResponse.json({})
      }),
    })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(screen.getByRole('button', { name: '취소' })).toBeDisabled())
    await u.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    release()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  test('수동 시작 가능한 정의만 워크플로우 칸에 나온다', async () => {
    const { user: u } = setup({ list: [wf(3, 'AI 개발 흐름'), wf(4, '설계 흐름', { manualStart: false }), wf(5, '꺼진 흐름', { enabled: false })] })
    await waitFor(() => expect(shown('start-node-select')).toHaveTextContent('개발'))
    await u.click(shown('start-workflow-select'))
    const listbox = await screen.findByRole('listbox')
    expect(within(listbox).getAllByRole('option').map((o) => o.textContent)).toEqual(['AI 개발 흐름'])
  })

  test('start-options 조회가 실패하면 창 안에 오류 문구를 보이고 시작이 비활성이다', async () => {
    renderOnlyFailing()
    expect(await screen.findByRole('alert')).toHaveTextContent('시작 단계를 불러오지 못했습니다')
    expect(shown('start-workflow-submit')).toBeDisabled()
  })

  test('422 는 서버 문구를 창 안에 보이고 창은 열려 있다', async () => {
    const { user: u, onOpenChange } = setup({
      startHandler: http.post(`${API}/issues/7/workflow/start`, () =>
        HttpResponse.json({ message: '이 단계 담당은 개발 역할이어야 해요', errors: { code: 'WORKFLOW_ASSIGNEE_NOT_IN_ROLE' } }, { status: 422 })),
    })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await u.click(shown('start-workflow-submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent('이 단계 담당은 개발 역할이어야 해요')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  // WP-2912 리뷰 후속 — 4xx 뒤에는 선택지가 낡았을 수 있어 start-options 를 다시 읽는다(창이 최신 후보를 받는다).
  test('시작이 4xx 로 거절되면 start-options 를 다시 읽는다', async () => {
    const { user: u, requested } = setup({
      startHandler: http.post(`${API}/issues/7/workflow/start`, () =>
        HttpResponse.json({ message: '담당을 골라 주세요', errors: { code: 'WORKFLOW_ASSIGNEE_REQUIRED' } }, { status: 422 })),
    })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    const before = requested.length
    await u.click(shown('start-workflow-submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent('담당을 골라 주세요')
    await waitFor(() => expect(requested.length).toBeGreaterThan(before))
  })

  test('403 권한 오류도 서버 문구를 창 안에 보인다', async () => {
    const { user: u } = setup({
      startHandler: http.post(`${API}/issues/7/workflow/start`, () =>
        HttpResponse.json({ message: '관리자만 이 단계에서 시작할 수 있어요', errors: { code: 'WORKFLOW_NOT_MANAGER' } }, { status: 403 })),
    })
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await u.click(shown('start-workflow-submit'))
    expect(await screen.findByRole('alert')).toHaveTextContent('관리자만 이 단계에서 시작할 수 있어요')
  })

  test('409 이미 진행 중이면 창을 닫고 실행 조회를 다시 읽는다', async () => {
    const { user: u, onOpenChange } = setup({
      startHandler: http.post(`${API}/issues/7/workflow/start`, () =>
        HttpResponse.json({ message: '이미 진행 중이에요', errors: { code: 'WORKFLOW_ALREADY_ACTIVE' } }, { status: 409 })),
    })
    await waitFor(() => expect(shown('run-id')).toHaveTextContent('none'))
    // 다음 실행 조회부터는 진행 중 실행을 돌려 준다
    const { server } = await import('@/test/msw/server')
    server.use(http.get(`${API}/issues/7/workflow`, () => {
      return HttpResponse.json({ runId: 5, status: 'RUNNING', revision: 1, path: [], outcomes: [], remainingNodeKeys: [], context: {} })
    }))
    await waitFor(() => expect(shown('start-assignee-select')).toHaveTextContent('김개발'))
    await u.click(shown('start-workflow-submit'))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    await waitFor(() => expect(shown('run-id')).toHaveTextContent('5'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

/** start-options 만 500 으로 실패하는 창 */
function renderOnlyFailing() {
  function Host() {
    return <StartWorkflowDialog onOpenChange={() => {}} issueId={7} projectKey="WP" projectId={9} />
  }
  return renderScreen(<Host />, {
    handlers: [
      http.get(`${API}/projects/9/workflows`, () => HttpResponse.json([wf(3, 'AI 개발 흐름')])),
      http.get(`${API}/issues/7/workflow/start-options`, () => HttpResponse.json({ message: 'x' }, { status: 500 })),
      http.get(`${API}/projects/WP/members`, () => HttpResponse.json([])),
    ],
  })
}
