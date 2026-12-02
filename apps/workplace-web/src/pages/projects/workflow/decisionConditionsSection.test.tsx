// 분기 노드 서랍 「조건」 절(WP-2181) — 접힌 줄 문장, 「+ 조건」, 위로·아래로, 지우기, 유형별 값·비교 칸, 「그 밖이면」, 칸 문제.
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useMemo, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { DrawerFocus } from './drawerModel'
import { parseWorkflowGraph, REFUSE_NO_ANCESTOR_OUTPUT } from './graphYaml'
import { NodeDrawer } from './NodeDrawer'

// jsdom 은 :focus-visible 판정이 믿을 수 없어, 키보드/마우스 여부를 테스트가 정한다(WP-2194)
const kb = vi.hoisted(() => ({ value: true }))
vi.mock('@/hooks/useRestoreFocusOnExit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useRestoreFocusOnExit')>()),
  isKeyboardFocused: () => kb.value,
}))
beforeEach(() => { kb.value = true })

const YAML = `schema: genia/workflow@1
name: 흐름
roles:
  lead: { name: 팀장 }
nodes:
  start: { type: start, name: 시작 }
  classify:
    type: agent_task
    name: 분류
    role: lead
    outputs:
      size: { type: choice, name: 규모, options: [큼, 작음] }
      hours: { type: number, name: 예상 시간 }
      area: { type: string, name: 영역 }
    outcomes: { ok: { to: pick } }
  pick:
    type: decision
    name: 분기
    conditions:
      - { when: { context: classify.size, equals: 큼 }, to: plan }
      - { when: { context: classify.hours, gte: 8 }, to: plan }
    default: build
  plan: { type: agent_task, name: 기획, role: lead, outcomes: { ok: { to: finish } } }
  build: { type: agent_task, name: 개발, role: lead, outcomes: { ok: { to: finish } } }
  finish: { type: end, name: 끝 }
start:
  - { when: { assigneeRole: lead }, to: classify }
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (y: string) => parse(y) as Record<string, any>
const conditionsOf = (y: string) => doc(y).nodes.pick.conditions
/** YAML 에서 text 가 처음 나오는 줄 번호(1부터) — 검사 문제의 line 을 만든다 */
const lineOf = (text: string) => YAML.split('\n').findIndex((l) => l.includes(text)) + 1

/** 부모처럼 yaml 을 들고 onChange 결과를 다시 내려 주는 하네스 — 분기 노드 서랍 */
function Harness({ onYaml = () => {}, onOpenYaml = () => {}, problems = [], readOnly = false, initial = YAML, focus }: {
  initial?: string
  onOpenYaml?: () => void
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
      yaml={yaml} graph={parsed.graph} nodeKey="pick" tab="settings" onTabChange={() => {}} readOnly={readOnly}
      onChange={(next) => { setYaml(next); onYaml(next) }}
      onClose={() => {}} onOpenYaml={onOpenYaml} onOpenInstructions={() => {}} workflowId={1} projectKey="" narrow={false}
      problems={problems} focus={focus}
    />
  )
}

const drawer = () => screen.getByRole('complementary', { name: '노드 설정' })
const section = () => within(drawer()).getByRole('region', { name: '조건' })
/** 줄 펼침 머리(aria-expanded 가 있는 단추)들 */
const heads = () => within(section()).getAllByRole('button').filter((b) => b.hasAttribute('aria-expanded'))
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent)

it('rows_showSentenceArrowNode_otherwiseRow_noYamlButton', () => {
  renderWithProviders(<Harness />)
  expect(heads().map((b) => b.textContent)).toEqual(['「분류」의 규모가 「큼」이면 → 기획', '「분류」의 예상 시간이 8 이상이면 → 기획'])
  // 도착 노드 이름은 굵게
  expect(within(heads()[0]).getByText('기획').tagName).toBe('STRONG')
  // 끝 줄 「그 밖이면 → [노드]」 — 지금 default 가 골라져 있다
  expect(within(section()).getByText('그 밖이면')).toBeInTheDocument()
  const otherwise = within(section()).getByRole('combobox', { name: '그 밖이면 도착 고르기' })
  expect(otherwise).toHaveValue('build')
  // 도착 후보: 가상·시작·자기 자신 제외, 끝 포함
  expect(options(otherwise)).toEqual(['분류', '기획', '개발', '끝'])
  // 분기 서랍에는 「YAML 에서 고치기」가 없다 — 조건 절에서 고친다
  expect(screen.queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
})

it('addCondition_appendsBeforeDefault_withFirstOutputDefaults_expanded', () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  fireEvent.click(within(section()).getByRole('button', { name: '+ 조건' }))
  const y = onYaml.mock.lastCall![0]
  // 첫 후보 출력(선택) + 같으면 + 첫 항목, 도착은 그 밖이면과 같은 노드
  expect(conditionsOf(y)).toHaveLength(3)
  expect(conditionsOf(y)[2]).toEqual({ when: { context: 'classify.size', equals: '큼' }, to: 'build' })
  expect(doc(y).nodes.pick.default).toBe('build')
  expect(heads()[2]).toHaveAttribute('aria-expanded', 'true')
})

it('addCondition_disabledWithReason_whenNoAncestorOutputs', () => {
  const y = YAML.replace(/ {4}outputs:\n(?: {6}.*\n){3}/, '')
  renderWithProviders(<Harness initial={y} />)
  const button = within(section()).getByRole('button', { name: `+ 조건 — ${REFUSE_NO_ANCESTOR_OUTPUT}` })
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button.querySelector('button')).toBeDisabled()
})

it('firstUp_lastDown_disabledWithReason', async () => {
  renderWithProviders(<Harness />)
  await userEvent.click(heads()[0])
  expect(within(section()).getByRole('button', { name: '위로 — 맨 위 조건입니다' })).toHaveAttribute('aria-disabled', 'true')
  expect(within(section()).getByRole('button', { name: '아래로' })).toBeEnabled()
  await userEvent.click(heads()[0])
  await userEvent.click(heads()[1])
  expect(within(section()).getByRole('button', { name: '아래로 — 맨 아래 조건입니다' })).toHaveAttribute('aria-disabled', 'true')
  expect(within(section()).getByRole('button', { name: '위로' })).toBeEnabled()
})

it('moveDown_swapsYamlOrder_andOpenFollowsRow', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(heads()[0])
  fireEvent.click(within(section()).getByRole('button', { name: '아래로' }))
  expect(conditionsOf(onYaml.mock.lastCall![0]).map((c: { when: { context: string } }) => c.when.context)).toEqual(['classify.hours', 'classify.size'])
  expect(heads()[1]).toHaveTextContent('「분류」의 규모가 「큼」이면')
  expect(heads()[1]).toHaveAttribute('aria-expanded', 'true')
  expect(heads()[0]).toHaveAttribute('aria-expanded', 'false')
})

it('remove_deletesEntry', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(heads()[0])
  fireEvent.click(within(section()).getByRole('button', { name: '조건 1 삭제' }))
  expect(conditionsOf(onYaml.mock.lastCall![0])).toEqual([{ when: { context: 'classify.hours', gte: 8 }, to: 'plan' }])
  expect(heads()).toHaveLength(1)
})

it('choiceOutput_valueSelectListsOptions_noCompareSelect', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(heads()[0])
  const output = within(section()).getByRole('combobox', { name: '조건 1 출력 고르기' })
  expect(options(output)).toEqual(['분류 · 규모', '분류 · 예상 시간', '분류 · 영역'])
  const value = within(section()).getByRole('combobox', { name: '조건 1 값 고르기' })
  expect(options(value)).toEqual(['큼', '작음'])
  // 선택은 「같으면」 하나라 비교 칸이 없다
  expect(within(section()).queryByRole('combobox', { name: '조건 1 비교 고르기' })).toBeNull()
  fireEvent.change(value, { target: { value: '작음' } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[0].when).toEqual({ context: 'classify.size', equals: '작음' })
  // 도착 바꾸기
  fireEvent.change(within(section()).getByRole('combobox', { name: '조건 1 도착 고르기' }), { target: { value: 'finish' } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[0].to).toBe('finish')
})

it('numberOutput_fiveCompares_gte8', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(heads()[0])
  fireEvent.change(within(section()).getByRole('combobox', { name: '조건 1 출력 고르기' }), { target: { value: 'classify.hours' } })
  // 출력을 바꾸면 그 유형의 첫 비교·빈 값으로(옛 값 「큼」을 옮기지 않는다)
  expect(conditionsOf(onYaml.mock.lastCall![0])[0].when).toEqual({ context: 'classify.hours', equals: '' })
  const compare = within(section()).getByRole('combobox', { name: '조건 1 비교 고르기' })
  expect(options(compare)).toEqual(['같으면', '이상', '이하', '초과', '미만'])
  fireEvent.change(compare, { target: { value: options(compare).indexOf('이상').toString() } })
  fireEvent.change(within(section()).getByRole('spinbutton', { name: '조건 1 값' }), { target: { value: '8' } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[0].when).toEqual({ context: 'classify.hours', gte: 8 })
  expect(heads()[0]).toHaveTextContent('「분류」의 예상 시간이 8 이상이면 → 기획')
})

// 최종 리뷰 — 숫자 칸은 입력 중인 글을 들고 있어 「0.0」이 「0」으로 되돌아가지 않고 0.05 까지 칠 수 있다
it('numberOutput_decimalTyping_keepsIntermediateText', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(heads()[1])
  const input = () => within(section()).getByRole('spinbutton', { name: '조건 2 값' })
  expect(input()).toHaveValue(8)
  fireEvent.change(input(), { target: { value: '0' } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[1].when).toEqual({ context: 'classify.hours', gte: 0 })
  fireEvent.change(input(), { target: { value: '0.0' } })
  // YAML 은 수 0 이지만 칸은 적던 글 「0.0」 그대로
  expect(conditionsOf(onYaml.mock.lastCall![0])[1].when).toEqual({ context: 'classify.hours', gte: 0 })
  expect((input() as HTMLInputElement).value).toBe('0.0')
  fireEvent.change(input(), { target: { value: '0.05' } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[1].when).toEqual({ context: 'classify.hours', gte: 0.05 })
  expect((input() as HTMLInputElement).value).toBe('0.05')
  expect(heads()[1]).toHaveTextContent('예상 시간이 0.05 이상이면')
})

it('textOutput_emptyCompare_hidesValueInput_writesEmptyTrue', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(heads()[0])
  fireEvent.change(within(section()).getByRole('combobox', { name: '조건 1 출력 고르기' }), { target: { value: 'classify.area' } })
  expect(within(section()).getByRole('textbox', { name: '조건 1 값' })).toBeInTheDocument()
  const compare = within(section()).getByRole('combobox', { name: '조건 1 비교 고르기' })
  expect(options(compare)).toEqual(['와(과) 같으면', '이(가) 들어 있으면', '비어 있으면'])
  fireEvent.change(compare, { target: { value: options(compare).indexOf('비어 있으면').toString() } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[0].when).toEqual({ context: 'classify.area', empty: true })
  expect(within(section()).queryByRole('textbox', { name: '조건 1 값' })).toBeNull()
})

it('otherwiseSelect_writesDefault_andMissingDefaultShowsPick', () => {
  const onYaml = vi.fn()
  const { unmount } = renderWithProviders(<Harness onYaml={onYaml} />)
  fireEvent.change(within(section()).getByRole('combobox', { name: '그 밖이면 도착 고르기' }), { target: { value: 'plan' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.pick.default).toBe('plan')
  unmount()
  renderWithProviders(<Harness onYaml={onYaml} initial={YAML.replace('    default: build\n', '')} />)
  const otherwise = within(section()).getByRole('combobox', { name: '그 밖이면 도착 고르기' })
  expect(otherwise).toHaveValue('')
  expect(within(otherwise).getByRole('option', { selected: true })).toHaveTextContent('고르세요')
  fireEvent.change(otherwise, { target: { value: 'build' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.pick.default).toBe('build')
})

it('nonContextCondition_rowShowsOnlyTarget', async () => {
  const y = YAML.replace('      - { when: { context: classify.hours, gte: 8 }, to: plan }\n', '      - { when: { assigneeRole: lead }, to: plan }\n')
  renderWithProviders(<Harness initial={y} />)
  expect(heads()[1]).toHaveTextContent('조건 2 → 기획')
  await userEvent.click(heads()[1])
  expect(within(section()).queryByRole('combobox', { name: '조건 2 출력 고르기' })).toBeNull()
  expect(within(section()).getByRole('combobox', { name: '조건 2 도착 고르기' })).toHaveValue('plan')
})

it('problems_rowScopedInsideExpandedRow_othersUnderSection', () => {
  const problems: WorkflowProblem[] = [
    { severity: 'ERROR', code: 'CONTEXT_COMPARE_MISMATCH', message: '비교 문제', line: lineOf('classify.hours, gte'), column: 1, nodeKey: 'pick' },
    { severity: 'WARNING', code: 'DECISION_DEFAULT_MISSING', message: '기본 문제', line: lineOf('default: build'), column: 1, nodeKey: 'pick' },
  ]
  renderWithProviders(<Harness problems={problems} />)
  expect(heads()[1]).toHaveAttribute('aria-expanded', 'true')
  expect(heads()[0]).toHaveAttribute('aria-expanded', 'false')
  expect(within(section()).getByText('비교 문제')).toBeInTheDocument()
  expect(within(section()).getByText('기본 문제')).toBeInTheDocument()
  // 평범한 조건·그 밖이면 문제는 서랍에서 고치므로 YAML 로 갈 단추가 없다(WP-2181 리뷰)
  expect(screen.queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
})

// 리뷰 — 서랍이 고칠 수 없는 조건 아닌 줄(assigneeRole 조건)의 문제가 있으면 「조건」 절에 YAML 로 갈 단추를 둔다
it('otherRowProblem_showsYamlFixButton_thatOpensYaml', async () => {
  const onOpenYaml = vi.fn()
  const y = YAML.replace('      - { when: { context: classify.hours, gte: 8 }, to: plan }\n', '      - { when: { assigneeRole: ghost }, to: plan }\n')
  const line = y.split('\n').findIndex((l) => l.includes('assigneeRole: ghost')) + 1
  const problems: WorkflowProblem[] = [{ severity: 'ERROR', code: 'REF_ROLE_UNKNOWN', message: '역할 문제', line, column: 1, nodeKey: 'pick' }]
  renderWithProviders(<Harness initial={y} problems={problems} onOpenYaml={onOpenYaml} />)
  expect(within(section()).getByText('역할 문제')).toBeInTheDocument()
  await userEvent.click(within(section()).getByRole('button', { name: 'YAML 에서 고치기' }))
  expect(onOpenYaml).toHaveBeenCalledTimes(1)
})

it('focusOnCondition_rowStartsExpanded', () => {
  renderWithProviders(<Harness focus={{ field: 'conditions', conditionIndex: 0, nonce: 1 }} />)
  expect(heads()[0]).toHaveAttribute('aria-expanded', 'true')
})

it('readOnly_disablesControls', async () => {
  renderWithProviders(<Harness readOnly />)
  expect(within(section()).getByRole('button', { name: '+ 조건' })).toBeDisabled()
  expect(within(section()).getByRole('combobox', { name: '그 밖이면 도착 고르기' })).toBeDisabled()
  await userEvent.click(heads()[0])
  expect(within(section()).getByRole('combobox', { name: '조건 1 출력 고르기' })).toBeDisabled()
  expect(within(section()).getByRole('button', { name: '아래로' })).toBeDisabled()
  expect(within(section()).getByRole('button', { name: '조건 1 삭제' })).toBeDisabled()
})

it('textOutput_changeCompare_keepsNumericLookingValueAsText', async () => {
  // 리뷰 후속(PR #1956) — 텍스트 출력의 「2026」 을 들어 있으면 → 같으면으로 바꿔도 글 그대로(수 2026 이 되면 텍스트 출력과 맞지 않는다)
  const y = YAML.replace('- { when: { context: classify.size, equals: 큼 }, to: plan }', '- { when: { context: classify.area, contains: 2026 }, to: plan }')
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  await userEvent.click(heads()[0])
  const compare = within(section()).getByRole('combobox', { name: '조건 1 비교 고르기' })
  fireEvent.change(compare, { target: { value: options(compare).indexOf('와(과) 같으면').toString() } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[0].when).toEqual({ context: 'classify.area', equals: '2026' })
})

it('textOutput_typedNumericText_thenChangeCompare_staysText', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness onYaml={onYaml} />)
  await userEvent.click(heads()[0])
  fireEvent.change(within(section()).getByRole('combobox', { name: '조건 1 출력 고르기' }), { target: { value: 'classify.area' } })
  fireEvent.change(within(section()).getByRole('textbox', { name: '조건 1 값' }), { target: { value: '2026' } })
  const compare = within(section()).getByRole('combobox', { name: '조건 1 비교 고르기' })
  fireEvent.change(compare, { target: { value: options(compare).indexOf('이(가) 들어 있으면').toString() } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[0].when).toEqual({ context: 'classify.area', contains: '2026' })
  fireEvent.change(compare, { target: { value: options(compare).indexOf('와(과) 같으면').toString() } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[0].when).toEqual({ context: 'classify.area', equals: '2026' })
})

it('addCondition_refused_doesNotLeaveNewRowOpen', async () => {
  // 리뷰 후속(PR #1956) — 「+ 조건」 이 거절돼 YAML 이 그대로면(conditions 가 사람이 쓴 목록 아닌 값) 새 줄 펼침을 남기지 않는다.
  const y = YAML.replace(/ {4}conditions:\n(?: {6}- .*\n){2}/, '    conditions: 사람이 쓴 값\n')
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  fireEvent.click(within(section()).getByRole('button', { name: '+ 조건' }))
  expect(onYaml).not.toHaveBeenCalled()
})

it('numberOutput_quotedNumber_changeCompare_writesNumber', async () => {
  // 숫자 출력에 따옴표로 적힌 「5」 를 이상으로 바꾸면 수 5 로 옮긴다
  const y = YAML.replace('- { when: { context: classify.hours, gte: 8 }, to: plan }', '- { when: { context: classify.hours, equals: "5" }, to: plan }')
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  await userEvent.click(heads()[1])
  const compare = within(section()).getByRole('combobox', { name: '조건 2 비교 고르기' })
  fireEvent.change(compare, { target: { value: options(compare).indexOf('이상').toString() } })
  expect(conditionsOf(onYaml.mock.lastCall![0])[1].when).toEqual({ context: 'classify.hours', gte: 5 })
})

// WP-2194 — 옮기기·지우기 뒤 키보드 초점이 사라지지 않는다
it('moveDown_keepsFocusOnDownOrUpButton', async () => {
  renderWithProviders(<Harness />)
  await userEvent.click(heads()[0])
  await userEvent.click(within(section()).getByRole('button', { name: '아래로' }))
  // 둘째 줄이 되면 「아래로」가 꺼지므로(맨 아래) 초점은 「위로」
  expect(heads()[1].textContent).toBe('「분류」의 규모가 「큼」이면 → 기획')
  expect(document.activeElement).toBe(within(section()).getByRole('button', { name: '위로' }))
})

// WP-2194 — 「+ 조건」이 이유로 꺼져 있을 때 마지막 줄을 지우면 초점이 이유 감싸개에 남는다
it('remove_lastRow_addDisabledWithReason_focusesReasonWrapper', async () => {
  const y = YAML.replace(/ {4}outputs:\n(?: {6}.*\n){3}/, '').replace(/ {6}- \{ when: \{ context: classify.hours.*\n/, '')
  renderWithProviders(<Harness initial={y} />)
  await userEvent.click(heads()[0])
  await userEvent.click(within(section()).getByRole('button', { name: '조건 1 삭제' }))
  expect(heads()).toHaveLength(0)
  expect(document.activeElement).toBe(within(section()).getByRole('button', { name: `+ 조건 — ${REFUSE_NO_ANCESTOR_OUTPUT}` }))
})

// WP-2194 — 마우스로 지우면 이유 감싸개로 초점을 주지 않는다
it('remove_lastRow_addDisabled_byMouse_doesNotFocusReasonWrapper', async () => {
  kb.value = false
  const y = YAML.replace(/ {4}outputs:\n(?: {6}.*\n){3}/, '').replace(/ {6}- \{ when: \{ context: classify.hours.*\n/, '')
  renderWithProviders(<Harness initial={y} />)
  await userEvent.click(heads()[0])
  await userEvent.click(within(section()).getByRole('button', { name: '조건 1 삭제' }))
  expect(heads()).toHaveLength(0)
  const wrapper = within(section()).getByRole('button', { name: `+ 조건 — ${REFUSE_NO_ANCESTOR_OUTPUT}` })
  expect(document.activeElement).not.toBe(wrapper)
  expect(screen.queryByRole('tooltip')).toBeNull()
})

it('remove_focusesRowHead_thenAddButton', async () => {
  renderWithProviders(<Harness />)
  await userEvent.click(heads()[0])
  await userEvent.click(within(section()).getByRole('button', { name: '조건 1 삭제' }))
  expect(heads()).toHaveLength(1)
  expect(document.activeElement).toBe(heads()[0])
  await userEvent.click(heads()[0])
  await userEvent.click(within(section()).getByRole('button', { name: '조건 1 삭제' }))
  expect(document.activeElement).toBe(within(section()).getByRole('button', { name: '+ 조건' }))
})
