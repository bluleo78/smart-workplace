import { afterEach } from 'vitest'

// CodeMirror 테스트용 selectionchange 보정 — 이 파일을 불러온(import) 테스트 파일에만 적용된다. 전역 setup 에 두면 다른 편집기(메일 등)의 선택 처리 순서까지 바꿔 WP-1524 테스트를 깼다.
// selectionchange — 명세는 이 이벤트를 다음 차례로 미뤄 보내지만(queue a task) happy-dom 은 선택을 바꾸는 그 자리에서 바로 보낸다.
// CodeMirror 6 은 갱신 중에 DOM 선택을 맞추는데, 초점이 편집기에 있으면 바로 온 selectionchange 가 갱신 안에서 다시 갱신을 불러
// 「update 중 update」로 던진다(WP-2548). 브라우저처럼 지금 하던 일이 끝난 뒤(마이크로태스크)에 보낸다 — 타이머가 아니라
// 가짜 타이머에 묶이지 않고, 테스트가 끝난 뒤 늦게 터지지도 않는다.
// 또 브라우저는 선택이 실제로 바뀔 때만 이 이벤트를 보내지만 happy-dom 은 같은 선택을 다시 써도 보낸다 — CodeMirror 가 선택을 맞추려고 쓸 때마다
// 이벤트가 돌아와 다시 쓰는 끝없는 마이크로태스크 반복(메모리 소진)이 되므로, 마지막으로 보낸 선택과 같으면 보내지 않는다.
const dispatchDocumentEvent = document.dispatchEvent.bind(document)
let lastSelection: [Node | null, number, Node | null, number] | null = null
let selectionChangePending = false

document.dispatchEvent = (event: Event) => {
  if (event.type !== 'selectionchange') return dispatchDocumentEvent(event)
  // 초점이 CodeMirror 편집기 밖이면(메일 편집기 등) 원래대로 바로 보낸다 — 지연이 다른 편집기의 선택 처리 순서를 바꾸기 때문이다(WP-1524 테스트가 깨졌다).
  if (!(document.activeElement as Element | null)?.closest?.('.cm-editor')) {
    // 편집기 밖에서 선택이 바뀌었으니 기록을 비운다 — 다시 편집기로 들어온 뒤의 실제 변경이 「같은 선택」으로 버려지지 않게
    lastSelection = null
    return dispatchDocumentEvent(event)
  }
  if (selectionChangePending) return true
  selectionChangePending = true
  queueMicrotask(() => {
    selectionChangePending = false
    const selection = document.getSelection()
    // 노드는 참조로 비교한다 — 문자열로 바꾸면 happy-dom 의 텍스트 노드가 모두 같은 글자가 돼 다른 노드로 옮긴 선택도 버려진다
    const next: [Node | null, number, Node | null, number] | null = selection ? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset] : null
    if (next && lastSelection && next.every((value, i) => value === lastSelection![i])) return
    lastSelection = next
    dispatchDocumentEvent(event)
  })
  return true
}

// 마지막 선택 기록은 테스트 사이에 이어지지 않게 비운다
afterEach(() => {
  lastSelection = null
  selectionChangePending = false
})
