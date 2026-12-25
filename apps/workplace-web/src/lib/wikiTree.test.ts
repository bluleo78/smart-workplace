import { describe, expect, test } from 'vitest'

import { wikiPageSummary } from '../../e2e/factories/wiki.factory'
import { MAX_INDENT_DEPTH } from './treeIndent'
import {
  DATE_GROUP_MIN_CHILDREN,
  DATE_GROUP_MIN_RATIO,
  groupDateChildren,
  INITIAL_VISIBLE_CHILDREN,
  isTreeIndentCapped,
  parseDateTitle,
  SHOW_MORE_STEP,
  topLevelPages,
  TREE_INDENT,
  visibleChildLimit,
  wikiTreeIndentPx,
} from './wikiTree'

// WP-3534: 깊은 단계에서 들여쓰기가 제목 자리를 다 먹지 않게 depth 4(64px)에서 멈춘다.
describe('wikiTreeIndentPx', () => {
  test.each([
    [0, 0],
    [1, 16],
    [4, 64],
    [5, 64],
    [20, 64],
  ])('depth %i 는 %ipx', (depth, px) => {
    expect(wikiTreeIndentPx(depth)).toBe(px)
  })

  // WP-3591: 상한은 다른 사이드바 트리와 한 곳(lib/treeIndent)에서 정한다 — 따로 두면 바꿔도 노트만 따라오지 않는다.
  test('상한은 공용 값을 따른다', () => {
    expect(wikiTreeIndentPx(MAX_INDENT_DEPTH + 1)).toBe(MAX_INDENT_DEPTH * TREE_INDENT)
  })
})

// WP-3534 리뷰 후속: 들여쓰기가 다른 단계와 같아 보이는 depth 부터만 놓일 부모 안내를 띄운다.
test.each([
  [MAX_INDENT_DEPTH - 1, false],
  [MAX_INDENT_DEPTH, true],
])('isTreeIndentCapped — depth %i 는 %s', (depth, capped) => {
  expect(isTreeIndentCapped(depth)).toBe(capped)
})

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

// 날짜 제목 파싱 — YYYY-MM-DD 로 시작하고 월·일이 범위 안일 때만 날짜다.
describe('parseDateTitle', () => {
  test('YYYY-MM-DD 로 시작하면 파싱한다(뒤에 글자가 와도 된다)', () => {
    expect(parseDateTitle('2026-12-08')).toEqual({ year: 2026, month: 12, day: 8 })
    expect(parseDateTitle('2026-01-31 회의록')).toEqual({ year: 2026, month: 1, day: 31 })
  })
  test('월·일이 범위 밖이면 null', () => {
    expect(parseDateTitle('2026-13-01')).toBeNull()
    expect(parseDateTitle('2026-00-10')).toBeNull()
    expect(parseDateTitle('2026-12-32')).toBeNull()
    expect(parseDateTitle('2026-12-00')).toBeNull()
  })
  test('날짜로 시작하지 않으면 null', () => {
    expect(parseDateTitle('회의 2026-12-08')).toBeNull()
    expect(parseDateTitle('2026-1-8')).toBeNull()
  })
})

// 날짜 묶음 — 날짜 제목 자식이 많은 부모만 연·월로 묶는다.
describe('groupDateChildren', () => {
  const dated = (id: number, title: string, position = id) => wikiPageSummary({ id, parentId: 1, title, position })
  const days = (n: number) => Array.from({ length: n }, (_, i) => dated(100 + i, `2026-12-${String(i + 1).padStart(2, '0')}`))

  test('상수는 8 과 0.8', () => {
    expect(DATE_GROUP_MIN_CHILDREN).toBe(8)
    expect(DATE_GROUP_MIN_RATIO).toBe(0.8)
  })
  test('자식이 8개 미만이면 null', () => {
    expect(groupDateChildren(1, days(7))).toBeNull()
  })
  test('80% 경계: 10개 중 8개 날짜면 묶음, 7개면 null', () => {
    const other = (n: number) => Array.from({ length: n }, (_, i) => dated(500 + i, `메모 ${i}`))
    expect(groupDateChildren(1, [...days(8), ...other(2)])).not.toBeNull()
    expect(groupDateChildren(1, [...days(7), ...other(3)])).toBeNull()
  })
  test('월일이 범위 밖인 제목은 날짜가 아니라 rest 로 간다', () => {
    const r = groupDateChildren(1, [...days(9), dated(900, '2026-13-40')])
    expect(r?.rest.map((p) => p.id)).toEqual([900])
    expect(r?.years[0].count).toBe(9)
  })
  test('연·월·일 모두 최신 먼저, 같은 날은 position 큰 순', () => {
    const children = [
      ...days(7),
      dated(1, '2025-11-30'),
      dated(2, '2026-11-05'),
      dated(3, '2026-12-08', 1000),
      dated(4, '2026-12-08', 2000),
    ]
    const r = groupDateChildren(1, children)!
    expect(r.years.map((y) => y.year)).toEqual([2026, 2025])
    expect(r.years[0].months.map((m) => m.month)).toEqual([12, 11])
    const dec = r.years[0].months[0].pages
    expect(dec.slice(0, 2).map((p) => p.id)).toEqual([4, 3])
    expect(dec[dec.length - 1].title).toBe('2026-12-01')
  })
  test('rest 는 날짜가 아닌 자식을 입력 순서대로 둔다', () => {
    const r = groupDateChildren(1, [dated(7, '가'), ...days(9), dated(8, '나')])!
    expect(r.rest.map((p) => p.id)).toEqual([7, 8])
  })
  test('연 count 는 월별 페이지 수의 합', () => {
    const r = groupDateChildren(1, [...days(8), dated(1, '2026-11-05'), dated(2, '2026-11-06')])!
    const y = r.years[0]
    expect(y.count).toBe(10)
    expect(y.count).toBe(y.months.reduce((s, m) => s + m.pages.length, 0))
  })
  test('key 형식', () => {
    const r = groupDateChildren(1, days(8))!
    expect(r.years[0].key).toBe('y:1:2026')
    expect(r.years[0].months[0].key).toBe('m:1:2026-12')
  })
})
