// 이슈 필터 바 로직 훅 — 데스크톱 IssueFilterBar 와 모바일 툴바가 공유한다.
// URL 의 SearchParams 가 단일 source of truth — 내부 state 는 q 입력 debounce 버퍼뿐.

import type { LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom';

import { type FacetChangeMeta, type FacetDef, type FilterValue, QUICK_FILTER_STORAGE_PREFIX } from '@/components/filter';

import { IssuePriorityBars } from '../../../components/issues/IssuePriorityBars';
import { IssueTypeBadge } from '../../../components/issueTypes/IssueTypeBadge';
import { LabelChip } from '../../../components/labels/LabelChip';
import { useComponents } from '../../../hooks/queries/useComponents';
import { useCycles } from '../../../hooks/queries/useCycles';
import { useIssueTypes } from '../../../hooks/queries/useIssueTypes';
import { useLabels } from '../../../hooks/queries/useLabels';
import { useProjectMembers } from '../../../hooks/queries/useProjectMembers';
import { useProjectStatusList } from '../../../hooks/queries/useProjectStatuses';
import { useVersions } from '../../../hooks/queries/useVersions';
import { useAuth } from '../../../hooks/useAuth';
import { useIssueGroupBy } from '../../../hooks/useIssueGroupBy';
import { useSearchDraft } from '../../../hooks/useSearchDraft';
import { CLOSED_PRESETS, closedRangeLabel } from '../../../lib/closedRange';
import { kstDateKey } from '../../../lib/formatters';
import { type IssueConditionChip, issueConditionChips, type IssueConditionKey, withoutCondition } from '../../../lib/issueConditionChips';
import {
  carrySort,
  carryViewOptions,
  filterOnlyKey,
  filtersToParams,
  overridesClosedHiding,
  parseFilters,
  parseGroupParam,
  parseView,
  withoutViewOrder,
} from '../../../lib/issueFilters';
import { ISSUE_GROUP_BY_LABEL, ISSUE_PRIORITY_OPTIONS } from '../../../lib/issueGrouping';
import { type ClosedLastToggle, type IssueSortValue, sortOf, type SubtasksToggle } from '../../../lib/issueSort';
import type {
  IssueFilters,
  IssueGroupBy,
  IssueGroupParam,
  IssueView,
} from '../../../types/issue';
import type { MrFilterState } from '../../../types/issueDevelopment';
import { ClosedRangeExtra } from '../components/ClosedRangeExtra';
import { assigneeFacetValue, assigneeFilterFromFacet, buildAssigneeFacet } from './assigneeFacet';
import { buildComponentFacet, componentFacetValue, componentFilterFromFacet } from './componentFacet';
import { buildMrStateFacet } from './mrStateFacet';
import { useReporterFacet } from './reporterFacet';
import { buildStatusFacets } from './statusFacets';
import { useSetIssueSort } from './useIssueSortParam';
import { cancelPendingIssueSearchWrite, issueFiltersResetOptions, readIssueFiltersReset, registerPendingSearchCancel } from './useResetIssueFilters';
import { useWriteLiveParams } from './useWriteLiveParams';
import { buildVersionFacet, versionFacetValue, versionFilterFromFacet } from './versionFacet';

// 쓰기 patch 가 주고받는 조건 묶음 — 라이브 주소에서 읽은 필터·보기·그룹 원값(WP-2148).
interface FilterState {
  filters: IssueFilters;
  view: IssueView;
  group: IssueGroupParam | null;
}

// facet 값 두 개가 같은가 — 없음은 빈 배열로 보고, 원소 순서까지 같을 때만 같다(WP-2148).
function sameFacetValue(a: readonly (string | number)[] | undefined, b: readonly (string | number)[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// URL filters → 범용 FilterValue. 상태 범주/우선순위는 문자열, 상태/라벨/사이클/유형/담당자는 숫자 id.
// 렌더 값(filters)과 쓰는 순간의 라이브 값(WP-2148) 둘 다 같은 매핑으로 만들려고 순수 함수로 뺐다.
function filtersToFacetValue(filters: IssueFilters): FilterValue {
  return {
    statusId: filters.statusIds,
    status: filters.statuses,
    priority: filters.priorities,
    label: filters.labelIds,
    cycle: filters.cycleIds,
    // 구성요소 — id 와 「구성요소 없음」('none')을 한 facet 값으로.
    component: componentFacetValue(filters.componentIds, filters.componentNone),
    // 수정 버전·영향 버전 — 구성요소처럼 id 와 「없음」('none')을 한 facet 값으로.
    fixVersion: versionFacetValue(filters.fixVersionIds, filters.fixVersionNone),
    affectsVersion: versionFacetValue(filters.affectsVersionIds, filters.affectsVersionNone),
    type: filters.typeIds,
    // 담당자 — id 와 「미지정」('none', URL assignee=null)을 한 facet 값으로(WP-1020).
    assignee: assigneeFacetValue(filters.assigneeIds, filters.includeUnassigned),
    // 보고자 — 담당자와 달리 「미지정」이 없어 id 배열 그대로(WP-2320).
    reporter: filters.reporterIds ?? [],
    // MR 상태 — 응답 값 3개와 「MR 없음」('NONE')이 같은 토큰 목록이라 변환 없이 그대로(WP-2342).
    mrState: filters.mrStates ?? [],
    // 완료일 기간은 토큰 하나(프리셋 또는 'from~to') — 단일 선택 facet.
    closedIn: filters.closedIn ? [filters.closedIn] : [],
  };
}

// FilterValue → URL filters(filtersToFacetValue 의 역). 숫자 facet 값은 number 로 왕복(DOM stringify 금지).
// 'none' 센티널(구성요소·버전·담당자)은 각 FromFacet 이 〈ids, none 플래그〉로 나누고, 완료일은 토큰 하나 — 비면 null.
function facetValueToFilters(fv: FilterValue): Partial<IssueFilters> {
  const fixVersion = versionFilterFromFacet(fv.fixVersion);
  const affectsVersion = versionFilterFromFacet(fv.affectsVersion);
  return {
    statusIds: (fv.statusId ?? []) as number[],
    statuses: (fv.status ?? []) as string[],
    priorities: (fv.priority ?? []) as string[],
    labelIds: (fv.label ?? []) as number[],
    cycleIds: (fv.cycle ?? []) as number[],
    ...componentFilterFromFacet(fv.component),
    fixVersionIds: fixVersion.ids,
    fixVersionNone: fixVersion.none,
    affectsVersionIds: affectsVersion.ids,
    affectsVersionNone: affectsVersion.none,
    typeIds: (fv.type ?? []) as number[],
    // 담당자 — id 와 「미지정」을 includeUnassigned 로 나눈다(WP-1020).
    ...assigneeFilterFromFacet(fv.assignee),
    // 보고자 — 비면 []; filtersToParams 가 빈 배열은 URL 에 쓰지 않는다(WP-2320).
    reporterIds: (fv.reporter ?? []) as number[],
    // MR 상태 — 비면 []; filtersToParams 가 빈 배열은 URL 에 쓰지 않는다(WP-2342).
    mrStates: (fv.mrState ?? []) as MrFilterState[],
    closedIn: fv.closedIn?.[0] != null ? String(fv.closedIn[0]) : null,
  };
}

// 다중 선택 facet 의 바뀐 부분만 라이브 값에 얹는다(WP-2148) — 라이브 값 − (렌더 값에서 사용자가 뺀 것) + (사용자가 더한 것).
// 더한 값은 중복 없이 라이브 순서 뒤에 붙인다. 보류 중인 저장 보기가 같은 facet 에 건 값을 통째로 덮어 지우지 않게 한다.
function mergeFacetValue(
  live: readonly (string | number)[] | undefined,
  rendered: readonly (string | number)[] | undefined,
  next: readonly (string | number)[] | undefined,
): (string | number)[] {
  const l = live ?? [];
  const r = rendered ?? [];
  const n = next ?? [];
  const removed = r.filter((v) => !n.includes(v));
  const added = n.filter((v) => !r.includes(v));
  const kept = l.filter((v) => !removed.includes(v));
  return [...kept, ...added.filter((v) => !kept.includes(v))];
}

// 그룹 기준 옵션 (#58). null = 그룹 없음(평탄 리스트 / 상태 보드).
// 사이클(#878)은 팀 목록 전용 — 보드·사이클 비사용 화면에선 목록에서 빠진다(아래 visibleGroupOptions).
// 라벨은 ISSUE_GROUP_BY_LABEL 공용 맵에서 — AI 화면 컨텍스트(WP-54)와 같은 문구를 쓴다(키 순서 = 옵션 순서).
const GROUP_OPTIONS: { value: IssueGroupBy | null; label: string }[] = [
  { value: null, label: '없음' },
  ...(Object.entries(ISSUE_GROUP_BY_LABEL) as [IssueGroupBy, string][]).map(([value, label]) => ({ value, label })),
];

// 빠른 필터 칩 기본 목록(WP-1020) — 팀 목록은 자주 쓰는 다섯 개를 칩으로 바로 보이고 나머지(상태 범주·사이클·완료일·구성요소·버전)는 「더 보기」.
// 「상태」는 프로젝트 상태(statusId) facet 이다 — 「상태 범주」(status)는 덜 쓰여 「더 보기」로 간다.
export const TEAM_QUICK_CHIPS: readonly string[] = ['assignee', 'statusId', 'type', 'label', 'priority'];

// 개인 프로젝트 등에서 일부 컨트롤을 숨기거나 라벨을 바꾸기 위한 옵션. 기본값 = 팀 전체 동작.
export interface IssueFilterBarOptions {
  showCycle?: boolean; // 기본 true
  showType?: boolean; // 기본 true
  showClosedToggle?: boolean; // 「완료 모두 보기」 노출. 기본 true — 종료 이슈 숨김 범위를 안 쓰는 화면(개인)은 false
  showClosedFilter?: boolean; // 「완료일」 기간 필터 facet 노출(WP-873). 기본 true — 종료 이슈 기능을 안 쓰는 화면(개인)은 false
  showColumnPicker?: boolean; // 목록 「▦ 열」 메뉴 노출(WP-270). 기본 true — 목록이 이슈 표가 아닌 화면(개인 체크리스트)은 false
  showExport?: boolean; // 「내보내기」 단추 노출(WP-2314). 기본 true — 화면 필터와 내보내기 필터가 다른 개인 프로젝트는 false
  showSort?: boolean; // 「⇅ 정렬」 칩 노출(WP-1238). 기본 true — checklist 정렬을 쓰는 개인 화면은 false(서버가 둘을 같이 받지 않는다)
  groupOptions?: { value: IssueGroupBy | null; label: string }[]; // 기본 GROUP_OPTIONS
  listLabel?: string; // 뷰토글의 'list' 버튼 접근성 라벨. 기본 '리스트'
  listIcon?: LucideIcon; // 뷰토글의 'list' 버튼 아이콘. 기본 List(목록). 개인=ListChecks(체크리스트)
  quickChips?: readonly string[]; // 빠른 필터 기본 칩(facet key, 순서대로). 기본 TEAM_QUICK_CHIPS — 개인 = 상태·우선순위
  quickFilterScreen?: string; // 칩 고정·숨김 저장 키의 화면 이름. 기본 'project-issues' — 개인 화면은 따로 기억한다
}


// 훅이 노출하는 필터 컨트롤 — 소비자(데스크톱 바/모바일 툴바)는 이 값만 쓴다.
export interface IssueFilterControls {
  filters: IssueFilters;
  view: IssueView;
  groupParam: IssueGroupParam | null; // URL 원값
  groupBy: IssueGroupBy | null; // 적용 중(사이클 기본값 반영)
  qDraft: string;
  setQDraft: (q: string) => void; // 300ms debounce 후 URL q
  facets: FacetDef[];
  filterValue: FilterValue;
  onFilterChange: (next: FilterValue, meta?: FacetChangeMeta) => void;
  hasActiveFilters: boolean; // filterOnlyKey(filters) !== '' — q·closed=all 포함·정렬 제외(WP-2115). 빈 상태 판정(hasFilterConditions)은 closed=all 을 뺀다(WP-2457)
  setView: (v: IssueView) => void;
  setGroupBy: (g: IssueGroupBy | null) => void;
  visibleGroupOptions: { value: IssueGroupBy | null; label: string }[];
  reset: () => void;
  showClosedToggle: boolean;
  closedHidingOverridden: boolean;
  toggleShowAllClosed: () => void;
  quickChips: readonly string[]; // 빠른 필터 기본 칩
  quickFilterStorageKey: string | undefined; // 칩 고정·숨김 저장 키(화면·사용자별). 로그인 정보가 없으면 undefined(기억 안 함)
  showSort: boolean; // 정렬 칩 노출(WP-1238)
  sort: IssueSortValue | null; // 고른 정렬 — null = 기본(수정일 내림차순)
  setSort: (s: IssueSortValue | null) => void; // 필터·보기·그룹은 두고 정렬만 바꾼다. null = 기본으로
  closedLast: ClosedLastToggle | undefined; // 「끝난 이슈 아래로」(WP-2103) — 그룹 없는 목록 보기에서만 값이 있다(그룹·보드에선 undefined 라 항목을 숨김). 기본 켜짐, URL closedLast=off 면 꺼짐
  subtasks: SubtasksToggle; // 「하위 태스크 표시」(WP-2346) — 목록·그룹·보드 모두에서 값이 있다. 기본 켜짐, URL subtasks=off 면 꺼짐
  conditionChips: IssueConditionChip[]; // facet 이 없는 조건(오래 멈춤·기다리는 중·마감 기간, WP-1478) — 지울 수 있는 칩
  removeCondition: (key: IssueConditionKey) => void; // 조건 칩 하나만 지운다(다른 필터·보기·그룹은 그대로)
}

export function useIssueFilterControls(
  projectKey: string,
  options?: IssueFilterBarOptions,
): IssueFilterControls {
  const showCycle = options?.showCycle ?? true;
  const showType = options?.showType ?? true;
  const showClosedToggle = options?.showClosedToggle ?? true;
  const showClosedFilter = options?.showClosedFilter ?? true;
  const showSort = options?.showSort ?? true;
  const groupOptions = options?.groupOptions ?? GROUP_OPTIONS;
  const quickChips = options?.quickChips ?? TEAM_QUICK_CHIPS;
  // 칩 고정·숨김은 화면·사용자별로 기억한다 — 한 브라우저를 여러 계정이 써도 서로 섞이지 않게 사용자 id 를 키에 넣는다.
  const { user } = useAuth();
  const meId = user?.id ?? null;
  const quickFilterStorageKey =
    meId == null ? undefined : `${QUICK_FILTER_STORAGE_PREFIX}${options?.quickFilterScreen ?? 'project-issues'}:${meId}`;
  const [params] = useSearchParams();
  // params 는 URL(search)이 바뀔 때만 새 객체 — 파싱 결과를 메모해 아래 filterValue 메모가 매 렌더 깨지지 않게 한다.
  const filters = useMemo(() => parseFilters(params), [params]);
  const view = parseView(params);
  // groupParam = URL 원값(부재/none/값) — 필터를 다시 쓸 때 그대로 보존해야 명시한 「없음」이 기본값으로 되돌지 않는다.
  // groupBy = 실제 적용 중인 그룹(사이클 기본값 반영) — 셀렉트 표시용.
  const { raw: groupParam, groupBy, pending: groupPending } = useIssueGroupBy(projectKey, showCycle);
  const labels = useLabels(projectKey);
  // 구성요소(WP-933) — 사용 중인 것이 있을 때만 facet 이 생긴다. 개인 화면(showType=false)은 구성요소가 없어 요청하지 않는다.
  const components = useComponents(projectKey, { enabled: showType });
  // 버전(WP-888) — 보관 안 된 버전이 있을 때만 「수정 버전」·「영향 버전」 facet 이 생긴다. 개인 화면은 버전이 없어 요청하지 않는다.
  const versions = useVersions(projectKey, { enabled: showType });
  // useCycles/useIssueTypes/useProjectMembers 는 훅 규칙상 항상 호출하지만,
  // showCycle/showType=false 면 렌더하지 않는다(개인 프로젝트). 네트워크는 발생하나 결과가 비어 무해.
  const cycles = useCycles(projectKey);
  const types = useIssueTypes(projectKey);
  // 프로젝트 멤버 목록 — 담당자 필터 facet 옵션 구성에 사용.
  const members = useProjectMembers(projectKey);
  // 프로젝트 상태(표시 순서) — 「상태」 facet 옵션. 로딩 중엔 빈 배열이라 고를 값이 없다.
  const projectStatuses = useProjectStatusList(projectKey);

  // 검색어 draft — 300ms debounce 후 URL 에 반영해 매 키 입력마다 네트워크 호출을 막는다.
  // URL 의 q 가 외부 변경(예: 필터 지우기 버튼)으로 바뀌면 입력값을 맞추고, 내가 쓴 q 가 되돌아올 때는
  // 그 사이 더 친 글자를 덮지 않는다 — 연락처·메일과 같은 공용 훅(WP-1003).
  // debounce 300ms 뒤라 저장 보기 적용(transition)이 렌더에 닿기 전일 수 있다(WP-2141) —
  // 그 순간에도 브라우저 주소는 이미 적용된 값이라(WP-955 와 같은 근거) 쓰는 순간의 주소에서 조건을 다시 읽는다.
  // 「필터 지우기」(빈 상태 CTA 포함)가 싣는 router state 신호를 cancelKey 로 받아, 대기 중인 q 쓰기를 접는다(WP-2125).
  // 뒤로·앞으로 가기(POP)로 돌아온 항목에는 옛 신호값이 남아 있어도 지우기로 보지 않는다 — 그 사이 친 검색어가 버려진다.
  // 새 신호는 REPLACE·PUSH 이동만 싣는다.
  const { state: locationState } = useLocation();
  const navigationType = useNavigationType();
  // 신호값은 지울 때마다 커지므로(nextResetSeq) 「이미 본 값보다 큰 새 신호」만 새 지우기로 받는다 — 드로어 열기·replace 처럼 location.state 를 복사하는 이동이
  // 옛 신호를 다시 실어도 cancelKey 가 바뀌지 않아 방금 친 검색어를 잃지 않는다. 렌더 중 조건부 setState 로 처리한다(ref 를 렌더 중 읽지 않음).
  const resetSignal = readIssueFiltersReset(locationState);
  const [seenResetSignal, setSeenResetSignal] = useState(resetSignal);
  const [acceptedResetSignal, setAcceptedResetSignal] = useState(resetSignal);
  if (resetSignal != null && (seenResetSignal == null || resetSignal > seenResetSignal)) {
    setSeenResetSignal(resetSignal);
    // POP 으로 닿은 항목의 신호는 본 것으로만 기록하고 지우기로 받지 않는다.
    if (navigationType !== 'POP') setAcceptedResetSignal(resetSignal);
  }
  const { draft: qDraft, setDraft: setQDraft } = useSearchDraft(
    filters.q,
    // 가드로 접히면 false 를 돌려줘 useSearchDraft 가 메아리 기록을 되돌리게 한다(WP-2148).
    (q) => writeFilters((cur) => ({ ...cur, filters: { ...cur.filters, q } })),
    300,
    acceptedResetSignal,
  );
  // 저장 보기 칩(다른 컴포넌트)이 적용·「전체」 클릭 순간 대기 중 q 쓰기를 동기로 접을 수 있게 등록한다 — draft 를 URL 값으로 되돌리면 debounce 타이머가 정리된다.
  const currentQ = filters.q;
  useEffect(() => registerPendingSearchCancel(() => setQDraft(currentQ)), [currentQ, setQDraft]);

  // 쓰기 공통 경로(WP-2148) — 라이브 주소 기준·다른 화면 가드는 useWriteLiveParams 가 맡는다(근거는 그 훅 주석).
  // 이 훅의 모든 쓰기는 쓰는 순간의 주소에서 조건을 읽고, 사용자가 바꾼 키만 그 위에 얹는다.
  const writeLive = useWriteLiveParams();

  // 필터·보기·그룹 쓰기 — patch 가 라이브 값(cur) 위에 자기 키만 바꿔 돌려준다.
  // view·groupBy 는 IssueFilters 와 분리된 URL 키라 함께 돌려받아 보존한다. replace 를 지킨다 — 조건 기억(useRememberedIssueQuery, WP-1035)은 replace 가 아닌 이동만 「들어옴」으로 보고 되살린다.
  function writeFilters(patch: (cur: FilterState) => FilterState): boolean {
    return writeLive((live) => {
      const next = patch({ filters: parseFilters(live), view: parseView(live), group: parseGroupParam(live) });
      return carryViewOptions(filtersToParams(next.filters, next.view, next.group), live);
    });
  }

  function setView(v: IssueView) {
    writeFilters((cur) => ({ ...cur, view: v }));
  }

  // 그룹 기준 변경 — 필터/view 는 유지하고 group 만 교체 (#58).
  // 「없음」은 group=none 으로 명시한다 — 키를 지우면 사이클이 있는 프로젝트는 기본 사이클 그룹으로 되돌아간다(#878).
  function setGroupBy(g: IssueGroupBy | null) {
    writeFilters((cur) => ({ ...cur, group: g ?? 'none' }));
  }

  // 정렬 변경(WP-1238) — 필터·view·group 은 그대로, sort·direction 만 바꾼다. 목록·보드가 같은 URL 값을 보므로 보기를 바꿔도 이어진다.
  // 열 머리 클릭과 같은 쓰기 경로(useSetIssueSort → withSortParams)라 같은 정렬은 늘 같은 주소가 된다.
  const setSort = useSetIssueSort();
  // 고른 정렬 — 정렬 두 값이 바뀔 때만 새 객체(칩·메뉴가 매 렌더 새 값을 받지 않게).
  const { sort: sortKey, direction: sortDirection } = filters;
  const sort = useMemo(() => sortOf({ sort: sortKey, direction: sortDirection }), [sortKey, sortDirection]);

  // 표시 옵션(켜짐이 기본) 토글 쓰기 — 켜면 필드를 지우고 끌 때만 true 로 남겨 URL 에는 끈 값만 실린다. 필터·보기·그룹·정렬은 그대로 둔다.
  function setViewFlag(key: 'closedLastOff' | 'subtasksOff', on: boolean) {
    writeFilters((cur) => {
      const next = { ...cur.filters };
      if (on) delete next[key];
      else next[key] = true;
      return { ...cur, filters: next };
    });
  }
  // 「끝난 이슈 아래로」(WP-2103) — 목록(평면)에서만 쓰인다. 끌 때만 URL 에 closedLast=off 를 남긴다.
  const setClosedLast = (on: boolean) => setViewFlag('closedLastOff', on);
  // 「기본으로」(WP-2103 리뷰 후속) — 정렬과 끔 설정을 한 번의 쓰기로 함께 지운다(필터·보기·그룹은 그대로).
  function resetOrder() {
    writeFilters((cur) => ({ ...cur, filters: withoutViewOrder(cur.filters) }));
  }
  // 쓸 수 있는 자리(그룹 없는 목록)에서만 토글을 만든다 — 소비처가 삼항식 없이 그대로 넘긴다. 필터·보기·그룹·정렬은 두고 이 설정만 바꾼다.
  // 기본 그룹 판정을 기다리는 동안(사이클 목록 로딩 — 기본 그룹이 cycle 일 수 있다)은 groupBy 가 null 이라도 만들지 않는다 — 항목이 잠깐 보였다 사라지지 않게.
  const closedLast: ClosedLastToggle | undefined =
    view === 'list' && groupBy == null && !groupPending
      ? { on: !filters.closedLastOff, onChange: setClosedLast, resetOrder }
      : undefined;

  // 「하위 태스크 표시」(WP-2346) — 목록·그룹·보드 모두에서 쓰인다. 켜짐이 기본이라 끌 때만 URL 에 subtasks=off 를 남긴다.
  // 정렬·필터를 바꾸는 쓰기(withSortParams·writeFilters·reset 의 carrySort)가 이 값을 이어 가므로 따로 챙길 것이 없다.
  const setSubtasks = (on: boolean) => setViewFlag('subtasksOff', on);
  // closedLast 의 「기본으로」(resetOrder)와 공용 — 정렬·끝난 이슈 아래로·하위 태스크 표시를 한 번의 쓰기로 함께 되돌린다.
  const subtasks: SubtasksToggle = { on: !filters.subtasksOff, onChange: setSubtasks, resetOrder };

  // 필터 지우기는 view·group·정렬(WP-1238)(과 보드 탭·목록 열 구성)은 유지하고 나머지 필터만 비운다.
  function reset() {
    // 보기·그룹·정렬·열 구성도 렌더 값이 아니라 라이브 주소에서 이어받는다(WP-2148).
    // 쓰기가 접히면(다른 화면 이동 보류, WP-2148) 대기 검색어 취소·draft 비우기도 내지 않는다 — 부수 효과는 쓰기가 true 일 때만.
    const written = writeLive((live) => {
      const p = new URLSearchParams();
      if (parseView(live) === 'board') p.set('view', 'board');
      const group = parseGroupParam(live);
      if (group) p.set('group', group);
      return carryViewOptions(carrySort(p, live), live);
    }, issueFiltersResetOptions());
    if (!written) return;
    cancelPendingIssueSearchWrite();
    // 검색 입력 직후(300ms debounce 대기 중)에 눌러도 예약된 q 쓰기가 URL 을 되살리지 않게 draft 도 비운다 —
    // router state 의 지우기 신호(WP-2125)와 함께, 이 훅 안의 draft 는 바로 '' 로 맞춘다(WP-2115).
    setQDraft('');
  }

  // 셀렉트에 보일 그룹 옵션 — 사이클 그룹은 사이클을 쓰는 화면의 목록 뷰에서만 고를 수 있다.
  const visibleGroupOptions = groupOptions.filter(
    (o) => o.value !== 'cycle' || (showCycle && view === 'list'),
  );

  // 명시 필터가 이미 종료 이슈 숨김을 해제했는지 — 토글 표시 상태에 반영(#876).
  const closedHidingOverridden = overridesClosedHiding(filters);

  // 적용된 필터(검색어 포함, 정렬 제외)가 하나라도 있을 때만 「필터 지우기」를 노출 — 평소엔 숨겨 툴바를 깔끔하게.
  // 필드를 나열하면 칩 없는 필터(마일스톤·에픽 범위·blocked·closed=all 등)가 빠져 단추가 안 뜬다 —
  // filterOnlyKey 를 쓴다(WP-2115) — 0건 빈 상태 판정(IssueListView 의 hasFilterConditions)은 보기 옵션인 closed=all 을 필터로 보지 않아 이 기준과 다르다(WP-2457).
  const hasActiveFilters = filterOnlyKey(filters) !== '';

  // URL filters → 범용 FilterValue(순수 함수 filtersToFacetValue). 렌더 값은 filters 가 바뀔 때만 새로 만든다.
  const filterValue: FilterValue = useMemo(() => filtersToFacetValue(filters), [filters]);

  // 구성요소 필터가 걸려 있는가 — 구성요소가 모두 보관돼도 facet 을 남겨 풀 수 있게 한다.
  const componentFilterActive = filters.componentIds.length > 0 || filters.componentNone;
  // 버전 필터가 걸려 있는가 — 버전이 모두 보관돼도 facet 을 남겨 풀 수 있게 한다.
  const fixVersionFilterActive = filters.fixVersionIds.length > 0 || filters.fixVersionNone;
  const affectsVersionFilterActive = filters.affectsVersionIds.length > 0 || filters.affectsVersionNone;
  // 보고자 필터가 걸려 있는가(WP-2320) — 개인 화면에서도 걸린 조건을 풀 수 있게 facet 을 남기는 기준.
  const reporterFilterActive = (filters.reporterIds?.length ?? 0) > 0;
  // 보고자 facet(WP-2493) — 후보는 서버가 주는 이슈 보고자(비멤버·AI 포함)라 멤버 목록과 따로 받고, 「나」는 로그인 사용자로 늘 맨 위.
  // facet 을 화면에 쓸 때(팀 프로젝트이거나 주소로 조건이 걸려 올 때)만 조회한다.
  const reporterFacet = useReporterFacet(projectKey, showType || reporterFilterActive, filters.reporterIds);
  // MR 상태 필터가 걸려 있는가(WP-2342) — 개인 화면에서도 주소로 걸려 온 조건을 풀 수 있게 facet 을 남기는 기준.
  const mrStateFilterActive = (filters.mrStates?.length ?? 0) > 0;

  // 「완료일」 프리셋 라벨의 기준일 — KST 오늘. 날짜가 바뀌면 라벨이 새로 계산되게 facet 메모의 의존값으로 쓴다.
  const todayKey = kstDateKey(new Date());
  // 라벨 계산 기준 시각(KST 오늘 정오) — 날짜가 바뀔 때만 새로 만든다(프리셋 라벨·선택값 라벨이 같은 값을 쓴다).
  const todayNoon = useMemo(() => new Date(`${todayKey}T12:00:00+09:00`), [todayKey]);

  // facet 정의 — 노출 여부는 showCycle/showType 옵션으로 결정.
  // 쿼리 데이터가 바뀔 때만 다시 만든다(옵션 render 노드 포함) — FacetFilter 가 매 렌더 새 배열을 받지 않게.
  const baseFacets: FacetDef[] = useMemo(
    () => [
      // 「상태」(프로젝트 상태)·「상태 범주」(범주 4개) — 별도 facet 이고 서로는 AND 로 묶인다(WP-808).
      ...buildStatusFacets(projectStatuses),
      {
        key: 'priority',
        label: '우선순위',
        // 이슈 목록 행의 IssuePriorityBars 와 동일한 아이콘을 드롭다운 옵션에 표시해 시각 일관성 확보.
        // 선택지는 공용 5단계 목록(매우 높음→매우 낮음, WP-886) — 서버 enum·다른 화면과 같은 순서.
        options: ISSUE_PRIORITY_OPTIONS.map((o) => ({
          value: o.value,
          label: o.label,
          render: (
            <span className="flex items-center gap-1.5">
              <IssuePriorityBars priority={o.value} />
              {o.label}
            </span>
          ),
        })),
      },
      {
        key: 'label',
        label: '라벨',
        // 백엔드가 선택된 라벨을 AND 결합(모두 가진 이슈만)하므로 다른 facet(OR)과 구분 표시 (#626)
        combineMode: 'and',
        options: (labels.data ?? []).map((l) => ({
          value: l.id,
          label: l.name,
          render: (
            <LabelChip label={{ id: l.id, name: l.name, colorToken: l.colorToken }} size="sm" />
          ),
        })),
      },
      // 구성요소 facet(WP-933) — 사용 중 구성요소가 없으면 넣지 않는다.
      ...(showType
        ? [buildComponentFacet(components.data ?? [], componentFilterActive)].filter((f): f is FacetDef => f !== null)
        : []),
      // 수정 버전·영향 버전 facet(WP-888) — 보관 안 된 버전이 없으면 넣지 않는다. 두 필터는 서로 AND.
      ...(showType
        ? [
            buildVersionFacet('fix', versions.data ?? [], fixVersionFilterActive),
            buildVersionFacet('affects', versions.data ?? [], affectsVersionFilterActive),
          ].filter((f): f is FacetDef => f !== null)
        : []),
      // 담당자 facet — 프로젝트 멤버 목록을 옵션으로 사용(#363). 맨 위 「나」·「미지정」(WP-1020).
      buildAssigneeFacet(members.data ?? [], meId),
      // MR 상태 facet(WP-2342) — 열림·머지됨·닫힘 + 「MR 없음」(대표 상태 기준 OR). 「더 보기」에 둔다. 개발 연결이 없는 프로젝트에서도 둔다(MR 없음이 전부일 뿐).
      // 개인 화면이라도 주소로 조건이 걸려 오면 풀 수 있게 남긴다(보고자 facet 과 같은 방식).
      ...(showType || mrStateFilterActive ? [buildMrStateFacet()] : []),
      // 사이클 facet — 사이클이 하나도 없으면 고를 게 없어 넣지 않는다(걸린 필터가 있으면 풀 수 있게 남긴다, WP-1020).
      ...(showCycle && ((cycles.data?.length ?? 0) > 0 || filters.cycleIds.length > 0)
        ? [
            {
              key: 'cycle',
              label: '사이클',
              options: (cycles.data ?? []).map((c) => ({ value: c.id, label: c.name })),
            } satisfies FacetDef,
          ]
        : []),
      ...(showType
        ? [
            {
              key: 'type',
              label: '유형',
              options: (types.data ?? []).map((t) => ({
                value: t.id,
                label: t.name,
                render: (
                  <IssueTypeBadge
                    type={{ id: t.id, name: t.name, colorToken: t.colorToken, icon: t.icon }}
                    size="sm"
                  />
                ),
              })),
            } satisfies FacetDef,
          ]
        : []),
      // 「완료일」 — 프리셋(날짜 범위를 라벨에 함께 보임) 또는 「기간 직접 지정」. 단일 선택이라 하나만 걸린다(WP-873).
      // 종료 이슈 기능을 옵트아웃한 화면(개인 체크리스트)에는 넣지 않는다.
      ...(showClosedFilter
        ? [
          {
            key: 'closedIn',
            label: '완료일',
            single: true,
            options: CLOSED_PRESETS.map((p) => ({
              value: p.value,
              label: closedRangeLabel(p.value, todayNoon),
            })),
            valueLabel: (v) => closedRangeLabel(String(v), todayNoon) || undefined,
            renderExtra: (args) => <ClosedRangeExtra {...args} />,
          } satisfies FacetDef,
          ]
        : []),
    ],
    [projectStatuses, labels.data, components.data, componentFilterActive, versions.data, fixVersionFilterActive, affectsVersionFilterActive, members.data, meId, mrStateFilterActive, cycles.data, filters.cycleIds.length, types.data, showCycle, showType, showClosedFilter, todayNoon],
  );
  // 보고자 facet(WP-2320) — 팀 프로젝트 전용(개인 화면은 보고자가 본인뿐). 담당자 다음, 「더 보기」에 둔다.
  // 개인 화면이라도 주소로 보고자 조건이 걸려 오면 풀 수 있게 남긴다(사이클 facet 과 같은 방식).
  // 보고자 검색어를 칠 때마다 이 facet 만 바뀌므로 큰 facets 메모 밖에서 끼워 넣는다 — 나머지 facet(옵션 render 노드 포함)을 다시 만들지 않는다.
  const reporterShown = showType || reporterFilterActive;
  const facets: FacetDef[] = useMemo(() => {
    if (!reporterShown) return baseFacets;
    const at = baseFacets.findIndex((f) => f.key === 'assignee') + 1;
    return [...baseFacets.slice(0, at), reporterFacet, ...baseFacets.slice(at)];
  }, [baseFacets, reporterFacet, reporterShown]);

  // FilterValue → URL filters. 숫자 facet 값은 number 로 왕복(DOM stringify 금지).
  // next 는 렌더 시점 filterValue 에서 사용자가 하나 바꾼 값 — 렌더 값과 달라진 facet 키(배열 원소 순서까지 비교)만 라이브 필터에 얹고,
  // 같은 키는 라이브 값을 둔다(보류 중인 저장 보기가 건 조건을 되돌리지 않게, WP-2148).
  // 바뀐 키는 next 로 통째로 바꾸지 않고 렌더 값 대비 더해진·빠진 값을 라이브 facet 값에 적용한다 — 보류 중 보기가 같은 facet 에 건 값이 사라지지 않게(WP-2148).
  // 단일 선택 facet(FacetDef.single, 완료일)은 더하고 빼는 개념이 없어 next 값을 그대로 쓴다.
  // 비교 기준(base)은 렌더 값이 아니라 useFacetToggle 이 meta.base 로 넘기는 보내기 전 latest(낙관 상태)다 — 렌더 반영이 늦을 때
  // (같은 값을 렌더 전에 켰다 끔, 렌더 [A,B] 에서 A 를 껐다 켬) 렌더 값과 비교하면 변화를 놓쳐 lost update 가 난다(WP-2148). meta 가 없으면 렌더 값.
  function onFilterChange(next: FilterValue, meta?: FacetChangeMeta) {
    const base = meta?.base ?? filterValue;
    writeFilters((cur) => {
      const liveValue = filtersToFacetValue(cur.filters);
      const merged: FilterValue = { ...liveValue };
      for (const key of Object.keys(next)) {
        if (sameFacetValue(next[key], base[key])) continue;
        const single = facets.find((d) => d.key === key)?.single === true;
        // 「선택 해제」 단추(meta.cleared)는 보류 중 보기가 건 같은 facet 값도 남기지 않고 []로 쓴다(WP-2148).
        // 마지막 값 하나를 끈 토글도 next 가 []지만 그건 그 값만 뺀다 — mergeFacetValue 가 보류 보기의 다른 값을 남긴다.
        const cleared = meta?.cleared === key;
        merged[key] = single || cleared ? next[key] : mergeFacetValue(liveValue[key], base[key], next[key]);
      }
      // 안 바뀐 키는 라이브 값이 왕복(filtersToFacetValue → facetValueToFilters)하므로 그대로 남는다.
      return { ...cur, filters: { ...cur.filters, ...facetValueToFilters(merged) } };
    });
  }

  // 조건 칩(오래 멈춤·기다리는 중·마감 기간, WP-1478) — 라벨 기준일은 완료일 프리셋과 같은 KST 오늘 정오.
  const conditionChips = useMemo(() => issueConditionChips(filters, todayNoon), [filters, todayNoon]);

  // 조건 칩 하나 지우기 — 그 조건만 빼고 다시 쓴다.
  function removeCondition(key: IssueConditionKey) {
    writeFilters((cur) => ({ ...cur, filters: withoutCondition(cur.filters, key) }));
  }

  // 「완료 모두 보기」 토글 — 데스크톱 버튼과 모바일 뷰 시트가 공유.
  function toggleShowAllClosed() {
    // 목표 값은 사용자가 본 단추 상태(렌더 값)의 반대 — 라이브 값을 뒤집으면 보류 중 보기가 closed=all 을 걸었을 때 「켜기」가 꺼짐이 된다(WP-2148).
    const target = !filters.showAllClosed;
    writeFilters((cur) => ({ ...cur, filters: { ...cur.filters, showAllClosed: target } }));
  }

  return {
    filters,
    view,
    groupParam,
    groupBy,
    qDraft,
    setQDraft,
    facets,
    filterValue,
    onFilterChange,
    hasActiveFilters,
    setView,
    setGroupBy,
    visibleGroupOptions,
    reset,
    showClosedToggle,
    closedHidingOverridden,
    toggleShowAllClosed,
    quickChips,
    quickFilterStorageKey,
    showSort,
    sort,
    setSort,
    closedLast,
    subtasks,
    conditionChips,
    removeCondition,
  };
}
