// WP-3641 — 글자 고치기가 동료 편집으로 끝나면 편집기에 포커스를 저절로 돌려주면 안 된다. 블록이 통째 선택돼 있어, 끝난 줄 모르고 누른
// Backspace 가 블록을 지운다. 시간이 지나도 마찬가지라, 편집기를 다시 쓰겠다는 키(Esc·되돌리기·다시 하기)를 누를 때만 돌려준다.
import type { EditorView } from '@tiptap/pm/view'

import { isLetterKey, isMacLike } from '@/lib/platform'

/** 편집기마다 하나인 기다림을 그만두는 함수 — 블록마다 따로 두면 다른 블록을 고치는 중에 앞 블록의 기다림이 포커스를 가져간다. */
const waits = new WeakMap<EditorView, () => void>()

/**
 * 되돌리기·다시 하기(macOS 는 ⌘, 그 밖은 Ctrl + Z·Y)인가. AltGr(Ctrl+Alt)은 글자다.
 * 반대쪽 수식 키는 받지 않는다 — macOS 의 Ctrl+Y 는 붙여넣기(yank)라, 포커스를 돌려주면 선택된 블록에 닿는다.
 */
function isUndoRedo(e: KeyboardEvent): boolean {
  const mod = isMacLike() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  if (e.altKey || !mod) return false
  return isLetterKey(e, 'z') || isLetterKey(e, 'y')
}

/** 이 편집기의 기다림을 그만둔다 — 어느 블록이든 글자 고치기를 켤 때 부른다. */
export function stopReturnKeyWait(view: EditorView): void {
  waits.get(view)?.()
}

/**
 * Esc·되돌리기·다시 하기를 누르면 run 을 한 번 부른다 — 되돌리기 키는 run 에 넘겨 편집기가 그 키를 처리하게 한다.
 * 다른 키는 듣고 넘긴다. 다른 곳을 누르거나 포커스가 다른 칸으로 가면 그만둔다. 앞서 걸린 같은 편집기의 기다림은 대신한다.
 */
export function waitForReturnKey(view: EditorView, run: (undoKey?: KeyboardEvent) => void): void {
  stopReturnKeyWait(view)
  const listening = new AbortController()
  const stop = () => {
    listening.abort()
    waits.delete(view)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const undoKey = isUndoRedo(e)
    if (!undoKey && e.key !== 'Escape') return
    stop()
    run(undoKey ? e : undefined)
  }
  const options = { capture: true, signal: listening.signal }
  window.addEventListener('keydown', onKeyDown, options)
  window.addEventListener('pointerdown', stop, options)
  window.addEventListener('focusin', stop, options)
  waits.set(view, stop)
}
