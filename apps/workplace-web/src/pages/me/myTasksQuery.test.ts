import { describe, expect, it } from 'vitest'

import { saveMeIssueExportToDrive } from '../../api/meIssues'
import { parseFilters } from '../../lib/issueFilters'
import {
  clearMyTasksFilters,
  hasMyTasksFilters,
  isHidingClosed,
  myTasksExportSource,
  myTasksQueryParams,
  overridesMyTasksClosedHiding,
} from './myTasksQuery'

// 내 작업 탭·URL → /me/issues 파라미터(WP-916). 할당 탭은 마감 순 묶음 + 완료 숨김, 내가 만든 탭은 최근 순 묶음.
describe('myTasksQueryParams', () => {
  it('할당 기본은 group=due·hideClosed=true', () => {
    expect(myTasksQueryParams('assigned', new URLSearchParams(''))).toEqual({
      assignee: 'me',
      group: 'due',
      hideClosed: 'true',
    })
  })

  it('closed=all 이면 hideClosed 없음', () => {
    const out = myTasksQueryParams('assigned', new URLSearchParams('closed=all'))
    expect(out).toEqual({ assignee: 'me', group: 'due' })
  })

  it('상태 범주 facet 이 있으면 hideClosed 없음', () => {
    const out = myTasksQueryParams('assigned', new URLSearchParams('status=DONE'))
    expect(out.hideClosed).toBeUndefined()
    expect(out.status).toBe('DONE')
  })

  it('내가 만든은 group=recent, hideClosed 없음', () => {
    expect(myTasksQueryParams('reported', new URLSearchParams(''))).toEqual({ reporter: 'me', group: 'recent' })
  })

  it('meFacetParams 의 dueFrom·dueTo·blocked 통과는 유지', () => {
    const out = myTasksQueryParams('assigned', new URLSearchParams('dueFrom=2026-06-20&dueTo=2026-06-24&blocked=true'))
    expect(out.dueFrom).toBe('2026-06-20')
    expect(out.dueTo).toBe('2026-06-24')
    expect(out.blocked).toBe('true')
    expect(out.hideClosed).toBe('true')
  })
})

describe('isHidingClosed', () => {
  it('기본은 숨김, closed=all·상태 범주 선택이면 숨기지 않는다', () => {
    expect(isHidingClosed(new URLSearchParams(''))).toBe(true)
    expect(isHidingClosed(new URLSearchParams('closed=all'))).toBe(false)
    expect(isHidingClosed(new URLSearchParams('status=TODO'))).toBe(false)
  })
})

describe('overridesMyTasksClosedHiding', () => {
  it('상태 범주를 고르면 숨김을 무력화하고, 우선순위·마감 범위는 아니다', () => {
    expect(overridesMyTasksClosedHiding(parseFilters(new URLSearchParams('status=DONE')))).toBe(true)
    expect(overridesMyTasksClosedHiding(parseFilters(new URLSearchParams('priority=HIGH&dueTo=2026-10-30')))).toBe(false)
  })
})

describe('hasMyTasksFilters', () => {
  it('상태·우선순위·마감 범위·오늘 마감·막힘은 필터, closed=all 과 빈 URL 은 아니다', () => {
    for (const q of ['status=TODO', 'priority=HIGH', 'dueFrom=2026-10-01', 'dueTo=2026-10-30', 'dueDate=today', 'blocked=true']) {
      expect(hasMyTasksFilters(new URLSearchParams(q))).toBe(true)
    }
    expect(hasMyTasksFilters(new URLSearchParams(''))).toBe(false)
    expect(hasMyTasksFilters(new URLSearchParams('closed=all'))).toBe(false)
  })
})

describe('clearMyTasksFilters', () => {
  it('필터·완료 보기 키를 지우고 다른 키는 남긴다', () => {
    const out = clearMyTasksFilters(
      new URLSearchParams('status=DONE&priority=HIGH&dueFrom=a&dueTo=b&dueDate=today&blocked=true&closed=all&x=1'),
    )
    expect(out.toString()).toBe('x=1')
  })
})

// 내 작업 내보내기 source(WP-2314) — 목록 조회와 같은 파라미터 + format·fields·cols.
describe('myTasksExportSource', () => {
  const opts = { target: 'filter', fields: 'visible', format: 'csv' } as const
  it('할당은 목록 파라미터와 cols=priority,due 를 담는다', () => {
    const src = myTasksExportSource('assigned', new URLSearchParams('priority=HIGH'))
    const p = src.params(opts)
    expect(Object.fromEntries(p)).toEqual({
      assignee: 'me', group: 'due', hideClosed: 'true', priority: 'HIGH', format: 'csv', fields: 'visible', cols: 'priority,due',
    })
    expect(src.count).toBeUndefined()
    expect(src.selected).toBeUndefined()
    // 드라이브 저장은 내 작업용 API 로 이어진다(WP-2315).
    expect(src.save).toBe(saveMeIssueExportToDrive)
  })
  it('내가 만든은 reporter=me·group=recent·cols=priority,assignee,due, hideClosed 없음', () => {
    const p = myTasksExportSource('reported', new URLSearchParams('')).params(opts)
    expect(p.get('reporter')).toBe('me')
    expect(p.get('group')).toBe('recent')
    expect(p.get('cols')).toBe('priority,assignee,due')
    expect(p.has('hideClosed')).toBe(false)
  })
  it('fields=all 이면 cols 를 싣지 않는다', () => {
    const p = myTasksExportSource('assigned', new URLSearchParams('')).params({ ...opts, fields: 'all' })
    expect(p.get('fields')).toBe('all')
    expect(p.has('cols')).toBe(false)
  })
})
