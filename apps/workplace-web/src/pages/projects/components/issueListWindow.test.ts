// issueListWindow — 이슈 목록 창 렌더링용 항목 배열·높이(WP-2241).
import { describe, expect, test } from 'vitest'

import { resolveAnchor } from '@/lib/rowWindow'
import type { IssueResponse } from '@/types/issue'

import { createIssue } from '../../../../e2e/factories/issue.factory'
import { buildListEntries, clipSegments, entryHeights, entryKey, entryPinKey, entryPosition, pinnedEntryIndices, returnRowNumber } from './issueListWindow'

const issue = (n: number): IssueResponse => createIssue({ id: n, number: n })
const keyOf = (n: number) => `${issue(n).projectKey}-${n}`

describe('buildListEntries', () => {
  test('평면 목록은 행 항목만 순서대로 만든다', () => {
    const entries = buildListEntries([issue(1), issue(2), issue(3)], null, new Set())
    expect(entries).toEqual([
      { kind: 'row', number: 1, issueKey: keyOf(1), groupKey: null },
      { kind: 'row', number: 2, issueKey: keyOf(2), groupKey: null },
      { kind: 'row', number: 3, issueKey: keyOf(3), groupKey: null },
    ])
  })

  test('그룹 목록은 [머리, 행들] 을 그룹 순서대로 만들고 접힌 그룹은 머리만 둔다', () => {
    const groups = [
      { key: 'a', issues: [issue(1), issue(2)] },
      { key: 'b', issues: [issue(3)] },
    ]
    const entries = buildListEntries([], groups, new Set(['b']))
    expect(entries).toEqual([
      { kind: 'head', groupKey: 'a' },
      { kind: 'row', number: 1, issueKey: keyOf(1), groupKey: 'a' },
      { kind: 'row', number: 2, issueKey: keyOf(2), groupKey: 'a' },
      { kind: 'head', groupKey: 'b' },
    ])
  })
})

describe('entryHeights', () => {
  test('머리는 headH, 행은 rowH 를 준다', () => {
    const entries = buildListEntries([], [{ key: 'a', issues: [issue(1), issue(2)] }], new Set())
    expect(entryHeights(entries, 37, 33)).toEqual([33, 37, 37])
  })
})

describe('clipSegments', () => {
  test('segments 가 null 이면 구간의 모든 항목을 돌려준다', () => {
    expect(clipSegments(null, 2, 5)).toEqual([
      { kind: 'entry', index: 2 },
      { kind: 'entry', index: 3 },
      { kind: 'entry', index: 4 },
    ])
  })

  test('그룹 경계를 넘는 생략 구간은 구간 안으로 잘린다', () => {
    const segments = [
      { kind: 'row', index: 0 },
      { kind: 'spacer', from: 1, to: 8 },
      { kind: 'row', index: 8 },
    ] as const
    // 구간 [3,6) 은 생략 구간 안쪽이다
    expect(clipSegments(segments, 3, 6)).toEqual([{ kind: 'spacer', from: 3, to: 6 }])
    // 구간 [0,4) 은 행 0 + 잘린 생략 구간 [1,4)
    expect(clipSegments(segments, 0, 4)).toEqual([
      { kind: 'entry', index: 0 },
      { kind: 'spacer', from: 1, to: 4 },
    ])
    // 구간 [6,10) 은 잘린 생략 구간 [6,8) + 행 8
    expect(clipSegments(segments, 6, 10)).toEqual([
      { kind: 'spacer', from: 6, to: 8 },
      { kind: 'entry', index: 8 },
    ])
  })
})

describe('entryKey', () => {
  test('행은 이슈 키와 그룹(없으면 flat), 머리는 그룹 키로 항목을 유일하게 가리킨다', () => {
    expect(entryKey({ kind: 'row', number: 7, issueKey: keyOf(7), groupKey: 'HIGH' })).toBe(`row:${keyOf(7)}@HIGH`)
    expect(entryKey({ kind: 'row', number: 7, issueKey: keyOf(7), groupKey: null })).toBe(`row:${keyOf(7)}@flat`)
    expect(entryKey({ kind: 'head', groupKey: 'HIGH' })).toBe('head:HIGH')
  })

  test('같은 번호가 여러 그룹에 있어도 키가 다르다', () => {
    expect(entryKey({ kind: 'row', number: 7, issueKey: keyOf(7), groupKey: 'a' })).not.toBe(entryKey({ kind: 'row', number: 7, issueKey: keyOf(7), groupKey: 'b' }))
  })

  test('번호가 같아도 프로젝트가 다르면 키가 다르다 — 평면·같은 그룹 모두', () => {
    for (const groupKey of [null, 'HIGH']) {
      expect(entryKey({ kind: 'row', number: 10, issueKey: 'WP-10', groupKey })).not.toBe(
        entryKey({ kind: 'row', number: 10, issueKey: 'OTHER-10', groupKey }),
      )
    }
  })

  // 이웃 행의 번호까지 함께 겹쳐야 resolveAnchor 의 「혼자 옮겨 감」 보정에 가려지지 않는다.
  test('두 프로젝트의 번호가 나란히 겹쳐도 다음 쪽이 붙을 때 보던 행을 그대로 찾는다', () => {
    const rows = (projectKey: string, idBase: number) =>
      Array.from({ length: 60 }, (_, i) => createIssue({ id: idBase + i, number: i + 1, projectKey }))
    const all = [...rows('WP', 1), ...rows('OTHER', 101)]
    const keys = (items: IssueResponse[]) => buildListEntries(items, null, new Set()).map(entryKey)
    expect(resolveAnchor(keys(all.slice(0, 100)), keys(all), 30)).toEqual({ from: 30, to: 30 })
  })
})


