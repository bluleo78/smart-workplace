// 서랍 「문제」 절(WP-2180) — 줄 내용·선택·질문 경로 빠른 고침·검사 중/실패 안내.
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { useState } from 'react'
import { toast } from 'sonner'
import { beforeEach, expect, it, vi } from 'vitest'

import type { WorkflowProblem } from '@/lib/workflows'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'

import type { GraphProblems } from './drawerModel'
import { parseWorkflowGraph } from './graphYaml'
import { ProblemsSection } from './ProblemsSection'

const YAML = `schema: genia/workflow@1
name: 흐름
nodes:
  start: { type: start, name: 시작 }
  review: { type: agent_task, name: 코드 리뷰 }
`
const parsed = parseWorkflowGraph(YAML)
if (!('graph' in parsed)) throw new Error('fixture')
const graph = parsed.graph

const err: WorkflowProblem = { severity: 'ERROR', code: 'X', message: '역할이 없습니다', line: 1, column: 1, nodeKey: 'review' }
const warn: WorkflowProblem = { severity: 'WARNING', code: 'Y', message: '쓰이지 않습니다', line: 2, column: 1, nodeKey: null }
const ask: WorkflowProblem = { severity: 'ERROR', code: 'ASK_PATH_MISSING', message: '질문 경로가 없습니다', line: 3, column: 1, nodeKey: 'review' }

function gp(over: Partial<GraphProblems> = {}): GraphProblems {
  return { problems: [], checking: false, failed: false, stale: false, onRetry: () => {}, ...over }
}

let puts: { kind: string; key: string; userIds: number[]; expectedUserIds?: number[] }[]
let putStatusByKey: Record<string, number>
beforeEach(() => { puts = []; putStatusByKey = {}; vi.restoreAllMocks() })

const u = (id: number, name: string) => ({ id, username: 'u' + id, name, active: true })
const view = {
  roles: [{ key: 'dev', name: '개발', users: [u(2, '밥')], unused: false }, { key: 'qa', name: '검수', users: [], unused: false }],
  nodes: [],
  warnings: [],
}
const projectMembers = [{ userId: 1, username: 'alice', name: '앨리스', kind: 'HUMAN', role: 'MEMBER', createdAt: null }]

/** 지정표 GET·PUT·구성원 GET — PUT body 는 puts 에 모으고 putStatusByKey 에 있는 키는 그 상태로 거절한다. */
const apiHandlers = [
  http.get('/api/v1/workflows/42/assignments', () => HttpResponse.json(view)),
  http.put('/api/v1/workflows/42/assignments', async ({ request }) => {
    const body = (await request.json()) as (typeof puts)[number]
    puts.push(body)
    const status = putStatusByKey[body.key]
    if (status) return HttpResponse.json({ code: 'X', message: '지정할 수 없습니다.' }, { status })
    return HttpResponse.json(view)
  }),
  http.get('/api/v1/projects/WP/members', () => HttpResponse.json(projectMembers)),
]

function setup(problems: GraphProblems, readOnly = false, yaml = YAML) {
  const onSelectProblem = vi.fn()
  const onAddAskPath = vi.fn()
  const onChange = vi.fn()
  const view = renderScreen(
    <ProblemsSection problems={problems} graph={graph} readOnly={readOnly} yaml={yaml} workflowId={42} projectKey="WP"
      onChange={onChange} onSelectProblem={onSelectProblem} onAddAskPath={onAddAskPath} />,
    { handlers: apiHandlers },
  )
  return { onSelectProblem, onAddAskPath, onChange, view }
}

it('문제가 없고 검사 중도 아니면 아무것도 그리지 않는다', () => {
  const { view } = setup(gp())
  expect(view.container.querySelector('section[aria-label="문제"]')).toBeNull()
})

it('오류·경고 줄에 노드 이름과 문구가 보인다', () => {
  setup(gp({ problems: [err, warn] }))
  const region = screen.getByRole('region', { name: '문제' })
  expect(within(region).getByText('코드 리뷰')).toBeInTheDocument()
  expect(within(region).getByText('역할이 없습니다')).toBeInTheDocument()
  expect(within(region).getByText('쓰이지 않습니다')).toBeInTheDocument()
  expect(within(region).getByText('오류')).toBeInTheDocument()
  expect(within(region).getByText('경고')).toBeInTheDocument()
})

it('줄을 누르면 onSelectProblem 을 부른다', async () => {
  const { onSelectProblem } = setup(gp({ problems: [err] }))
  await userEvent.click(screen.getByRole('button', { name: /역할이 없습니다/ }))
  expect(onSelectProblem).toHaveBeenCalledWith(err)
})

