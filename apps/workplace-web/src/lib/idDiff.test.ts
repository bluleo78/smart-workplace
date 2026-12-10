import { describe, expect, test } from 'vitest'

import { diffIds, isEmptyDiff } from './idDiff'

describe('diffIds', () => {
  test('추가·삭제를 나눈다', () => {
    expect(diffIds([1, 2], [2, 3])).toEqual({ add: [3], remove: [1] })
  })
  test('순서·중복이 달라도 같은 집합이면 비어 있다', () => {
    const d = diffIds([1, 2, 2], [2, 1])
    expect(d).toEqual({ add: [], remove: [] })
    expect(isEmptyDiff(d)).toBe(true)
  })
  // 행 메뉴 「AI에게 맡기기」(delegate)가 만드는 다음 집합 — 이미 담당인 AI 면 빈 diff 라 호출부가 요청·토스트를 건너뛴다(WP-2642).
  test('이미 담당인 사람을 맡기기 모양으로 다시 더하면 빈 diff', () => {
    const prev = [2, 99]
    const next = [...prev.filter((id) => id !== 99), 99]
    expect(isEmptyDiff(diffIds(prev, next))).toBe(true)
  })
  test('빈 집합에서의 추가와 전부 삭제', () => {
    expect(diffIds([], [5])).toEqual({ add: [5], remove: [] })
    expect(diffIds([5], [])).toEqual({ add: [], remove: [5] })
  })
})
