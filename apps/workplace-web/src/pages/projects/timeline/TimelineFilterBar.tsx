// 타임라인 필터바 — 담당자 아바타 스택 + 상태/라벨/마일스톤 facet 노출 (#638, #647,
// 스펙 docs/superpowers/specs/2026-07-04-project-timeline-design.md).
// 로직(URL 왕복·facet 정의)은 useTimelineFilterControls 가 담당 — 모바일 아젠다 필터 시트와 공유(WP-197).
import type { ReactNode } from 'react';

import { FacetFilter } from '@/components/filter';
import { cn } from '@/lib/utils';

import { AssigneeAvatarStack } from './AssigneeAvatarStack';
import { useTimelineFilterControls } from './useTimelineFilterControls';

/** 앞 묶음과의 사이(gap-x-6 한가운데)에 긋는 세로 구분선 — 묶음에 붙어 있어 다음 줄로 내려가면 줄 밖에서 잘린다. */
const DIVIDED = "relative before:absolute before:top-1/2 before:-left-3 before:h-5 before:w-px before:-translate-y-1/2 before:bg-border before:content-['']";

export function TimelineFilterBar({ projectKey, leading }: { projectKey: string; leading?: ReactNode }) {
  const t = useTimelineFilterControls(projectKey);
  return (
    // 한 줄에 다 들어가지 않으면 눌러 담지 않고 묶음째 다음 줄로 내린다 — 칩이 한 줄에 하나씩 쌓이거나 「필터」가 줄 밖으로 밀리지 않게(WP-3533).
    <div className="@container py-2" data-testid="timeline-filter-bar">
      {/* 좌우 4px 는 초점 테두리 자리 — 그 밖은 잘라, 줄 맨 앞에 온 묶음의 구분선(DIVIDED)이 보이지 않게 한다. */}
      <div className="-mx-1 flex flex-wrap items-center gap-x-6 gap-y-2 overflow-x-clip px-1">
        {/* 줄바꿈은 20rem(아이콘·가장 긴 기간·이름 몇 글자)으로 판정하고, 남는 폭만큼 제 내용 폭까지 늘어난다 — 긴 이름이 담당자·「필터」를 다음 줄로 밀지 않게. */}
        {leading && <div className="flex max-w-max min-w-20 flex-[1_1_20rem]">{leading}</div>}
        <div className={cn(leading && DIVIDED)}>
          <AssigneeAvatarStack
            members={t.members}
            membersLoading={t.membersLoading}
            selectedIds={t.filters.assigneeIds}
            onToggle={t.toggleAssignee}
            unassignedSelected={t.filters.includeUnassigned}
            onToggleUnassigned={t.toggleUnassigned}
          />
        </div>
        <div className={DIVIDED}>
          <FacetFilter facets={t.facets} value={t.filterValue} onChange={t.onFilterChange} />
        </div>
      </div>
    </div>
  );
}
