// 감사 로그 조회 조건 → API 파라미터 변환 테스트(WP-2656).
import { describe, expect, it } from 'vitest'

import { AUDIT_EXPORT_LIMIT, buildAuditLogParams } from './auditLogQuery'

const base = { search: '', userId: null, actionType: '', resource: '', result: '', startDate: '', endDate: '' }

describe('buildAuditLogParams', () => {
  it('buildAuditLogParams_trimsSearchAndDropsEmpty', () => {
    expect(buildAuditLogParams({ ...base, search: '  ' }).search).toBeUndefined()
    expect(buildAuditLogParams({ ...base, search: ' 로그인 ' }).search).toBe('로그인')
    const p = buildAuditLogParams(base)
    expect(Object.values(p).every((v) => v === undefined)).toBe(true)
  })

  it('buildAuditLogParams_dropsUnsupportedDate', () => {
    const p = buildAuditLogParams({ ...base, startDate: '0001-01-01', endDate: '2026-01-31' })
    expect(p.startDate).toBeUndefined()
    expect(p.endDate).toBeDefined()
  })

  it('buildAuditLogParams_keepsReversedDates', () => {
    const p = buildAuditLogParams({ ...base, startDate: '2026-02-10', endDate: '2026-01-01' })
    expect(p.startDate).toBeDefined()
    expect(p.endDate).toBeDefined()
  })

  it('buildAuditLogParams_endOfDay', () => {
    const p = buildAuditLogParams({ ...base, startDate: '2026-01-05', endDate: '2026-01-05' })
    expect(p.startDate).toBe(new Date(2026, 0, 5, 0, 0, 0, 0).toISOString())
    expect(p.endDate).toBe(new Date(2026, 0, 5, 23, 59, 59, 999).toISOString())
  })

  it('passes userId and facets through', () => {
    const p = buildAuditLogParams({ ...base, userId: 7, actionType: 'CREATE', resource: 'issue', result: 'SUCCESS' })
    expect(p).toMatchObject({ userId: 7, actionType: 'CREATE', resource: 'issue', result: 'SUCCESS' })
  })

  it('exposes the export limit', () => {
    expect(AUDIT_EXPORT_LIMIT).toBe(50_000)
  })
})
