/**
 * 노트 에디터가 이미 데워졌는지(WP-2790) — 덥히기 에디터를 만들었거나, 실제 WikiEditor 가 마운트돼 같은 코드가 이미 한 번 돈 뒤면 참이다.
 * 딥링크로 노트를 바로 열면 실제 에디터가 이미 떠 있어, 유휴 때 덥히기 에디터를 또 만들어 편집 중 긴 작업이 생기지 않게 막는다.
 * 덥히기 모듈(에디터·Yjs 를 끌어옴)과 따로 둔 작은 모듈 — WikiEditor 와 예약 훅이 가볍게 불러 쓴다.
 */
let warm = false

/** 이미 데워졌는지. */
export function isEditorWarm(): boolean {
  return warm
}

/** 데워진 것으로 표시한다(덥히기 에디터 생성 시작·실제 WikiEditor 마운트). */
export function markEditorWarm(): void {
  warm = true
}

/** 테스트 전용 — 표시를 되돌린다. */
export function resetEditorWarmForTest(): void {
  warm = false
}
