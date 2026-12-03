// issueExport — 내보내기 요청 파라미터 순수 함수 (WP-2313).
import { describe, expect, it } from 'vitest'

import { issueExportParams } from './issueExport'
import { parseFilters } from './issueFilters'

const base: Parameters<typeof issueExportParams>[1] = {
  target: 'filter',
  fields: 'visible',
  format: 'xlsx',
  columns: ['priority', 'due'],
  selected: [],
}

describe('issueExportParams', () => {
  it('필터·정렬·형식·열을 싣는다', () => {
    const filters = { ...parseFilters(new URLSearchParams('assignee=5&sort=dueDate&direction=asc')) }
    const p = issueExportParams(filters, base)
    expect(p.get('assignee')).toBe('5')
    expect(p.get('sort')).toBe('dueDate')
    expect(p.get('direction')).toBe('asc')
    expect(p.get('format')).toBe('xlsx')
    expect(p.get('fields')).toBe('visible')
    expect(p.get('cols')).toBe('priority,due')
    expect(p.has('ids')).toBe(false)
  })

  it('columns 가 null 이면(보드) 보이는 열만이어도 cols 를 싣지 않는다', () => {
    const p = issueExportParams(parseFilters(new URLSearchParams()), { ...base, columns: null })
    expect(p.has('cols')).toBe(false)
    expect(p.get('fields')).toBe('visible')
  })

  it('보이는 열만인데 선택 열을 모두 끄면 cols 를 빈 값으로 보낸다(빼면 서버가 기본 열을 넣는다)', () => {
    const p = issueExportParams(parseFilters(new URLSearchParams()), { ...base, columns: [] })
    expect(p.has('cols')).toBe(true)
    expect(p.get('cols')).toBe('')
  })

  it('모든 필드면 cols 를 보내지 않는다', () => {
    const p = issueExportParams(parseFilters(new URLSearchParams()), { ...base, fields: 'all', format: 'csv' })
    expect(p.has('cols')).toBe(false)
    expect(p.get('fields')).toBe('all')
    expect(p.get('format')).toBe('csv')
  })

  it('고른 이슈 대상이면 ids 를 쉼표로 보낸다', () => {
    const p = issueExportParams(parseFilters(new URLSearchParams()), { ...base, target: 'selected', selected: [3, 7] })
    expect(p.get('ids')).toBe('3,7')
    expect(p.get('format')).toBe('xlsx')
  })

  it('고른 이슈 대상이면 필터·정렬은 보내지 않는다(서버가 ids 순서 그대로 읽는다)', () => {
    const filters = parseFilters(new URLSearchParams('assignee=5&sort=dueDate&direction=asc'))
    const p = issueExportParams(filters, { ...base, target: 'selected', selected: [7, 3] })
    expect(p.get('ids')).toBe('7,3')
    expect(p.has('assignee')).toBe(false)
    expect(p.has('sort')).toBe(false)
  })

  it('끝난 이슈 아래로(closedLast)가 켜져 있으면 보낸다', () => {
    const p = issueExportParams({ ...parseFilters(new URLSearchParams()), closedLast: true }, base)
    expect(p.get('closedLast')).toBe('true')
  })
})
