// 노드 서랍 「설정」 탭(WP-2179) — 절 구성(담당·지시/안내·출력), 저장소 사용, 출력 펼침 줄 편집 → YAML, 칸 아래 경고, YAML use 보존.
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { DrawerFocus, NodeDrawerTab } from './drawerModel'
import { parseWorkflowGraph, REFUSE_ADD_OUTPUT } from './graphYaml'
import { NodeDrawer } from './NodeDrawer'
import { NodeOutputsSection } from './NodeOutputsSection'

const YAML = `schema: genia/workflow@1
name: 흐름
roles:
  dev: { name: 개발자 }
  owner: { name: 확인자 }
shared:
  a: 공통 규칙
nodes:
  start: { type: start }
  build:
    type: agent_task
    name: 개발
    role: dev
    requires: [local-repo, gpu]
    use: [a]
    instructions: |
      설계에 따라 구현한다
    outputs:
      prUrl: { type: url, required: true, name: PR }
      when: { type: date, name: 날짜 }
    outcomes:
      done: { to: confirm }
  plain:
    type: agent_task
    name: 정리
    role: dev
    outcomes:
      done: { to: confirm }
  confirm:
    type: human_task
    name: 확인
    role: owner
    instructions: |
      확인하세요
    outcomes:
      ok: { to: finish }
  finish: { type: end }
start:
  - { when: { assigneeRole: dev }, to: build }
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (y: string) => parse(y) as Record<string, any>

/** YAML 에서 text 가 처음 나오는 줄 번호(1부터) — 검사 문제의 line 을 만든다 */
const lineOf = (text: string) => YAML.split('\n').findIndex((l) => l.includes(text)) + 1

/** 부모처럼 yaml·탭을 들고 onChange·onTabChange 결과를 다시 내려 주는 하네스 — 「설정」 탭에서 시작한다 */
function Harness({ nodeKey, onYaml = () => {}, problems = [], initial = YAML, focus }: {
  nodeKey: string
  /** 검사 결과에서 고른 것처럼 주는 focus */
  focus?: DrawerFocus
  onYaml?: (y: string) => void
  problems?: WorkflowProblem[]
  /** 시작 YAML — 기본은 YAML */
  initial?: string
}) {
  const [yaml, setYaml] = useState(initial)
  const [tab, setTab] = useState<NodeDrawerTab>('settings')
  const parsed = useMemo(() => parseWorkflowGraph(yaml), [yaml])
  if (!('graph' in parsed)) return null
  return (
    <NodeDrawer
      yaml={yaml}
      graph={parsed.graph}
      nodeKey={nodeKey}
      tab={tab}
      onTabChange={setTab}
      readOnly={false}
      onChange={(next) => { setYaml(next); onYaml(next) }}
      onClose={() => {}}
      onOpenYaml={() => {}}
      onOpenInstructions={() => {}}
      workflowId={1} projectKey=""
      narrow={false}
      problems={problems}
      focus={focus}
    />
  )
}

const drawer = () => screen.getByRole('complementary', { name: '노드 설정' })
const sections = () => within(drawer()).getAllByRole('region').map((r) => r.getAttribute('aria-label'))
const outputs = () => within(drawer()).getByRole('region', { name: '출력' })

/** 접힌 출력 줄 머리를 눌러 펼친다 — 휴지통이 아닌 펼침 머리(aria-expanded)만 고른다 */
async function expandOutput(title: string) {
  await userEvent.click(within(outputs()).getByRole('button', { name: new RegExp('^' + title), expanded: false }))
}

it('agentTask_sectionsAreRoleInstructionsOutputs', () => {
  renderWithProviders(<Harness nodeKey="build" />)
  expect(sections()).toEqual(['담당', '지시', '출력'])
  expect(within(drawer()).getByRole('checkbox', { name: '저장소 사용' })).toBeChecked()
})

it('agentTaskWithoutOutputs_hasNoOutputsSection', () => {
  renderWithProviders(<Harness nodeKey="plain" />)
  expect(sections()).toEqual(['담당', '지시'])
})

it('humanTask_sectionsAreRoleGuide_noRepoCheckbox', () => {
  renderWithProviders(<Harness nodeKey="confirm" />)
  expect(sections()).toEqual(['담당', '안내'])
  expect(within(drawer()).queryByRole('checkbox', { name: '저장소 사용' })).toBeNull()
  expect(within(drawer()).getByRole('button', { name: '안내 편집' })).toHaveTextContent('편집')
})

it('repoCheckbox_toggle_onlyLocalRepoChanges', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  await userEvent.click(within(drawer()).getByRole('checkbox', { name: '저장소 사용' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.requires).toEqual(['gpu'])
  await userEvent.click(within(drawer()).getByRole('checkbox', { name: '저장소 사용' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.requires).toEqual(['gpu', 'local-repo'])
})

it('outputRow_collapsed_showsKoreanSummaryWithoutEnglish', () => {
  renderWithProviders(<Harness nodeKey="build" />)
  const head = within(outputs()).getByRole('button', { name: /^PR/, expanded: false })
  expect(head).toHaveTextContent('PRURL · 필수')
  // 필수가 아니면 유형만 — 넷 밖의 유형(date)은 YAML 값 그대로
  expect(within(outputs()).getByRole('button', { name: /^날짜/, expanded: false })).toHaveTextContent(/^날짜date$/)
  const text = drawer().textContent ?? ''
  expect(text).not.toContain('prUrl')
  expect(text).not.toContain('string')
  expect(text).not.toMatch(/url/)
  expect(text).not.toContain('local-repo')
})

it('outputRow_expand_changeTypeToNumber_writesYaml', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  await expandOutput('PR')
  const type = within(outputs()).getByLabelText('유형')
  expect(within(type).getAllByRole('option').map((o) => o.textContent)).toEqual(['텍스트', '숫자', '체크박스', 'URL', '선택'])
  expect(within(outputs()).getByLabelText('키')).toHaveValue('prUrl')
  fireEvent.change(type, { target: { value: 'number' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs.prUrl).toEqual({ type: 'number', required: true, name: 'PR' })
  // 필수를 끄면 요약에서 「필수」가 빠진다
  await userEvent.click(within(outputs()).getByLabelText('필수'))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs.prUrl.required).toBeUndefined()
  expect(within(outputs()).getByRole('button', { name: /^PR/, expanded: true })).toHaveTextContent(/^PR숫자$/)
})

it('outputRow_unknownType_keptInSelectAndAfterOtherEdits', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  await expandOutput('날짜')
  const type = within(outputs()).getByLabelText('유형')
  expect(type).toHaveValue('date')
  expect(within(type).getAllByRole('option').map((o) => o.getAttribute('value'))).toContain('date')
  fireEvent.change(within(outputs()).getByLabelText('이름'), { target: { value: '마감일' } })
  await userEvent.click(within(outputs()).getByLabelText('필수'))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs.when).toEqual({ type: 'date', required: true, name: '마감일' })
})

it('outputsSection_addButton_addsValueNExpanded', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  fireEvent.click(within(outputs()).getByRole('button', { name: '+ 추가' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs.value_1).toEqual({ type: 'string', name: '값 1' })
  // 새 줄만 펼친 채로 열린다
  expect(within(outputs()).getByRole('button', { name: /^값 1/, expanded: true })).toBeInTheDocument()
  expect(within(outputs()).getByLabelText('키')).toHaveValue('value_1')
})

// WP-2179 리뷰 — 「+ 추가」가 거절되면(YAML 그대로) 이유를 알리고 YAML 은 올리지 않는다
it('outputsSection_addRefused_toastsReason', () => {
  // 출력 절만 그려, YAML 에 없는 노드 키를 준다 — addOutput 이 고칠 노드를 못 찾아 YAML 을 그대로 돌려준다(모듈 목 없이 실제 거절)
  // 실제 sonner toast 객체를 바꿔 치지 않고 info 만 잠시 엿본다(끝나면 되돌린다)
  const info = vi.spyOn(toast, 'info').mockImplementation(() => 1)
  const onChange = vi.fn()
  try {
    renderWithProviders(
      <NodeOutputsSection
        yaml={YAML} nodeKey="gone" outputs={[{ key: 'pr', type: 'url', required: true, name: 'PR' }]}
        readOnly={false} onChange={onChange} setOutputs={() => {}} problems={[]}
      />,
    )
    fireEvent.click(within(screen.getByRole('region', { name: '출력' })).getByRole('button', { name: '+ 추가' }))
    expect(info).toHaveBeenCalledWith(REFUSE_ADD_OUTPUT)
    expect(onChange).not.toHaveBeenCalled()
  } finally {
    info.mockRestore()
  }
})

it('roleProblem_capabilityMissing_showsUnderRoleWithWarningBorder', () => {
  const problems: WorkflowProblem[] = [
    { severity: 'WARNING', code: 'CAPABILITY_MISSING', message: 'AI 개발자03은(는) 저장소를 쓸 수 없습니다', line: lineOf('role: dev'), column: 1, nodeKey: 'build' },
  ]
  renderWithProviders(<Harness nodeKey="build" problems={problems} />)
  const role = within(drawer()).getByRole('region', { name: '담당' })
  expect(within(role).getByText('AI 개발자03은(는) 저장소를 쓸 수 없습니다')).toBeInTheDocument()
  const select = within(role).getByLabelText('담당 역할 선택')
  expect(select).toHaveClass('border-warning')
  expect(select).toHaveAttribute('aria-invalid', 'true')
})

it('outputProblem_rowStartsExpandedWithMessageInside', () => {
  const problems: WorkflowProblem[] = [
    { severity: 'ERROR', code: 'CONTEXT_TYPE_MISMATCH', message: '분기 조건과 유형이 맞지 않습니다', line: lineOf('prUrl:'), column: 1, nodeKey: 'build' },
  ]
  renderWithProviders(<Harness nodeKey="build" problems={problems} />)
  // 문제가 걸린 줄만 펼쳐 그 안에 문구를 보인다
  expect(within(outputs()).getByRole('button', { name: /^PR/, expanded: true })).toBeInTheDocument()
  expect(within(outputs()).getByRole('button', { name: /^날짜/, expanded: false })).toBeInTheDocument()
  expect(within(outputs()).getByText('분기 조건과 유형이 맞지 않습니다')).toBeInTheDocument()
})

it('focusOnOutput_rowStartsExpanded', () => {
  renderWithProviders(
    <NodeDrawerWithFocus />,
  )
  expect(within(outputs()).getByRole('button', { name: /^날짜/, expanded: true })).toBeInTheDocument()
  expect(within(outputs()).getByRole('button', { name: /^PR/, expanded: false })).toBeInTheDocument()
})

/** 검사 결과에서 출력 줄(when)을 골라 연 것처럼 focus 를 주는 하네스 */
function NodeDrawerWithFocus({ nonce }: { nonce?: number } = {}) {
  const parsed = parseWorkflowGraph(YAML)
  if (!('graph' in parsed)) return null
  return (
    <NodeDrawer
      yaml={YAML} graph={parsed.graph} nodeKey="build" tab="settings" onTabChange={() => {}} readOnly={false}
      onChange={() => {}} onClose={() => {}} onOpenYaml={() => {}} onOpenInstructions={() => {}} workflowId={1} projectKey="" narrow={false}
      problems={[]} focus={{ field: 'outputs', outputKey: 'when', nonce }}
    />
  )
}

// 공통 지시 UI 를 빼도 YAML 의 use·shared 는 어떤 편집 뒤에도 남는다
it('edits_keepUseAndShared', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  fireEvent.change(within(drawer()).getByLabelText('담당 역할 선택'), { target: { value: 'owner' } })
  await userEvent.click(within(drawer()).getByRole('checkbox', { name: '저장소 사용' }))
  fireEvent.click(within(outputs()).getByRole('button', { name: '+ 추가' }))
  fireEvent.click(within(outputs()).getByRole('button', { name: 'PR 출력 지우기' }))
  const last = doc(onYaml.mock.lastCall![0])
  expect(last.nodes.build.use).toEqual(['a'])
  expect(last.shared).toEqual({ a: '공통 규칙' })
  expect(last.nodes.build.role).toBe('owner')
})

// ⋯ 「출력 추가」는 설정 탭의 새 줄을 펼친 채 연다. 다른 탭에 다녀오면 그 줄은 다시 펼쳐지지 않는다(리뷰 후속)
it('menuAddOutput_opensRowExpanded_thenTabSwitchCollapses', async () => {
  renderWithProviders(<Harness nodeKey="plain" />)
  await userEvent.click(screen.getByRole('button', { name: '노드 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '출력 추가' }))
  expect(within(outputs()).getByRole('button', { name: /^값 1/, expanded: true })).toBeInTheDocument()
  expect(within(outputs()).getByLabelText('키')).toHaveValue('value_1')
  await userEvent.click(screen.getByRole('tab', { name: '흐름' }))
  await userEvent.click(screen.getByRole('tab', { name: '설정' }))
  expect(within(outputs()).getByRole('button', { name: /^값 1/, expanded: false })).toBeInTheDocument()
})

// Task 5 리뷰 1 — 문제가 걸린 출력 줄은 접힌 머리에도 문제 아이콘(스크린리더 「문제 있음」)이 붙는다
it('outputProblem_rowHeaderShowsProblemMark', async () => {
  const problems: WorkflowProblem[] = [
    { severity: 'WARNING', code: 'CONTEXT_TYPE_MISMATCH', message: '유형 경고', line: lineOf('prUrl:'), column: 1, nodeKey: 'build' },
  ]
  renderWithProviders(<Harness nodeKey="build" problems={problems} />)
  const row = within(outputs()).getByRole('button', { name: /^PR/, expanded: true })
  expect(row).toHaveAccessibleName(/문제 있음/)
  expect(row.querySelector('svg.text-warning-text')).not.toBeNull()
  // 접어도 머리 표시는 남는다
  await userEvent.click(row)
  expect(within(outputs()).getByRole('button', { name: /^PR/, expanded: false })).toHaveAccessibleName(/문제 있음/)
  expect(within(outputs()).getByRole('button', { name: /^날짜/, expanded: false })).not.toHaveAccessibleName(/문제 있음/)
})

// Task 5 리뷰 1 — 서랍이 열린 뒤 새로 문제가 생긴 출력 줄은 저절로 펼쳐진다(이미 있던 문제 줄을 접어 둔 것은 다시 펴지 않는다)
it('outputProblem_newAfterMount_autoOpensRow', () => {
  const { rerender } = renderWithProviders(<Harness nodeKey="build" />)
  expect(within(outputs()).getByRole('button', { name: /^날짜/, expanded: false })).toBeInTheDocument()
  const problems: WorkflowProblem[] = [
    { severity: 'ERROR', code: 'CONTEXT_TYPE_MISMATCH', message: '날짜 유형 오류', line: lineOf('when:'), column: 1, nodeKey: 'build' },
  ]
  rerender(<Harness nodeKey="build" problems={problems} />)
  expect(within(outputs()).getByRole('button', { name: /^날짜/, expanded: true })).toBeInTheDocument()
  expect(within(outputs()).getByText('날짜 유형 오류')).toBeInTheDocument()
  expect(within(outputs()).getByRole('button', { name: /^PR/, expanded: false })).toBeInTheDocument()
})

// Task 5 리뷰 2 — 출력 절이 없는 노드(사람 작업)의 출력 문제는 버려지지 않고 서랍 머리 줄에 보인다
it('outputProblem_withoutOutputsSection_showsInHeader', () => {
  const y = YAML.replace('      확인하세요\n', '      확인하세요\n    outputs:\n      memo: { type: string, name: 메모 }\n')
  const line = y.split('\n').findIndex((l) => l.includes('memo:')) + 1
  const problems: WorkflowProblem[] = [
    { severity: 'ERROR', code: 'CONTEXT_TYPE_MISMATCH', message: '메모 유형 오류', line, column: 1, nodeKey: 'confirm' },
  ]
  renderWithProviders(<Harness nodeKey="confirm" initial={y} problems={problems} />)
  expect(within(drawer()).queryByRole('region', { name: '출력' })).toBeNull()
  expect(within(drawer()).getByText('메모 유형 오류')).toBeInTheDocument()
})

// 리뷰 #7 — 같은 출력 문제를 다시 고르면(nonce 만 다른 focus) 접어 둔 줄을 다시 펼친다
it('sameOutputFocusPickedAgain_reopensCollapsedRow', async () => {
  const { rerender } = renderWithProviders(<NodeDrawerWithFocus nonce={1} />)
  await userEvent.click(within(outputs()).getByRole('button', { name: /^날짜/, expanded: true }))
  expect(within(outputs()).getByRole('button', { name: /^날짜/, expanded: false })).toBeInTheDocument()
  rerender(<NodeDrawerWithFocus nonce={2} />)
  expect(within(outputs()).getByRole('button', { name: /^날짜/, expanded: true })).toBeInTheDocument()
})

// 리뷰 #7 — ⋯ 「출력 추가」로 정한 펼칠 줄이 부모가 새로 고른 focus 를 가리지 않는다
it('parentFocusAfterMenuAddOutput_stillReopens', async () => {
  const { rerender } = renderWithProviders(<Harness nodeKey="plain" />)
  await userEvent.click(screen.getByRole('button', { name: '노드 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '출력 추가' }))
  await userEvent.click(within(outputs()).getByRole('button', { name: /^값 1/, expanded: true }))
  rerender(<Harness nodeKey="plain" focus={{ field: 'outputs', outputKey: 'value_1', nonce: 1_000_000 }} />)
  expect(within(outputs()).getByRole('button', { name: /^값 1/, expanded: true })).toBeInTheDocument()
})

// WP-2181 — 출력 유형 「선택」: 유형을 고르면 선택 항목 칩 입력이 보이고, 추가(Enter·「추가」)·✕ 삭제가 options 에 쓰인다. 중복은 무시
it('outputRow_choiceType_chipsAddRemove_writesOptions', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  await expandOutput('PR')
  expect(within(outputs()).queryByRole('textbox', { name: '선택 항목 추가' })).toBeNull()
  fireEvent.change(within(outputs()).getByLabelText('유형'), { target: { value: 'choice' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs.prUrl).toEqual({ type: 'choice', required: true, name: 'PR', options: [] })
  const input = within(outputs()).getByRole('textbox', { name: '선택 항목 추가' })
  await userEvent.type(input, '큼{Enter}')
  expect(input).toHaveValue('')
  await userEvent.type(input, ' 작음 ')
  await userEvent.click(within(outputs()).getByRole('button', { name: '추가' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs.prUrl.options).toEqual(['큼', '작음'])
  // 같은 항목은 다시 더하지 않는다
  const calls = onYaml.mock.calls.length
  await userEvent.type(input, '큼{Enter}')
  expect(onYaml.mock.calls.length).toBe(calls)
  expect(within(outputs()).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['큼', '작음'])
  // 요약은 「선택 · 필수」
  expect(within(outputs()).getByRole('button', { name: /^PR/, expanded: true })).toHaveTextContent(/^PR선택 · 필수$/)
  await userEvent.click(within(outputs()).getByRole('button', { name: '큼 항목 지우기' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs.prUrl.options).toEqual(['작음'])
  // 다른 유형으로 바꾸면 선택 항목 칸이 빠진다
  fireEvent.change(within(outputs()).getByLabelText('유형'), { target: { value: 'string' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs.prUrl).toEqual({ type: 'string', required: true, name: 'PR' })
  expect(within(outputs()).queryByRole('textbox', { name: '선택 항목 추가' })).toBeNull()
})
