// 타임라인 필터 로직 훅(WP-197) — 데스크톱 TimelineFilterBar(아바타 스택 + FacetFilter)와 모바일 아젠다 필터 시트가 공유한다.
// URL SearchParams 가 단일 source of truth — IssueFilterBar 와 같이 parseFilters/filtersToParams 를 통과한다(타임라인은 view/group 이 없어 고정값).
import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

import type { FacetDef, FilterValue } from '@/components/filter';
import type { MemberResponse } from '@/types/project';

import { LabelChip } from '../../../components/labels/LabelChip';
import { useLabels } from '../../../hooks/queries/useLabels';
import { useMilestones } from '../../../hooks/queries/useMilestones';
import { useProjectMembers } from '../../../hooks/queries/useProjectMembers';
import { useProjectStatusList } from '../../../hooks/queries/useProjectStatuses';
import { useAuth } from '../../../hooks/useAuth';
import { filtersToParams, parseFilters } from '../../../lib/issueFilters';
import type { IssueFilters } from '../../../types/issue';
import type { MrFilterState } from '../../../types/issueDevelopment';
import type { MobileFilterControls } from '../components/mobile/MobileFilterSheet';
import { assigneeFacetValue, assigneeFilterFromFacet, buildAssigneeFacet } from '../hooks/assigneeFacet';
import { buildMrStateFacet } from '../hooks/mrStateFacet';
import { useReporterFacet } from '../hooks/reporterFacet';
import { buildStatusFacets } from '../hooks/statusFacets';

export interface TimelineFilterControls extends MobileFilterControls {
  filters: IssueFilters;
  members: MemberResponse[];
  /** 구성원 목록을 받는 중인가 — 아바타 스택이 조회 전에 「미지정」 원만 먼저 그리지 않게 한다(WP-2376 리뷰 후속). */
  membersLoading: boolean;
  /** 아바타 스택 클릭 = 담당자 필터 토글(데스크톱). */
  toggleAssignee: (userId: number) => void;
  /** 「미지정」 토글(WP-2376) — 담당자 없는 이슈만(또는 함께) 보이게 하는 includeUnassigned 를 뒤집는다. 켜진 담당자 선택은 그대로 둔다. */
  toggleUnassigned: () => void;
}

// 활성 필터 수 — 모바일 칩 「필터 N」. 보고자(WP-2320)·MR 상태(WP-2342)는 목록 주소에서 걸려 올 수 있어 함께 센다.
// 담당자 미지정(includeUnassigned, WP-2323)만 걸려도 담당자 조건 1 개로 센다 — 모바일 담당자 facet 도 같은 assigneeFacetValue 로 「미지정」을 값에 담아(WP-2376) 칩 개수와 facet 선택이 어긋나지 않는다.
// 데스크톱은 facet 이 없지만 아바타 묶음의 「미지정」 토글이 같은 필터를 켜고 끈다.
export function timelineActiveFilterCount(filters: IssueFilters): number {
  return [
    filters.statusIds.length > 0,
    filters.statuses.length > 0,
    filters.labelIds.length > 0,
    filters.milestoneIds.length > 0,
    assigneeFacetValue(filters.assigneeIds, filters.includeUnassigned).length > 0,
    (filters.reporterIds ?? []).length > 0,
    (filters.mrStates ?? []).length > 0,
  ].filter(Boolean).length;
}

// 「전체 해제」가 쓸 필터 — 위에서 센 조건(보고자 WP-2320·MR 상태 WP-2342 포함)을 모두 비우고 검색어 등은 남긴다.
export function clearedTimelineFacets(filters: IssueFilters): IssueFilters {
  return { ...filters, statuses: [], statusIds: [], labelIds: [], milestoneIds: [], assigneeIds: [], includeUnassigned: false, reporterIds: [], mrStates: [] };
}

/**
 * 구성원이 아닌 담당자 id(stray) — 프로젝트를 나간 구성원의 id 가 주소에 남은 경우(WP-2403).
 * 구성원 목록을 아직 못 받았거나 조회가 실패했으면(undefined) 판정할 수 없으므로 [] — 로딩 중 모든 id 가 stray 로 보여 칩이 깜박이거나 주소가 지워지는 것을 막는다.
 */
export function unknownAssigneeIds(assigneeIds: number[], members: MemberResponse[] | undefined): number[] {
  if (!members) return [];
  const known = new Set(members.map((m) => m.userId));
  return assigneeIds.filter((id) => !known.has(id));
}

