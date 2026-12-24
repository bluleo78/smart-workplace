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

// 프로젝트 이름 목록 — 네트워크 없이 훅을 끊는다(시스템 유형은 코드 BUG 로 온다).
// 유형 목록은 「아직 로딩 전」을 재현할 수 있게 바꿀 수 있는 값으로 둔다(WP-2185 리뷰 후속)
const issueTypesMock = vi.hoisted(() => ({ data: [{ id: 1, name: 'BUG' }, { id: 2, name: 'TASK' }] as { id: number; name: string }[] | undefined }))
vi.mock('@/hooks/queries/useIssueTypes', () => ({
  useIssueTypes: () => ({ data: issueTypesMock.data }),
}))
vi.mock('@/hooks/queries/useLabels', () => ({
  useLabels: () => ({ data: [{ id: 1, name: 'AI' }, { id: 2, name: '긴급' }] }),
}))
vi.mock('@/hooks/queries/useProjectStatuses', () => ({
  useProjectStatusList: () => [{ id: 1, name: '할 일' }, { id: 2, name: '진행 중' }],
}))
// 일정 트리거의 「담당자」 후보(WP-2185) — 프로젝트 구성원
vi.mock('@/hooks/queries/useProjectMembers', () => ({
  // 구역 순서(WP-2918) — 사람 → AI · 그룹 → AI · 그룹 없음. 입력은 일부러 뒤섞어 둔다.
  useProjectMembers: () => ({ data: [
    { userId: 5, username: 'free', name: '자유봇', kind: 'AGENT', agentGroup: null },
    { userId: 3, username: 'owner', name: '오너', kind: 'HUMAN' },
    { userId: 4, username: 'bot', name: '봇', kind: 'AGENT', agentGroup: { id: 7, name: '검수팀', sortOrder: 0 } },
  ] }),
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

function Harness({ onYaml = () => {}, problems = [], readOnly = false, initial = NO_KEY, projectKey = 'WP' }: {
  projectKey?: string
  initial?: string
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
      onChange={(next) => { setYaml(next); onYaml(next) }}
      onClose={() => {}} onOpenYaml={() => {}} onOpenInstructions={() => {}} workflowId={1} narrow={false}
      problems={problems} projectKey={projectKey}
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

// ───── 일정 트리거(WP-2185) ─────

const DAILY = BASE + `triggers:
  - { on: manual }
  - on: schedule
    schedule:
      frequency: daily
      time: '09:00'
      issueTemplate:
        title: 정기 점검
        type: 버그
`

it('schedule_pickKind_writesDefaultBlock_keepsOtherTriggers_andTimeUpdatesSummary', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} initial={BASE + 'triggers:\n  - { on: manual }\n  - { on: labelAdded, label: AI }\n'} />)
  await userEvent.click(head('수동 시작'))
  await userEvent.selectOptions(within(section()).getByLabelText('트리거'), '일정')
  // 기본 일정(매일 09:00·날짜 붙은 제목 틀) + 프로젝트 첫 유형(화면 이름) — 다른 트리거는 그대로
  expect(doc(onYaml.mock.lastCall![0]).triggers).toEqual([
    { on: 'schedule', schedule: { frequency: 'daily', time: '09:00', issueTemplate: { title: '정기 작업 (날짜)', type: '버그' } } },
    { on: 'labelAdded', label: 'AI' },
  ])
  expect(head('일정 · 매일 09:00')).toHaveAttribute('aria-expanded', 'true')
  fireEvent.change(within(section()).getByLabelText('시각 (한국 시간)'), { target: { value: '01:00' } })
  expect(doc(onYaml.mock.lastCall![0]).triggers[0].schedule.time).toBe('01:00')
  expect(onYaml.mock.lastCall![0]).toContain("time: '01:00'")
  expect(heads().map((b) => b.textContent)).toEqual(['일정 · 매일 01:00', '라벨 추가 · AI'])
})

it('schedule_kindDisabledUntilTypesLoad_thenWritesFirstType', async () => {
  const loaded = issueTypesMock.data
  issueTypesMock.data = undefined
  try {
    const onYaml = vi.fn()
    const initial = BASE + 'triggers:\n  - { on: manual }\n'
    const view = renderWithProviders(<Harness onYaml={onYaml} initial={initial} />)
    await userEvent.click(head('수동 시작'))
    // 유형 목록이 오기 전에는 만들 이슈의 필수 유형을 채울 수 없어 「일정」을 고를 수 없다
    const kind = () => within(section()).getByLabelText('트리거')
    expect(within(kind()).getByRole('option', { name: '일정' })).toBeDisabled()
    expect(within(kind()).getByRole('option', { name: '라벨 추가' })).toBeEnabled()
    // 목록이 오면 고를 수 있고, 고르면 첫 유형(화면 이름)이 함께 써진다
    issueTypesMock.data = loaded
    view.rerender(<Harness onYaml={onYaml} initial={initial} />)
    expect(within(kind()).getByRole('option', { name: '일정' })).toBeEnabled()
    await userEvent.selectOptions(kind(), '일정')
    expect(doc(onYaml.mock.lastCall![0]).triggers[0].schedule.issueTemplate.type).toBe('버그')
  } finally {
    issueTypesMock.data = loaded
  }
})

it('schedule_weekly_daysToggle_writesIsoDays_andSummary', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} initial={DAILY} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  // 매일에는 요일 칸이 없다
  expect(within(section()).queryByRole('group', { name: '요일' })).toBeNull()
  await userEvent.selectOptions(within(section()).getByLabelText('반복'), '매주')
  expect(doc(onYaml.mock.lastCall![0]).triggers[1].schedule.daysOfWeek).toEqual(['MONDAY'])
  const days = within(section()).getByRole('group', { name: '요일' })
  expect(within(days).getByRole('button', { name: '월' })).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(within(days).getByRole('button', { name: '금' }))
  expect(doc(onYaml.mock.lastCall![0]).triggers[1].schedule.daysOfWeek).toEqual(['MONDAY', 'FRIDAY'])
  expect(head('일정 · 매주 월·금 09:00')).toBeInTheDocument()
  await userEvent.click(within(days).getByRole('button', { name: '월' }))
  expect(doc(onYaml.mock.lastCall![0]).triggers[1].schedule.daysOfWeek).toEqual(['FRIDAY'])
  // 매일로 돌리면 요일 목록을 지운다
  await userEvent.selectOptions(within(section()).getByLabelText('반복'), '매일')
  expect(doc(onYaml.mock.lastCall![0]).triggers[1].schedule).toEqual({ frequency: 'daily', time: '09:00', issueTemplate: { title: '정기 점검', type: '버그' } })
  // 수동 시작 줄은 손대지 않았다
  expect(doc(onYaml.mock.lastCall![0]).triggers[0]).toEqual({ on: 'manual' })
})

