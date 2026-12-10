import type { AuditLogResponse } from "../types/auditLog";
import type { PageResponse } from "../types/common";
import { client } from "./client";
import { type ExportedFile, fetchExportFile } from "./exportFile";

/** 감사 로그 조회 조건 — 목록과 CSV 내보내기가 같은 이름의 쿼리 파라미터를 쓴다(WP-2656). */
export interface AuditLogQueryParams {
  search?: string;
  /** 사용자 ID 정확 일치 필터 (#89) — free-text search와 별도. */
  userId?: number;
  actionType?: string;
  resource?: string;
  result?: string;
  /** 날짜 범위 시작 (ISO 8601, 예: 2026-04-01T00:00:00) */
  startDate?: string;
  /** 날짜 범위 종료 (ISO 8601, 예: 2026-04-30T23:59:59) */
  endDate?: string;
}

/** 값이 있는 조건만 쿼리 문자열로 — undefined·빈 값은 보내지 않는다. */
function toSearchParams(params: AuditLogQueryParams): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  }
  return sp;
}

/** 지금 조건 그대로 감사 로그를 CSV 로 받는다(WP-2656) — 상한(50,000건) 초과면 서버가 400 으로 거절한다. */
export function exportAuditLogs(
  params: AuditLogQueryParams,
): Promise<ExportedFile> {
  return fetchExportFile(
    "/admin/audit-logs/export",
    toSearchParams(params),
    "감사-로그",
    "csv",
  );
}

export const auditLogsApi = {
  getAuditLogs: (
    params: AuditLogQueryParams & { page?: number; size?: number },
  ) =>
    client.get<PageResponse<AuditLogResponse>>("/admin/audit-logs", { params }),
};
