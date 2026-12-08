import { describe, expect, test } from 'vitest'

import { wikiPageSummary } from '../../e2e/factories/wiki.factory'
import { INITIAL_VISIBLE_CHILDREN, SHOW_MORE_STEP, topLevelPages, visibleChildLimit } from './wikiTree'

describe('topLevelPages', () => {
  test('부모 없는 페이지와 부모가 목록에 없는 고아를 position 순으로 돌려준다', () => {
    const pages = [
      wikiPageSummary({ id: 1, parentId: null, position: 2 }),
      wikiPageSummary({ id: 2, parentId: 1, position: 0 }),
      wikiPageSummary({ id: 3, parentId: 99, position: 1 }),
    ]
    expect(topLevelPages(pages).map((p) => p.id)).toEqual([3, 1])
  })

  test('페이지가 없으면 빈 배열', () => {
    expect(topLevelPages([])).toEqual([])
  })
})

// 형제 자르기 계산 — 처음엔 10개만 보이고, 더 보기는 한 번에 20개씩 펼친다.
describe('visibleChildLimit', () => {
  test('상수는 10 과 20', () => {
    expect(INITIAL_VISIBLE_CHILDREN).toBe(10)
    expect(SHOW_MORE_STEP).toBe(20)
  })
  test('28개 기본: limit 10 · hidden 18 · more 18', () => {
    expect(visibleChildLimit(28, undefined, 0)).toEqual({ limit: 10, hiddenCount: 18, moreCount: 18 })
  })
  test('50개 기본: more 는 20 으로 제한', () => {
    expect(visibleChildLimit(50, undefined, 0)).toEqual({ limit: 10, hiddenCount: 40, moreCount: 20 })
  })
  test('shownLimit 30', () => {
    expect(visibleChildLimit(50, 30, 0)).toEqual({ limit: 30, hiddenCount: 20, moreCount: 20 })
  })
  test('11개: more 1', () => {
    expect(visibleChildLimit(11, undefined, 0)).toEqual({ limit: 10, hiddenCount: 1, moreCount: 1 })
  })
  test('10개: 숨김 없음', () => {
    expect(visibleChildLimit(10, undefined, 0)).toEqual({ limit: 10, hiddenCount: 0, moreCount: 0 })
  })
  test('requiredCount 25 가 limit 을 끌어올린다', () => {
    expect(visibleChildLimit(28, undefined, 25)).toEqual({ limit: 25, hiddenCount: 3, moreCount: 3 })
  })
  test('total 3 이면 limit 3', () => {
    expect(visibleChildLimit(3, undefined, 0)).toEqual({ limit: 3, hiddenCount: 0, moreCount: 0 })
  })
})