it('질문 경로 추가는 onAddAskPath 만 부르고 줄 선택은 부르지 않는다', async () => {
  const { onSelectProblem, onAddAskPath } = setup(gp({ problems: [ask] }))
  await userEvent.click(screen.getByRole('button', { name: '질문 경로 추가' }))
  expect(onAddAskPath).toHaveBeenCalledWith('review')
  expect(onSelectProblem).not.toHaveBeenCalled()
})

it('읽기 전용이거나 지난 결과면 질문 경로 추가가 꺼진다', () => {
  const { view } = setup(gp({ problems: [ask] }), true)
  expect(screen.getByRole('button', { name: '질문 경로 추가' })).toBeDisabled()
  view.unmount()
  setup(gp({ problems: [ask], stale: true }))
  expect(screen.getByRole('button', { name: '질문 경로 추가' })).toBeDisabled()
})

it('검사 중이면 안내를, 실패면 다시 확인을 보인다', async () => {
  const onRetry = vi.fn()
  const { view } = setup(gp({ checking: true }))
  expect(screen.getByText('검증 중…')).toBeInTheDocument()
  view.unmount()
  setup(gp({ failed: true, onRetry }))
  await userEvent.click(screen.getByRole('button', { name: '다시 확인' }))
  expect(onRetry).toHaveBeenCalled()
})

const MEMBERS_YAML = `schema: genia/workflow@1
name: 흐름
roles:
  dev: { name: 개발, members: [alice, ghost] }
  qa: { name: 검수, members: [alice] }
nodes:
  start: { type: start, name: 시작 }
`
const deprecated: WorkflowProblem = { severity: 'WARNING', code: 'MEMBERS_DEPRECATED', message: 'members 는 더 이상 쓰지 않습니다', line: 3, column: 1, nodeKey: null }
const moveButton = () => screen.findByRole('button', { name: '지정으로 옮기기' })

it('지정으로 옮기기는 지정표 활성 구성원에 합쳐 저장하고 members 를 지우며 구성원이 아닌 사람을 안내한다', async () => {
  const info = vi.spyOn(toast, 'info')
  const { onChange } = setup(gp({ problems: [deprecated] }), false, MEMBERS_YAML)
  await userEvent.click(await moveButton())
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  expect(puts).toEqual([
    { kind: 'ROLE', key: 'dev', userIds: [2, 1], expectedUserIds: [2] },
    { kind: 'ROLE', key: 'qa', userIds: [1], expectedUserIds: [] },
  ])
  expect(onChange.mock.calls[0][0]).not.toContain('members')
  expect(info).toHaveBeenCalledWith('1명(ghost)은 프로젝트 구성원이 아니라 옮기지 않았습니다')
})

it('members: [] 만 있는 역할도 members 를 지우고 PUT 은 하지 않는다', async () => {
  const yaml = MEMBERS_YAML.replace('members: [alice, ghost]', 'members: []').replace('members: [alice]', 'members: []')
  const { onChange } = setup(gp({ problems: [deprecated] }), false, yaml)
  await userEvent.click(await moveButton())
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  expect(puts).toHaveLength(0)
  expect(onChange.mock.calls[0][0]).not.toContain('members')
})

it('같은 문제 줄이 여럿이어도 단추 하나가 한 번에 옮긴다', async () => {
  const { onChange } = setup(gp({ problems: [deprecated, { ...deprecated, line: 4 }] }), false, MEMBERS_YAML)
  const buttons = await screen.findAllByRole('button', { name: '지정으로 옮기기' })
  await userEvent.click(buttons[0])
  await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
  expect(puts).toHaveLength(2)
})

it('하나라도 저장이 거절되면 YAML 을 바꾸지 않는다', async () => {
  putStatusByKey = { qa: 400 }
  const { onChange } = setup(gp({ problems: [deprecated] }), false, MEMBERS_YAML)
  await userEvent.click(await moveButton())
  await waitFor(() => expect(puts).toHaveLength(2))
  await screen.findByRole('button', { name: '지정으로 옮기기' })
  expect(onChange).not.toHaveBeenCalled()
})

it('읽기 전용이거나 지난 결과면 지정으로 옮기기가 꺼진다', async () => {
  const { view: v } = setup(gp({ problems: [deprecated] }), true, MEMBERS_YAML)
  expect(await moveButton()).toBeDisabled()
  v.unmount()
  setup(gp({ problems: [deprecated], stale: true }), false, MEMBERS_YAML)
  expect(await moveButton()).toBeDisabled()
})

