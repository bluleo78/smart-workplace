import { act } from '@testing-library/react'
import { type Editor, Extension } from '@tiptap/core'
import { history, undo } from '@tiptap/pm/history'
import { NodeSelection } from '@tiptap/pm/state'

/**
 * 노트 사진(WP-2524) 단위 테스트 공용 도구 — WikiImageNodeView.test·WikiImageToolbar.test 가 함께 쓴다.
 * vitest include(*.test.ts) 밖이라 테스트로 돌지 않는다.
 */

/**
 * 실제 편집기는 Yjs 가 실행 취소를 맡는다(협업 세션 필요). 같은 「트랜잭션 하나 = 한 걸음」 성질을 prosemirror-history 로 확인한다.
 * `ed.commands.undo()` 로 한 걸음 되돌린다.
 */
export const TestHistory = Extension.create({
  name: 'testHistory',
  addProseMirrorPlugins() {
    return [history()]
  },
  addCommands() {
    return {
      undo:
        () =>
        ({ state, dispatch }) =>
          undo(state, dispatch),
    }
  },
})

/** 문서에서 처음 나오는 type 노드의 위치 — 없으면 -1. */
export function nodePos(ed: Editor, type: string): number {
  let hit = -1
  ed.state.doc.descendants((n, pos) => {
    if (hit < 0 && n.type.name === type) hit = pos
    return hit < 0
  })
  return hit
}

/** 처음 나오는 type 노드를 통째 선택한다(NodeSelection). */
export function selectNode(ed: Editor, type: string): void {
  act(() => {
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, nodePos(ed, type))))
  })
}
