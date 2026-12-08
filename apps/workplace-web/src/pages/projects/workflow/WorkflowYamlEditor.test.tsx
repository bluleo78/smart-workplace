import { undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef, useState } from 'react'
import { expect, it, vi } from 'vitest'

import { isEditableTarget } from '@/lib/escapeOverlay'
import type { WorkflowProblem } from '@/lib/workflows'
import { readWorkflowYaml, typeWorkflowYaml, workflowYamlBox } from '@/test/kits/projects/workflowTestSupport'

import { WorkflowYamlEditor, type WorkflowYamlEditorHandle } from './WorkflowYamlEditor'

/** 테스트용 문제 한 건 — 줄·심각도만 바꿔 쓴다. */
function problem(line: number, severity: WorkflowProblem['severity'] = 'ERROR', column = 1): WorkflowProblem {
  return { severity, code: 'X', message: '확인하세요.', line, column, nodeKey: null }
}

/** 편집기를 띄우고 다시 그리기·핸들·onChange 를 돌려준다. */
function renderEditor({ yaml, problems = [], readOnly = false }: { yaml: string; problems?: WorkflowProblem[]; readOnly?: boolean }) {
  const ref = createRef<WorkflowYamlEditorHandle>()
  const onChange = vi.fn()
  const utils = render(<WorkflowYamlEditor yaml={yaml} problems={problems} editorRef={ref} onChange={onChange} readOnly={readOnly} />)
  const rerender = (next: { yaml?: string; problems?: WorkflowProblem[]; readOnly?: boolean }) => utils.rerender(
    <WorkflowYamlEditor yaml={next.yaml ?? yaml} problems={next.problems ?? problems} editorRef={ref} onChange={onChange} readOnly={next.readOnly ?? readOnly} />,
  )
  return { ref, onChange, rerender }
}

/** 부모처럼 onChange 를 받아 yaml 을 갱신하는 편집기 — 수정을 받아들이는 부모를 흉내 낸다(받아들이지 않으면 편집기가 글을 되돌린다). */
function ControlledEditor({ initial, readOnly }: { initial: string; readOnly: boolean }) {
  const [yaml, setYaml] = useState(initial)
  return <WorkflowYamlEditor yaml={yaml} problems={[]} editorRef={null} onChange={setYaml} readOnly={readOnly} />
}

/** 편집 영역(contentDOM)에서 EditorView 를 찾는다. */
function editorView(): EditorView {
  const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: '워크플로우 YAML' }))
  if (!view) throw new Error('편집기 뷰가 없다')
  return view
}

