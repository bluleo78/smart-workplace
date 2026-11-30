// 서랍 「문제」 절(WP-2180) — 줄 내용·선택·질문 경로 빠른 고침·검사 중/실패 안내.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import type { WorkflowProblem } from '@/lib/workflows'
import { renderWithProviders } from '@/test/renderWithProviders'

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

function setup(problems: GraphProblems, readOnly = false) {
  const onSelectProblem = vi.fn()
  const onAddAskPath = vi.fn()
  const view = renderWithProviders(
    <ProblemsSection problems={problems} graph={graph} readOnly={readOnly} onSelectProblem={onSelectProblem} onAddAskPath={onAddAskPath} />,
  )
  return { onSelectProblem, onAddAskPath, view }
}

it('문제가 없고 검사 중도 아니면 아무것도 그리지 않는다', () => {
  const { view } = setup(gp())
  expect(view.container).toBeEmptyDOMElement()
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