it('PUT 이 도는 사이 초안이 바뀌어도 바뀐 내용을 남기고 members 만 지운다', async () => {
  let setLive: (y: string) => void = () => {}
  const onChange = vi.fn()
  function Live() {
    const [y, setY] = useState(MEMBERS_YAML)
    setLive = setY
    return (
      <ProblemsSection problems={gp({ problems: [deprecated] })} graph={graph} readOnly={false} yaml={y} workflowId={42} projectKey="WP"
        onChange={onChange} onSelectProblem={() => {}} onAddAskPath={() => {}} />
    )
  }
  renderScreen(<Live />, { handlers: apiHandlers })
  server.use(http.put('/api/v1/workflows/42/assignments', async ({ request }) => {
    puts.push((await request.json()) as (typeof puts)[number])
    await delay(150)
    return HttpResponse.json(view)
  }))
  await userEvent.click(await moveButton())
  await waitFor(() => expect(puts.length).toBeGreaterThan(0))
  act(() => setLive(MEMBERS_YAML + '  extra: { type: end, name: 끝 }\n'))
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  const out = onChange.mock.calls[0][0] as string
  expect(out).toContain('extra')
  expect(out).not.toContain('members')
})

it('저장된 초안에 없는 역할은 PUT 하지 않고 members 를 남기며 안내한다', async () => {
  const info = vi.spyOn(toast, 'info')
  const yaml = MEMBERS_YAML.replace('nodes:', '  fresh: { name: 신규, members: [alice] }\nnodes:')
  const onChange = vi.fn()
  renderScreen(
    <ProblemsSection problems={gp({ problems: [deprecated] })} graph={graph} readOnly={false} yaml={yaml} savedYaml={MEMBERS_YAML} workflowId={42} projectKey="WP"
      onChange={onChange} onSelectProblem={() => {}} onAddAskPath={() => {}} />,
    { handlers: apiHandlers },
  )
  await userEvent.click(await moveButton())
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  expect(puts.map((p) => p.key)).toEqual(['dev', 'qa'])
  const out = onChange.mock.calls[0][0] as string
  expect(out).toContain('fresh: { name: 신규, members: [alice] }')
  expect(out).not.toContain('ghost')
  expect(info).toHaveBeenCalledWith('1개 역할(fresh)은 초안 저장 뒤 옮길 수 있습니다')
})

it('같은 구성원 아닌 사람이 두 역할에 있으면(대소문자 달라도) 안내에는 한 번만 센다', async () => {
  const info = vi.spyOn(toast, 'info')
  const yaml = MEMBERS_YAML.replace('members: [alice]', 'members: [alice, GHOST]')
  const { onChange } = setup(gp({ problems: [deprecated] }), false, yaml)
  await userEvent.click(await moveButton())
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  expect(info).toHaveBeenCalledWith('1명(ghost)은 프로젝트 구성원이 아니라 옮기지 않았습니다')
})

it('PUT 이 도는 사이 YAML 보기에서 한 역할의 members 를 고치면 그 역할의 members 는 남기고 나머지만 지운다', async () => {
  let setLive: (y: string) => void = () => {}
  const onChange = vi.fn()
  function Live() {
    const [y, setY] = useState(MEMBERS_YAML)
    setLive = setY
    return (
      <ProblemsSection problems={gp({ problems: [deprecated] })} graph={graph} readOnly={false} yaml={y} workflowId={42} projectKey="WP"
        onChange={onChange} onSelectProblem={() => {}} onAddAskPath={() => {}} />
    )
  }
  renderScreen(<Live />, { handlers: apiHandlers })
  server.use(http.put('/api/v1/workflows/42/assignments', async ({ request }) => {
    puts.push((await request.json()) as (typeof puts)[number])
    await delay(150)
    return HttpResponse.json(view)
  }))
  await userEvent.click(await moveButton())
  await waitFor(() => expect(puts.length).toBeGreaterThan(0))
  // 검수(qa) 역할에 bob 을 더한다 — 보낸 PUT 에는 없던 사람
  act(() => setLive(MEMBERS_YAML.replace('members: [alice] }', 'members: [alice, bob] }')))
  await waitFor(() => expect(onChange).toHaveBeenCalled())
  const out = onChange.mock.calls[0][0] as string
  expect(out).toContain('qa: { name: 검수, members: [alice, bob] }')
  expect(out).not.toContain('ghost')
})

it('옮기기 중간에 저장이 거절되면 그 앞에서 옮긴 역할을 알린다', async () => {
  const info = vi.spyOn(toast, 'info')
  putStatusByKey = { qa: 400 }
  const { onChange } = setup(gp({ problems: [deprecated] }), false, MEMBERS_YAML)
  await userEvent.click(await moveButton())
  await waitFor(() => expect(info).toHaveBeenCalledWith('1개 역할(dev)은 지정으로 옮겼습니다 — 남은 역할은 다시 눌러 옮기세요'))
  expect(onChange).not.toHaveBeenCalled()
})
