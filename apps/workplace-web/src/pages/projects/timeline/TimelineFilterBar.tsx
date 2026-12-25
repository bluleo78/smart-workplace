// 타임라인 필터바 — 담당자 아바타 스택 + 상태/라벨/마일스톤 facet 노출 (#638, #647,
// 스펙 docs/superpowers/specs/2026-07-04-project-timeline-design.md).
// 로직(URL 왕복·facet 정의)은 useTimelineFilterControls 가 담당 — 모바일 아젠다 필터 시트와 공유(WP-197).
import type { ReactNode } from 'react';

import { FacetFilter } from '@/components/filter';

import { AssigneeAvatarStack } from './AssigneeAvatarStack';
import { useTimelineFilterControls } from './useTimelineFilterControls';

export function TimelineFilterBar({ projectKey, leading }: { projectKey: string; leading?: ReactNode }) {
  const t = useTimelineFilterControls(projectKey);
  return (
    <div className="flex items-center gap-3 py-2">
      {leading}
      {leading && <div className="h-5 w-px bg-border" aria-hidden="true" />}
      <AssigneeAvatarStack
        members={t.members}
        membersLoading={t.membersLoading}
        selectedIds={t.filters.assigneeIds}
        onToggle={t.toggleAssignee}
        unassignedSelected={t.filters.includeUnassigned}
        onToggleUnassigned={t.toggleUnassigned}
      />
      <div className="h-5 w-px bg-border" aria-hidden="true" />
      {/* 칩이 많아 줄이 좁으면 칩 묶음이 기간 단추보다 먼저 줄어 줄바꿈한다 — 짧은 기간 이름이 줄지 않게.
          min-w-0 은 달지 않는다 — 「필터」 단추 폭보다 더 줄어 단추가 줄 밖으로 밀린다(WP-3533). */}
      <div className="shrink-[9999]">
        <FacetFilter facets={t.facets} value={t.filterValue} onChange={t.onFilterChange} />
      </div>
    </div>
  );
}
