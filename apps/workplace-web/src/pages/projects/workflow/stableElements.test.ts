// 노드·선 값 기준 안정화(WP-2805) — 내용이 같으면 이전 객체·배열 참조를 유지하고, 바뀐 것만 새 객체가 된다.
import { describe, expect, it } from 'vitest'

import { isDeepEqual, reconcileById } from './stableElements'

describe('isDeepEqual', () => {
  it('plainData_comparesByContent', () => {
    expect(isDeepEqual({ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] })).toBe(true)
    expect(isDeepEqual({ a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] })).toBe(false)
    expect(isDeepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(isDeepEqual([1, 2], [1, 2, 3])).toBe(false)
  })

  it('functionsAndMaps_equalOnlyBySameReference', () => {
    const fn = () => {}
    expect(isDeepEqual({ fn }, { fn })).toBe(true)
    expect(isDeepEqual({ fn }, { fn: () => {} })).toBe(false)
    expect(isDeepEqual(new Map([[1, 1]]), new Map([[1, 1]]))).toBe(false)
  })
})

describe('reconcileById', () => {
  it('sameContent_returnsPreviousArray', () => {
    const prev = [{ id: 'a', v: 1 }, { id: 'b', v: 2 }]
    const next = [{ id: 'a', v: 1 }, { id: 'b', v: 2 }]
    expect(reconcileById(prev, next)).toBe(prev)
  })

  it('oneChanged_keepsOthersByReference', () => {
    const prev = [{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'c', v: 3 }]
    const next = [{ id: 'a', v: 1 }, { id: 'b', v: 9 }, { id: 'c', v: 3 }]
    const out = reconcileById(prev, next)
    expect(out).not.toBe(prev)
    expect(out[0]).toBe(prev[0])
    expect(out[1]).toBe(next[1])
    expect(out[2]).toBe(prev[2])
  })

  it('addedRemovedOrReordered_returnsNewArray', () => {
    const prev = [{ id: 'a', v: 1 }, { id: 'b', v: 2 }]
    expect(reconcileById(prev, [prev[0]])).toEqual([prev[0]])
    expect(reconcileById(prev, [prev[1], prev[0]])[0]).toBe(prev[1])
    expect(reconcileById(prev, [...prev, { id: 'c', v: 3 }])).toHaveLength(3)
  })
})
