// WP-2524 — 편집기의 편집 가능 여부를 구독한다. 읽기 전용 전환에 사진 손잡이·막대가 사라지게 하려는 도구.
import type { Editor } from '@tiptap/core'
import { useCallback, useSyncExternalStore } from 'react'

/**
 * editor.isEditable 을 React 상태로 읽는다.
 * 왜 useEditorState 가 아닌가: tiptap(v2)의 setEditable 은 트랜잭션이 아니라 'update' 이벤트만 내보내
 * useEditorState(transaction 구독)가 다시 읽지 못한다. 그래서 'update' 를 구독한다.
 */
export function useEditorEditable(editor: Editor | null): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!editor) return () => {}
      editor.on('update', notify)
      return () => {
        editor.off('update', notify)
      }
    },
    [editor],
  )
  return useSyncExternalStore(subscribe, () => editor?.isEditable ?? false)
}
