// WP-2524 — 사진 막대: 사진을 통째 선택하면 작게·중간·크게·꽉 차게·원래 크기 단추로 폭을 고른다(트랜잭션 하나 = 실행 취소 한 걸음).
import { docToMarkdown, markdownToDoc } from '@smart-workplace/wiki-editor-schema'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { undo } from '@tiptap/pm/history'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import { type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { BOX_BASIC_STYLE, WikiBox } from './wikiBox'
import { WikiBoxToolbar } from './WikiBoxToolbar'
import { nodePos, selectNode, TestHistory } from './wikiImageTestUtils'
import { WikiImageToolbar } from './WikiImageToolbar'
import { wikiRenderExtensions } from './wikiRenderExtensions'

// 떠 있는 막대는 jsdom 에서 못 띄우므로 같은 shouldShow 로 보일지만 정하는 막대로 바꾼다(WikiBoxToolbar.test.tsx 와 같다).
vi.mock('@/components/editor/EditorFloatingToolbar', () => ({
  EditorFloatingToolbar: ({
    editor,
    shouldShow,
    testId,
    children,
  }: {
    editor: Editor | null
    shouldShow: (p: { editor: Editor; state: Editor['state'] }) => boolean
    testId: string
    children: ReactNode
  }) => {
    const show = useEditorState({ editor, selector: ({ editor: ed }) => (ed ? shouldShow({ editor: ed, state: ed.state }) : false) })
    return show ? <div data-testid={testId}>{children}</div> : null
  },
  EditorToolbarDivider: () => <span />,
}))

const MD = '앞 글\n\n![a](https://example.com/a.png)\n\n<div style="' + BOX_BASIC_STYLE + '">\n\n상자 글\n\n</div>'

function Note({ onEditor, disabled = false, editable = true }: { onEditor: (e: Editor) => void; disabled?: boolean; editable?: boolean }) {
  const editor = useEditor({ extensions: [...wikiRenderExtensions(), WikiBox, TestHistory], content: markdownToDoc(MD).toJSON(), editable }, [])
  if (editor) onEditor(editor)
  return (
    <div>
      <WikiImageToolbar editor={editor} disabled={disabled} />
      <WikiBoxToolbar editor={editor} disabled={disabled} />
      <EditorContent editor={editor} />
    </div>
  )
}

function mount(props: { disabled?: boolean; editable?: boolean } = {}): Editor {
  let ed: Editor | null = null
  render(<Note onEditor={(e) => (ed = e)} {...props} />)
  return ed!
}

const imageWidth = (ed: Editor) => ed.state.doc.nodeAt(nodePos(ed, 'image'))!.attrs.width as number | null

describe('사진 막대', () => {
  it('사진을 통째 선택하면 뜨고 단추 5개가 있다', async () => {
    const ed = mount()
    expect(screen.queryByTestId('wiki-image-toolbar')).toBeNull()
    selectNode(ed, 'image')
    await screen.findByTestId('wiki-image-toolbar')
    expect(screen.getByTestId('wiki-image-width-33')).toHaveTextContent('작게')
    expect(screen.getByTestId('wiki-image-width-50')).toHaveTextContent('중간')
    expect(screen.getByTestId('wiki-image-width-75')).toHaveTextContent('크게')
    expect(screen.getByTestId('wiki-image-width-100')).toHaveTextContent('꽉 차게')
    expect(screen.getByTestId('wiki-image-width-original')).toHaveTextContent('원래 크기')
    // 사진 선택 때 상자 막대는 뜨지 않는다.
    expect(screen.queryByTestId('wiki-box-toolbar')).toBeNull()
  })

  it('「중간」을 누르면 폭 50 이 되고 눌림 표시가 따르며, 실행 취소 한 번에 원래 폭으로 돌아간다', async () => {
    const ed = mount()
    selectNode(ed, 'image')
    fireEvent.click(await screen.findByTestId('wiki-image-width-50'))
    expect(imageWidth(ed)).toBe(50)
    expect(screen.getByTestId('wiki-image-width-50')).toHaveAttribute('aria-pressed', 'true')
    for (const k of ['33', '75', '100', 'original']) {
      expect(screen.getByTestId(`wiki-image-width-${k}`)).toHaveAttribute('aria-pressed', 'false')
    }
    act(() => {
      undo(ed.state, ed.view.dispatch)
    })
    expect(imageWidth(ed)).toBeNull()
  })

  it('같은 폭을 다시 누르면 문서도 실행 취소 걸음도 만들지 않는다', async () => {
    const ed = mount()
    selectNode(ed, 'image')
    fireEvent.click(await screen.findByTestId('wiki-image-width-50'))
    const doc = ed.state.doc
    fireEvent.click(screen.getByTestId('wiki-image-width-50'))
    expect(ed.state.doc).toBe(doc)
  })

  it('누른 뒤에도 사진이 통째 선택된 채라 막대가 남는다', async () => {
    const ed = mount()
    selectNode(ed, 'image')
    fireEvent.click(await screen.findByTestId('wiki-image-width-33'))
    expect(ed.state.selection).toBeInstanceOf(NodeSelection)
    expect(screen.getByTestId('wiki-image-toolbar')).toBeInTheDocument()
  })

  it('직전 글자 입력과 한 걸음으로 묶이지 않는다 — 실행 취소는 폭만 되돌린다', async () => {
    const ed = mount()
    act(() => {
      ed.view.dispatch(ed.state.tr.insertText('X', 1))
    })
    selectNode(ed, 'image')
    fireEvent.click(await screen.findByTestId('wiki-image-width-50'))
    act(() => {
      undo(ed.state, ed.view.dispatch)
    })
    expect(imageWidth(ed)).toBeNull()
    expect(ed.state.doc.textContent).toContain('X')
  })

  it('「원래 크기」는 폭을 비우고 눌림이 된다', async () => {
    const ed = mount()
    selectNode(ed, 'image')
    fireEvent.click(await screen.findByTestId('wiki-image-width-75'))
    expect(imageWidth(ed)).toBe(75)
    fireEvent.click(screen.getByTestId('wiki-image-width-original'))
    expect(imageWidth(ed)).toBeNull()
    expect(screen.getByTestId('wiki-image-width-original')).toHaveAttribute('aria-pressed', 'true')
  })

  it('글자 선택·상자 선택에서는 뜨지 않는다', () => {
    const ed = mount()
    act(() => {
      ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1, 3)))
    })
    expect(screen.queryByTestId('wiki-image-toolbar')).toBeNull()
    selectNode(ed, 'wikiHtmlBox')
    expect(screen.queryByTestId('wiki-image-toolbar')).toBeNull()
  })

  it('disabled 이거나 편집 불가면 뜨지 않는다', () => {
    const a = mount({ disabled: true })
    selectNode(a, 'image')
    expect(screen.queryByTestId('wiki-image-toolbar')).toBeNull()
  })

  it('편집 불가 편집기에서는 뜨지 않는다', () => {
    const ed = mount({ editable: false })
    selectNode(ed, 'image')
    expect(screen.queryByTestId('wiki-image-toolbar')).toBeNull()
  })

  it('뜬 뒤 읽기 전용으로 바뀌면 사라지고, 남은 단추 클릭도 문서를 바꾸지 않는다', async () => {
    const ed = mount()
    selectNode(ed, 'image')
    const button = await screen.findByTestId('wiki-image-width-50')
    act(() => {
      ed.setEditable(false)
    })
    expect(screen.queryByTestId('wiki-image-toolbar')).toBeNull()
    const doc = ed.state.doc
    fireEvent.click(button)
    expect(ed.state.doc).toBe(doc)
    expect(imageWidth(ed)).toBeNull()
  })

  it('「꽉 차게」→「원래 크기」로 바꾸면 저장 마크다운에 width="100%" 가 갔다가 ![alt](src) 로 돌아온다', async () => {
    const ed = mount()
    selectNode(ed, 'image')
    fireEvent.click(await screen.findByTestId('wiki-image-width-100'))
    expect(docToMarkdown(ed.state.doc)).toContain('<img src="https://example.com/a.png" alt="a" width="100%">')
    fireEvent.click(screen.getByTestId('wiki-image-width-original'))
    const md = docToMarkdown(ed.state.doc)
    expect(md).not.toContain('width=')
    expect(md).toContain('![a](https://example.com/a.png)')
  })
})
