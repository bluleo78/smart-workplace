// 결재 TanStack Query 키 팩토리(WP-3194).
import type { ApprovalBox } from '../../types/approval'

export const approvalKeys = {
  all: ['approval'] as const,
  // *All — 함을 가리지 않는 접두 키. 결재 변경 신호(resourceInvalidation)가 모든 함을 한 번에 무효화한다.
  boxAll: () => ['approval', 'box'] as const,
  box: (box: ApprovalBox, page: number) => [...approvalKeys.boxAll(), box, page] as const,
  /** 홈 위젯용 앞쪽 몇 건 — 쪽 목록과 키를 나눠 크기가 다른 응답이 섞이지 않게 한다. */
  topAll: () => ['approval', 'top'] as const,
  top: (box: ApprovalBox, size: number) => [...approvalKeys.topAll(), box, size] as const,
  countAll: () => ['approval', 'count'] as const,
  count: (box: ApprovalBox) => [...approvalKeys.countAll(), box] as const,
  detail: (id: number) => ['approval', 'detail', id] as const,
  forms: () => ['approval', 'forms'] as const,
  defaultLine: (formId: number, deptId: number | null) => ['approval', 'defaultLine', formId, deptId] as const,
}