/** 줄 번호 거터에 보이는 번호(폭을 잡는 숨은 자리 표시자는 뺀다). */
function lineNumbers(): string[] {
  const root = screen.getByTestId('workflow-yaml-editor')
  return Array.from(root.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement'))
    .filter((el) => el.style.visibility !== 'hidden')
    .map((el) => el.textContent ?? '')
}

/** n 번째 줄(.cm-line) 요소. */
function lineElement(n: number): HTMLElement {
  return screen.getByTestId('workflow-yaml-editor').querySelectorAll<HTMLElement>('.cm-line')[n - 1]
}

it('showsLineNumbers_andUnderlinesProblemLines', () => {
  renderEditor({ yaml: 'name: 테스트\n\nnodes: {}', problems: [problem(3)] })
  expect(lineNumbers()).toEqual(['1', '2', '3'])
  expect(lineElement(3).querySelector('.workflow-yaml-underline-error')?.textContent).toBe('nodes: {}')
  expect(lineElement(1).querySelector('[class*="workflow-yaml-underline"]')).toBeNull()
})

it('errorWinsOverWarning_onSameLine', () => {
  renderEditor({ yaml: 'a: 1\nb: 2', problems: [problem(2, 'WARNING'), problem(2, 'ERROR'), problem(1, 'WARNING'), problem(99)] })
  expect(lineElement(2).querySelector('.workflow-yaml-underline-error')).not.toBeNull()
  expect(lineElement(2).querySelector('.workflow-yaml-underline-warning')).toBeNull()
  expect(lineElement(1).querySelector('.workflow-yaml-underline-warning')).not.toBeNull()
})

it('problemsChange_redrawsUnderlines', () => {
  const { rerender } = renderEditor({ yaml: 'a: 1\nb: 2', problems: [problem(1)] })
  rerender({ problems: [problem(2, 'WARNING')] })
  expect(lineElement(1).querySelector('[class*="workflow-yaml-underline"]')).toBeNull()
  expect(lineElement(2).querySelector('.workflow-yaml-underline-warning')).not.toBeNull()
})

it('externalYamlChange_replacesDoc_withoutOnChange', () => {
  const { onChange, rerender } = renderEditor({ yaml: 'a: 1' })
  rerender({ yaml: 'b: 2\nc: 3' })
  expect(readWorkflowYaml()).toBe('b: 2\nc: 3')
  expect(onChange).not.toHaveBeenCalled()
})

it('userEdit_callsOnChangeWithFullText', async () => {
  const { onChange } = renderEditor({ yaml: 'x: 0' })
  await typeWorkflowYaml('a: 1')
  expect(onChange).toHaveBeenCalledTimes(1)
  expect(onChange).toHaveBeenCalledWith('a: 1')
})

it('undo_afterUserEdit_restores_butNotPastExternalChange', async () => {
  const { rerender } = renderEditor({ yaml: 'x: 0' })
  await typeWorkflowYaml('a: 1')
  // 사용자 입력만 있을 때는 되돌리기가 입력 전으로 돌린다
  act(() => { undo(editorView()) })
  expect(readWorkflowYaml()).toBe('x: 0')
  await typeWorkflowYaml('a: 1')
  // 바깥 교체(그래프 편집·이력 복원) 뒤에는 되돌리기가 그 앞의 사용자 입력을 되살리지 않는다
  rerender({ yaml: 'b: 2' })
  act(() => { undo(editorView()) })
  expect(readWorkflowYaml()).toBe('b: 2')
})

it('readOnly_blocksTyping_andHidesReplace', async () => {
  const { onChange, rerender } = renderEditor({ yaml: 'a: 1', readOnly: true })
  expect(await workflowYamlBox()).toHaveAttribute('contenteditable', 'false')
  await typeWorkflowYaml('b: 2')
  expect(onChange).not.toHaveBeenCalled()
  rerender({ readOnly: false })
  expect(await workflowYamlBox()).toHaveAttribute('contenteditable', 'true')
  await typeWorkflowYaml('b: 2')
  expect(onChange).toHaveBeenCalledWith('b: 2')
})

it('goToProblem_movesCursorAndFocus', () => {
  const yaml = Array.from({ length: 1154 }, (_, i) => '  key' + i + ': value').join('\n')
  const { ref, rerender } = renderEditor({ yaml })
  act(() => ref.current!.goToProblem({ line: 292, column: 9 }))
  const view = editorView()
  expect(view.state.selection.main.head).toBe(view.state.doc.line(292).from + 8)
  expect(screen.getByRole('textbox', { name: '워크플로우 YAML' })).toHaveFocus()
  // 문서 밖 값은 문서 안으로 맞춘다 — 0 은 첫 줄 처음, 넘치면 마지막 줄 끝
  act(() => ref.current!.goToProblem({ line: 0, column: 0 }))
  expect(view.state.selection.main.head).toBe(0)
  act(() => ref.current!.goToProblem({ line: 9999, column: 9999 }))
  expect(view.state.selection.main.head).toBe(view.state.doc.length)
  rerender({ yaml: '' })
  act(() => ref.current!.goToProblem({ line: 3, column: 5 }))
  expect(editorView().state.selection.main.head).toBe(0)
})

it('emptyDoc_and_crlf', () => {
  const { onChange, rerender } = renderEditor({ yaml: '' })
  expect(lineNumbers()).toEqual(['1'])
  rerender({ yaml: 'a: 1\r\nb: 2', problems: [problem(2)] })
  expect(lineNumbers()).toEqual(['1', '2'])
  expect(lineElement(2).querySelector('.workflow-yaml-underline-error')?.textContent).toBe('b: 2')
  expect(onChange).not.toHaveBeenCalled()
})

it('emojiLine_columnIsUtf16', () => {
  const { ref } = renderEditor({ yaml: 'k: 😀x' })
  act(() => ref.current!.goToProblem({ line: 1, column: 6 }))
  const view = editorView()
  expect(view.state.selection.main.head).toBe(view.state.doc.line(1).from + 5)
  expect(view.state.sliceDoc(view.state.selection.main.head, view.state.selection.main.head + 1)).toBe('x')
})

it('searchPanel_opensWithCtrlF_inKorean', async () => {
  const user = userEvent.setup()
  renderEditor({ yaml: 'a: 1' })
  act(() => editorView().focus())
  await user.keyboard('{Control>}f{/Control}')
  const panel = within(screen.getByTestId('workflow-yaml-editor').querySelector<HTMLElement>('.cm-search')!)
  expect(panel.getByRole('textbox', { name: '찾기' })).toBeInTheDocument()
  expect(panel.getByRole('textbox', { name: '바꿀 내용' })).toBeInTheDocument()
  for (const name of ['다음', '이전', '모두', '바꾸기', '모두 바꾸기', '닫기']) {
    expect(panel.getByRole('button', { name })).toBeInTheDocument()
  }
  for (const name of ['대소문자', '정규식', '단어 단위']) {
    expect(panel.getByRole('checkbox', { name })).toBeInTheDocument()
  }
})

it('readOnly_isFocusable_andEditableIsNot_tabindexed', async () => {
  // 읽기 전용(contenteditable=false)도 클릭·Tab 으로 초점을 받아야 Ctrl+F 찾기가 열린다 — tabindex 가 있어야 한다
  const { rerender } = renderEditor({ yaml: 'a: 1', readOnly: true })
  expect(await workflowYamlBox()).toHaveAttribute('tabindex', '0')
  // 스크린 리더가 고칠 수 있는 칸으로 읽지 않게 읽기 전용임을 알린다
  expect(await workflowYamlBox()).toHaveAttribute('aria-readonly', 'true')
  rerender({ readOnly: false })
  expect(await workflowYamlBox()).not.toHaveAttribute('tabindex')
  expect(await workflowYamlBox()).not.toHaveAttribute('aria-readonly')
})

it('enter_insertsPlainNewline_withoutAutoIndent', async () => {
  const user = userEvent.setup()
  render(<ControlledEditor initial="  a: 1" readOnly={false} />)
  const view = editorView()
  act(() => { view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } }) })
  await user.keyboard('{Enter}')
  expect(view.state.doc.toString()).toBe('  a: 1\n')
})

