// 노드 서랍 머리(이름 ✎·⋯ 메뉴)와 노드 종류별 틀(WP-2179) — 이름 고치기 저장·취소, 메뉴 항목, 탭 이름, 머리 아래 문제 줄.
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useMemo, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'
import { fireEnterAfterImeWindow, fireImeTrailingEnter } from '@/test/imeEvents'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { NodeDrawerTab } from './drawerModel'
import { parseWorkflowGraph, REFUSE_ADD_OUTPUT } from './graphYaml'
import { NodeDrawer } from './NodeDrawer'

// 「출력 추가」 거절 알림(toast.info)을 확인하려고 sonner 를 가로챈다
const toastInfo = vi.hoisted(() => vi.fn())
// 설정 탭의 담당 칸이 지정표를 읽는다(WP-2262) — 빈 지정표를 준다
beforeEach(() => {
  server.use(http.get('/api/v1/workflows/1/assignments', () => HttpResponse.json({ roles: [], nodes: [], warnings: [] })))
})

vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  return { ...actual, toast: Object.assign(actual.toast, { info: toastInfo }) }
})

const YAML = `schema: genia/workflow@1
name: 흐름
roles:
  dev: { name: 개발자 }
nodes:
  start: { type: start }
  # 개발
  build:
    type: agent_task
    name: 개발
    role: dev
    outcomes:
      done: { to: finish }
  check:
    type: agent_task
    name: 확인
    role: dev
    outputs:
      prUrl: { type: url }
    outcomes:
      done: { to: finish }
  pick: { type: decision, name: 고르기 }
  finish: { type: end }
start:
  - { when: { assigneeRole: dev }, to: build }
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (y: string) => parse(y) as Record<string, any>

/** 부모처럼 yaml·탭을 들고 onChange·onTabChange 결과를 다시 내려 주는 하네스 */
function Harness({ nodeKey, onYaml = () => {}, onClose = () => {}, onOpenYaml = () => {}, readOnly = false, narrow = false, problems = [], initial = YAML }: {
  nodeKey: string
  onYaml?: (y: string) => void
  onClose?: () => void
  onOpenYaml?: () => void
  readOnly?: boolean
  narrow?: boolean
  problems?: WorkflowProblem[]
  /** 시작 YAML — 기본은 YAML */
  initial?: string
}) {
  const [yaml, setYaml] = useState(initial)
  const [tab, setTab] = useState<NodeDrawerTab>('flow')
  const parsed = useMemo(() => parseWorkflowGraph(yaml), [yaml])
  if (!('graph' in parsed)) return null
  return (
    <NodeDrawer savedYaml={undefined}
      yaml={yaml}
      graph={parsed.graph}
      nodeKey={nodeKey}
      tab={tab}
      onTabChange={setTab}
      readOnly={readOnly}
      onChange={(next) => { setYaml(next); onYaml(next) }}
      onClose={onClose}
      onOpenYaml={onOpenYaml}
      onOpenInstructions={() => {}}
      workflowId={1} projectKey=""
      narrow={narrow}
      problems={problems}
    />
  )
}

async function startRename() {
  await userEvent.click(screen.getByRole('button', { name: '이름 고치기' }))
  return screen.getByLabelText('노드 이름')
}

it('rename_enter_writesTrimmedName', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  const input = await startRename()
  expect(input).toHaveValue('개발')
  expect(input).toHaveFocus()
  fireEvent.change(input, { target: { value: '  구현  ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.name).toBe('구현')
  // 다른 칸·주석은 그대로
  expect(onYaml.mock.lastCall![0]).toContain('# 개발')
  expect(screen.getByRole('heading', { level: 3, name: '구현' })).toBeInTheDocument()
})

it('rename_blur_commits', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  const input = await startRename()
  fireEvent.change(input, { target: { value: '구현' } })
  fireEvent.blur(input)
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.name).toBe('구현')
})

it('rename_emptyEnter_keepsYaml', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  const input = await startRename()
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onYaml).not.toHaveBeenCalled()
  expect(screen.getByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
})

it('rename_sameName_keepsYaml', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  fireEvent.keyDown(await startRename(), { key: 'Enter' })
  expect(onYaml).not.toHaveBeenCalled()
})

it('rename_escape_cancelsAndKeepsYaml', async () => {
  const onYaml = vi.fn()
  const onClose = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} onClose={onClose} />)
  const input = await startRename()
  fireEvent.change(input, { target: { value: '구현' } })
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(onYaml).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('노드 이름')).toBeNull()
  expect(screen.getByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
})

// 좁은 폭(아래 시트) — Radix 가 Esc 를 먼저 받아 포커스를 옮겨도(blur) 저장되지 않는다
it('rename_escape_narrowSheet_keepsYaml', async () => {
  const onYaml = vi.fn()
  const user = userEvent.setup()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} narrow />)
  await user.click(await screen.findByRole('button', { name: '이름 고치기' }))
  const input = screen.getByLabelText('노드 이름')
  fireEvent.change(input, { target: { value: '구현' } })
  await user.keyboard('{Escape}')
  expect(onYaml).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: '노드 설정' })).toBeInTheDocument()
})

it('rename_enterWhileComposing_doesNotCommit', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  const input = await startRename()
  fireEvent.change(input, { target: { value: '구현' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(onYaml).not.toHaveBeenCalled()
  expect(screen.getByLabelText('노드 이름')).toBeInTheDocument()
})

// WP-3569 — Enter 로 끝내면 입력 칸이 사라져도 포커스가 「이름 고치기」에 남는다(이름을 바꾸지 않았거나 비웠어도 같다)
it.each([['바꿈', '구현'], ['그대로', '개발'], ['비움', '   ']])('rename_enter_returnsFocusToPencil_%s', async (_label, value) => {
  renderWithProviders(<Harness nodeKey="build" />)
  fireEvent.change(await startRename(), { target: { value } })
  await userEvent.keyboard('{Enter}')
  expect(screen.queryByLabelText('노드 이름')).toBeNull()
  expect(screen.getByRole('button', { name: '이름 고치기' })).toHaveFocus()
})

// macOS Chrome 은 한글 조합 확정 뒤 조합 아닌 Enter 를 한 번 더 보낸다 — 그 Enter 로 저장하면 다음 Enter 가 포커스를 받은 단추를 눌러 편집을 다시 연다
it('rename_imeTrailingEnter_doesNotCommit_nextEnterCommits', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  const input = await startRename()
  fireEvent.change(input, { target: { value: '구현' } })
  fireImeTrailingEnter(input, '현')
  expect(onYaml).not.toHaveBeenCalled()
  expect(screen.getByLabelText('노드 이름')).toHaveFocus()
  fireEnterAfterImeWindow(input)
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.name).toBe('구현')
  expect(screen.getByRole('button', { name: '이름 고치기' })).toHaveFocus()
})

// Enter 를 길게 눌러 저장하면 포커스를 받은 단추에 자동 반복 Enter 가 이어진다 — 그 반복이 편집을 다시 열지 않는다(새로 누른 Enter 는 연다)
it('pencil_ignoresRepeatedEnter', () => {
  renderWithProviders(<Harness nodeKey="build" />)
  const pencil = screen.getByRole('button', { name: '이름 고치기' })
  // fireEvent 는 기본 동작이 막히면 false 를 준다
  expect(fireEvent.keyDown(pencil, { key: 'Enter', repeat: true })).toBe(false)
  expect(fireEvent.keyDown(pencil, { key: 'Enter' })).toBe(true)
})

// 좁은 폭(아래 시트) — Radix 포커스 가둠이 시트 자신으로 가져가지 않고 단추에 남는다
it('rename_enter_narrowSheet_returnsFocusToPencil', async () => {
  renderWithProviders(<Harness nodeKey="build" narrow />)
  fireEvent.change(await startRename(), { target: { value: '구현' } })
  await userEvent.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: '이름 고치기' })).toHaveFocus()
})

// Esc 취소는 서랍(DrawerShell)이 포커스를 맡는다 — 단추로 옮기지 않는다
it('rename_escape_keepsFocusOnDrawer', async () => {
  renderWithProviders(<Harness nodeKey="build" />)
  await startRename()
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('complementary', { name: '노드 설정' })).toHaveFocus()
})

// 칸 밖을 눌러 저장하면 누른 곳에 포커스가 남는다 — 앞서 Enter 로 저장한 표시가 남아 빼앗지 않는다
it('rename_blurByClick_keepsFocusOnClicked', async () => {
  renderWithProviders(<Harness nodeKey="build" />)
  fireEvent.change(await startRename(), { target: { value: '구현' } })
  await userEvent.keyboard('{Enter}')
  fireEvent.change(await startRename(), { target: { value: '검증' } })
  await userEvent.click(screen.getByRole('tab', { name: '설정' }))
  expect(screen.getByRole('heading', { level: 3, name: '검증' })).toBeInTheDocument()
  expect(screen.getByRole('tab', { name: '설정' })).toHaveFocus()
})

// WP-2750 — 긴 이름은 말줄임으로 잘리지만 호버하면 전체가 보이도록 제목 h3 에 화면 글자와 같은 title 을 준다
it('header_longName_titleShowsFullName', () => {
  const LONG = '이름'.repeat(30)
  const initial = YAML.replace('    name: 개발\n', `    name: ${LONG}\n`)
  expect(initial).not.toBe(YAML)
  renderWithProviders(<Harness nodeKey="build" initial={initial} />)
  const heading = screen.getByRole('heading', { level: 3, name: LONG })
  expect(heading).toHaveClass('truncate')
  expect(heading).toHaveAttribute('title', LONG)
})

it('startNode_hasNoMenu_noTabs', () => {
  renderWithProviders(<Harness nodeKey="start" />)
  const drawer = screen.getByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).queryByRole('button', { name: '노드 메뉴' })).toBeNull()
  expect(within(drawer).queryByRole('tablist')).toBeNull()
  expect(within(drawer).getByRole('region', { name: '시작 단계' })).toBeInTheDocument()
  // 시작 노드 아이콘은 lucide Zap
  expect(drawer.querySelector('svg.lucide-zap')).not.toBeNull()
})

it.each(['pick', 'finish'])('%s_hasNoTabs', (key) => {
  renderWithProviders(<Harness nodeKey={key} />)
  expect(screen.queryByRole('tablist')).toBeNull()
  expect(screen.getByRole('button', { name: '노드 메뉴' })).toBeInTheDocument()
})

it('agentNode_tabsAreSettingsFlowRuns', () => {
  renderWithProviders(<Harness nodeKey="build" />)
  const drawer = screen.getByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).getAllByRole('tab').map((t) => t.textContent)).toEqual(['설정', '흐름', '실행'])
  // 이름 칸의 접근 이름(「노드 이름」)과 옛 「노드 지우기」 단추 글자가 보이지 않는다
  expect(drawer.textContent).not.toContain('노드 지우기')
  expect(drawer.textContent).not.toContain('노드 이름')
})

it('agentNodeWithoutOutputs_menuHasAddOutputAndDelete', async () => {
  renderWithProviders(<Harness nodeKey="build" />)
  await userEvent.click(screen.getByRole('button', { name: '노드 메뉴' }))
  expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['출력 추가', '노드 삭제'])
})

it('agentNodeWithOutputs_menuHasDeleteOnly', async () => {
  renderWithProviders(<Harness nodeKey="check" />)
  await userEvent.click(screen.getByRole('button', { name: '노드 메뉴' }))
  expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['노드 삭제'])
})

it('menu_addOutput_writesOutputAndSwitchesToSettings', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  // 하네스는 「흐름」 탭에서 시작한다
  expect(screen.getByRole('tab', { name: '흐름' })).toHaveAttribute('aria-selected', 'true')
  await userEvent.click(screen.getByRole('button', { name: '노드 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '출력 추가' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build.outputs).toEqual({ value_1: { type: 'string', name: '값 1' } })
  expect(screen.getByRole('tab', { name: '설정' })).toHaveAttribute('aria-selected', 'true')
})

it('menu_deleteNode_removesAndCloses', async () => {
  const onYaml = vi.fn()
  const onClose = vi.fn()
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} onClose={onClose} />)
  await userEvent.click(screen.getByRole('button', { name: '노드 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '노드 삭제' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.build).toBeUndefined()
  expect(onClose).toHaveBeenCalled()
})

it('readOnly_disablesRenameAndMenu', () => {
  renderWithProviders(<Harness nodeKey="build" readOnly />)
  expect(screen.getByRole('button', { name: '이름 고치기' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '노드 메뉴' })).toBeDisabled()
})

it('narrow_headerButtonsAre40px', () => {
  renderWithProviders(<Harness nodeKey="build" narrow />)
  const sheet = screen.getByRole('dialog', { name: '노드 설정' })
  for (const name of ['이름 고치기', '노드 메뉴', '서랍 닫기']) {
    expect(within(sheet).getByRole('button', { name })).toHaveAttribute('data-size', 'icon-lg')
  }
})

// 칸이 정해지지 않은 노드 단위 문제만 머리 아래에 보인다 — 담당 칸 문제(TASK_ROLE_MISSING)는 그 칸이 맡는다
it('headerProblems_showsOnlyHeaderFieldProblems', () => {
  const problems: WorkflowProblem[] = [
    { severity: 'WARNING', code: 'SOMETHING_ELSE', message: '노드 전체 경고', line: 1, column: 1, nodeKey: 'build' },
    { severity: 'ERROR', code: 'TASK_ROLE_MISSING', message: '담당 없음', line: 1, column: 1, nodeKey: 'build' },
  ]
  renderWithProviders(<Harness nodeKey="build" problems={problems} />)
  const drawer = screen.getByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).getByText('노드 전체 경고')).toHaveClass('min-w-0')
  expect(within(drawer).getByText('노드 전체 경고').closest('li')).toHaveClass('text-warning-text')
  expect(within(drawer).queryByText('담당 없음')).toBeNull()
  expect(within(drawer).queryByRole('alert')).toBeNull()
})

// 리뷰 후속 — 이름을 고치는 사이 읽기 전용이 되면 입력이 사라지고, 그 blur 로 이름이 저장되지 않는다
it('rename_becomesReadOnlyWhileEditing_doesNotCommit', async () => {
  const onYaml = vi.fn()
  const { rerender } = renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} />)
  const input = await startRename()
  fireEvent.change(input, { target: { value: '구현' } })
  rerender(<Harness nodeKey="build" onYaml={onYaml} readOnly />)
  fireEvent.blur(input)
  expect(screen.queryByLabelText('노드 이름')).toBeNull()
  expect(onYaml).not.toHaveBeenCalled()
  expect(screen.getByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
})

// 리뷰 #2 — 서랍에 고칠 칸이 없는 머리 문제(returnTo 의 REF_NODE_UNKNOWN 등)는 옆에 「YAML 에서 고치기」를 두어 고칠 길을 준다
it('headerProblems_showYamlFixButton_thatOpensYaml', async () => {
  const onOpenYaml = vi.fn()
  const problems: WorkflowProblem[] = [
    { severity: 'ERROR', code: 'REF_NODE_UNKNOWN', message: 'returnTo 도착 없음', line: 1, column: 1, nodeKey: 'build' },
  ]
  renderWithProviders(<Harness nodeKey="build" problems={problems} onOpenYaml={onOpenYaml} />)
  const drawer = screen.getByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).getByText('returnTo 도착 없음')).toBeInTheDocument()
  await userEvent.click(within(drawer).getByRole('button', { name: 'YAML 에서 고치기' }))
  expect(onOpenYaml).toHaveBeenCalledTimes(1)
})

it('noHeaderProblems_noYamlFixButton_decisionProblemInConditionsSection', () => {
  const { unmount } = renderWithProviders(<Harness nodeKey="build" />)
  expect(screen.queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
  unmount()
  const problems: WorkflowProblem[] = [
    { severity: 'WARNING', code: 'DECISION_DEFAULT_MISSING', message: '분기 조건 문제', line: 1, column: 1, nodeKey: 'pick' },
  ]
  renderWithProviders(<Harness nodeKey="pick" problems={problems} />)
  // 분기 노드의 문제는 머리가 아니라 「조건」 절 아래에 보이고, 서랍이 고칠 수 있는 문제(그 밖이면 없음)면 YAML 로 갈 단추는 없다(WP-2181)
  expect(within(screen.getByRole('region', { name: '조건' })).getByText('분기 조건 문제')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
})

// 리뷰 #8 — 「출력 추가」가 YAML 을 고치지 못하면(outputs 가 목록 등) 알림만 띄우고 YAML·탭은 그대로 둔다
it('menu_addOutputRefused_toastsAndKeepsTab', async () => {
  toastInfo.mockClear()
  const onYaml = vi.fn()
  const initial = YAML.replace('    role: dev\n    outcomes:\n      done: { to: finish }\n  check:', '    role: dev\n    outputs: [a, b]\n    outcomes:\n      done: { to: finish }\n  check:')
  expect(initial).not.toBe(YAML)
  renderWithProviders(<Harness nodeKey="build" onYaml={onYaml} initial={initial} />)
  await userEvent.click(screen.getByRole('button', { name: '노드 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '출력 추가' }))
  expect(toastInfo).toHaveBeenCalledWith(REFUSE_ADD_OUTPUT)
  expect(onYaml).not.toHaveBeenCalled()
  expect(screen.getByRole('tab', { name: '흐름' })).toHaveAttribute('aria-selected', 'true')
})
