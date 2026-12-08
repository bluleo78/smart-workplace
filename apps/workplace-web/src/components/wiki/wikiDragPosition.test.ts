import { expect, test } from 'vitest'

import { dragMovePosition } from './wikiDragPosition'

const END = 1_000_000

test('묶음 부모 아래로 다른 부모에서 옮기면 센 값 대신 맨 끝(MOVE_TO_END)을 보낸다', () => {
  expect(dragMovePosition({ parentId: 5, currentParentId: 1, countedPosition: 2, groupedParents: new Set([5]), moveToEnd: END })).toBe(END)
})
test('묶음이 아닌 부모면 센 position 그대로', () => {
  expect(dragMovePosition({ parentId: 5, currentParentId: 1, countedPosition: 2, groupedParents: new Set([7]), moveToEnd: END })).toBe(2)
})
test('루트(parentId null)는 센 position 그대로', () => {
  expect(dragMovePosition({ parentId: null, currentParentId: 1, countedPosition: 0, groupedParents: new Set([1]), moveToEnd: END })).toBe(0)
})
test('같은 부모 안 이동은 센 position 그대로(묶음 안은 호출부에서 이미 막는다)', () => {
  expect(dragMovePosition({ parentId: 5, currentParentId: 5, countedPosition: 3, groupedParents: new Set([5]), moveToEnd: END })).toBe(3)
})
