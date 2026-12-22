import { describe, expect, it } from 'vitest'

import { pickFocusAfterDelete } from './wikiDeleteFocus'

// WP-3156: 삭제 뒤 포커스 대상 선택. 트리 A(1) ─ B(2) ─ C(3), D(4) / E(5) (depth-first)
const tree = [
  { id: 1, depth: 0, parentId: null },
  { id: 2, depth: 1, parentId: 1 },
  { id: 3, depth: 2, parentId: 2 },
  { id: 4, depth: 1, parentId: 1 },
  { id: 5, depth: 0, parentId: null },
]

describe('pickFocusAfterDelete', () => {
  it('하위를 가진 행을 지우면 후손을 건너뛰고 같은 층 다음 행', () => {
    expect(pickFocusAfterDelete(tree, 2)).toBe(4)
  })
  it('다음 형제가 없으면 이전 형제', () => {
    expect(pickFocusAfterDelete(tree, 4)).toBe(2)
  })
  it('외동이면 부모', () => {
    expect(pickFocusAfterDelete(tree, 3)).toBe(2)
  })
  it('루트 마지막 행이면 이전 루트 행', () => {
    expect(pickFocusAfterDelete(tree, 5)).toBe(1)
  })
  it('하나뿐이면 null', () => {
    expect(pickFocusAfterDelete([{ id: 1, depth: 0, parentId: null }], 1)).toBeNull()
  })
  it('없는 id 면 null', () => {
    expect(pickFocusAfterDelete(tree, 99)).toBeNull()
  })
})