it('schedule_issueTemplateFields_writeApiKeys_andOptionalFieldsClear', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} initial={DAILY} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  const s = within(section())
  // 시안 용어 — 소제목 「만들 이슈」 아래 제목·유형·부모·담당, 보이는 라벨은 「반복」·「시각」(WP-2185 라이브 검수 D-1)
  expect(s.getByRole('heading', { name: '만들 이슈' })).toBeInTheDocument()
  expect(s.getByText('반복', { selector: 'label' })).toBeInTheDocument()
  expect(s.getByText('시각', { selector: 'label' })).toBeInTheDocument()
  expect(s.queryByText(/KST|주기|상위 이슈|담당자/)).toBeNull()
  // 치환 안내는 부연 글자 대신 자리 표시 예시로만 보인다(D-2) — 「#번호 는 … 로 바뀝니다」 글자는 없다
  expect(s.getByLabelText('제목')).toHaveAttribute('placeholder', '결함 탐색 #번호 (날짜)')
  expect(s.queryByText(/바뀝니다/)).toBeNull()
  // 부모 칸 자리 표시 예시는 현재 프로젝트 키로 보이고, 소제목은 위 칸과 구역이 갈리도록 mt-2 를 가진다(WP-2185)
  expect(s.getByLabelText('부모')).toHaveAttribute('placeholder', 'WP-10')
  expect(s.getByRole('heading', { name: '만들 이슈' })).toHaveClass('mt-2')
  fireEvent.change(s.getByLabelText('제목'), { target: { value: '주간 점검 #번호 (날짜)' } })
  await userEvent.selectOptions(s.getByLabelText('유형'), '태스크')
  fireEvent.change(s.getByLabelText('부모'), { target: { value: 'WP-10' } })
  await userEvent.selectOptions(s.getByLabelText('담당'), '오너')
  expect(doc(onYaml.mock.lastCall![0]).triggers[1].schedule.issueTemplate).toEqual({
    title: '주간 점검 #번호 (날짜)', type: '태스크', parentIssueKey: 'WP-10', assigneeUsername: 'owner',
  })
  // 선택 칸을 비우면 키를 지운다
  fireEvent.change(s.getByLabelText('부모'), { target: { value: '' } })
  await userEvent.selectOptions(s.getByLabelText('담당'), '없음')
  expect(doc(onYaml.mock.lastCall![0]).triggers[1].schedule.issueTemplate).toEqual({ title: '주간 점검 #번호 (날짜)', type: '태스크' })
})

