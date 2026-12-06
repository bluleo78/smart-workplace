// WP-1482 — 상자 막대의 「AI 지시로 바꾸기 / 일반 상자로」 전환 단추. 일반 상자를 통째 선택하면 「AI 지시로 바꾸기」가 뜨고,
// 누르면 상자 className 이 지시가 되며 단추 글자가 「일반 상자로」로 바뀌고, 다시 누르면 되돌아간다.
// 또 막대의 ↑·↓ 줄 추가·글만 남기기·삭제 단추가 각 명령을 실제로 부르는 배선(wiki-box E2E 에서 옮김) — 명령의 문서 결과 자체는 wikiBox.test.ts.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import { type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { BOX_BASIC_STYLE, WikiBox } from './wikiBox'
import { WikiBoxToolbar } from './WikiBoxToolbar'
import { wikiRenderExtensions } from './wikiRenderExtensions'

// 떠 있는 막대는 jsdom 에서 못 띄우므로 같은 shouldShow 로 보일지만 정하는 막대로 바꾼다(WikiBoxStylePanel.test.tsx 와 같다).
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

const BOX_MD = ['앞 글', '', `<div style="${BOX_BASIC_STYLE}">`, '', '상자 글', '', '</div>'].join('\n')

function Note({ onEditor }: { onEditor: (e: Editor) => void }) {
  const editor = useEditor({ extensions: [...wikiRenderExtensions(), WikiBox], content: BOX_MD }, [])
  if (editor) onEditor(editor)
  return (
    <div>
      <WikiBoxToolbar editor={editor} disabled={false} />
      <EditorContent editor={editor} />
    </div>
  )
}

const boxAt = (ed: Editor) => {
  let hit: { pos: number; className: string | null } | null = null
  ed.state.doc.descendants((n, pos) => {
    if (!hit && n.type.name === 'wikiHtmlBox') hit = { pos, className: n.attrs.className as string | null }
    return !hit
  })
  return hit!
}

describe('상자 막대 — AI 지시 전환', () => {
  it('일반 상자는 「AI 지시로 바꾸기」, 누르면 지시 상자가 되고 글자가 「일반 상자로」로 바뀐다', async () => {
    let ed: Editor | null = null
    render(<Note onEditor={(e) => (ed = e)} />)
    act(() => {
      ed!.view.dispatch(ed!.state.tr.setSelection(NodeSelection.create(ed!.state.doc, boxAt(ed!).pos)))
    })
    const btn = await screen.findByTestId('wiki-box-ai-instruction')
    expect(btn).toHaveTextContent('AI 지시로 바꾸기')
    fireEvent.click(btn)
    expect(boxAt(ed!).className).toContain('wp-ai-instruction')
    expect(screen.getByTestId('wiki-box-ai-instruction')).toHaveTextContent('일반 상자로')
    fireEvent.click(screen.getByTestId('wiki-box-ai-instruction'))
    expect(boxAt(ed!).className ?? '').not.toContain('wp-ai-instruction')
    expect(screen.getByTestId('wiki-box-ai-instruction')).toHaveTextContent('AI 지시로 바꾸기')
  })
})

/** 문서 맨 위 블록을 「종류:글」 목록으로. */
const topBlocks = (ed: Editor) => {
  const out: string[] = []
  ed.state.doc.forEach((n) => out.push(`${n.type.name}:${n.textContent}`))
  return out
}
/** 상자를 통째 선택해 막대를 띄운다. */
const selectBox = (ed: Editor) =>
  act(() => {
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, boxAt(ed).pos)))
  })

describe('상자 막대 — 줄 추가·글만 남기기·삭제 단추 배선', () => {
  it('↑·↓ 줄 추가는 상자 밖 위·아래에 빈 줄을, 글만 남기기는 상자 모양만 뗀다', async () => {
    let ed: Editor | null = null
    render(<Note onEditor={(e) => (ed = e)} />)
    selectBox(ed!)
    fireEvent.click(await screen.findByTestId('wiki-box-line-above'))
    expect(topBlocks(ed!)).toEqual(['paragraph:앞 글', 'paragraph:', 'wikiHtmlBox:상자 글'])

    selectBox(ed!)
    fireEvent.click(await screen.findByTestId('wiki-box-line-below'))
    expect(topBlocks(ed!)).toEqual(['paragraph:앞 글', 'paragraph:', 'wikiHtmlBox:상자 글', 'paragraph:'])

    selectBox(ed!)
    fireEvent.click(await screen.findByTestId('wiki-box-unwrap'))
    expect(topBlocks(ed!)).toEqual(['paragraph:앞 글', 'paragraph:', 'paragraph:상자 글', 'paragraph:'])
  })

  it('삭제는 상자를 안 글째 지운다', async () => {
    let ed: Editor | null = null
    render(<Note onEditor={(e) => (ed = e)} />)
    selectBox(ed!)
    const del = await screen.findByTestId('wiki-box-delete')
    expect(del).toHaveClass('text-destructive')
    fireEvent.click(del)
    expect(topBlocks(ed!)).toEqual(['paragraph:앞 글'])
  })
})
