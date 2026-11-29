// 시작 노드 서랍 「시작 단계」 절(WP-2179) — 줄 머리, 「+ 조건」, 위로·아래로, 역할·다음 바꾸기, 지우기, 고정 줄, 칸 문제.
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useMemo, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { DrawerFocus } from './drawerModel'
import { parseWorkflowGraph, REFUSE_NO_ROLE, REFUSE_NO_TARGET } from './graphYaml'
import { NodeDrawer } from './NodeDrawer'

const YAML = `schema: genia/workflow@1
name: 흐름
roles:
  lead: { name: AI 팀장 }
  planner: { name: AI 기획자 }
  dev: { name: AI 개발자 }
nodes:
  start: { type: start, name: 시작 }
  triage: { type: agent_task, name: 분류, role: lead, outcomes: { ok: { to: plan } } }
  plan: { type: agent_task, name: 기획, role: planner, outcomes: { ok: { to: build } } }
  build: { type: agent_task, name: 개발, role: dev, outcomes: { ok: { to: finish } } }
  finish: { type: end, name: 끝 }
start:
  - { when: { assigneeRole: lead }, to: triage }
  - { when: { assigneeRole: planner }, to: plan }
  - { when: { assigneeRole: dev }, to: build }
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (y: string) => parse(y) as Record<string, any>

/** 부모처럼 yaml 을 들고 onChange 결과를 다시 내려 주는 하네스 — 시작 노드 서랍 */
function Harness({ onYaml = () => {}, problems = [], readOnly = false, initial = YAML, focus }: {
  initial?: string
  /** 검사 결과에서 고른 것처럼 주는 focus */
  focus?: DrawerFocus
  onYaml?: (y: string) => void
  problems?: WorkflowProblem[]
  readOnly?: boolean
}) {
  const [yaml, setYaml] = useState(initial)
  const parsed = useMemo(() => parseWorkflowGraph(yaml), [yaml])
  if (!('graph' in parsed)) return null
  return (
    <NodeDrawer
      yaml={yaml} graph={parsed.graph} nodeKey="start" tab="settings" onTabChange={() => {}} readOnly={readOnly}
      onChange={(next) => { setYaml(next); onYaml(next) }}
      onClose={() => {}} onOpenYaml={() => {}} onOpenInstructions={() => {}} workflowId={1} narrow={false}
      problems={problems} focus={focus}
    />
  )
}

const section = () => within(screen.getByRole('complementary', { name: '노드 설정' })).getByRole('region', { name: '시작 단계' })
/** 줄 펼침 머리(aria-expanded 가 있는 단추)들의 글 */
const heads = () => within(section()).getAllByRole('button').filter((b) => b.hasAttribute('aria-expanded'))
const head = (text: string) => {
  const found = heads().find((b) => b.textContent?.startsWith(text))
  if (!found) throw new Error(`줄 없음: ${text}`)
  return found
}

it('rows_showRoleArrowNode_andFixedOtherwiseRow', () => {
  renderWithProviders(<Harness />)
  expect(heads().map((b) => b.textContent)).toEqual(['담당이 AI 팀장이면 → 분류', '담당이 AI 기획자이면 → 기획', '담당이 AI 개발자이면 → 개발'])
  // 도착 노드 이름은 굵게
  expect(within(head('담당이 AI 팀장이면')).getByText('분류').tagName).toBe('STRONG')
  expect(within(section()).getByText('그 밖이면')).toBeInTheDocument()
  expect(within(section()).getByText('→ 시작하지 않음')).toBeInTheDocument()
  // 시작 노드에는 「YAML 에서 고치기」가 없다 — 시작 단계에서 고친다
  expect(screen.queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
})

it('addCondition_picksFirstUnusedRole_andFirstWorkingNode', () => {
  // planner 줄이 없으면 아직 안 쓴 첫 역할(planner)로 새 줄을 만든다 — 기존 줄과 같은 중복 줄을 만들지 않는다
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} initial={YAML.replace('  - { when: { assigneeRole: planner }, to: plan }\n', '')} />)
  fireEvent.click(within(section()).getByRole('button', { name: '+ 조건' }))
  const start = doc(onYaml.mock.lastCall![0]).start
  expect(start).toHaveLength(3)
  expect(start[2]).toEqual({ when: { assigneeRole: 'planner' }, to: 'triage' })
})

it('addCondition_allRolesUsed_fallsBackToFirstRole_expanded', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  fireEvent.click(within(section()).getByRole('button', { name: '+ 조건' }))
  const start = doc(onYaml.mock.lastCall![0]).start
  expect(start).toHaveLength(4)
  expect(start[3]).toEqual({ when: { assigneeRole: 'lead' }, to: 'triage' })
  expect(heads()[3]).toHaveAttribute('aria-expanded', 'true')
})

it('addCondition_disabledWithReasonWithoutRoles', () => {
  renderWithProviders(<Harness initial={YAML.replace(/roles:\n(?: {2}.*\n){3}/, 'roles: {}\n')} />)
  const button = within(section()).getByRole('button', { name: `+ 조건 — ${REFUSE_NO_ROLE}` })
  // 이유 감싸개(role=button)는 aria-disabled, 안의 실제 단추는 disabled
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button.querySelector('button')).toBeDisabled()
})

// 시작 노드 말고 이어 갈 노드가 없으면 막고 그 이유를 보인다
it('addCondition_disabledWithReasonWithoutTarget', () => {
  renderWithProviders(<Harness initial={'schema: genia/workflow@1\nname: 흐름\nroles:\n  lead: { name: 리드 }\nnodes:\n  start: { type: start, name: 시작 }\n'} />)
  const button = within(section()).getByRole('button', { name: `+ 조건 — ${REFUSE_NO_TARGET}` })
  // 이유 감싸개(role=button)는 aria-disabled, 안의 실제 단추는 disabled
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button.querySelector('button')).toBeDisabled()
})

it('moveUp_onSecondRow_swapsOrder_andOpenFollowsRow', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(head('담당이 AI 기획자이면'))
  fireEvent.click(within(section()).getByRole('button', { name: '위로' }))
  expect(doc(onYaml.mock.lastCall![0]).start.map((s: { to: string }) => s.to)).toEqual(['plan', 'triage', 'build'])
  // 펼침이 옮긴 줄을 따라 첫 줄로 간다
  expect(heads()[0]).toHaveTextContent('담당이 AI 기획자이면')
  expect(heads()[0]).toHaveAttribute('aria-expanded', 'true')
  expect(heads()[1]).toHaveAttribute('aria-expanded', 'false')
})

it('firstUp_lastDown_disabled', async () => {
  renderWithProviders(<Harness />)
  await userEvent.click(head('담당이 AI 팀장이면'))
  expect(within(section()).getByRole('button', { name: '위로' })).toBeDisabled()
  expect(within(section()).getByRole('button', { name: '아래로' })).toBeEnabled()
  await userEvent.click(head('담당이 AI 팀장이면'))
  await userEvent.click(head('담당이 AI 개발자이면'))
  expect(within(section()).getByRole('button', { name: '아래로' })).toBeDisabled()
  expect(within(section()).getByRole('button', { name: '위로' })).toBeEnabled()
})

it('changeRoleAndNext_writesAssigneeRoleAndTo_nextExcludesStartAndEnd', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(head('담당이 AI 팀장이면'))
  fireEvent.change(within(section()).getByLabelText('담당'), { target: { value: 'dev' } })
  expect(doc(onYaml.mock.lastCall![0]).start[0]).toEqual({ when: { assigneeRole: 'dev' }, to: 'triage' })
  const next = within(section()).getByLabelText('다음')
  expect(within(next).getAllByRole('option').map((o) => o.textContent)).toEqual(['분류', '기획', '개발'])
  fireEvent.change(next, { target: { value: 'build' } })
  expect(doc(onYaml.mock.lastCall![0]).start[0]).toEqual({ when: { assigneeRole: 'dev' }, to: 'build' })
})

it('remove_deletesEntry', () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  fireEvent.click(within(section()).getByRole('button', { name: 'AI 기획자 조건 지우기' }))
  expect(doc(onYaml.mock.lastCall![0]).start.map((s: { to: string }) => s.to)).toEqual(['triage', 'build'])
})

it('undeclaredRole_andOtherKind_keepCurrentValue', async () => {
  const y = YAML.replace('  - { when: { assigneeRole: dev }, to: build }\n', '  - { when: { assigneeRole: ghost }, to: build }\n  - { when: { context: x, equals: y }, to: plan }\n')
  renderWithProviders(<Harness initial={y} />)
  expect(heads().map((b) => b.textContent)).toEqual(['담당이 AI 팀장이면 → 분류', '담당이 AI 기획자이면 → 기획', '담당이 ghost이면 → 개발', '조건 4 → 기획'])
  await userEvent.click(head('담당이 ghost이면'))
  expect(within(section()).getByLabelText('담당')).toHaveValue('ghost')
  await userEvent.click(head('담당이 ghost이면'))
  await userEvent.click(head('조건 4'))
  // 역할 조건이 아닌 줄에는 담당 칸이 없다
  expect(within(section()).queryByLabelText('담당')).toBeNull()
  expect(within(section()).getByLabelText('다음')).toHaveValue('plan')
})

it('problems_rowScopedInsideRowExpanded_listScopedUnderSection', () => {
  const line = YAML.split('\n').findIndex((l) => l.includes('assigneeRole: planner')) + 1
  const problems: WorkflowProblem[] = [
    { severity: 'ERROR', code: 'START_COUNT', message: '시작 조건 문제', line: 1, column: 1, nodeKey: null },
    { severity: 'WARNING', code: 'REF_ROLE_UNKNOWN', message: '역할 문제', line, column: 1, nodeKey: null },
  ]
  renderWithProviders(<Harness problems={problems} />)
  expect(within(section()).getByText('시작 조건 문제')).toBeInTheDocument()
  // 줄 범위 문제는 그 줄을 펼친 채 그 안에
  expect(head('담당이 AI 기획자이면')).toHaveAttribute('aria-expanded', 'true')
  expect(within(section()).getByText('역할 문제')).toBeInTheDocument()
})

it('readOnly_disablesControls', async () => {
  renderWithProviders(<Harness readOnly />)
  expect(within(section()).getByRole('button', { name: '+ 조건' })).toBeDisabled()
  await userEvent.click(head('담당이 AI 기획자이면'))
  expect(within(section()).getByLabelText('담당')).toBeDisabled()
  expect(within(section()).getByRole('button', { name: '위로' })).toBeDisabled()
  expect(within(section()).getByRole('button', { name: 'AI 기획자 조건 지우기' })).toBeDisabled()
})

// 리뷰 #7 — 같은 시작 단계 문제를 다시 고르면(nonce 만 다른 focus) 접어 둔 줄을 다시 펼친다
it('sameFocusPickedAgain_reopensCollapsedRow', async () => {
  const focus = (nonce: number): DrawerFocus => ({ field: 'startSteps', startIndex: 1, nonce })
  const { rerender } = renderWithProviders(<Harness focus={focus(1)} />)
  expect(head('담당이 AI 기획자이면')).toHaveAttribute('aria-expanded', 'true')
  await userEvent.click(head('담당이 AI 기획자이면'))
  expect(head('담당이 AI 기획자이면')).toHaveAttribute('aria-expanded', 'false')
  rerender(<Harness focus={focus(2)} />)
  expect(head('담당이 AI 기획자이면')).toHaveAttribute('aria-expanded', 'true')
})

// 리뷰 #4 — 옮긴 뒤 다음 검사 결과가 오기 전까지는 옛 순번 기준 줄 문제를 숨긴다(다른 줄에 잘못 붙지 않게). 새 결과(새 객체)가 오면 다시 보인다
it('afterMove_indexProblemsHiddenUntilNextValidation', () => {
  const line = YAML.split('\n').findIndex((l) => l.includes('assigneeRole: planner')) + 1
  const listProblem: WorkflowProblem = { severity: 'ERROR', code: 'START_COUNT', message: '시작 조건 문제', line: 1, column: 1, nodeKey: null }
  const rowProblem: WorkflowProblem = { severity: 'WARNING', code: 'REF_ROLE_UNKNOWN', message: '역할 문제', line, column: 1, nodeKey: null }
  const stable = [listProblem, rowProblem]
  const { rerender } = renderWithProviders(<Harness problems={stable} />)
  expect(within(section()).getByText('역할 문제')).toBeInTheDocument()
  // 기획자 줄(문제로 펼쳐짐)을 위로 — 그 줄 번호에는 이제 팀장 줄이 있어 옛 문제가 팀장 줄에 붙으면 안 된다
  fireEvent.click(within(section()).getByRole('button', { name: '위로' }))
  expect(heads()[0]).toHaveTextContent('담당이 AI 기획자이면')
  expect(within(section()).queryByText('역할 문제')).toBeNull()
  // 순번 없는 목록 문제는 그대로 보인다
  expect(within(section()).getByText('시작 조건 문제')).toBeInTheDocument()
  // 같은 결과로 다시 그려도 숨긴 채
  rerender(<Harness problems={[...stable]} />)
  expect(within(section()).queryByText('역할 문제')).toBeNull()
  // 다음 검사 결과(새 객체)가 오면 다시 보인다
  rerender(<Harness problems={[{ ...listProblem }, { ...rowProblem }]} />)
  expect(within(section()).getByText('역할 문제')).toBeInTheDocument()
})

// WP-2179 리뷰 — 옮긴 뒤 검사 결과가 오기 전의 다른 편집으로는 숨김을 풀지 않는다(옛 순번 문제가 엉뚱한 줄에 붙지 않게)
it('afterMove_otherEditBeforeValidation_keepsHidden', () => {
  const line = YAML.split('\n').findIndex((l) => l.includes('assigneeRole: planner')) + 1
  const rowProblem: WorkflowProblem = { severity: 'WARNING', code: 'REF_ROLE_UNKNOWN', message: '역할 문제', line, column: 1, nodeKey: null }
  const onYaml = vi.fn()
  renderWithProviders(<Harness problems={[rowProblem]} onYaml={onYaml} />)
  fireEvent.click(within(section()).getByRole('button', { name: '위로' }))
  expect(within(section()).queryByText('역할 문제')).toBeNull()
  // 옮긴 줄의 도착을 바꿔 YAML 이 또 바뀌어도 같은 문제 객체면 숨긴 채
  fireEvent.change(within(section()).getByLabelText('다음'), { target: { value: 'build' } })
  expect(doc(onYaml.mock.lastCall![0]).start[0].to).toBe('build')
  expect(within(section()).queryByText('역할 문제')).toBeNull()
})

// WP-2179 리뷰 — YAML 이 옮기기 전 글로 정확히 돌아가면(여러 번 옮긴 뒤라도) 같은 문제 객체가 다시 맞으므로 다시 보인다
it('afterMove_yamlBackToPreMoveText_showsAgain', () => {
  const line = YAML.split('\n').findIndex((l) => l.includes('assigneeRole: planner')) + 1
  const rowProblem: WorkflowProblem = { severity: 'WARNING', code: 'REF_ROLE_UNKNOWN', message: '역할 문제', line, column: 1, nodeKey: null }
  const onYaml = vi.fn()
  renderWithProviders(<Harness problems={[rowProblem]} onYaml={onYaml} />)
  // 기획자 줄을 위로 → 다시 아래로(두 번째 옮기기는 숨기는 중이라 처음 글을 이어 쓴다)
  fireEvent.click(within(section()).getByRole('button', { name: '위로' }))
  expect(within(section()).queryByText('역할 문제')).toBeNull()
  fireEvent.click(within(section()).getAllByRole('button', { name: '아래로' })[0])
  expect(onYaml.mock.lastCall![0]).toBe(YAML)
  expect(within(section()).getByText('역할 문제')).toBeInTheDocument()
})