describe('entryPinKey', () => {
  test('행은 번호만, 머리는 그룹 키로 초점 고정 키를 만든다 — 묶음이 달라져도 행의 키는 같다', () => {
    expect(entryPinKey({ kind: 'row', number: 7, issueKey: keyOf(7), groupKey: 'HIGH' })).toBe('row:7')
    expect(entryPinKey({ kind: 'row', number: 7, issueKey: keyOf(7), groupKey: null })).toBe('row:7')
    expect(entryPinKey({ kind: 'head', groupKey: 'HIGH' })).toBe('head:HIGH')
  })
})

describe('entryPosition', () => {
  test('창을 쓰지 않으면(undefined) 아무 속성도 없고, 쓰면 항목 인덱스와 순번(머리 행이 1번)을 준다', () => {
    expect(entryPosition(undefined)).toEqual({})
    expect(entryPosition(0)).toEqual({ 'data-index': 0, 'aria-rowindex': 2 })
  })
})

describe('pinnedEntryIndices', () => {
  const groups = [
    { key: 'a', issues: [issue(1), issue(2)] },
    { key: 'b', issues: [issue(2)] },
  ]
  const entries = buildListEntries([], groups, new Set())

  test('초점 행 번호·메뉴 행 번호가 같은 모든 행(여러 그룹에 보이는 이슈)을 고정한다', () => {
    expect(pinnedEntryIndices(entries, { focusedKey: 'row:2', menuNumber: null })).toEqual(new Set([2, 4]))
    expect(pinnedEntryIndices(entries, { focusedKey: null, menuNumber: 1 })).toEqual(new Set([1]))
  })

  test('초점이 있는 그룹 머리도 고정한다', () => {
    expect(pinnedEntryIndices(entries, { focusedKey: 'head:b', menuNumber: null })).toEqual(new Set([3]))
  })

  test('끌기 중인 이슈 행도 고정한다 — 자동 스크롤로 원본 행이 사라지면 놓기가 무시된다', () => {
    expect(pinnedEntryIndices(entries, { focusedKey: null, menuNumber: null, dragNumber: 1 })).toEqual(new Set([1]))
  })

  test('아무것도 없으면 빈 집합이다', () => {
    expect(pinnedEntryIndices(entries, { focusedKey: null, menuNumber: null })).toEqual(new Set())
  })
})

describe('returnRowNumber', () => {
  const a = { key: 'a', issues: [issue(1), issue(2)] }
  const none = new Set<string>()
  const both = [a, { key: 'b', issues: [issue(3), issue(1)] }]

  test('묶음을 주면 그 묶음에 있을 때만, 생략하면 어느 묶음에 있든 번호를 준다', () => {
    const onlyA = buildListEntries([], [a, { key: 'b', issues: [issue(3)] }], none)
    expect(returnRowNumber(buildListEntries([], both, none), keyOf(1), 'b')).toBe(1)
    expect(returnRowNumber(onlyA, keyOf(1), 'b')).toBeNull()
    expect(returnRowNumber(onlyA, keyOf(1))).toBe(1)
  })

  test('접힌 그룹의 행은 없는 것으로 본다', () => {
    expect(returnRowNumber(buildListEntries([], both, new Set(['b'])), keyOf(1), 'b')).toBeNull()
    expect(returnRowNumber(buildListEntries([], both, new Set(['a', 'b'])), keyOf(1))).toBeNull()
  })

  test('평면 목록의 묶음은 null 이다 — 묶음 방식이 바뀌어 돌아오면 열었던 묶음에는 없다', () => {
    const flat = buildListEntries([issue(1)], null, none)
    expect(returnRowNumber(flat, keyOf(1), null)).toBe(1)
    expect(returnRowNumber(flat, keyOf(1))).toBe(1)
    expect(returnRowNumber(flat, keyOf(1), 'cycle-2')).toBeNull()
    expect(returnRowNumber(buildListEntries([], both, none), keyOf(1), null)).toBeNull()
  })

  test('번호가 같아도 다른 프로젝트의 이슈는 아니다', () => {
    const other = createIssue({ id: 9, number: 1, projectKey: 'OTHER' })
    expect(returnRowNumber(buildListEntries([other], null, none), keyOf(1))).toBeNull()
  })
})