it('schedule_assigneeSelect_groupsMembersIntoSectionsInOrder', async () => {
  renderWithProviders(<Harness initial={DAILY} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  const select = within(section()).getByLabelText('담당')
  const groups = [...select.querySelectorAll('optgroup')]
  expect(groups.map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)])).toEqual([
    ['사람', ['오너']],
    ['AI · 검수팀', ['봇']],
    ['AI · 그룹 없음', ['자유봇']],
  ])
})

it('schedule_problemInsideSchedule_showsInThatRow_andRemoveKeepsOthers', () => {
  const onYaml = vi.fn()
  const line = DAILY.split('\n').findIndex((l) => l.includes("time: '09:00'")) + 1
  const p = problem('SCHEDULE_OVERLAP', '같은 요일과 시각에 시작하는 일정이 이미 있습니다.', line, 'ERROR')
  renderWithProviders(<Harness onYaml={onYaml} initial={DAILY} problems={[p]} />)
  expect(head('일정 · 매일 09:00')).toHaveAttribute('aria-expanded', 'true')
  expect(within(section()).getByText(p.message)).toBeInTheDocument()
  fireEvent.click(within(section()).getByRole('button', { name: '일정 · 매일 09:00 트리거 지우기' }))
  expect(doc(onYaml.mock.lastCall![0]).triggers).toEqual([{ on: 'manual' }])
})

it('schedule_readOnly_disablesFields', async () => {
  renderWithProviders(<Harness readOnly initial={DAILY} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  const s = within(section())
  expect(s.getByLabelText('시각 (한국 시간)')).toBeDisabled()
  expect(s.getByLabelText('제목')).toBeDisabled()
  expect(s.getByLabelText('부모')).toBeDisabled()
})

it('schedule_parentPlaceholder_usesCurrentProjectKey', async () => {
  renderWithProviders(<Harness initial={DAILY} projectKey="PLAN" />)
  await userEvent.click(head('일정 · 매일 09:00'))
  expect(within(section()).getByLabelText('부모')).toHaveAttribute('placeholder', 'PLAN-10')
})

// ───── 겹침 설정 schedule.overlap (WP-3364) ─────

const OVERLAP_LABEL = '이전 실행이 남아 있으면'

it('schedule_overlap_defaultsToAllow_listsThreeOptions_beforeIssueHeading', async () => {
  renderWithProviders(<Harness initial={DAILY} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  const select = within(section()).getByLabelText(OVERLAP_LABEL)
  expect(select).toHaveValue('allow')
  expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['함께 시작', '이번 회차 건너뜀', '이전 실행 취소하고 시작'])
  // 「만들 이슈」 소제목보다 앞에 있다
  const heading = within(section()).getByRole('heading', { name: '만들 이슈' })
  expect(select.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('schedule_overlap_writesKey_redrawsFromYaml_andAllowRemovesKey', async () => {
  const onYaml = vi.fn()
  const view = renderWithProviders(<Harness onYaml={onYaml} initial={DAILY} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  await userEvent.selectOptions(within(section()).getByLabelText(OVERLAP_LABEL), '이전 실행 취소하고 시작')
  const written = onYaml.mock.lastCall![0]
  expect(doc(written).triggers[1].schedule.overlap).toBe('replace')
  await userEvent.selectOptions(within(section()).getByLabelText(OVERLAP_LABEL), '함께 시작')
  expect(doc(onYaml.mock.lastCall![0]).triggers[1].schedule).not.toHaveProperty('overlap')
  // 써진 YAML 로 처음부터 다시 그려도 고른 값이 보인다
  view.unmount()
  renderWithProviders(<Harness initial={written} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  expect(within(section()).getByLabelText(OVERLAP_LABEL)).toHaveValue('replace')
})

it('schedule_overlap_unknownValue_shownAsCurrentValue', async () => {
  renderWithProviders(<Harness initial={DAILY.replace("      time: '09:00'\n", "      time: '09:00'\n      overlap: queue\n")} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  const select = within(section()).getByLabelText(OVERLAP_LABEL)
  expect(select).toHaveValue('queue')
  expect(within(select).getByRole('option', { name: 'queue' })).toBeInTheDocument()
})

it('schedule_overlap_readOnly_disabled', async () => {
  renderWithProviders(<Harness readOnly initial={DAILY} />)
  await userEvent.click(head('일정 · 매일 09:00'))
  expect(within(section()).getByLabelText(OVERLAP_LABEL)).toBeDisabled()
})
