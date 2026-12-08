import { describe, expect, it } from 'vitest'

import { dragPreviewDepth } from './wikiDragPreviewDepth'

// 드래그 중인 페이지 제목 — 날짜형이면 묶음 안으로, 아니면 묶음 위 나머지 자식으로 들어간다.
const DATE = '2026-12-01'
const PLAIN = '회의록'

// 드래그 중 active 행의 들여쓰기 미리보기 depth — 투영 부모의 화면 depth 기준으로 구한다(WP-2527).
const items = [
  { id: 1, displayDepth: 0 }, // 묶음 자식을 가진 루트 페이지
  { id: 2, displayDepth: 2 }, // 1 의 자식(논리 1 + 묶음 2)
  { id: 3, displayDepth: 3 }, // 날짜 제목 형제(논리 depth 1 -> 화면 3)
  { id: 4, displayDepth: 1 }, // 묶이지 않은 부모
]
const grouped = new Set([1])

describe('dragPreviewDepth', () => {
  it('투영 부모가 같으면 제자리 화면 depth 를 쓴다', () => {
    expect(dragPreviewDepth({ parentId: 1, displayDepth: 3, title: DATE }, { parentId: 1, depth: 1 }, items, grouped)).toBe(3)
  })
  it('루트로 옮기면 0', () => {
    expect(dragPreviewDepth({ parentId: 1, displayDepth: 3, title: DATE }, { parentId: null, depth: 0 }, items, grouped)).toBe(0)
  })
  it('묶음 형제 아래로 중첩하면 그 부모 화면 depth + 1 (+ 묶임이면 +2)', () => {
    // 부모 3(화면 3, 묶임 아님) 아래 -> 4
    expect(dragPreviewDepth({ parentId: 1, displayDepth: 3, title: DATE }, { parentId: 3, depth: 2 }, items, grouped)).toBe(4)
    // 부모 3 이 묶음 부모면 +2 -> 6
    expect(dragPreviewDepth({ parentId: 1, displayDepth: 3, title: DATE }, { parentId: 3, depth: 2 }, items, new Set([3]))).toBe(6)
  })
  it('다른 곳에서 묶음 부모 영역으로 드롭하면 부모 화면 depth + 1 + 2', () => {
    expect(dragPreviewDepth({ parentId: null, displayDepth: 0, title: DATE }, { parentId: 1, depth: 1 }, items, grouped)).toBe(3)
  })
  it('묶이지 않은 부모는 부모 화면 depth + 1', () => {
    expect(dragPreviewDepth({ parentId: 1, displayDepth: 2, title: DATE }, { parentId: 4, depth: 2 }, items, grouped)).toBe(2)
  })
  it('부모 항목을 못 찾으면 투영 depth 로 대체한다', () => {
    expect(dragPreviewDepth({ parentId: 1, displayDepth: 2, title: DATE }, { parentId: 99, depth: 5 }, items, grouped)).toBe(5)
  })
  it('날짜 제목이 아닌 페이지는 묶음 부모에 드롭해도 +2 없이 묶음 위 나머지 자식 depth 다', () => {
    expect(dragPreviewDepth({ parentId: null, displayDepth: 0, title: PLAIN }, { parentId: 1, depth: 1 }, items, grouped)).toBe(1)
  })
  it('날짜 제목 페이지는 묶음 부모에 드롭하면 +2 다', () => {
    expect(dragPreviewDepth({ parentId: null, displayDepth: 0, title: DATE }, { parentId: 1, depth: 1 }, items, grouped)).toBe(3)
  })
})