it('enter_readOnly_doesNothing_andShiftEnterHasNoAutoIndent', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<ControlledEditor initial="  a: 1" readOnly />)
  const view = editorView()
  act(() => { view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } }) })
  await user.keyboard('{Enter}{Shift>}{Enter}{/Shift}')
  expect(view.state.doc.toString()).toBe('  a: 1')
  rerender(<ControlledEditor initial="  a: 1" readOnly={false} />)
  await user.keyboard('{Shift>}{Enter}{/Shift}')
  expect(view.state.doc.toString()).toBe('  a: 1\n')
})

it('userEdit_revertsToProp_whenParentDoesNotAcceptIt', async () => {
  // 부모가 onChange 를 받고도 yaml prop 을 바꾸지 않으면(수정을 버림) 편집기 글이 prop 으로 돌아간다 — 옛 제어 textarea 와 같게
  renderEditor({ yaml: 'a: 1' })
  await typeWorkflowYaml('b: 2')
  await waitFor(() => expect(readWorkflowYaml()).toBe('a: 1'))
})

it('searchPanel_readOnly_hasNoReplace', async () => {
  const user = userEvent.setup()
  renderEditor({ yaml: 'a: 1', readOnly: true })
  act(() => editorView().focus())
  await user.keyboard('{Control>}f{/Control}')
  const panel = within(screen.getByTestId('workflow-yaml-editor').querySelector<HTMLElement>('.cm-search')!)
  expect(panel.getByRole('button', { name: '다음' })).toBeInTheDocument()
  expect(panel.queryByRole('button', { name: '바꾸기' })).toBeNull()
  expect(panel.queryByRole('textbox', { name: '바꿀 내용' })).toBeNull()
})

it('accessibleName', () => {
  renderEditor({ yaml: 'a: 1' })
  expect(screen.getAllByRole('textbox', { name: '워크플로우 YAML' })).toHaveLength(1)
})

it('rootKeepsBorderAndRoundedCorners', () => {
  renderEditor({ yaml: 'a: 1' })
  expect(screen.getByTestId('workflow-yaml-editor')).toHaveClass('border', 'rounded-md')
})

it('unmount_destroysView_andClearsHandle', () => {
  const ref = createRef<WorkflowYamlEditorHandle>()
  const { unmount } = render(<WorkflowYamlEditor yaml="a: 1" problems={[]} editorRef={ref} onChange={() => {}} readOnly={false} />)
  expect(readWorkflowYaml()).toBe('a: 1')
  unmount()
  expect(ref.current).toBeNull()
})

