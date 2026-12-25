// AI 위임 작업 표 항목 배열(WP-3574) — 창 렌더링이 쓰는 줄 순서·프로젝트 구간·초점 복귀 키를 지킨다.
import { describe, expect, test } from 'vitest'

import type { AiTaskGroup, IssueResponse } from '@/types/issue'

import { createIssue } from '../../../../e2e/factories/issue.factory'
import { makeEpicType } from '../../../../e2e/factories/issueType.factory'
import { GROUPED_ROWS } from '../../../../e2e/fixtures/ai-tasks-groups'
import { type AiTableEntry, buildAiTableEntries, entryOriginKey } from './aiTaskTableEntries'

/** 다른 프로젝트(OPS)의 가족 행 — 「에픽 없음」 묶음에 머리(1)와 그 하위(2)·손자(3). */
const family = (headNumber: number): AiTaskGroup => ({
  epicNumber: null, size: 3, epicChildCount: 0, epicChildDoneCount: 0, family: { headNumber },
})
const FAMILY_ROWS: IssueResponse[] = [
  createIssue({ id: 901, number: 1, projectKey: 'OPS', aiGroup: { epicNumber: null, size: 3, epicChildCount: 0, epicChildDoneCount: 0 } }),
  createIssue({ id: 902, number: 2, projectKey: 'OPS', aiGroup: family(1), parent: { number: 1, title: '머리', type: makeEpicType(), status: 'IN_PROGRESS' } }),
  createIssue({ id: 903, number: 3, projectKey: 'OPS', aiGroup: family(1), parent: { number: 2, title: '하위', type: makeEpicType(), status: 'IN_PROGRESS' } }),
]

const { entries, sections } = buildAiTableEntries([...GROUPED_ROWS, ...FAMILY_ROWS])

/** 하위 행 항목을 이슈 id 로 찾는다. */
function rowOf(id: number) {
  const entry = entries.find((e) => e.kind === 'row' && e.issue.id === id)
  return entry as Extract<AiTableEntry, { kind: 'row' }>
}

describe('buildAiTableEntries', () => {
  test('프로젝트 머리·묶음 머리·행·가족 하위를 화면 순서로 펴고 키가 겹치지 않는다', () => {
    expect(entries.map((e) => e.key)).toEqual([
      'project:WP',
      'head:WP-412', 'row:413', 'row:414', 'row:415',
      'head:WP-420', 'row:421', 'row:422',
      'head:WP-no-epic', 'row:430', 'row:431',
      'project:OPS',
      'head:OPS-no-epic', 'row:901', 'row:902', 'row:903',
    ])
    expect(new Set(entries.map((e) => e.key)).size).toBe(entries.length)
  })

  test('구간은 프로젝트마다 자기 항목만 [start, end) 로 가리키고 첫 구간만 first 다', () => {
    expect(sections).toEqual([
      { key: 'WP', start: 0, end: 11 },
      { key: 'OPS', start: 11, end: 16 },
    ])
    expect(entries.flatMap((e) => (e.kind === 'project' ? [e.first] : []))).toEqual([true, false])
  })

  test('부모 칩 표시와 들여쓰기 — 에픽 하위는 숨기고, 「에픽 없음」 하위는 남기고, 가족 하위는 한 단계 더 들여쓴다', () => {
    expect(rowOf(413)).toMatchObject({ inGroup: true, showParent: false, depth: 1 })
    expect(rowOf(431)).toMatchObject({ inGroup: true, showParent: true, depth: 1 })
    // 부모가 바로 위 머리 행이면 칩을 숨기고, 손자는 실제 부모를 칩으로 남긴다.
    expect(rowOf(902)).toMatchObject({ inGroup: true, showParent: false, depth: 2 })
    expect(rowOf(903)).toMatchObject({ inGroup: true, showParent: true, depth: 2 })
  })
})

describe('entryOriginKey', () => {
  test('행과 에픽 머리는 이슈 키를, 「에픽 없음」 머리와 프로젝트 머리는 null 을 돌려준다', () => {
    const byKey = new Map(entries.map((e) => [e.key, entryOriginKey(e)]))
    expect(byKey.get('row:413')).toBe('WP-413')
    expect(byKey.get('head:WP-420')).toBe('WP-420')
    expect(byKey.get('head:WP-no-epic')).toBeNull()
    expect(byKey.get('project:WP')).toBeNull()
  })
})
