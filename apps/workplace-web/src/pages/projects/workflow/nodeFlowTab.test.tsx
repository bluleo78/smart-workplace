// 노드 서랍 「흐름」 탭(WP-2179) — 결과 펼침 줄(이름 → 다음, 의견 필수, 추가·지우기), 질문 줄, 조치 필요 시, 반복 알림, 칸 문제·머리 문제.
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useMemo, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { DrawerFocus, NodeDrawerTab } from './drawerModel'
import { parseWorkflowGraph } from './graphYaml'
import { NodeDrawer } from './NodeDrawer'

const YAML = `schema: genia/workflow@1
name: 흐름
roles:
  dev: { name: 개발자 }
  owner: { name: 확인자 }
nodes:
  start: { type: start }
  triage:
    type: agent_task
    name: 분류
    role: dev
    outcomes:
      ready: { to: build, name: 바로 개발 }
  build:
    type: agent_task
    name: 개발
    role: dev
    onError: { to: triage }
    outcomes:
      submitted: { to: review, name: 제출 }
      ask: { to: answer, requireComment: true }
  answer:
    type: human_task
    name: 개발 질문 답변
    role: owner
    returnTo: build
  review:
    type: agent_task
    name: PR 리뷰·머지
    role: dev
    onError: { to: triage }
    maxVisits: 12
    ask: { role: owner }
    outcomes:
      merged: { to: finish }
  finish: { type: end, name: 끝 }
start:
  - { when: { assigneeRole: dev }, to: triage }
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (y: string) => parse(y) as Record<string, any>
/** YAML 에서 text 가 처음 나오는 줄 번호(1부터) — 검사 문제의 line 을 만든다 */
const lineOf = (text: string) => YAML.split('\n').findIndex((l) => l.includes(text)) + 1

/** 부모처럼 yaml 을 들고 onChange 결과를 다시 내려 주는 하네스 — 「흐름」 탭에서 시작한다 */
function Harness({ nodeKey, onYaml = () => {}, problems = [], readOnly = false, initial = YAML, focus }: {
  nodeKey: string
  /** 검사 결과에서 고른 것처럼 주는 focus */
  focus?: DrawerFocus
  /** 시작 YAML — 기본은 YAML */
  initial?: string
  onYaml?: (y: string) => void
  problems?: WorkflowProblem[]
  readOnly?: boolean
}) {
  const [yaml, setYaml] = useState(initial)
  const [tab, setTab] = useState<NodeDrawerTab>('flow')
  const parsed = useMemo(() => parseWorkflowGraph(yaml), [yaml])
  if (!('graph' in parsed)) return null
  return (
    <NodeDrawer
      yaml={yaml} graph={parsed.graph} nodeKey={nodeKey} tab={tab} onTabChange={setTab} readOnly={readOnly}
      onChange={(next) => { setYaml(next); onYaml(next) }}
      onClose={() => {}} onOpenYaml={() => {}} onOpenInstructions={() => {}} workflowId={1} narrow={false}
      problems={problems} focus={focus}
    />
  )
}

const drawer = () => screen.getByRole('complementary', { name: '노드 설정' })
const outcomes = () => within(drawer()).getByRole('region', { name: '결과' })
/** 결과 줄의 펼침 머리 — 휴지통이 아닌 머리(aria-expanded)만 */
function rowHead(title: string): HTMLElement {
  const head = within(outcomes()).getAllByRole('button', { name: new RegExp('^' + title) }).find((b) => b.hasAttribute('aria-expanded'))
  if (!head) throw new Error(`결과 줄 없음: ${title}`)
  return head
}

it('sections_areOutcomesOnErrorVisits', () => {
  renderWithProviders(<Harness nodeKey="build" />)
  expect(within(drawer()).getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['결과', '조치 필요 시', '반복 알림'])
})

it('collapsedHeads_showNameArrowTarget_noEnglishKeys', () => {
  renderWithProviders(<Harness nodeKey="build" />)
  const heads = within(outcomes()).getAllByRole('button', { expanded: false }).map((b) => b.textContent)
  expect(heads).toEqual(['제출 → PR 리뷰·머지', '질문 → 개발 질문 답변의견 필수'])
  for (const key of ['submitted', 'ask', 'review', 'answer']) expect(drawer()).not.toHaveTextContent(new RegExp(`\\b${key}\\b`))
})

it('expandedRow_changeNext_writesTo', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  await userEvent.click(rowHead('제출'))
  expect(within(outcomes()).getByLabelText('이름')).toHaveValue('제출')
  fireEvent.change(within(outcomes()).getByLabelText('다음'), { target: { value: 'finish' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outcomes.submitted).toEqual({ to: 'finish', name: '제출' })
  expect(rowHead('제출')).toHaveTextContent('제출 → 끝')
})

it('requireComment_writesYaml_andShowsInHead', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  await userEvent.click(rowHead('제출'))
  await userEvent.click(within(outcomes()).getByRole('checkbox', { name: '의견 필수' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outcomes.submitted.requireComment).toBe(true)
  expect(rowHead('제출')).toHaveTextContent(/의견 필수$/)
})

it('emptyName_headShowsNoName', async () => {
  renderWithProviders(<Harness nodeKey="build" />)
  await userEvent.click(rowHead('제출'))
  fireEvent.change(within(outcomes()).getByLabelText('이름'), { target: { value: '' } })
  expect(rowHead('이름 없음')).toHaveTextContent('이름 없음 → PR 리뷰·머지')
  expect(within(outcomes()).getByRole('button', { name: '이름 없음 결과 지우기' })).toBeInTheDocument()
})

it('add_newOutcomeDoneNamedResultN_expanded', () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  fireEvent.click(within(outcomes()).getByRole('button', { name: '+ 추가' }))
  // 한 번의 변경으로 키 done·이름 「결과 1」(다른 결과가 쓰지 않은 가장 작은 N)·도착 = 후보 첫 노드(분류)
  expect(onYaml).toHaveBeenCalledTimes(1)
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outcomes.done).toEqual({ to: 'triage', name: '결과 1' })
  expect(within(outcomes()).getByRole('button', { name: /^결과 1/, expanded: true })).toBeInTheDocument()
  expect(within(outcomes()).getByLabelText('이름')).toHaveValue('결과 1')
})

// 리뷰 #9 — 「결과 N」 이름이 겹치지 않게 비어 있는 가장 작은 N 을 쓴다(지운 뒤 더해도 남은 줄과 겹치지 않는다)
it('add_newOutcomeName_skipsUsedResultN', () => {
  const onYaml = vi.fn()
  const initial = YAML.replace('submitted: { to: review, name: 제출 }', 'submitted: { to: review, name: 결과 1 }\n      later: { to: review, name: 결과 3 }')
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} initial={initial} />)
  fireEvent.click(within(outcomes()).getByRole('button', { name: '+ 추가' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outcomes.done).toEqual({ to: 'triage', name: '결과 2' })
})

it('trash_removesOutcome', () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  fireEvent.click(within(outcomes()).getByRole('button', { name: '제출 결과 지우기' }))
  expect(Object.keys(doc(onYaml.mock.lastCall![0]).nodes.build.outcomes)).toEqual(['ask'])
  expect(within(outcomes()).queryByRole('button', { name: /^제출/ })).toBeNull()
})

// 질문 줄임 표기(ask: { role })는 YAML 결과가 아니라 고칠 수 없는 줄 — 휴지통·펼침 없이 「질문 → <질문 노드>」
it('askShorthand_readOnlyQuestionLine', () => {
  renderWithProviders(<Harness nodeKey="review" />)
  expect(outcomes()).toHaveTextContent('질문 → PR 리뷰·머지 질문 답변')
  expect(within(outcomes()).queryByRole('button', { name: /질문 결과 지우기/ })).toBeNull()
  expect(within(outcomes()).queryByRole('button', { name: /^질문/ })).toBeNull()
})

it('visits_select_writesAndRemovesMaxVisits_keepsExistingOver10', () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="review" onYaml={onYaml} />)
  const select = within(drawer()).getByLabelText('반복 알림 횟수') as HTMLSelectElement
  expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['제한 없음', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '12'])
  expect(select).toHaveValue('12')
  expect(within(drawer()).getByRole('region', { name: '반복 알림' })).toHaveTextContent('번째 들어오면 알림')
  fireEvent.change(select, { target: { value: '3' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.review.maxVisits).toBe(3)
  fireEvent.change(select, { target: { value: '' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.review).not.toHaveProperty('maxVisits')
})

it('visits_none_selectedWhenAbsent', () => {
  renderWithProviders(<Harness nodeKey="build" />)
  expect(within(drawer()).getByLabelText('반복 알림 횟수')).toHaveValue('')
})

it('onError_radios_noneRemovesOnError', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  const group = within(drawer()).getByRole('radiogroup', { name: '조치 필요 시' })
  const radios = within(group).getAllByRole('radio')
  expect(radios).toHaveLength(3)
  ;['공통 규칙(분류)', '직접 지정', '없음'].forEach((name, i) => expect(radios[i]).toHaveAccessibleName(name))
  expect(within(group).getByRole('radio', { name: '공통 규칙(분류)' })).toBeChecked()
  // 「직접 지정」 줄 안에 도착 노드 고르기가 나온다
  fireEvent.click(within(group).getByRole('radio', { name: '직접 지정' }))
  expect(within(group).getByLabelText('조치 필요 시 도착 노드')).toBeInTheDocument()
  fireEvent.click(within(group).getByRole('radio', { name: '없음' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build).not.toHaveProperty('onError')
})

it('readOnly_disablesFlowControls_butRowsExpand', async () => {
  renderWithProviders(<Harness nodeKey="build" readOnly />)
  expect(within(outcomes()).getByRole('button', { name: '+ 추가' })).toBeDisabled()
  expect(within(outcomes()).getByRole('button', { name: '제출 결과 지우기' })).toBeDisabled()
  await userEvent.click(rowHead('제출'))
  expect(within(outcomes()).getByLabelText('다음')).toBeDisabled()
  expect(within(drawer()).getByLabelText('반복 알림 횟수')).toBeDisabled()
})

/** 결과 줄 안을 가리키는 도착 노드 문제(REF_NODE_UNKNOWN) */
const outcomeProblem = (text: string, severity: 'ERROR' | 'WARNING' = 'ERROR'): WorkflowProblem => (
  { severity, code: 'REF_NODE_UNKNOWN', message: `${text} 도착 문제`, line: lineOf(text), column: 1, nodeKey: 'build' }
)

it('outcomeProblem_rowStartsOpenWithMessage_andHeadMark', () => {
  renderWithProviders(<Harness nodeKey="build" problems={[outcomeProblem('submitted:')]} />)
  const head = within(outcomes()).getByRole('button', { name: /^제출/, expanded: true })
  expect(head).toHaveAccessibleName(/문제 있음/)
  expect(head.querySelector('svg.text-destructive')).not.toBeNull()
  expect(within(outcomes()).getByText('submitted: 도착 문제')).toBeInTheDocument()
  expect(within(outcomes()).getByRole('button', { name: /^질문/, expanded: false })).not.toHaveAccessibleName(/문제 있음/)
})

// Task 5 리뷰 1 — 서랍이 열린 뒤 새로 문제가 생긴 결과 줄은 저절로 펼쳐진다
it('outcomeProblem_newAfterMount_autoOpensRow', () => {
  const { rerender } = renderWithProviders(<Harness nodeKey="build" />)
  expect(within(outcomes()).getByRole('button', { name: /^질문/, expanded: false })).toBeInTheDocument()
  rerender(<Harness nodeKey="build" problems={[outcomeProblem('ask:', 'WARNING')]} />)
  expect(within(outcomes()).getByRole('button', { name: /^질문/, expanded: true })).toBeInTheDocument()
  expect(within(outcomes()).getByRole('button', { name: /^제출/, expanded: false })).toBeInTheDocument()
})

// Task 5 리뷰 2 — 어느 결과 줄과도 맞지 않는 결과 문제는 버려지지 않고 서랍 머리 줄에 보인다(탭을 바꿔도 남는다)
// 설계 「칸 아래 경고」 표 — 줄 키 없는 절 단위 결과 문제(결과 없음·막다른 길·질문 경로)는 결과 절 머리 아래, 줄보다 먼저 보인다
it.each([
  ['NODE_DEAD_END', '막다른 길입니다'],
  ['TASK_OUTCOME_MISSING', '결과가 없습니다'],
  ['ASK_PATH_MISSING', '질문 경로가 없습니다'],
])('keylessOutcomeProblem_%s_showsUnderOutcomesHead', (code, message) => {
  const problem: WorkflowProblem = { severity: 'WARNING', code, message, line: lineOf('name: 개발'), column: 1, nodeKey: 'build' }
  renderWithProviders(<Harness nodeKey="build" problems={[problem]} />)
  const text = within(outcomes()).getByText(message)
  // 첫 결과 줄보다 앞(문서 순서)에 있다
  expect(text.compareDocumentPosition(rowHead('제출')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // 서랍 머리 줄에는 겹쳐 보이지 않는다
  expect(within(drawer()).getAllByText(message)).toHaveLength(1)
})

// Task 5 리뷰 2 — 결과 칸이 없는 노드(끝)의 결과 문제는 버려지지 않고 서랍 머리 줄에 보인다
it('outcomeProblem_onNodeWithoutOutcomes_showsInHeader', () => {
  const problem: WorkflowProblem = { severity: 'WARNING', code: 'NODE_DEAD_END', message: '막다른 길입니다', line: lineOf('finish:'), column: 1, nodeKey: 'finish' }
  renderWithProviders(<Harness nodeKey="finish" problems={[problem]} />)
  expect(within(drawer()).queryByRole('region', { name: '결과' })).toBeNull()
  expect(within(drawer()).getByText('막다른 길입니다')).toBeInTheDocument()
})

// 도착이 빈 결과는 「→ …」 없이 이름만
it('emptyTarget_headOmitsArrow', () => {
  const y = YAML.replace('submitted: { to: review, name: 제출 }', 'submitted: { to: "", name: 제출 }')
  renderWithProviders(<Harness nodeKey="build" initial={y} />)
  expect(rowHead('제출').textContent).toBe('제출')
})

it('maxVisitsProblem_showsUnderVisits', () => {
  const problem: WorkflowProblem = { severity: 'WARNING', code: 'LOOP_WITHOUT_MAX_VISITS', message: '반복 제한이 없습니다', line: 1, column: 1, nodeKey: 'build' }
  renderWithProviders(<Harness nodeKey="build" problems={[problem]} />)
  expect(within(within(drawer()).getByRole('region', { name: '반복 알림' })).getByText('반복 제한이 없습니다')).toBeInTheDocument()
})

// 리뷰 #7 — 같은 결과 문제를 다시 고르면(nonce 만 다른 focus) 접어 둔 줄을 다시 펼친다
it('sameFocusPickedAgain_reopensCollapsedRow', async () => {
  const focus = (nonce: number): DrawerFocus => ({ field: 'outcomes', outcomeKey: 'submitted', nonce })
  const { rerender } = renderWithProviders(<Harness nodeKey="build" focus={focus(1)} />)
  await userEvent.click(rowHead('제출'))
  expect(rowHead('제출')).toHaveAttribute('aria-expanded', 'false')
  // 같은 nonce 로 다시 그리면 그대로 접힌 채
  rerender(<Harness nodeKey="build" focus={focus(1)} />)
  expect(rowHead('제출')).toHaveAttribute('aria-expanded', 'false')
  rerender(<Harness nodeKey="build" focus={focus(2)} />)
  expect(rowHead('제출')).toHaveAttribute('aria-expanded', 'true')
})
