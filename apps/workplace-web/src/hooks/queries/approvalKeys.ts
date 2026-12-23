// 결재 TanStack Query 키 팩토리(WP-3194).
import type { ApprovalBox } from '../../types/approval'

export const approvalKeys = {
  all: ['approval'] as const,
  box: (box: ApprovalBox, page: number) => ['approval', 'box', box, page] as const,
  /** 홈 위젯용 앞쪽 몇 건 — 쪽 목록과 키를 나눠 크기가 다른 응답이 섞이지 않게 한다. */
  top: (box: ApprovalBox, size: number) => ['approval', 'top', box, size] as const,
  count: (box: ApprovalBox) => ['approval', 'count', box] as const,
  detail: (id: number) => ['approval', 'detail', id] as const,
  forms: () => ['approval', 'forms'] as const,
  defaultLine: (formId: number, deptId: number | null) => ['approval', 'defaultLine', formId, deptId] as const,
}
