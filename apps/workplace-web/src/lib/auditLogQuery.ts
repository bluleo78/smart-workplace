// 감사 로그 조회 조건 → API 파라미터 변환(WP-2656).
// 목록(useAuditLogs)과 CSV 내보내기가 같은 조건을 쓰도록 한 곳에서 만든다 — 화면에 보이는 것과 내려받는 것이 어긋나지 않게.
import type { AuditLogQueryParams } from '@/api/auditLogs'

import { isSupportedDateKey } from './supportedDate'

/** CSV 내보내기 상한(건) — 서버 상한과 같다. 넘으면 서버가 400 으로 거절하므로 화면이 미리 막는다. */
export const AUDIT_EXPORT_LIMIT = 50_000

/** 화면 필터 상태 — 날짜는 YYYY-MM-DD 문자열. */
export interface AuditLogFilterState {
  search: string
  userId?: number | null
  actionType: string
  resource: string
  result: string
  startDate: string
  endDate: string
}

/**
 * 날짜 문자열(YYYY-MM-DD)을 ISO 8601 UTC datetime 문자열로 변환.
 * - 타임존 suffix 없이 보내면 백엔드가 UTC 로 해석해 9시간 오프셋 오류가 나므로, 로컬 시각의 Date 로 만든 뒤 toISOString() 한다.
 * - endOfDay 면 그날의 끝(23:59:59.999 로컬)으로 두어 종료일을 포함(inclusive)한다.
 */
export function toIsoDateTime(dateStr: string, endOfDay = false): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  const date = endOfDay
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0)
  return date.toISOString()
}

/**
 * 필터 상태를 API 파라미터로 바꾼다.
 * - 검색어는 앞뒤 공백을 자르고 비면 뺀다. 빈 문자열 필터도 뺀다.
 * - 받는 범위(1900~9999) 밖의 날짜는 toISOString 이 RangeError 를 던지므로 조건에서 뺀다(WP-899).
 * - 시작 > 종료인 거꾸로 된 기간은 그대로 보낸다(안내는 화면이 한다) — 목록과 내보내기가 같은 조건이 되도록.
 */
export function buildAuditLogParams(f: AuditLogFilterState): AuditLogQueryParams {
  return {
    search: f.search.trim() || undefined,
    userId: f.userId ?? undefined,
    actionType: f.actionType || undefined,
    resource: f.resource || undefined,
    result: f.result || undefined,
    startDate: isSupportedDateKey(f.startDate) ? toIsoDateTime(f.startDate) : undefined,
    endDate: isSupportedDateKey(f.endDate) ? toIsoDateTime(f.endDate, true) : undefined,
  }
}
