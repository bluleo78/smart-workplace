// 시작 노드 서랍 「시작 단계」 절(WP-2179) — 줄 머리, 「+ 조건」, 위로·아래로, 역할·다음 바꾸기, 지우기, 고정 줄, 칸 문제.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { useMemo, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import { createLabel } from '../../../../e2e/factories/label.factory'
import type { DrawerFocus } from './drawerModel'
import { parseWorkflowGraph, REFUSE_LABELS_LOADING, REFUSE_NO_ROLE_OR_LABEL, REFUSE_NO_TARGET } from './graphYaml'
import { NodeDrawer } from './NodeDrawer'

// jsdom 은 :focus-visible 판정이 믿을 수 없어, 키보드/마우스 여부를 테스트가 정한다(WP-2194)
const kb = vi.hoisted(() => ({ value: true }))
vi.mock('@/hooks/useRestoreFocusOnExit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useRestoreFocusOnExit')>()),
  isKeyboardFocused: () => kb.value,
}))
beforeEach(() => { kb.value = true })
// 유형 조건 값 목록 — 시스템 유형은 코드(BUG)로 온다(빈 목록 시험을 위해 바꿀 수 있게 둔다)
const typesState = vi.hoisted(() => ({ list: [{ id: 1, name: 'BUG' }, { id: 2, name: 'TASK' }] as { id: number; name: string }[] }))
vi.mock('@/hooks/queries/useIssueTypes', () => ({
  useIssueTypes: () => ({ data: typesState.list }),
}))
vi.mock('@/hooks/queries/useProjectStatuses', () => ({ useProjectStatusList: () => [] }))
// 라벨 목록은 프로젝트 API에서 읽는다. 라벨을 선택하는 테스트에서만 실제 후보를 내려 준다.
beforeEach(() => serveProjectLabels())

