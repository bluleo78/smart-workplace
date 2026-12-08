// 이슈 유형 아이콘 — lucide-react 컴포넌트 정적 매핑.
// 컴포넌트 자체가 JSX 이므로 Tailwind purge 와 무관하다.

import {
  BookOpen,
  Bug,
  Circle,
  CornerDownRight,
  Flag,
  Layers,
  type LucideIcon,
  Star,
  Target,
  Wrench,
  Zap,
} from 'lucide-react';

import type { IconName } from '../types/issueType';

export const ISSUE_TYPE_ICONS: Record<IconName, LucideIcon> = {
  Circle,
  Bug,
  BookOpen,
  Wrench,
  Star,
  Zap,
  Flag,
  Target,
  // SUBTASK 전용 — 하위 트리 표시용 (Phase 4a).
  CornerDownRight,
  // INITIATIVE 전용 — 에픽을 묶는 상위 단계 표시용 (WP-2511).
  Layers,
};
