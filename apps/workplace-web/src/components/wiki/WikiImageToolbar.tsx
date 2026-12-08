import { IMAGE_WIDTH_PRESETS, sanitizeImageWidth } from '@smart-workplace/wiki-editor-schema'
import type { Editor } from '@tiptap/core'
import { useEditorState } from '@tiptap/react'

import { EditorFloatingToolbar } from '@/components/editor/EditorFloatingToolbar'
import { Button } from '@/components/ui/button'
import { ghostToggleClass } from '@/lib/selectionStyles'

import { useEditorEditable } from './useEditorEditable'
import { selectedNode } from './wikiBlockExit'
import { setImageWidth } from './wikiImageResize'
import { keepFocus } from './wikiPinVisible'

/** 폭 단계 이름 — 값(%)과 짝. 「원래 크기」는 폭 없음(null). */
const PRESET_LABEL: Record<number, string> = { 33: '작게', 50: '중간', 75: '크게', 100: '꽉 차게' }

/** 통째 선택된 사진 노드와 위치 — 사진이 아니면 null. */
const selectedImage = (state: Editor['state']) => selectedNode(state, (n) => n.type.name === 'image')

/**
 * 사진 막대(WP-2524) — 사진이 통째 선택되면 사진 위에 뜬다: 작게(33) | 중간(50) | 크게(75) | 꽉 차게(100) | 원래 크기.
 * - 끌기 손잡이는 거친 포인터(모바일)에서 숨으므로 이 막대가 모바일의 유일한 폭 조절 수단이다 — 편집 가능한 사진 선택이면 늘 뜬다.
 * - 동작은 누르는 순간의 선택에서 사진 위치를 다시 읽는다(동료 편집으로 옮겨졌을 수 있다). 트랜잭션 하나 = 실행 취소 한 걸음.
 * - AI 막대(WikiAiBubbleToolbar)는 NodeSelection 에서 이미 숨어 겹치지 않는다. 키는 박스 막대와 따로(wikiImageBubble).
 */
export function WikiImageToolbar({ editor, disabled }: { editor: Editor | null; disabled?: boolean }) {
  // 지금 선택된 사진의 폭 — 거래마다 다시 읽어 눌림 표시가 바로 따른다.
  const width = useEditorState({
    editor,
    selector: ({ editor: ed }) => {
      const hit = ed ? selectedImage(ed.state) : null
      return hit ? sanitizeImageWidth(hit.node.attrs.width) : null
    },
  })
  // 편집 가능 여부가 바뀌면(읽기 전용 전환) 막대를 다시 판정하도록 구독한다 — 선택·문서가 그대로면 BubbleMenu 가 재판정하지 않는다.
  const editable = useEditorEditable(editor)
  if (!editor) return null

  /** 누르는 순간 선택된 사진의 폭을 바꾼다(한 트랜잭션) — 사진이 선택돼 있지 않으면 아무것도 하지 않는다. */
  const setWidth = (next: number | null) => {
    const hit = selectedImage(editor.state)
    if (!hit) return
    // 공용 도우미 — 실행 취소 한 걸음이고 setNodeAttribute 라 사진 선택이 그대로 남아 막대로 단계를 이어 고를 수 있다.
    setImageWidth(editor, hit.pos, next)
    editor.view.focus()
  }

  const button = (key: string, label: string, value: number | null) => (
    <Button
      key={key}
      type="button"
      variant="ghost"
      size="xs"
      data-testid={`wiki-image-width-${key}`}
      aria-pressed={width === value}
      // mousedown 기본 동작을 막아 편집기 선택(사진 통째 선택)을 잃지 않게.
      onMouseDown={keepFocus}
      onClick={() => setWidth(value)}
      className={ghostToggleClass(width === value)}
    >
      {label}
    </Button>
  )

  return (
    <EditorFloatingToolbar
      editor={editor}
      pluginKey="wikiImageBubble"
      shouldShow={({ editor: ed, state }) => !disabled && ed.isEditable && selectedImage(state) !== null}
      // 읽기 전용으로 바뀌면 표면을 직접 감춘다(shouldShow 는 선택·문서가 바뀔 때만 재판정되고, 이미 떠 있는 막대는 그대로라서).
      suppressed={!editable}
      ariaLabel="사진 폭"
      testId="wiki-image-toolbar"
      // 기본 앵커(선택 좌표) 대신 사진 DOM 사각형 위에 붙인다.
      getReferenceClientRect={() => {
        const hit = selectedImage(editor.state)
        const dom = hit ? editor.view.nodeDOM(hit.pos) : null
        if (!(dom instanceof HTMLElement)) return null
        // nodeDOM 은 display:inline 인 react-renderer span 이라 사각형이 사진이 아니라 줄 높이다 — 큰 사진이면 막대가 사진 위쪽을 덮는다.
        // 그 안의 감싸개(사진 폭·높이를 가진 inline-block)나 img 의 사각형을 기준으로 삼고, 못 찾을 때만 span 으로 물러난다.
        const target = dom.querySelector<HTMLElement>('[data-node-view-wrapper]') ?? dom.querySelector<HTMLElement>('img') ?? dom
        return target.getBoundingClientRect()
      }}
    >
      {IMAGE_WIDTH_PRESETS.map((p) => button(String(p), PRESET_LABEL[p] ?? `${p}%`, p))}
      {button('original', '원래 크기', null)}
    </EditorFloatingToolbar>
  )
}