function serveProjectLabels(...names: string[]) {
  server.use(http.get('/api/v1/projects/WP/labels', () => HttpResponse.json(names.map((name) => createLabel({ name })))))
}
// 「트리거」 절의 일정 담당자 후보(WP-2185)도 이 파일의 관심 밖 — 비운다
vi.mock('@/hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: [] }) }))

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
function Harness({ onYaml = () => {}, problems = [], readOnly = false, initial = YAML, focus, ignoreChange = false }: {
  /** 부모가 onChange 를 거절하는 경우 — yaml 을 바꾸지 않는다 */
  ignoreChange?: boolean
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
    <NodeDrawer savedYaml={undefined}
      yaml={yaml} graph={parsed.graph} nodeKey="start" tab="settings" onTabChange={() => {}} readOnly={readOnly}
      onChange={(next) => { if (!ignoreChange) setYaml(next); onYaml(next) }}
      onClose={() => {}} onOpenYaml={() => {}} onOpenInstructions={() => {}} workflowId={1} narrow={false}
      problems={problems} focus={focus} projectKey="WP"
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

// 역할도 라벨도 없으면 둘 중 하나를 먼저 더하라고 알린다(WP-2186 리뷰 — 라벨 조건도 새 줄을 만들 수 있다)
it('addCondition_disabledWithReasonWithoutRoles', async () => {
  renderWithProviders(<Harness initial={YAML.replace(/roles:\n(?: {2}.*\n){3}/, 'roles: {}\n')} />)
  const button = await within(section()).findByRole('button', { name: `+ 조건 — ${REFUSE_NO_ROLE_OR_LABEL}` })
  expect(REFUSE_NO_ROLE_OR_LABEL).toBe('담당 역할이나 프로젝트 라벨이 없어 조건을 더할 수 없습니다 — 역할 또는 라벨을 먼저 더해 주세요')
  // 이유 감싸개(role=button)는 aria-disabled, 안의 실제 단추는 disabled
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button.querySelector('button')).toBeDisabled()
})

// 역할이 없고 라벨 목록을 아직 읽는 중이면, 라벨이 없다고 하지 않고 읽는 중이라고 알린다
it('addCondition_disabledWhileLabelsLoading_showsLoadingReason', async () => {
  server.use(http.get('/api/v1/projects/WP/labels', async () => {
    await delay('infinite')
    return HttpResponse.json([])
  }))
  renderWithProviders(<Harness initial={YAML.replace(/roles:\n(?: {2}.*\n){3}/, 'roles: {}\n')} />)
  const button = await within(section()).findByRole('button', { name: `+ 조건 — ${REFUSE_LABELS_LOADING}` })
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

// WP-2194 — 「+ 조건」이 이유로 꺼져 있을 때 마지막 줄을 지우면 초점이 이유 감싸개에 남는다(body 로 떨어지지 않게)
it('remove_lastRow_addDisabledWithReason_focusesReasonWrapper', async () => {
  const y = 'schema: genia/workflow@1\nname: 흐름\nroles: {}\nnodes:\n  start: { type: start, name: 시작 }\n  a: { type: agent_task, name: 가, outcomes: { ok: { to: end } } }\n  end: { type: end, name: 끝 }\nstart:\n  - { when: { assigneeRole: ghost }, to: a }\n'
  renderWithProviders(<Harness initial={y} />)
  await userEvent.click(within(section()).getByRole('button', { name: /조건 지우기$/ }))
  expect(heads()).toHaveLength(0)
  expect(document.activeElement).toBe(await within(section()).findByRole('button', { name: `+ 조건 — ${REFUSE_NO_ROLE_OR_LABEL}` }))
})

// WP-2194 — 마우스로 지우면 이유 감싸개로 초점을 주지 않는다(툴팁이 저절로 열리지 않게)
it('remove_lastRow_addDisabled_byMouse_doesNotFocusReasonWrapper', async () => {
  kb.value = false
  const y = 'schema: genia/workflow@1\nname: 흐름\nroles: {}\nnodes:\n  start: { type: start, name: 시작 }\n  a: { type: agent_task, name: 가, outcomes: { ok: { to: end } } }\n  end: { type: end, name: 끝 }\nstart:\n  - { when: { assigneeRole: ghost }, to: a }\n'
  renderWithProviders(<Harness initial={y} />)
  await userEvent.click(within(section()).getByRole('button', { name: /조건 지우기$/ }))
  expect(heads()).toHaveLength(0)
  const wrapper = await within(section()).findByRole('button', { name: `+ 조건 — ${REFUSE_NO_ROLE_OR_LABEL}` })
  expect(document.activeElement).not.toBe(wrapper)
  expect(screen.queryByRole('tooltip')).toBeNull()
})

// WP-2194 — 부모가 변경을 거절해 YAML 이 그대로면 초점 요청을 적용하지 않는다(옛 코드는 거절 직후 0번 줄 단추로 초점이 건너뛰었다)
it('move_whenParentIgnoresChange_doesNotMoveFocusToOtherRow', async () => {
  renderWithProviders(<Harness ignoreChange />)
  await userEvent.click(head('담당이 AI 기획자이면'))
  const up = within(section()).getByRole('button', { name: '위로' })
  // 키보드로 누른 것처럼 단추가 초점을 쥔 채 누른다
  up.focus()
  fireEvent.click(up)
  const active = document.activeElement
  for (const name of ['아래로', '위로']) {
    for (const b of within(section()).queryAllByRole('button', { name })) expect(active).not.toBe(b)
  }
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

/** 초점 단추가 속한 줄(Collapsible 루트)의 머리 글 */
const focusedRowHead = () => {
  // 가장 가까운 조상 중 머리(aria-expanded 단추)를 품은 것이 줄 루트다
  let row = (document.activeElement as HTMLElement).parentElement
  while (row && !row.querySelector('button[aria-expanded]')) row = row.parentElement
  return row?.querySelector('button[aria-expanded]')?.textContent
}

it('moveUp_keepsFocusOnSameButtonOfMovedRow', async () => {
  renderWithProviders(<Harness />)
  await userEvent.click(head('담당이 AI 개발자이면'))
  await userEvent.click(within(section()).getByRole('button', { name: '위로' }))
  expect(document.activeElement).toBe(within(section()).getByRole('button', { name: '위로' }))
  expect(focusedRowHead()).toBe('담당이 AI 개발자이면 → 개발')
  expect(heads()[1].textContent).toBe('담당이 AI 개발자이면 → 개발')
  // 첫 줄이 되면 「위로」가 꺼지므로 초점은 「아래로」
  await userEvent.click(within(section()).getByRole('button', { name: '위로' }))
  expect(heads()[0].textContent).toBe('담당이 AI 개발자이면 → 개발')
  expect(document.activeElement).toBe(within(section()).getByRole('button', { name: '아래로' }))
})

it('moveDown_keepsFocusOnDownButton', async () => {
  renderWithProviders(<Harness />)
  await userEvent.click(heads()[0])
  await userEvent.click(within(section()).getByRole('button', { name: '아래로' }))
  expect(document.activeElement).toBe(within(section()).getByRole('button', { name: '아래로' }))
  expect(heads()[1].textContent).toBe('담당이 AI 팀장이면 → 분류')
  expect(focusedRowHead()).toBe('담당이 AI 팀장이면 → 분류')
})

it('remove_focusesNextRowHead_thenPreviousHead_thenAddButton', async () => {
  renderWithProviders(<Harness />)
  await userEvent.click(within(section()).getByRole('button', { name: 'AI 팀장 조건 지우기' }))
  expect(document.activeElement).toBe(heads()[0])
  expect(heads()[0].textContent).toBe('담당이 AI 기획자이면 → 기획')
  await userEvent.click(within(section()).getByRole('button', { name: 'AI 개발자 조건 지우기' }))
  expect(document.activeElement).toBe(head('담당이 AI 기획자이면'))
  await userEvent.click(within(section()).getByRole('button', { name: 'AI 기획자 조건 지우기' }))
  expect(document.activeElement).toBe(within(section()).getByRole('button', { name: '+ 조건' }))
})

it('conditionToType_headReadsTypeName_andYamlUsesScreenName', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(head('담당이 AI 팀장이면'))
  await userEvent.selectOptions(within(section()).getByLabelText('조건'), '유형')
  // 첫 유형(버그)으로 바뀌고 담당 키는 지워진다
  expect(doc(onYaml.mock.lastCall![0]).start[0]).toEqual({ when: { issueType: '버그' }, to: 'triage' })
  expect(heads()[0]).toHaveTextContent('유형이 버그이면 → 분류')
  await userEvent.selectOptions(within(section()).getByLabelText('유형'), '태스크')
  expect(heads()[0]).toHaveTextContent('유형이 태스크이면 → 분류')
  await userEvent.selectOptions(within(section()).getByLabelText('조건'), '담당')
  expect(doc(onYaml.mock.lastCall![0]).start[0]).toEqual({ when: { assigneeRole: 'lead' }, to: 'triage' })
})

it('conditionToType_withoutProjectTypes_typeOptionDisabled', async () => {
  // 유형 목록이 비어 있으면(아직 못 읽음·없음) 「유형」을 고를 수 없게 끈다 — 골라도 조용히 「담당」으로 되돌아가지 않게
  const onYaml = vi.fn()
  typesState.list = []
  try {
    renderWithProviders(<Harness onYaml={onYaml} />)
    await userEvent.click(head('담당이 AI 팀장이면'))
    const kind = within(section()).getByLabelText('조건')
    expect(within(kind).getByRole('option', { name: '유형' })).toBeDisabled()
    expect(within(kind).getByRole('option', { name: '담당' })).toBeEnabled()
    expect(onYaml).not.toHaveBeenCalled()
  } finally {
    typesState.list = [{ id: 1, name: 'BUG' }, { id: 2, name: 'TASK' }]
  }
})

it('typeCondition_withoutRoles_roleOptionDisabled', async () => {
  // 역할이 하나도 없으면 「담당」으로 바꿀 값이 없다 — 고를 수 없게 끈다(유형은 지금 값이라 켜져 있다)
  const noRoles = `schema: genia/workflow@1
name: 흐름
nodes:
  start: { type: start, name: 시작 }
  work: { type: human_task, name: 일, outcomes: { ok: { to: finish } } }
  finish: { type: end, name: 끝 }
start:
  - { when: { issueType: BUG }, to: work }
`
  renderWithProviders(<Harness initial={noRoles} />)
  await userEvent.click(head('유형이 버그이면'))
  const kind = within(section()).getByLabelText('조건')
  expect(within(kind).getByRole('option', { name: '담당' })).toBeDisabled()
  expect(within(kind).getByRole('option', { name: '유형' })).toBeEnabled()
})

it('typeCondition_codeInYaml_readAsScreenName', () => {
  renderWithProviders(<Harness initial={YAML.replace('{ assigneeRole: lead }', '{ issueType: BUG }')} />)
  expect(heads()[0]).toHaveTextContent('유형이 버그이면 → 분류')
})

it('프로젝트 라벨을 고르면 시작 단계 머리와 YAML에 같은 이름이 반영된다', async () => {
  serveProjectLabels('AI 개발팀', '긴급')
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(head('담당이 AI 팀장이면'))
  const kind = within(section()).getByLabelText('조건')
  await waitFor(() => expect(within(kind).getByRole('option', { name: '라벨' })).toBeEnabled())
  await userEvent.selectOptions(kind, '라벨')
  const labels = within(section()).getByLabelText('라벨')
  expect(labels).toHaveValue('AI 개발팀')
  await userEvent.selectOptions(labels, '긴급')
  expect(heads()[0]).toHaveTextContent('라벨이 긴급이면 → 분류')
  expect(doc(onYaml.mock.lastCall![0]).start[0]).toEqual({ when: { issueLabel: '긴급' }, to: 'triage' })
})

it('목록에 없는 라벨을 그대로 보여 주고 도착 노드를 바꿔도 라벨을 보존한다', async () => {
  serveProjectLabels('AI 개발팀')
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} initial={YAML.replace('{ assigneeRole: lead }', '{ issueLabel: "  Old Label  " }')} />)
  expect(heads()[0]).toHaveTextContent('라벨이 Old Label 이면 → 분류')
  await userEvent.click(heads()[0])
  const labels = within(section()).getByLabelText('라벨')
  expect(await within(labels).findByRole('option', { name: 'AI 개발팀' })).toBeEnabled()
  expect(labels).toHaveValue('  Old Label  ')
  await userEvent.selectOptions(within(section()).getByLabelText('다음'), 'plan')
  expect(doc(onYaml.mock.lastCall![0]).start[0]).toEqual({ when: { issueLabel: '  Old Label  ' }, to: 'plan' })
})

it('대소문자와 앞뒤 공백이 다른 라벨 참조는 프로젝트 라벨 이름으로 보여 준다', async () => {
  serveProjectLabels('Platform')
  renderWithProviders(<Harness initial={YAML.replace('{ assigneeRole: lead }', '{ issueLabel: "  pLaTfOrM  " }')} />)
  expect(await within(section()).findByRole('button', { name: '라벨이 Platform이면 → 분류' })).toBeInTheDocument()
})

it('역할이 없으면 아직 쓰지 않은 라벨을 먼저 추가하고 모두 쓴 뒤 처음 라벨을 쓴다', async () => {
  serveProjectLabels('Platform', '긴급')
  const onYaml = vi.fn()
  const yaml = `schema: genia/workflow@1
name: 흐름
nodes:
  start: { type: start, name: 시작 }
  work: { type: human_task, name: 일, outcomes: { ok: { to: finish } } }
  finish: { type: end, name: 끝 }
start:
  - { when: { issueLabel: "  pLaTfOrM  " }, to: work }
`
  renderWithProviders(<Harness initial={yaml} onYaml={onYaml} />)
  const add = within(section()).getByRole('button', { name: '+ 조건' })
  await waitFor(() => expect(add).toBeEnabled())
  await userEvent.click(add)
  expect(heads()[1]).toHaveTextContent('라벨이 긴급이면 → 일')
  await userEvent.click(add)
  expect(doc(onYaml.mock.lastCall![0]).start).toEqual([
    { when: { issueLabel: '  pLaTfOrM  ' }, to: 'work' },
    { when: { issueLabel: '긴급' }, to: 'work' },
    { when: { issueLabel: 'Platform' }, to: 'work' },
  ])
})
