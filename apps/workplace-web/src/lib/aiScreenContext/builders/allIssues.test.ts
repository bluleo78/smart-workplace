// 모든 이슈 화면 컨텍스트 builder(WP-2316) — refs.projectKeys(MCP list_issues 인자명)·필터 facts·목록 상태.
import { describe, expect, test } from 'vitest'

import { buildAllIssuesContext } from './allIssues'

describe('buildAllIssuesContext', () => {
  test('프로젝트 키는 refs.projectKeys 에 CSV 로, 필터는 facts 에 싣는다', () => {
    const ctx = buildAllIssuesContext({ projectKeys: ['CLA', 'IMS'], facets: { status: 'TODO', priority: 'HIGH' }, count: 5, hasMore: true })
    expect(ctx.view).toBe('모든 이슈')
    expect(ctx.scope?.refs).toEqual({ projectKeys: 'CLA,IMS' })
    expect(ctx.scope?.facts?.map((f) => f.label)).toEqual(['프로젝트', '상태', '우선순위'])
    expect(ctx.scope?.count).toBe(5)
    expect(ctx.scope?.hasMore).toBe(true)
  })

  test('범위·필터가 없으면 refs 가 비고 건수는 미로드면 생략한다', () => {
    const ctx = buildAllIssuesContext({ projectKeys: [], facets: {} })
    expect(ctx.scope?.refs).toEqual({})
    expect(ctx.scope?.facts).toBeUndefined()
    expect(ctx.scope && 'count' in ctx.scope).toBe(false)
  })
})
