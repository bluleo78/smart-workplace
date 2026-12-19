// sameIdSet — 순서·중복과 무관한 id 집합 비교(WP-3072).
import { expect, test } from 'vitest'

import { sameIdSet } from './sameIdSet'

test('순서가 달라도 같은 id 집합이면 true', () => {
  expect(sameIdSet([1, 2], [2, 1])).toBe(true)
})

test('중복은 무시하고 집합으로 비교한다', () => {
  expect(sameIdSet([1, 1, 2], [2, 1])).toBe(true)
})

test('한쪽에만 있는 id 가 있으면 false', () => {
  expect(sameIdSet([1], [1, 2])).toBe(false)
  expect(sameIdSet([1, 3], [1, 2])).toBe(false)
})

test('둘 다 비면 true, 한쪽만 비면 false', () => {
  expect(sameIdSet([], [])).toBe(true)
  expect(sameIdSet([1], [])).toBe(false)
})