/** id 배열을 값이 같으면 같은 참조로 — 렌더마다 주소에서 새로 읽은 배열을 훅 의존성·메모에 그대로 넘기면 메모가 매번 깨진다(React Compiler 가 보도록 원시값 키로 분리한 모듈 훅). */
function useStableIds(ids: readonly number[] | undefined): readonly number[] {
  const key = ids ? ids.join(',') : '';
  return useMemo(() => (key ? key.split(',').map(Number) : []), [key]);
}

/**
 * @param includeAssignee 담당자 facet 포함 — 모바일엔 아바타 스택이 없어 필터 시트에 담당자를 둔다. 데스크톱은 false
 *   (아바타 스택이 담당자 필터의 유일한 쓰기 경로라 facet 중복 노출을 피한다 — #647).
 */
export function useTimelineFilterControls(
  projectKey: string,
  { includeAssignee = false }: { includeAssignee?: boolean } = {},
): TimelineFilterControls {
  const [params, setParams] = useSearchParams();
  const filters = parseFilters(params);
  const labels = useLabels(projectKey);
  const members = useProjectMembers(projectKey);
  const milestones = useMilestones(projectKey);
  // 타임라인은 한 프로젝트 화면이라 이슈 목록과 같이 「상태」(프로젝트 상태)·「상태 범주」를 따로 둔다(WP-808).
  const projectStatuses = useProjectStatusList(projectKey);
  const { user } = useAuth();
  // 보고자(WP-2320 리뷰 후속)는 이슈 목록 주소에서 걸려 올 때만 facet 으로 보인다 — 타임라인에서도 조건이 보이고 풀 수 있게(목록의 구성요소·버전과 같은 방식).
  const reporterFilterActive = (filters.reporterIds?.length ?? 0) > 0;
  // MR 상태(WP-2342)도 보고자처럼 목록 주소에서 걸려 올 때만 facet 으로 보인다 — 칩 없이 타임라인이 조용히 걸러지지 않게.
  const mrStateFilterActive = (filters.mrStates?.length ?? 0) > 0;
  // 보고자 facet 후보(WP-2493) — 이슈 목록과 같은 서버 후보·「나」 고정. 걸려 올 때만 조회한다.
  // filters 는 렌더마다 주소에서 새로 읽어 reporterIds 도 매번 새 배열이라, 값이 같으면 같은 배열을 쓰게 메모한다(facet 메모 유지).
  const reporterIds = useStableIds(filters.reporterIds);
  const reporterFacet = useReporterFacet(projectKey, reporterFilterActive, reporterIds);
  // filtersToParams 는 URL 을 새로 만든다 — 타임라인 전용 `period`(WP-247)는 필터 모델 밖이라 이전 값을 옮겨 둔다.
  const write = (next: IssueFilters) =>
    setParams(
      (prev) => {
        const out = filtersToParams(next, 'list', null);
        const period = prev.get('period');
        if (period) out.set('period', period);
        return out;
      },
      { replace: true },
    );

  // 데스크톱(includeAssignee false)에서만: 구성원이 아닌 담당자 id 는 아바타가 없어 걸린 줄도 풀 길도 없으므로 「담당자: (알 수 없음)」 칩으로 보인다(WP-2403).
  // 모바일은 담당자 facet 이 이미 모든 id 를 담으므로 건드리지 않는다. 구성원 조회 실패 시 members.data 가 없어 칩을 숨긴다(의도 — stray 판정 불가).
  const strayAssigneeIds = includeAssignee ? [] : unknownAssigneeIds(filters.assigneeIds, members.data);
  const memberAssigneeIds = filters.assigneeIds.filter((id) => !strayAssigneeIds.includes(id));

  const facets: FacetDef[] = [
    ...buildStatusFacets(projectStatuses),
    {
      key: 'label',
      label: '라벨',
      // 백엔드가 선택된 라벨을 AND 결합(모두 가진 이슈만)하므로 다른 facet(OR)과 구분 표시 (#626)
      combineMode: 'and',
      options: (labels.data ?? []).map((l) => ({
        value: l.id,
        label: l.name,
        render: <LabelChip label={{ id: l.id, name: l.name, colorToken: l.colorToken }} size="sm" />,
      })),
    },
    {
      key: 'milestone',
      label: '마일스톤',
      options: (milestones.data ?? []).map((m) => ({ value: m.id, label: m.name })),
    },
    // 모바일 담당자 facet — 목록 화면과 같은 헬퍼라 「나」·「미지정」·아바타가 같고, 「미지정」은 값 'none' 으로 담긴다(WP-2376).
    ...(includeAssignee ? [buildAssigneeFacet(members.data ?? [], user?.id)] : []),
    // stray 칩 — 옵션을 비워 값이 「(알 수 없음)」으로 그려진다(보고자·MR 상태 칩과 같은 패턴).
    ...(strayAssigneeIds.length > 0 ? [{ key: 'assignee', label: '담당자', options: [], menuHidden: true }] : []),
    ...(reporterFilterActive ? [reporterFacet] : []),
    ...(mrStateFilterActive ? [buildMrStateFacet()] : []),
  ];

  const filterValue: FilterValue = {
    statusId: filters.statusIds,
    status: filters.statuses,
    label: filters.labelIds,
    milestone: filters.milestoneIds,
    ...(includeAssignee ? { assignee: assigneeFacetValue(filters.assigneeIds, filters.includeUnassigned) } : {}),
    ...(strayAssigneeIds.length > 0 ? { assignee: strayAssigneeIds } : {}),
    ...(reporterFilterActive ? { reporter: filters.reporterIds ?? [] } : {}),
    ...(mrStateFilterActive ? { mrState: filters.mrStates ?? [] } : {}),
  };

  function onFilterChange(next: FilterValue) {
    write({
      ...filters,
      statuses: (next.status ?? []) as string[],
      statusIds: (next.statusId ?? []) as number[],
      labelIds: (next.label ?? []) as number[],
      milestoneIds: (next.milestone ?? []) as number[],
      // 모바일은 facet 값에서 담당자 id 와 「미지정」(includeUnassigned)을 함께 쓴다. 데스크톱은 facet 이 없으므로 기존 값을 그대로 유지한다(아바타 묶음이 쓰기 경로).
      ...(includeAssignee ? assigneeFilterFromFacet(next.assignee) : {}),
      // stray 칩이 있으면 구성원 id 는 두고 칩 값(× 로 비우면 stray 만 빠진다)을 합친다. 데스크톱 필터바에는 「전체 해제」가 없어 칩 ×가 유일한 경로이고, 구성원 아바타 선택은 아바타 묶음이 자체로 해제한다.
      ...(strayAssigneeIds.length > 0 ? { assigneeIds: [...memberAssigneeIds, ...((next.assignee ?? []) as number[])] } : {}),
      // 보고자 facet 이 없을 때(조건 없음)는 값을 그대로 둔다.
      reporterIds: reporterFilterActive ? ((next.reporter ?? []) as number[]) : filters.reporterIds,
      // MR 상태 facet 도 조건이 있을 때만 있으므로 같은 방식. 비면 필드를 두지 않는다(parseFilters 와 같게).
      mrStates: mrStateFilterActive ? ((next.mrState ?? []) as MrFilterState[]) : filters.mrStates,
    });
  }

  // 활성 필터 수 — 무엇을 세는지는 timelineActiveFilterCount 주석.
  const activeFilterCount = timelineActiveFilterCount(filters);

  // 모바일 필터 시트 「전체 해제」 — 센 조건을 모두 비운다(clearedTimelineFacets).
  const clearFacets = () =>
    write(clearedTimelineFacets(filters));

  const toggleAssignee = (userId: number) => {
    // stray 는 쓰기 전에 버린다(구성원 목록을 받은 뒤에만 stray 가 있다) — 아바타를 고르면 주소가 구성원 선택만 남는다.
    const cur = memberAssigneeIds;
    write({ ...filters, assigneeIds: cur.includes(userId) ? cur.filter((id) => id !== userId) : [...cur, userId] });
  };

  // 「미지정」 토글(WP-2376) — 담당자 id 선택·나머지 필터는 유지한 채 미지정만 뒤집는다.
  // 「미지정」 토글도 stray 를 함께 지운다(memberAssigneeIds).
  const toggleUnassigned = () => write({ ...filters, assigneeIds: memberAssigneeIds, includeUnassigned: !filters.includeUnassigned });

  return { filters, facets, filterValue, onFilterChange, activeFilterCount, clearFacets, members: members.data ?? [], membersLoading: members.isLoading, toggleAssignee, toggleUnassigned };
}
