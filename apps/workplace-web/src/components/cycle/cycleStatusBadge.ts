import type { StatusBadgeType } from '@/components/ui/status-badge';

import type { CycleStatus } from '../../types/cycle';

/**
 * 사이클 상태 배지 색 — 디자인 시스템 StatusBadge 매핑(예정=pending, 진행 중=info, 완료됨=inactive).
 * 이슈 상세 사이클 칸과 사이클 상세 머리가 같은 상태를 같은 색으로 보이도록 한 곳에 둔다(WP-2504).
 */
export const CYCLE_STATUS_BADGE_TYPE: Record<CycleStatus, StatusBadgeType> = {
  PLANNED: 'pending',
  ACTIVE: 'info',
  COMPLETED: 'inactive',
};
