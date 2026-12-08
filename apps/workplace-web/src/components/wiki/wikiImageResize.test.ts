// @vitest-environment jsdom
// WP-2524 — 사진 폭 끌기 계산: 컨테이너 폭에 따라 % 정수(10~100)가 나오는지.
import { markdownToDoc } from '@smart-workplace/wiki-editor-schema'
import { Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { dragFactorForAlign, setImageWidth, widthPercentFromDrag } from './wikiImageResize'
import { wikiRenderExtensions } from './wikiRenderExtensions'

const undoStep = vi.hoisted(() => ({ calls: 0 }))
// dispatchAsUndoStep 를 거치는지 세되 실제 동작은 그대로 둔다.
vi.mock('./wikiCollabPosition', async (orig) => {
  const mod = await orig<typeof import('./wikiCollabPosition')>()
  return {
    ...mod,
    dispatchAsUndoStep: (...a: Parameters<typeof mod.dispatchAsUndoStep>) => {
      undoStep.calls += 1
      return mod.dispatchAsUndoStep(...a)
    },
  }
})

describe('widthPercentFromDrag', () => {
  it('손잡이를 오른쪽으로 끌면 넓어진다(400 + 96 = 496 / 800 → 62)', () => {
    expect(widthPercentFromDrag({ startWidthPx: 400, deltaPx: 96, containerWidthPx: 800, factor: 1 })).toBe(62)
  })

  it('가운데 정렬은 이동량의 2배, 오른쪽 정렬은 반대 방향으로 폭이 변한다', () => {
    expect(widthPercentFromDrag({ startWidthPx: 400, deltaPx: 48, containerWidthPx: 800, factor: 2 })).toBe(62)
    expect(widthPercentFromDrag({ startWidthPx: 400, deltaPx: -96, containerWidthPx: 800, factor: -1 })).toBe(62)
    expect(widthPercentFromDrag({ startWidthPx: 400, deltaPx: 96, containerWidthPx: 800, factor: -1 })).toBe(38)
  })

  it('정렬 값별 배율', () => {
    expect(dragFactorForAlign(null)).toBe(1)
    expect(dragFactorForAlign('center')).toBe(2)
    expect(dragFactorForAlign('right')).toBe(-1)
  })

  it('컨테이너 폭이 0 이하면 100', () => {
    expect(widthPercentFromDrag({ startWidthPx: 400, deltaPx: 10, containerWidthPx: 0, factor: 1 })).toBe(100)
  })

  it('5% 가 될 끌기는 10 으로, 150% 가 될 끌기는 100 으로 묶는다', () => {
    expect(widthPercentFromDrag({ startWidthPx: 400, deltaPx: -360, containerWidthPx: 800, factor: 1 })).toBe(10)
    expect(widthPercentFromDrag({ startWidthPx: 400, deltaPx: 800, containerWidthPx: 800, factor: 1 })).toBe(100)
  })
})

describe('setImageWidth', () => {
  // WP-2570 — 테스트마다 만든 편집기를 닫는다. 닫지 않으면 ProseMirror DOMObserver 타이머가
  // jsdom 정리 뒤에 돌아 "document is not defined" 로 터진다.
  const editors: Editor[] = []
  afterEach(() => {
    editors.splice(0).forEach((e) => {
      if (!e.isDestroyed) e.destroy()
    })
  })

  function make(md: string) {
    const editor = new Editor({ extensions: wikiRenderExtensions(), content: markdownToDoc(md).toJSON() })
    editors.push(editor)
    let pos = -1
    editor.state.doc.descendants((n, p) => {
      if (n.type.name === 'image') pos = p
      return pos < 0
    })
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)))
    return { editor, pos }
  }

  it('폭을 바꾸면 dispatchAsUndoStep 으로 한 번 보내고 사진 통째 선택이 유지된다', () => {
    const { editor, pos } = make('![a](/x.png)')
    undoStep.calls = 0
    setImageWidth(editor, pos, 50)
    expect(undoStep.calls).toBe(1)
    expect(editor.state.doc.nodeAt(pos)!.attrs.width).toBe(50)
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect((editor.state.selection as NodeSelection).node.type.name).toBe('image')
  })

  it('지금과 같은 값이면 아무것도 보내지 않는다', () => {
    const { editor, pos } = make('<img src="/x.png" alt="a" width="50%">')
    const doc = editor.state.doc
    undoStep.calls = 0
    setImageWidth(editor, pos, 50)
    expect(undoStep.calls).toBe(0)
    expect(editor.state.doc).toBe(doc)
  })

  it('읽기 전용이면 문서를 바꾸지 않는다(단추·끌기 놓기 모두 이 함수를 지난다)', () => {
    const { editor, pos } = make('![a](/x.png)')
    editor.setEditable(false)
    const doc = editor.state.doc
    undoStep.calls = 0
    setImageWidth(editor, pos, 50)
    expect(undoStep.calls).toBe(0)
    expect(editor.state.doc).toBe(doc)
    editor.setEditable(true)
    setImageWidth(editor, pos, 50)
    expect(editor.state.doc.nodeAt(pos)!.attrs.width).toBe(50)
    expect(undoStep.calls).toBe(1)
  })

  it('null(원래 크기)로 되돌린다', () => {
    const { editor, pos } = make('<img src="/x.png" alt="a" width="50%">')
    setImageWidth(editor, pos, null)
    expect(editor.state.doc.nodeAt(pos)!.attrs.width).toBeNull()
  })
})