/** 한글 조합 시작·끝을 편집 영역에 흘려 보낸다 — happy-dom 은 IME 가 없어 CodeMirror 가 듣는 composition 이벤트를 직접 보낸다. */
function startComposition(): HTMLElement {
  const content = editorView().contentDOM
  act(() => { content.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  return content
}
function endComposition(content: HTMLElement) {
  act(() => { content.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
}

it('composition_defersProblemUnderlines_untilCompositionEnds', async () => {
  const { rerender } = renderEditor({ yaml: 'name: 테스트\nnodes: {}' })
  const content = startComposition()
  rerender({ problems: [problem(2)] }) // 검사 결과가 조합 중에 도착했다
  expect(lineElement(2).querySelector('[class*="workflow-yaml-underline"]')).toBeNull()
  endComposition(content)
  await waitFor(() => expect(lineElement(2).querySelector('.workflow-yaml-underline-error')).not.toBeNull())
})

it('composition_defersRevert_untilCompositionEnds_andRevertsAfter', async () => {
  // onChange 가 yaml 을 갱신하지 않는 부모 — 조합이 끝나기 전에는 문서를 통째로 바꾸지 않는다
  const { onChange } = renderEditor({ yaml: 'a' })
  const view = editorView()
  const content = startComposition()
  act(() => { view.dispatch({ changes: { from: 1, insert: 'ㅎ' }, userEvent: 'input.type.compose' }) })
  expect(onChange).toHaveBeenCalledWith('aㅎ')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(readWorkflowYaml()).toBe('aㅎ') // 조합 중에는 되돌리지 않는다
  endComposition(content)
  await waitFor(() => expect(readWorkflowYaml()).toBe('a'))
})

it('userEdits_keepOnlyOneRevertTimer', () => {
  vi.useFakeTimers()
  try {
    renderEditor({ yaml: 'a' })
    const view = editorView()
    act(() => { view.dispatch({ changes: { from: 1, insert: 'b' }, userEvent: 'input.type' }) })
    const afterOne = vi.getTimerCount()
    for (let i = 0; i < 5; i++) act(() => { view.dispatch({ changes: { from: view.state.doc.length, insert: 'c' }, userEvent: 'input.type' }) })
    expect(vi.getTimerCount()).toBe(afterOne) // 입력마다 타이머가 쌓이지 않는다
  } finally {
    vi.useRealTimers()
  }
})

it('defaultKeymap_dropsBindingsThatHijackBrowserKeys', () => {
  renderEditor({ yaml: 'a: 1\nb: 2' })
  const content = editorView().contentDOM
  // 구문이 없는 편집기에서 뜻 없는 키 — 브라우저 뒤로·앞으로(Alt+←/→)나 앱 단축키를 가로채지 않는다
  expect(fireEvent.keyDown(content, { key: 'ArrowLeft', altKey: true })).toBe(true)
  expect(fireEvent.keyDown(content, { key: 'ArrowRight', altKey: true })).toBe(true)
  expect(fireEvent.keyDown(content, { key: '/', ctrlKey: true })).toBe(true)
  expect(fireEvent.keyDown(content, { key: '[', ctrlKey: true })).toBe(true)
  expect(fireEvent.keyDown(content, { key: ']', ctrlKey: true })).toBe(true)
  // Ctrl/Cmd+Enter(빈 줄 삽입)는 윗줄 들여쓰기를 복사해 「자동 들여쓰기 없음」과 어긋난다
  expect(fireEvent.keyDown(content, { key: 'Enter', ctrlKey: true })).toBe(true)
  // 일반 편집 키는 그대로 처리한다 — 전체 선택
  expect(fireEvent.keyDown(content, { key: 'a', ctrlKey: true })).toBe(false)
})

it('goToProblem_scrollsMinimally_notToCenter', () => {
  const scroll = vi.spyOn(EditorView, 'scrollIntoView')
  const { ref } = renderEditor({ yaml: 'a: 1\nb: 2' })
  act(() => ref.current!.goToProblem({ line: 2, column: 1 }))
  // 이미 화면에 있는 줄은 움직이지 않는다 — 가운데로 끌어오면 보던 자리를 잃는다
  expect(scroll).toHaveBeenCalledWith(expect.any(Number), { y: 'nearest' })
  scroll.mockRestore()
})

it('readOnly_focusedEditor_isTreatedAsTextField_soGlobalShortcutsStayOut', () => {
  renderEditor({ yaml: 'name: 테스트', readOnly: true })
  const content = editorView().contentDOM
  act(() => content.focus())
  // 읽기 전용(contenteditable=false)이어도 편집 칸으로 본다 — 「/」·「?」 단축키와 Esc 가 전역으로 새지 않는다
  expect(isEditableTarget(document.activeElement)).toBe(true)
})
