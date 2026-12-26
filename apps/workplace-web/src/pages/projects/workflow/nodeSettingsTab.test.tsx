// 노드 서랍 「설정」 탭(WP-2179) — 절 구성(담당·지시/안내·출력), 저장소 사용, 출력 펼침 줄 편집 → YAML, 칸 아래 경고, YAML use 보존.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { type ReactElement, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import { renderWithProviders as renderBase } from '@/test/renderWithProviders'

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

/** 담당 칸이 지정표·구성원을 읽으므로 MSW 로 빈 응답을 깔고 그린다(WP-2262) — 기존 테스트는 그대로 쓴다 */
function renderWithProviders(ui: ReactElement) {
  server.use(
    http.get('/api/v1/workflows/1/assignments', () => HttpResponse.json({ roles: [], nodes: [], warnings: [] })),
    http.get('/api/v1/projects/WP/members', () => HttpResponse.json([])),
  )
  return renderBase(ui)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (y: string) => parse(y) as Record<string, any>

/** YAML 에서 text 가 처음 나오는 줄 번호(1부터) — 검사 문제의 line 을 만든다 */
const lineOf = (text: string) => YAML.split('\n').findIndex((l) => l.includes(text)) + 1

/** 부모처럼 yaml·탭을 들고 onChange·onTabChange 결과를 다시 내려 주는 하네스 — 「설정」 탭에서 시작한다 */
function Harness({ nodeKey, onYaml = () => {}, problems = [], initial = YAML, focus, savedYaml, readOnly = false }: {
  /** 서버에 저장된 초안 — 직접 지정 가능 판정 */
  savedYaml?: string
  readOnly?: boolean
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
    <NodeDrawer savedYaml={savedYaml}
      yaml={yaml}
      graph={parsed.graph}
      nodeKey={nodeKey}
      tab={tab}
      onTabChange={setTab}
      readOnly={readOnly}
      onChange={(next) => { setYaml(next); onYaml(next) }}
      onClose={() => {}}
      onOpenYaml={() => {}}
      onOpenInstructions={() => {}}
      workflowId={1} projectKey="WP"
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
    <NodeDrawer savedYaml={undefined}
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

// WP-2262 — 「담당」 세 칸 고르기(지정 없음·역할·직접 지정)
const members = [
  { userId: 7, username: 'kim', name: '김개발', kind: 'HUMAN', role: 'MEMBER', createdAt: null },
  { userId: 9, username: 'bot', name: '리뷰봇', kind: 'AGENT', role: 'MEMBER', createdAt: null },
]
const DIRECT = YAML.replace('  plain:\n    type: agent_task\n    name: 정리\n    role: dev\n', '  plain:\n    type: agent_task\n    name: 정리\n    assign: direct\n')
const u = (id: number, name: string, active = true) => ({ id, username: 'u' + id, name, active })

let puts: { kind: string; key: string; userIds: number[]; expectedUserIds?: number[] }[]
let nodeUsers: ReturnType<typeof u>[]
/** true 면 지정표에 NODE 줄이 없다 — 서버가 아직 모르는 노드 */
let noNodeEntry = false

/** 지정표 GET·PUT·구성원 GET — PUT 은 puts 에 모으고 NODE 줄을 바뀐 사람으로 돌려 준다 */
function assignHandlers() {
  const view = () => ({
    roles: [{ key: 'dev', name: '개발자', users: [u(1, '김개발'), u(2, '리뷰봇')], unused: false }],
    nodes: noNodeEntry ? [] : [{ key: 'plain', name: '정리', users: nodeUsers, unused: false }],
    warnings: [],
  })
  return [
    http.get('/api/v1/workflows/1/assignments', () => HttpResponse.json(view())),
    http.put('/api/v1/workflows/1/assignments', async ({ request }) => {
      const body = (await request.json()) as (typeof puts)[number]
      puts.push(body)
      nodeUsers = body.userIds.map((id) => (id === 9 ? u(9, '리뷰봇') : u(id, '김개발')))
      return HttpResponse.json(view())
    }),
    http.get('/api/v1/projects/WP/members', () => HttpResponse.json(members)),
  ]
}

function setupAssign(opts: { nodeKey?: string; initial?: string; savedYaml?: string; readOnly?: boolean; noEntry?: boolean } = {}) {
  puts = []
  nodeUsers = []
  noNodeEntry = opts.noEntry ?? false
  const onYaml = vi.fn()
  const view = renderScreen(
    <Harness nodeKey={opts.nodeKey ?? 'plain'} initial={opts.initial ?? DIRECT} savedYaml={opts.savedYaml ?? DIRECT} readOnly={opts.readOnly} onYaml={onYaml} />,
    { handlers: assignHandlers() },
  )
  return { onYaml, ...view }
}
const mode = (name: string) => within(screen.getByRole('radiogroup', { name: '담당 방식' })).getByRole('radio', { name })

it('assignMode_radiogroup_reflectsRoleAndAssign', async () => {
  setupAssign({ nodeKey: 'build' })
  expect(mode('역할')).toHaveAttribute('aria-checked', 'true')
  expect(mode('직접 지정')).toHaveAttribute('aria-checked', 'false')
  // 역할 방식 — 그 역할 구성원 요약과 안내
  expect(await screen.findByText('구성원 2명')).toBeInTheDocument()
  expect(screen.getByText('구성원은 워크플로우 서랍 「역할」에서 바꿉니다')).toBeInTheDocument()
})

it('assignMode_toDirect_patchesRoleNullAssignDirect_noPut', async () => {
  const { onYaml, user } = setupAssign({ nodeKey: 'build', initial: YAML })
  await user.click(mode('직접 지정'))
  const n = doc(onYaml.mock.lastCall![0]).nodes.build
  expect(n.role).toBeUndefined()
  expect(n.assign).toBe('direct')
  expect(puts).toEqual([])
})

it('assignMode_toNone_clearsRoleAndAssign', async () => {
  const { onYaml, user } = setupAssign({ nodeKey: 'plain' })
  await user.click(mode('지정 없음'))
  const n = doc(onYaml.mock.lastCall![0]).nodes.plain
  expect(n.role).toBeUndefined()
  expect(n.assign).toBeUndefined()
  expect(puts).toEqual([])
})

it('assignMode_directToRole_usesFirstRole_noPut', async () => {
  const { onYaml, user } = setupAssign({ nodeKey: 'plain' })
  await user.click(mode('역할'))
  const n = doc(onYaml.mock.lastCall![0]).nodes.plain
  expect(n.role).toBe('dev')
  expect(n.assign).toBeUndefined()
  expect(puts).toEqual([])
})

it('direct_pickAi_putsNodeEntry_andShowsChip', async () => {
  const { user } = setupAssign()
  // 지정 없음은 서버가 게시를 막는 오류라 오류 색이다(WP-2572)
  expect(await screen.findByText('직접 지정할 사람을 고르세요')).toHaveClass('text-destructive')
  await user.click(screen.getByRole('button', { name: '사람 고르기' }))
  await user.click(await screen.findByRole('option', { name: /리뷰봇/ }))
  await waitFor(() => expect(puts).toEqual([{ kind: 'NODE', key: 'plain', userIds: [9], expectedUserIds: [] }]))
  const field = within(drawer()).getByRole('region', { name: '담당' })
  expect(await within(field).findByText('리뷰봇')).toBeInTheDocument()
  expect(within(field).getByRole('button', { name: '바꾸기' })).toBeInTheDocument()
  expect(within(field).getByText('바로 반영 · 게시 불필요')).toBeInTheDocument()
  expect(within(field).queryByText('직접 지정할 사람을 고르세요')).toBeNull()
})

it('direct_leftPerson_strikethroughChip_andReselectLabel', async () => {
  const { user } = setupAssign()
  nodeUsers = [u(5, '나간이', false)]
  const field = within(drawer()).getByRole('region', { name: '담당' })
  expect(await within(field).findByText('나간이')).toHaveClass('line-through')
  expect(within(field).getByText('프로젝트를 나간 사람입니다 — 다시 고르세요')).toBeInTheDocument()
  expect(within(field).getByRole('button', { name: '다시 고르기' })).toBeEnabled()
  // 다시 고르면 화면이 본 담당(나간 사람)도 함께 보낸다(WP-3639)
  await user.click(within(field).getByRole('button', { name: '다시 고르기' }))
  await user.click(await screen.findByRole('option', { name: /리뷰봇/ }))
  await waitFor(() => expect(puts).toEqual([{ kind: 'NODE', key: 'plain', userIds: [9], expectedUserIds: [5] }]))
})

it('direct_notInSavedDraft_showsSaveFirst_andDisablesPicker', async () => {
  setupAssign({ savedYaml: YAML, noEntry: true })
  // 지정표가 오면 서버가 모르는 노드라 「초안 저장 뒤 지정」 — 오기 전(로딩 중)에는 띄우지 않는다
  expect(screen.queryByText('초안 저장 뒤 지정')).toBeNull()
  expect(await screen.findByText('초안 저장 뒤 지정')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '사람 고르기' })).toBeDisabled()
})

it('readOnly_radiosAndPickerDisabled_chipStillShown', async () => {
  setupAssign({ readOnly: true })
  nodeUsers = [u(7, '김개발')]
  expect(await within(drawer()).findByText('김개발')).toBeInTheDocument()
  for (const name of ['지정 없음', '역할', '직접 지정']) expect(mode(name)).toBeDisabled()
  expect(within(drawer()).getByRole('button', { name: '바꾸기' })).toBeDisabled()
})

it('역할이 하나도 없으면 「역할」 라디오가 꺼지고 먼저 만들라고 안내한다', () => {
  const none = `schema: genia/workflow@1
name: 흐름
nodes:
  start: { type: start }
  plain:
    type: agent_task
    name: 정리
    assign: direct
`
  setupAssign({ nodeKey: 'plain', initial: none, savedYaml: none })
  expect(mode('역할')).toBeDisabled()
  expect(screen.getByText(/역할을 먼저 만드세요/)).toBeInTheDocument()
})

it('역할 방식에서 지정표 조회가 실패하면 「지정을 불러오지 못했습니다」를 보인다', async () => {
  setupAssign({ nodeKey: 'build' })
  server.use(http.get('/api/v1/workflows/1/assignments', () => HttpResponse.json({ message: 'x' }, { status: 500 })))
  expect(await screen.findByText('지정을 불러오지 못했습니다')).toBeInTheDocument()
})

it('역할 방식의 역할 고르기에는 「없음」 이 없다 — 역할을 비우는 것은 「지정 없음」 방식이 맡는다', () => {
  setupAssign({ nodeKey: 'build', initial: YAML })
  const select = screen.getByRole('combobox', { name: '담당 역할 선택' })
  expect(within(select).queryByRole('option', { name: '없음' })).not.toBeInTheDocument()
  expect((select as HTMLSelectElement).value).toBe('dev')
})

/**
 * 화살표 키를 누른 채로 다음 칸에 포커스가 옮겨질 때까지 기다린 뒤 뗀다 — Radix 는 포커스를 setTimeout 으로 옮기고
 * 그 순간 화살표 키가 눌려 있어야 그 칸을 고른다(user-event 는 누르자마자 떼어 jsdom 에서는 고르기가 빠진다)
 */
async function arrow(user: ReturnType<typeof userEvent.setup>, key: string, expected: () => HTMLElement) {
  await user.keyboard(`{${key}>}`)
  await waitFor(() => expect(expected()).toHaveFocus())
  await user.keyboard(`{/${key}}`)
}

it('담당 방식 — Tab 은 고른 칸에 멈추고 화살표 키로 다음 방식을 골라 포커스를 옮긴다(리뷰 후속)', async () => {
  const { onYaml, user } = setupAssign({ nodeKey: 'plain' })
  // Tab 으로 그룹에 들어오면 고른 칸(직접 지정)에 멈춘다
  // Tab 차례에는 고른 칸(직접 지정)만 든다
  mode('직접 지정').focus()
  await waitFor(() => expect(mode('직접 지정')).toHaveAttribute('tabindex', '0'))
  expect(mode('지정 없음')).toHaveAttribute('tabindex', '-1')
  // 끝에서 오른쪽 → 처음으로 돈다(직접 지정 → 지정 없음), 옮긴 칸이 바로 골라진다
  await arrow(user, 'ArrowRight', () => mode('지정 없음'))
  await waitFor(() => expect(mode('지정 없음')).toHaveAttribute('aria-checked', 'true'))
  expect(doc(onYaml.mock.lastCall![0]).nodes.plain.assign).toBeUndefined()
  await arrow(user, 'ArrowDown', () => mode('역할'))
  await waitFor(() => expect(mode('역할')).toHaveAttribute('aria-checked', 'true'))
  expect(doc(onYaml.mock.lastCall![0]).nodes.plain.role).toBe('dev')
  await arrow(user, 'ArrowLeft', () => mode('지정 없음'))
  await waitFor(() => expect(mode('지정 없음')).toHaveAttribute('aria-checked', 'true'))
  // 고른 칸만 Tab 차례에 든다 — 나머지는 tabindex -1
  expect(mode('역할')).toHaveAttribute('tabindex', '-1')
  expect(mode('직접 지정')).toHaveAttribute('tabindex', '-1')
})

it('담당 방식 — 역할이 없으면 화살표 키가 꺼진 「역할」 칸을 건너뛴다(리뷰 후속)', async () => {
  const none = `schema: genia/workflow@1
name: 흐름
nodes:
  start: { type: start }
  plain:
    type: agent_task
    name: 정리
`
  const { onYaml, user } = setupAssign({ nodeKey: 'plain', initial: none, savedYaml: none })
  mode('지정 없음').focus()
  await arrow(user, 'ArrowRight', () => mode('직접 지정'))
  await waitFor(() => expect(doc(onYaml.mock.lastCall![0]).nodes.plain.assign).toBe('direct'))
})

it('읽기 전용이면 직접 지정 칸에 「바로 반영 · 게시 불필요」 안내가 없다(리뷰 후속)', async () => {
  setupAssign({ readOnly: true })
  nodeUsers = [u(7, '김개발')]
  const field = within(drawer()).getByRole('region', { name: '담당' })
  expect(await within(field).findByText('김개발')).toBeInTheDocument()
  expect(within(field).queryByText('바로 반영 · 게시 불필요')).toBeNull()
})
