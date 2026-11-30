// 시작 노드 서랍 「트리거」 절(WP-2182) — 기본 둘, + 트리거, 종류·거르기 바꾸기, 접힌 줄 요약, 지우기, 검사 문제, 읽기 전용.
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useMemo, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'
import { renderWithProviders } from '@/test/renderWithProviders'

import { parseWorkflowGraph } from './graphYaml'
import { NodeDrawer } from './NodeDrawer'

// 프로젝트 이름 목록 — 네트워크 없이 훅을 끊는다(시스템 유형은 코드 BUG 로 온다)
vi.mock('@/hooks/queries/useIssueTypes', () => ({
  useIssueTypes: () => ({ data: [{ id: 1, name: 'BUG' }, { id: 2, name: 'TASK' }] }),
}))
vi.mock('@/hooks/queries/useLabels', () => ({
  useLabels: () => ({ data: [{ id: 1, name: 'AI' }, { id: 2, name: '긴급' }] }),
}))
vi.mock('@/hooks/queries/useProjectStatuses', () => ({
  useProjectStatusList: () => [{ id: 1, name: '할 일' }, { id: 2, name: '진행 중' }],
}))

const BASE = `schema: genia/workflow@1
name: 흐름
roles:
  lead: { name: AI 팀장 }
nodes:
  start: { type: start, name: 시작 }
  triage: { type: agent_task, name: 분류, role: lead, outcomes: { ok: { to: finish } } }
  finish: { type: end, name: 끝 }
`
const NO_KEY = BASE + `start:
  - { when: { assigneeRole: lead }, to: triage }
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (y: string) => parse(y) as Record<string, any>

function Harness({ onYaml = () => {}, problems = [], readOnly = false, initial = NO_KEY }: {
  initial?: string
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
      problems={problems} projectKey="WP"
    />
  )
}

const section = () => within(screen.getByRole('complementary', { name: '노드 설정' })).getByRole('region', { name: '트리거' })
const heads = () => within(section()).getAllByRole('button').filter((b) => b.hasAttribute('aria-expanded'))
const head = (text: string) => {
  const found = heads().find((b) => b.textContent?.startsWith(text))
  if (!found) throw new Error(`줄 없음: ${text}`)
  return found
}
const problem = (code: string, message: string, line = 1, severity: 'ERROR' | 'WARNING' = 'WARNING'): WorkflowProblem => ({ severity, code, message, line, column: 1, nodeKey: null })

it('noTriggersKey_showsDefaultManualAndAssigned', () => {
  renderWithProviders(<Harness />)
  expect(heads().map((b) => b.textContent)).toEqual(['수동 시작', '담당 지정'])
})

it('addTrigger_writesDefaultsFirst_thenNewIssueCreatedRow_expanded', () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  fireEvent.click(within(section()).getByRole('button', { name: '+ 트리거' }))
  expect(doc(onYaml.mock.lastCall![0]).triggers).toEqual([{ on: 'manual' }, { on: 'assigned' }, { on: 'issueCreated' }])
  expect(heads().map((b) => b.textContent)).toEqual(['수동 시작', '담당 지정', '이슈 생성'])
  expect(heads()[2]).toHaveAttribute('aria-expanded', 'true')
})

it('changeKindToLabelAdded_showsRequiredLabelSelect_withoutAll', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  fireEvent.click(within(section()).getByRole('button', { name: '+ 트리거' }))
  await userEvent.selectOptions(within(section()).getByLabelText('트리거'), '라벨 추가')
  const label = within(section()).getByLabelText('라벨')
  expect(within(label).queryByRole('option', { name: '전체' })).toBeNull()
  await userEvent.selectOptions(label, 'AI')
  expect(doc(onYaml.mock.lastCall![0]).triggers[2]).toEqual({ on: 'labelAdded', label: 'AI' })
  expect(head('라벨 추가 · AI')).toBeInTheDocument()
})

it('issueCreated_pickType_summaryShowsScreenName_andAllClearsKey', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} initial={BASE + 'triggers:\n  - { on: issueCreated }\n'} />)
  await userEvent.click(head('이슈 생성'))
  const type = within(section()).getByLabelText('유형')
  // 전체 + 프로젝트 유형(시스템 유형은 화면 이름)
  expect(within(type).getAllByRole('option').map((o) => o.textContent)).toEqual(['전체', '버그', '태스크'])
  await userEvent.selectOptions(type, '버그')
  // YAML 에는 화면 이름을 적는다
  expect(doc(onYaml.mock.lastCall![0]).triggers).toEqual([{ on: 'issueCreated', type: '버그' }])
  expect(head('이슈 생성 · 버그')).toBeInTheDocument()
  await userEvent.selectOptions(type, '전체')
  expect(doc(onYaml.mock.lastCall![0]).triggers).toEqual([{ on: 'issueCreated' }])
})

it('codeAndCaseInYaml_readAsScreenName', () => {
  renderWithProviders(<Harness initial={BASE + 'triggers:\n  - { on: issueCreated, type: BUG }\n  - { on: labelAdded, label: ai }\n'} />)
  expect(heads().map((b) => b.textContent)).toEqual(['이슈 생성 · 버그', '라벨 추가 · AI'])
})

it('valueNotInProject_stillShownAsCurrentValue', async () => {
  renderWithProviders(<Harness initial={BASE + 'triggers:\n  - { on: statusChanged, status: 사라진 상태 }\n'} />)
  expect(heads()[0]).toHaveTextContent('상태 변경 · 사라진 상태')
  await userEvent.click(heads()[0])
  expect(within(section()).getByLabelText('상태')).toHaveValue('사라진 상태')
})

it('assigned_roleFilter_allAndRoleName', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(head('담당 지정'))
  await userEvent.selectOptions(within(section()).getByLabelText('담당 역할'), 'AI 팀장')
  expect(doc(onYaml.mock.lastCall![0]).triggers[1]).toEqual({ on: 'assigned', role: 'lead' })
  expect(head('담당 지정 · AI 팀장')).toBeInTheDocument()
})

it('removeAll_leavesEmptyList_andEmptyProblemShownUnderSection', () => {
  const onYaml = vi.fn()
  const empty = problem('START_TRIGGERS_EMPTY', '트리거가 없습니다 — 이 워크플로우는 시작되지 않습니다.')
  renderWithProviders(<Harness onYaml={onYaml} problems={[empty]} />)
  fireEvent.click(within(section()).getByRole('button', { name: '수동 시작 트리거 지우기' }))
  fireEvent.click(within(section()).getByRole('button', { name: '담당 지정 트리거 지우기' }))
  expect(doc(onYaml.mock.lastCall![0]).triggers).toEqual([])
  expect(within(section()).getByText('트리거가 없습니다 — 이 워크플로우는 시작되지 않습니다.')).toBeInTheDocument()
})

it('triggerProblemWithLine_showsInsideThatRow', () => {
  const yaml = BASE + 'triggers:\n  - { on: manual }\n  - { on: labelAdded }\n'
  const line = yaml.split('\n').findIndex((l) => l.includes('labelAdded')) + 1
  const p = problem('START_TRIGGER_VALUE_REQUIRED', '라벨 추가 트리거에는 라벨을, 상태 변경 트리거에는 상태를 골라 주세요.', line, 'ERROR')
  renderWithProviders(<Harness initial={yaml} problems={[p]} />)
  // 문제가 걸린 줄은 펼쳐지고 그 줄 안에 문구가 보인다
  expect(heads()[1]).toHaveAttribute('aria-expanded', 'true')
  expect(heads()[0]).toHaveAttribute('aria-expanded', 'false')
  expect(within(section()).getByText(p.message)).toBeInTheDocument()
})

it('removeEarlierRow_rowIndexedProblemNotShownOnShiftedRow_untilNextValidation', () => {
  const yaml = BASE + 'triggers:\n  - { on: manual }\n  - { on: labelAdded }\n'
  const line = yaml.split('\n').findIndex((l) => l.includes('labelAdded')) + 1
  const p = problem('START_TRIGGER_VALUE_REQUIRED', '라벨 추가 트리거에는 라벨을, 상태 변경 트리거에는 상태를 골라 주세요.', line, 'ERROR')
  renderWithProviders(<Harness initial={yaml} problems={[p]} />)
  expect(within(section()).getByText(p.message)).toBeInTheDocument()
  // 앞 줄을 지우면 문제 순번(1)이 옛 순서 기준이라 밀린 줄에 붙으면 안 된다 — 다음 검사 결과 전까지 숨긴다
  fireEvent.click(within(section()).getByRole('button', { name: '수동 시작 트리거 지우기' }))
  expect(heads().map((b) => b.textContent)).toEqual(['라벨 추가'])
  expect(within(section()).queryByText(p.message)).toBeNull()
})

it('readOnly_disablesAddAndTrash', () => {
  renderWithProviders(<Harness readOnly />)
  expect(within(section()).getByRole('button', { name: '+ 트리거' })).toBeDisabled()
  expect(within(section()).getByRole('button', { name: '수동 시작 트리거 지우기' })).toBeDisabled()
})
