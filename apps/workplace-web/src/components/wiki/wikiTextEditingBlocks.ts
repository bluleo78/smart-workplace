// WP-3641 — 한 편집기에서 여러 HTML 블록의 글자 고치기를 함께 켤 수 있다. 한 블록이 늦게 끝나며(「완료」의 늦은 답·「그대로 마치기」)
// 편집기에 포커스를 돌려줄 때, 그사이 다른 블록으로 옮겨 고치는 사람의 포커스를 가져가지 않게 지금 고치는 블록을 안다.
import type { EditorView } from '@tiptap/pm/view'

/** 글자 고치기를 하는 블록 — 켜고 끔을 따로 알리지 않게 블록이 쥔 ref 를 그대로 본다. */
export interface TextEditingBlock {
  /** 마지막으로 쓴 소스 — null 이면 고치는 중이 아니다. */
  readonly written: { readonly current: string | null }
  /** 끝날 때 편집기로 포커스를 돌려줄지. */
  readonly ownsFocus: { current: boolean }
}

/** 편집기마다 마지막으로 글자 고치기를 켰거나 화면을 누른 블록 — 켜 두기만 한 블록은 세지 않는다. */
const lastActive = new WeakMap<EditorView, TextEditingBlock>()

/** 이 블록에서 고치기 시작했거나 이 블록 화면을 눌렀다. */
export function markTextEditing(view: EditorView, block: TextEditingBlock): void {
  lastActive.set(view, block)
}

/** 블록 화면이 사라졌다. */
export function forgetTextEditing(view: EditorView, block: TextEditingBlock): void {
  if (lastActive.get(view) === block) lastActive.delete(view)
}

/** 사용자가 이 블록 대신 고치고 있는 같은 편집기의 다른 블록 — 없으면 null. */
export function otherTextEditing(view: EditorView, own: TextEditingBlock): TextEditingBlock | null {
  const last = lastActive.get(view)
  return last && last !== own && last.written.current != null ? last : null
}
