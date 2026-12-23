// 이슈 리스트 뷰 — cursor 기반 무한 스크롤.
// sentinel 이 뷰포트에 들어오면 다음 페이지를 자동 fetch.
// 행은 아이콘 중심(상태/우선순위/유형) + 담당자 + 행 전체 클릭으로 상세 이동(#234).
// #606: Drive DrivePage.tsx 의 체크박스+벌크 툴바 패턴을 재사용한 다중 선택/일괄 작업
// (상태 변경/담당자 지정/삭제) — 보드 뷰(칸반)는 업계 관행(Linear/Jira/GitHub 등)대로 제외.

import { ChevronRight, CircleCheckBig, LayoutList } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';

import { SelectAllCheckbox } from '@/components/SelectAllCheckbox';
import { useRegisterShareTarget } from '@/components/share/useRegisterShareTarget';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useRowWindow } from '@/hooks/useRowWindow';
import { useScrollAnchor } from '@/hooks/useScrollAnchor';
import { LIST_HEAD_CELL_CLASS, LIST_ID_HEAD_INDENT_CLASS } from '@/lib/listStyles';
import { prefixOffsets, ROW_WINDOW_THRESHOLD, type RowWindowSegment, windowedSegments } from '@/lib/rowWindow';
import { issueShareTarget, type ShareTarget } from '@/lib/shareTarget';
import { cn } from '@/lib/utils';

import { ListLoadingSkeleton } from '../../../components/issue/ListLoadingSkeleton';
import { RefreshingResults } from '../../../components/RefreshingResults';
import { Button } from '../../../components/ui/button';
import { LoadMoreFooter } from '../../../components/ui/load-more-footer';
import { allGroupCountsBy, useAllIssueGroupCounts, useAllIssuesSearchKeepingPrevious } from '../../../hooks/queries/useAllIssues';
import { groupCountsBy, useIssueGroupCounts } from '../../../hooks/queries/useIssueGroupCounts';
import { useIssueSearchKeepingPrevious } from '../../../hooks/queries/useIssueSearch';
import { useProjectStatusList } from '../../../hooks/queries/useProjectStatuses';
import { useIssueSelection } from '../../../hooks/useIssueSelection';
import { useScrollTopWhenSettled } from '../../../hooks/useScrollTopWhenSettled';
import { type AllIssueNameFilters, EMPTY_NAME_FILTERS, needsFilterOptions } from '../../../lib/allIssuesParams';
import { CLOSED_HIDDEN_NOTE } from '../../../lib/closedHiding';
import { issueEpicOf } from '../../../lib/epicGroup';
import { filtersToParams, hasFilterConditions, withDefaultIssueScope, withListOrder } from '../../../lib/issueFilters';
import { groupCountsByKey, groupIssues } from '../../../lib/issueGrouping';
import { DEFAULT_COLUMNS, type IssueListColumnKey } from '../../../lib/issueListColumns';
import { sortOf } from '../../../lib/issueSort';
import { labelFg } from '../../../lib/labelColors';
import { failedWithoutData } from '../../../lib/queryFailure';
import type { IssueFilterOptions, IssueFilters, IssueListGroupBy, IssueResponse } from '../../../types/issue';
import { useClosedHidingNotice } from '../hooks/useClosedHidingNotice';
import { RETURN_FOCUS_RING_CLASS, toReturnPager, useIssueReturnFocus } from '../hooks/useIssueReturnFocus';
import { useIssueRowActions } from '../hooks/useIssueRowActions';
import { useSetIssueSort } from '../hooks/useIssueSortParam';
import { useShowSubtasks } from '../hooks/useShowSubtasks';
import { BulkBarSpacer, IssueBulkActions } from './IssueBulkActions';
import { useIssueDnd } from './IssueDndProvider';
import { IssueFilterEmptyState } from './IssueFilterEmptyState';
import { columnHeadCells, issueListColumnCount, issueListMinWidthRem, useColumnDefs } from './issueListColumnDefs';
import { countsJudgments, headerCount } from './issueListHeaderCount';
import { ISSUE_LIST_COLUMN_COUNT_MOBILE, IssueRow } from './IssueListRow';
import { buildListEntries, clipSegments, entryHeights, entryKey, pinnedEntryIndices, returnRowNumber } from './issueListWindow';
import { IssueLoadErrorState } from './IssueLoadErrorState';
import { SortableTh } from './IssueSortHeader';

/**
 * 목록의 데이터 범위(WP-2316) — project: 한 프로젝트(기존 동작), all: 여러 프로젝트를 /me/issues 로 읽는 「모든 이슈」.
 * all 은 상태 목록·커스텀 필드 열이 없고 일괄 작업·끌기·행 편집·새 이슈 CTA 가 꺼진다. projectNames 는 묶음 머리의 이름(없으면 키만).
 */
export type IssueListScope =
  | { kind: 'project'; projectKey: string }
  | {
      kind: 'all';
      projectKeys: string[];
      projectNames: ReadonlyMap<string, string>;
      /** 이름 필터(라벨·유형·상태, WP-2317) — 주소에서 읽은 값. */
      names?: AllIssueNameFilters;
      /** 이름 필터 선택지 — 이름을 서버 파라미터로 바꾸는 데 쓴다(없으면 이름 필터가 있을 때 조회를 미룬다). */
      options?: IssueFilterOptions;
    };

/** 모든 이슈가 아닐 때 모든 이슈 훅에 넘기는 빈 키 목록(안정 참조). */
const NO_PROJECT_KEYS: string[] = [];

/** 신뢰할 수 없는 총계(그룹 기준 불일치·요청 실패·오프라인 자리채움)를 대체해 넘기는 빈 맵 — headerCount 는 총계를 기다리지 않는 이 경우에만 행 수 폴백으로 내려간다. */
const EMPTY_GROUP_COUNTS: ReadonlyMap<string, number> = new Map();

/** 창 렌더링 첫 계산용 기본 높이(px, WP-2241) — 행 37·그룹 머리 33·표 머리 32. 그린 뒤 실제 높이로 바뀐다. */
const DEFAULT_ROW_H = 37;
const DEFAULT_GROUP_HEAD_H = 33;
const DEFAULT_THEAD_H = 32;

/** 에픽 그룹 헤더 ◆ 글자색 — 그룹 첫 이슈의 에픽(직계 부모 또는 하위 태스크의 할아버지 에픽, WP-1692) 유형 색 토큰(배경 없는 글자용 fg). */
function epicGroupColor(first: IssueResponse | undefined): string {
  return labelFg(first ? issueEpicOf(first)?.type?.colorToken : undefined);
}

export function IssueListView({
  projectKey,
  filters,
  groupBy,
  onOpenCreate,
  onLoadedChange,
  onFailedChange,
  canDrag = false,
  canEdit = canDrag,
  columns = DEFAULT_COLUMNS,
  scope,
}: {
  projectKey: string;
  /** 데이터 범위 — 없으면 projectKey 한 프로젝트(기존 호출부 그대로). all 이면 projectKey 는 쓰지 않는다. */
  scope?: IssueListScope;
  filters: IssueFilters;
  groupBy: IssueListGroupBy | null;
  /** 보일 선택 열 키(표시 순서, WP-270) — 미지정이면 기본 열(우선순위·담당자·마감). 참조가 바뀌면 행이 다시 그려지니 안정된 배열을 넘긴다. */
  columns?: IssueListColumnKey[];
  /** 초기 빈 상태 CTA — "새 이슈 만들기" 버튼에 연결 */
  onOpenCreate?: () => void;
  /**
   * WP-54: 로드된 건수·추가 로드 가능 여부를 상위(IssueArea)로 알린다 — AI 화면 컨텍스트 건수용.
   * WP-2486: 세 번째 인자 settled 는 그 건수가 재조회 중이 아닌 확정 결과인가(!isFetching) — 결과 안내가 확정된 건수만 읽게 한다.
   */
  onLoadedChange?: (count: number, hasMore: boolean, settled: boolean) => void;
  /**
   * WP-2486: 첫 페이지를 못 불러온 상태(failedWithoutData)나 실패 횟수가 바뀔 때 상위로 알린다 — 결과 안내 영역이 실패를 「0건」으로 읽지 않게.
   * 두 번째 인자 failureCount 는 누적 실패 횟수 — 「다시 시도」가 또 실패해 failed 가 계속 true 여도 실패마다 다시 알리게 한다.
   */
  onFailedChange?: (failed: boolean, failureCount: number) => void;
  /** 프로젝트 멤버만 행을 에픽 패널로 끌 수 있다 */
  canDrag?: boolean;
  // 길게 누르기 액션(상태·에픽) 권한 — 모바일에선 canDrag 가 꺼져도 멤버면 true. 미지정 시 canDrag(개인 화면 호환).
  canEdit?: boolean;
}) {
  // 보드와 같은 기본 범위 — 에픽 행 제외, 에픽 하위 이슈 노출, SUBTASK(하위 태스크)는 보임(「하위 태스크 표시」를 끌 때만 숨김, withDefaultIssueScope).
  const isMobile = useIsMobile();
  // 범위 판정 — 훅은 조건부로 부를 수 없어 두 데이터 경로를 모두 부르고 enabled(키 없음 = 꺼짐)로 한쪽만 켠다.
  const allScope = scope?.kind === 'all' ? scope : null;
  const isAll = allScope != null;
  // 모든 이슈의 이름 필터·선택지(WP-2317) — 프로젝트 범위에서는 쓰지 않는다.
  const allNames = allScope?.names ?? EMPTY_NAME_FILTERS;
  const allOptions = allScope?.options;
  const listProjectKey = scope?.kind === 'project' ? scope.projectKey : allScope ? '' : projectKey;
  const allProjectKeys = allScope?.projectKeys ?? NO_PROJECT_KEYS;
  // 선택 열 정의 — 커스텀 필드 열이 있을 때만 필드 정의를 불러온다(기본 열 화면은 요청이 늘지 않게).
  const columnDefs = useColumnDefs(listProjectKey, columns);
  // 표 최소 폭 — 기본 밖의 열을 켰을 때만(없으면 null, 제목이 남은 폭에 맞춰 줄어든다).
  const minWidthRem = issueListMinWidthRem(columnDefs.defs);
  const scopedFilters = useMemo(() => withListOrder(withDefaultIssueScope(filters), groupBy), [filters, groupBy]);
  // 열 머리 정렬(WP-1238) — 지금 정렬은 필터(URL sort·direction)에서, 바꾸기는 URL 로. 서버가 정렬한 순서를 그대로 그린다(그룹 안에서도).
  const setSort = useSetIssueSort();
  const { sort: sortKey, direction: sortDirection } = filters;
  // 정렬 두 값만 의존한다 — 다른 필터가 바뀌어도 머리 칸이 다시 그려지지 않게.
  const headSort = useMemo(() => ({ sort: sortOf({ sort: sortKey, direction: sortDirection }), onSort: setSort }), [sortKey, sortDirection, setSort]);
  // 저장한 뷰·필터를 바꾸면 새 결과가 올 때까지 이전 목록을 흐리게 둔다(WP-1049) — 스켈레톤은 처음 열 때만.
  const projectSearch = useIssueSearchKeepingPrevious(listProjectKey, scopedFilters);
  // 모든 이슈 범위 — 서버 파라미터는 훅이 같은 규칙(기본 범위·정렬)으로 만든다(원본 filters 와 groupBy 를 넘긴다).
  const allSearch = useAllIssuesSearchKeepingPrevious(allProjectKeys, filters, groupBy, allNames, allOptions, 30, isAll);
  const searchQuery = isAll ? allSearch : projectSearch;
  // 이전 조건의 결과로 자리를 채우는 중 — 흐림(RefreshingResults)·건수 보고 보류·스크롤 맨 위로의 기준.
  const refreshing = searchQuery.isPlaceholderData;
  // 프로젝트 상태 목록(WP-808) — 상태 그룹 버킷(statusId)과 행 메뉴 선택지. 호출부가 ProjectStatusesGate 로 목록을 받은 뒤에 그린다(WP-870).
  const statuses = useProjectStatusList(listProjectKey);
  // 그룹 헤더 수는 서버 총계(WP-472) — 30개씩 불러오므로 화면이 센 수는 불러온 행 수일 뿐이다.
  // 모든 이슈 범위는 프로젝트별 총계(/me/issues/group-counts) — 프로젝트 범위의 총계 훅은 그룹 없음(null)으로 꺼 둔다.
  const projectGroupCounts = useIssueGroupCounts(listProjectKey, scopedFilters, isAll ? null : groupBy);
  const allGroupCounts = useAllIssueGroupCounts(allProjectKeys, filters, groupBy, allNames, allOptions, isAll);
  const groupCounts = isAll ? allGroupCounts : projectGroupCounts;
  const countByKey = useMemo(() => groupCountsByKey(groupCounts.data, isAll), [groupCounts.data, isAll]);
  // headerCount 에 넘길 판정들 — 판정 규칙 전체와 근거는 components/issueListHeaderCount.ts 주석이 지킨다
  // (괄호 안 번호는 WP-1929 리뷰 회차).
  //  · countsLoading: 총계를 기다리는 동안에만 수를 비운다(리뷰 1·2). status=error 는 isPending 이 아니므로
  //    isError 로 함께 보고, 그룹 기준 변경(stale — 키 체계가 달라 이전 기준 총계는 못 쓴다)도 기다림으로 본다.
  //    오프라인(paused)만 예외로 두어 행 수로 바로 내린다 — 요청이 시작되지 않아 기다림이 끝나지 않아 목록은
  //    캐시로 보이는데 헤더만 계속 비어 있었기 때문이다(3차 2). 'idle' 은 구독 전이라 로딩으로 둔다.
  //  · countsMap: stale·요청 실패·오프라인 자리채움일 땐 빈 맵 — 신뢰 못 하는 총계를 헤더에 못 보게 한다. headerCount 는
  //    그 셋(온라인 stale 은 아님 — 기다림이라 빈 수)일 때만 행 수로 내려가 헤더가 계속 비지 않고(3차 2·4차),
  //    statusId·assignee id 등 다른 키 체계의 수가 잘못 뜨지도 않으며(3차 nit 1-3), 실패 뒤 이전 필터 총계가
  //    최종값처럼 남지도 않는다(3차 nit 1-5).
  //  · countsProvisional: 임시(이전 필터) 총계는 쓰는 동안 키 없는 그룹을 실제 총계가 올 때까지 비운다(3차 3) —
  //    placeholder 는 같은 프로젝트일 때만 이어 받는다(3차 1, useIssueGroupCounts). 오프라인 자리채움(paused)에서는
  //    총계를 신뢰하지 않아 맵과 임시 갈래가 함께 꺼진다 — 헤더가 온라인 될 때까지 계속 비던 일도(3차 2) 이전 필터
  //    총계가 새 필터 행 위에 뜨는 일도 없다(4차). 둘 다 issueListHeaderCount.countsJudgments 가 정한다.
  //  · rowsUpdated: 자리채움이 끝나 행이 새 결과로 바뀌었는지 — 임시 총계와 어긋나 보이는 순간인지 알린다(3차 nit 1).
  // 모든 이슈는 서버가 요청한 기준 그대로 돌려준다(상태도 statusId 가 아니라 이름 — WP-2317).
  const countsBy = isAll ? allGroupCountsBy(groupBy) : groupCountsBy(groupBy);
  const countsOffline = groupCounts.fetchStatus === 'paused';
  const countsStaleBy = groupCounts.data != null && countsBy != null && groupCounts.data.groupBy !== countsBy;
  const countsAwaiting = (groupCounts.data === undefined && !groupCounts.isError) || countsStaleBy;
  const countsLoading = countsAwaiting && !countsOffline;
  const { usable: countsUsable, provisional: countsProvisional } = countsJudgments({
    countsStaleBy,
    countsError: groupCounts.isError,
    countsOffline,
    isPlaceholderData: groupCounts.isPlaceholderData,
  });
  const countsMap = countsUsable ? countByKey : EMPTY_GROUP_COUNTS;
  const rowsUpdated = !refreshing;
  const { data, isLoading } = searchQuery;
  // 테이블 스크롤 컨테이너 — 목록 끝 LoadMoreFooter sentinel 의 IntersectionObserver root(콜백 ref 라 마운트 후 재부착).
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  // 표 대신 그린 빈 상태 — 열었던 행이 유일한 행이었다가 빠지면 초점을 받을 자리(WP-3253).
  const [emptyEl, setEmptyEl] = useState<HTMLDivElement | null>(null);

  // 접힌 그룹 키 — 화면 로컬 상태(새로고침 시 펼침). 사이클 구간 헤더(IssueCycleSection)와 같은 접기 UX.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  // 그룹 기준이 바뀌면 접힘 초기화 — 이전 기준의 키가 새 그룹을 접어버리는 것을 막는다(렌더 중 리셋 패턴).
  const [prevGroupBy, setPrevGroupBy] = useState(groupBy);
  if (prevGroupBy !== groupBy) {
    setPrevGroupBy(groupBy);
    setCollapsed(new Set());
  }
  const toggleGroup = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // 누적 페이지 → 평면 목록·그룹을 한 번만 계산한다(렌더·접힘 판정 공용). 훅이라 조기 반환 전에 둔다.
  const items = useMemo(
    () => data?.pages.flatMap((p) => p.items ?? []).filter((x) => x != null) ?? [],
    [data],
  );
  const groups = useMemo(
    () => (groupBy ? groupIssues(items, groupBy, statuses, allScope?.projectNames, isAll).filter((g) => g.issues.length > 0) : null),
    [items, groupBy, statuses, allScope?.projectNames, isAll],
  );
  // 그룹 모드에서 모든 그룹이 접혀 행이 하나도 안 그려지면 sentinel 이 화면에 들어와 다음 페이지를 연쇄 로드한다 →
  // 이 경우엔 LoadMoreFooter 의 observer 를 달지 않는다(sentinel 은 그대로 마운트, 펼치면 정상 재개).
  const allGroupsCollapsed = groups != null && groups.length > 0 && groups.every((g) => collapsed.has(g.key));

  // 목록 조건(필터·그룹 직렬화) — 선택 초기화와 스크롤 맨 위로의 기준.
  // 프로젝트 묶음(모든 이슈 전용)은 주소 group 값이 아니라 직렬화에 구분자만 더한다.
  // 모든 이슈의 프로젝트 칩은 filters 밖(scope)이라 따로 붙인다 — 프로젝트를 바꿔도 맨 위로·선택 초기화가 되게.
  const listKey = [
    filtersToParams(filters, 'list', groupBy === 'project' ? null : groupBy).toString(),
    groupBy === 'project' && 'project',
    isAll && allProjectKeys.length > 0 && `p=${allProjectKeys.join(',')}`,
    isAll && needsFilterOptions(allNames) && `n=${JSON.stringify(allNames)}`,
  ]
    .filter(Boolean)
    .join('|');
  // 새 조건의 결과가 실제로 들어오면 스크롤을 맨 위로(WP-1049) — 자리채움 동안 스크롤 컨테이너가 남아 옛 위치에 새 목록이 보이지 않게.
  // 반환값(맨 위로 올린 기준 키)은 스크롤 앵커가 「맨 위로 가는 커밋」을 알아보는 신호다 — 이 호출을 useScrollAnchor 앞에 둬 맨 위로 올리는 효과가 먼저 돈다(WP-2241 리뷰 후속).
  const scrolledTopKey = useScrollTopWhenSettled(scrollEl, listKey, refreshing);

  // ── 창 렌더링(WP-2241) — 데스크톱에서 항목(그룹 머리 + 행)이 ROW_WINDOW_THRESHOLD 를 넘으면 보이는 행만 그린다.
  // 300건 전체선택처럼 모든 행이 한꺼번에 다시 그려지는 INP 를 줄이려는 것이다. 훅이라 조기 반환 전에 둔다.
  // 행·그룹 머리·표 머리 높이 — 기본값(37·33·32px)으로 시작해 첫 행·머리를 실제로 재서 바꾼다(아래 레이아웃 effect).
  const [rowH, setRowH] = useState(DEFAULT_ROW_H);
  const [groupHeadH, setGroupHeadH] = useState(DEFAULT_GROUP_HEAD_H);
  const [theadH, setTheadH] = useState(DEFAULT_THEAD_H);
  // 행·머리 높이를 실제로 재 봤는지 — 재기 전(기본 높이)의 좌표로 스크롤 앵커를 기록하면 잰 뒤 한 행쯤 튀므로, 잰 뒤부터 기록한다.
  const [heightsMeasured, setHeightsMeasured] = useState(false);
  const entries = useMemo(() => buildListEntries(items, groups, collapsed), [items, groups, collapsed]);
  // useRowWindow 는 offsets 참조가 바뀌면 리스너를 다시 달므로 useMemo 로 안정화한다(entries·높이가 바뀔 때만 새로 만든다).
  const offsets = useMemo(() => prefixOffsets(entryHeights(entries, rowH, groupHeadH)), [entries, rowH, groupHeadH]);
  const windowEnabled = !isMobile && entries.length > ROW_WINDOW_THRESHOLD;
  // 스크롤 앵커 보정 — overflow-anchor 를 끈 탓에 브라우저가 위치를 지켜 주지 않으므로, 앞쪽 항목 수·높이가 바뀌면(묶음 보기에서 다음 쪽이
  // 이미 본 그룹에 끼어듦, 그룹 접힘, 행·머리 높이 측정값 변경) 화면 맨 위 첫 항목이 같은 자리에 오도록 scrollTop 을 직접 맞춘다.
  // 반드시 useRowWindow 앞에 둔다 — 같은 커밋의 레이아웃 effect 는 선언 순서대로 돌아, 범위 계산이 보정된 scrollTop 을 읽는다.
  const entryKeys = useMemo(() => entries.map(entryKey), [entries]);
  useScrollAnchor(scrollEl, windowEnabled && heightsMeasured, entryKeys, offsets, theadH, scrolledTopKey);
  const range = useRowWindow(scrollEl, offsets, windowEnabled, theadH);
  // 창을 쓰기 시작하거나 열·그룹 기준이 바뀌면 첫 행·그룹 머리·표 머리의 실제 높이를 잰다.
  // 레이아웃이 없는 환경(jsdom)은 0 을 돌려주므로 0 이면 기본값을 유지한다. 같은 값이면 setState 가 바로 끝난다.
  useLayoutEffect(() => {
    if (!windowEnabled || !scrollEl) {
      /* eslint-disable-next-line react-hooks/set-state-in-effect -- 창이 꺼지면 잰 기록을 비워, 다시 켜질 때 재고 나서 앵커를 기록하게 한다. */
      setHeightsMeasured(false);
      return;
    }
    const heightOf = (selector: string) => scrollEl.querySelector(selector)?.getBoundingClientRect().height ?? 0;
    const measure = () => {
      // 첫 행(맨 위 행·그룹 머리 바로 아래 행)은 border-collapse 로 위 테두리 절반이 thead·머리 행과 겹쳐 높이가 0.5px 달라 쓰지 않는다 — 300행에서 스크롤 길이가 약 140px 어긋난다.
      // 그래서 이어진 세 행에서 두 번째~세 번째 행의 top-to-top 거리(행 한 칸이 실제로 차지하는 높이)로 재고, 세 행이 이어지지 않으면 첫 행 높이로 대신한다.
      const third = scrollEl.querySelector('tr[data-testid^="issue-row-"] + tr[data-testid^="issue-row-"] + tr[data-testid^="issue-row-"]');
      const second = third?.previousElementSibling;
      const pitch = second && third ? third.getBoundingClientRect().top - second.getBoundingClientRect().top : 0;
      const row = pitch > 0 ? pitch : heightOf('tr[data-testid^="issue-row-"]');
      const head = heightOf('tr[data-group-head]');
      const thead = heightOf('thead');
      // 잰 값을 상태로 옮긴다 — 같은 값이면 setState 가 바로 끝나므로 폭 변화로 다시 재도 화면 전체를 다시 그리지 않는다.
      if (row > 0) setRowH(row);
      if (head > 0) setGroupHeadH(head);
      if (thead > 0) setTheadH(thead);
      setHeightsMeasured(true);
    };
    measure();
    // 표 영역의 폭이 바뀌면(창 크기·에픽 패널 열기) 제목 칸 칩이 생기고 사라져 행 높이가 달라질 수 있어 다시 잰다.
    // 높이만 바뀌는 크기 변화(창 세로·스크롤 길이)에는 다시 재지 않도록 폭을 비교하고, 상태가 아닌 지역 변수에 둬 화면 전체를 다시 그리지 않는다.
    // 관찰을 시작할 때의 첫 호출은 폭이 같아 건너뛴다.
    if (typeof ResizeObserver === 'undefined') return;
    let lastWidth = Math.round(scrollEl.getBoundingClientRect().width);
    const observer = new ResizeObserver(() => {
      const width = Math.round(scrollEl.getBoundingClientRect().width);
      if (width === lastWidth) return;
      lastWidth = width;
      measure();
    });
    observer.observe(scrollEl);
    return () => observer.disconnect();
    // columnDefs.defs — 열 정의(커스텀 필드 열 등)가 늦게 로드돼 열이 바뀌면 행 높이도 달라질 수 있어 다시 잰다(위 앵커 보정이 점프를 막는다).
  }, [windowEnabled, scrollEl, columns, groupBy, columnDefs.defs]);
  // 초점을 가진 행의 번호·그룹 머리의 키 — 그 항목이 창 밖으로 나가 DOM 에서 사라지면 키보드 초점이 body 로 떨어지므로 늘 그린다.
  // 끌기 중인 이슈 번호 — 끌다가 자동 스크롤돼 원본 행이 창 밖으로 나가 unmount 되면 dnd-kit 이 끌기 데이터를 잃어 놓기가 무시되므로 늘 그린다.
  // provider 밖(null)이면 끌기가 없다.
  const dragNumber = useIssueDnd()?.activeIssue?.number ?? null;
  const [focusedNumber, setFocusedNumber] = useState<number | null>(null);
  const [focusedHeadKey, setFocusedHeadKey] = useState<string | null>(null);
  /** 초점이 들어온 요소가 속한 행의 번호·그룹 머리의 키를 기억한다 — 해당 없으면 null. 같은 값이면 상태가 바뀌지 않아 다시 그리지 않는다. */
  const trackFocusedEntry = useCallback((target: EventTarget) => {
    const tr = target instanceof Element ? target.closest('tr[data-testid^="issue-row-"]') : null;
    const n = tr ? Number(tr.getAttribute('data-testid')?.slice('issue-row-'.length)) : null;
    const head = target instanceof Element ? target.closest('tr[data-group-head]') : null;
    const h = head ? head.getAttribute('data-group-head') : null;
    setFocusedNumber(n);
    setFocusedHeadKey(h);
  }, []);
  /** 표 안에서 초점이 빠졌을 때 고정을 푼다. 창을 바꿨다 돌아오는 blur(relatedTarget 없음 + 문서 초점 없음)는 돌아오면 초점이 복원되므로 푸지 않는다. */
  const releaseFocusPin = useCallback((e: React.FocusEvent<HTMLTableElement>) => {
    const next = e.relatedTarget as Node | null;
    if (e.currentTarget.contains(next)) return;
    if (next === null && !document.hasFocus()) return;
    setFocusedNumber(null);
    setFocusedHeadKey(null);
  }, []);

  // 돌아온 초점이 찾는 행이 창 밖이면 초점 행 고정으로 그리게 한다(WP-3345).
  const pinReturnRow = (issueKey: string, groupKey?: string | null): boolean => {
    const number = returnRowNumber(entries, issueKey, groupKey);
    if (number != null) setFocusedNumber(number);
    return number != null;
  };

  // 이슈 상세를 닫고 뒤로 가기로 돌아오면 열었던 행에 초점을 돌린다(WP-3253).
  const returnFocus = useIssueReturnFocus({
    root: scrollEl ?? emptyEl,
    settled: data != null && !searchQuery.isFetching && !refreshing,
    enabled: !isMobile,
    pinRow: pinReturnRow,
    // 캐시가 비어 첫 페이지만 돌아왔으면 열 때 불러온 만큼 이어 받는다(WP-3283). 평면 목록은 묶음과 무관하게 한 쿼리다.
    pager: () => toReturnPager(items.length, searchQuery.hasNextPage, searchQuery.fetchNextPage),
  });

  // #606: 다중 선택 상태 — 이슈 number 집합. 필터/그룹 기준(직렬화 값)이 바뀌면 초기화.
  const {
    selected,
    setSelected,
    toggle: toggleSelected,
    clear: clearSelected,
    settleBulk,
  } = useIssueSelection(listKey);

  // 모바일 길게 누르기 액션 — 훅은 조기 반환 전에 둔다. canEdit 가 곧 멤버 여부.
  // 종료 이슈 숨김 안내(WP-606) — 행 메뉴·일괄 바로 종료한 이슈가 숨겨지면 토스트로 알린다.
  const closedHiding = useClosedHidingNotice(!!scopedFilters.hideInactiveClosed);
  // 「하위 태스크 표시」를 끈(subtasks=off) 채로 비었을 때 빈 상태가 다시 켜는 쓰기(WP-2346 리뷰 후속).
  const showSubtasks = useShowSubtasks();
  const rowActions = useIssueRowActions({
    projectKey: listProjectKey, canEdit: canEdit && !isAll, statuses, onSelect: (i) => toggleSelected(i.number), isSelected: (i) => selected.has(i.number),
    selected, onBulkSettled: settleBulk, closedHiding,
  });
  // 모든 이슈(isAll)는 읽기 전용 — 드래그·길게 누르기·행 메뉴·선택을 끄는 행 속성을 그룹 행·평면 행이 함께 쓰도록 한 번만 만든다.
  const rowScopeProps = {
    canDrag: canDrag && !isAll,
    onLongPress: isAll ? undefined : rowActions.open,
    onOpenMenu: isAll ? undefined : rowActions.openMenu,
    selectable: !isAll,
  };
  // 체크한 줄이 하나면 ⇧⌘,·⌘. 가 그 이슈의 링크·키를 복사한다(WP-1236) — 목록 화면에는 다른 대상이 없어 selection 층으로 둔다.
  const selectedOne = selected.size === 1 ? items.find((i) => selected.has(i.number)) : undefined;
  const selectionTarget = useMemo<ShareTarget | null>(
    () => (selectedOne ? issueShareTarget(selectedOne.projectKey, selectedOne.number, selectedOne.title) : null),
    [selectedOne],
  );
  useRegisterShareTarget(selectionTarget, 'selection');

  // WP-54: 로드된 건수(무한 스크롤 누적)·다음 페이지 유무를 상위로 보고 — isLoading 조기 반환 전에 둔다.
  // data 객체(쿼리 결과)가 바뀔 때마다 보고한다 — 필터 변경으로 상위가 건수를 비운 뒤, 캐시된 새 결과의 건수가
  // 우연히 이전과 같아도 다시 채워지도록(건수 숫자만 의존하면 effect 가 돌지 않아 건수가 비어 남는다).
  const hasMore = searchQuery.hasNextPage ?? false;
  useEffect(() => {
    // 이전 조건의 자리채움 건수는 보고하지 않는다(WP-1049) — 새 조건과 옛 건수가 짝지어 AI 화면 맥락에 실리지 않게.
    if (!data || refreshing) return;
    // settled(!isFetching) 를 함께 보고한다 — 재조회가 끝난 뒤에만 결과를 알리도록(WP-2486). 값이 바뀌면 다시 보고하게 deps 에 포함.
    onLoadedChange?.(data.pages.reduce((n, p) => n + (p.items?.length ?? 0), 0), hasMore, !searchQuery.isFetching);
  }, [data, hasMore, refreshing, onLoadedChange, searchQuery.isFetching]);

  // 첫 페이지 실패 여부가 바뀔 때만 상위로 알린다(WP-2486).
  const failed = failedWithoutData(searchQuery);
  const failureCount = searchQuery.errorUpdateCount;
  useEffect(() => {
    onFailedChange?.(failed, failureCount);
  }, [failed, failureCount, onFailedChange]);

  // 첫 페이지를 못 불러왔으면 빈 상태가 아니라 실패로 알린다(WP-858) — 다음 페이지 실패는 LoadMoreFooter 가 맡는다.
  // 로딩보다 먼저, failedWithoutData 로 본다 — 다시 시도로 다시 부르는 동안(pending)에도 안내를 두어 키보드 초점을 지킨다(WP-893).
  if (failedWithoutData(searchQuery)) {
    return <IssueLoadErrorState queries={[searchQuery]} />;
  }

  // 첫 로딩 — 「로딩 중…」 글자 대신 스켈레톤(DS 06 §A-2). 데스크톱은 표 자리, 모바일은 2줄 행 모양.
  // 이전 조건의 결과가 0건이면 자리채움으로 둘 목록이 없다(WP-1049) — 빈 상태(「이슈가 없습니다」·필터 빈 상태)를 새 조건에 붙여
  // 흐림 없이 보이면 결과가 있는 조건에서도 틀린 안내와 「새 이슈 만들기」가 눌린다. 첫 로딩과 같게 스켈레톤을 보인다.
  if (isLoading || (refreshing && items.length === 0)) {
    return <ListLoadingSkeleton label="이슈 불러오는 중" />;
  }

  // 검색어·필터가 하나라도 적용된 상태인지 판별.
  // filtersToParams 는 기본값(빈 배열, 빈 문자열, topLevel=false 등)을 URL 에서 생략하므로
  // toString() === '' 이면 실질 필터가 없는 초기 상태임.
  // 정렬(WP-1238)은 필터가 아니라 뺀다 — 정렬만 고른 빈 목록에 「필터 결과 없음」이 뜨지 않게.
  // 모든 이슈의 프로젝트 칩(scope)도 필터다 — 프로젝트만 좁혀 비었을 때 첫 사용 안내 대신 「필터 결과 없음」을 보인다.
  // WP-2457: 「완료 모두 보기」(closed=all)는 보기 옵션이라 필터 조건으로 치지 않는다 — hasFilterConditions.
  const hasActiveFilters = hasFilterConditions(filters) || (isAll && (allProjectKeys.length > 0 || needsFilterOptions(allNames)));

  if (items.length === 0) {
    if (hasActiveFilters) {
      // 검색어·필터가 활성 상태에서 결과가 없는 경우 — 디자인 시스템 empty state 4요소 (#337).
      // 감싸는 칸은 행이 빠졌을 때의 초점 대상(WP-3253) — 빈 상태 컴포넌트는 다른 화면과 함께 써 그대로 둔다.
      return (
        <div ref={setEmptyEl} className={RETURN_FOCUS_RING_CLASS}>
          <IssueFilterEmptyState />
        </div>
      );
    }
    // 필터 없는 초기 빈 상태 — 첫 사용 또는 모든 이슈 완료·삭제 후 (#337).
    return (
      <div
        ref={setEmptyEl}
        className={cn('flex flex-col items-center justify-center gap-3 py-16 text-center', RETURN_FOCUS_RING_CLASS)}
        data-testid="empty-no-issues"
      >
        <LayoutList className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
        <div className="space-y-1">
          {/* 「하위 태스크 표시」를 끈 채면 하위 태스크만 남은 프로젝트도 비어 보인다 — 첫 사용 안내 대신 끈 사실을 알린다(WP-2346 리뷰 후속). */}
          <p className="text-sm font-medium">{filters.subtasksOff ? '표시할 이슈가 없습니다' : '이슈가 없습니다'}</p>
          <p className="text-xs text-muted-foreground">
            {filters.subtasksOff
              ? '「하위 태스크 표시」가 꺼져 있습니다. 켜면 하위 태스크가 함께 보입니다.'
              : isAll
                ? '프로젝트에서 이슈를 만들면 여기에 모입니다.'
                : '새 이슈를 만들어 프로젝트를 시작하세요.'}
          </p>
          {/* 기본 범위가 종료 이슈를 숨겨 비었을 수 있다 — 숨겼다고 알리고 「완료 모두 보기」를 준다(WP-606). */}
          {closedHiding && <p className="text-xs text-muted-foreground">{CLOSED_HIDDEN_NOTE}</p>}
        </div>
        {closedHiding && (
          // 모바일은 터치 타깃 44px(h-11).
          <Button size="sm" variant="outline" className={cn(isMobile && 'h-11 px-4')} onClick={closedHiding.onShowAll} data-testid="empty-show-closed">
            <CircleCheckBig className="h-4 w-4" />
            완료 모두 보기
          </Button>
        )}
        {filters.subtasksOff && (
          <Button size="sm" variant="outline" className={cn(isMobile && 'h-11 px-4')} onClick={showSubtasks} data-testid="empty-show-subtasks">
            하위 태스크 표시 켜기
          </Button>
        )}
        {onOpenCreate && !isAll && (
          <Button size="sm" onClick={() => onOpenCreate()} data-testid="empty-create-issue">
            새 이슈 만들기
          </Button>
        )}
      </div>
    );
  }

  // 특정 에픽으로 필터됐거나 에픽 그룹 안이면 행의 에픽 표시는 중복이라 생략(WP-194).
  const hideEpic = filters.parentNumber != null || groupBy === 'epic';

  // 창 렌더링 — 범위가 있을 때만 생략 구간(spacer)을 만든다. 초점 행·행 메뉴가 열린 행은 범위 밖이어도 늘 그려 DOM 에서 사라지지 않게 한다
  // (같은 번호가 여러 그룹에 보이면 모두 고정). range 가 null(작은 목록·모바일·첫 레이아웃 전)이면 segments 도 null — 전부 그린다.
  let segments: RowWindowSegment[] | null = null;
  if (range) {
    const pinned = pinnedEntryIndices(entries, { rowNumber: focusedNumber, headKey: focusedHeadKey, menuNumber: rowActions.menuIssueNumber, dragNumber });
    segments = windowedSegments(entries.length, range, pinned);
  }
  // 창 렌더링 중 표 안 순번(aria-rowindex)·전체 행 수(aria-rowcount) — 그리지 않은 행이 있어도 화면 읽기 도구가 300행 표를 20~30행으로 안내하지 않게 한다(WP-2241 리뷰 후속).
  // 머리 행(thead)이 1번이고 항목은 그 뒤부터다(창은 데스크톱에서만 켜지므로 머리 행이 늘 있다). 창을 쓰지 않을 때는 붙이지 않는다(전부 그리면 브라우저가 알아서 센다).
  // 아직 못 받은 쪽이 있으면(hasMore) 전체 행 수를 모르므로 ARIA 의 「모름」 값 -1 로 둔다.
  const ariaRowIndexOf = (entryIndex: number): number | undefined => (segments ? entryIndex + 2 : undefined);
  // 그룹별 시작 항목 인덱스 — 그룹마다 [머리, (접히지 않았으면) 행들] 이 이어지므로 앞 그룹 길이를 누적한다.
  const groupStarts: number[] = [];
  if (groups) {
    let at = 0;
    for (const g of groups) {
      groupStarts.push(at);
      at += 1 + (collapsed.has(g.key) ? 0 : g.issues.length);
    }
  }
  // 표 한 줄의 칸 수 — 그룹 머리·생략 구간(spacer) 행이 한 칸으로 가로 전체를 덮는 데 쓴다.
  const listColSpan = isMobile ? ISSUE_LIST_COLUMN_COUNT_MOBILE : issueListColumnCount(columnDefs.defs);
  /** 생략한 항목 구간 [from, to) 을 같은 높이의 빈 행으로 대신한다 — 스크롤 길이·위치가 전부 그릴 때와 같게 유지된다. */
  const renderSpacer = (from: number, to: number) => (
    <tr key={`spacer-${from}`} aria-hidden="true" style={{ height: offsets[to] - offsets[from] }}>
      <td colSpan={listColSpan} className="p-0" />
    </tr>
  );

  const allNumbers = items.map((it) => it.number);
  // 화면에 그려지는 순서(묶음이 있으면 묶음 순서 × 묶음 안 순서) — 고른 이슈 내보내기가 이 순서를 그대로 따른다(WP-2313).
  const screenOrder = groups ? groups.flatMap((g) => g.issues.map((it) => it.number)) : allNumbers;
  const allSelected = allNumbers.length > 0 && allNumbers.every((n) => selected.has(n));
  // 일부만 고르면 머리 체크박스를 「일부 선택」으로(WP-1071) — 툴바의 「선택 N개」와 같은 기준(selected 전체).
  const someSelected = !allSelected && selected.size > 0;

  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(allNumbers));
  }

  return (
    // 부모가 높이를 주면(h-full) 벌크 툴바는 위에 고정, 테이블 영역만 가로·세로 스크롤한다.
    // 높이를 안 주는 부모에서는 h-full 이 무시돼 기존처럼 콘텐츠 높이대로 늘어난다.
    <div className="flex h-full flex-col">
      {/* #606: 선택된 항목이 있을 때만 노출되는 벌크 액션 툴바(+삭제 확인) — 사이클 구간 목록과 공유. */}
      {/* 모든 이슈 범위는 일괄 작업이 없다(프로젝트 단위 작업이라). */}
      {!isAll && <IssueBulkActions projectKey={listProjectKey} filters={scopedFilters} columns={columns} selected={selected} orderedNumbers={screenOrder} onClear={clearSelected} onSettled={settleBulk} closedHiding={closedHiding} />}
      {/* 테이블 스크롤 영역 — thead 가 이 컨테이너 기준 sticky 로 붙는다(래퍼가 overflow-x 만 가지면 sticky 가 무력화됨).
          border-collapse 표에서 sticky 행은 테두리가 사라지므로 하단 구분선은 tr border 대신 inset shadow 로 그린다. */}
      <RefreshingResults refreshing={refreshing} className="min-h-0 flex-1">
        <div
          ref={setScrollEl}
          className={cn('h-full overflow-auto lg:scroll-pt-9', RETURN_FOCUS_RING_CLASS)}
          onClickCapture={returnFocus.onClickCapture}
          // 창 렌더링 중에는 spacer 높이가 바뀌어도 브라우저가 스크롤 위치를 보정하지 않게 한다(overflow-anchor) — 보정이 끼면 scroll 이벤트가 되먹임돼 범위가 흔들린다.
          style={range ? { overflowAnchor: 'none' } : undefined}
          data-testid="issue-list-scroll"
        >
          {/* lg:scroll-pt-9 — 키보드 초점이 sticky thead(32px) 뒤로 가려지지 않게 머리글 + 초점 링(36px)만큼 위 여백(WP-2068). 머리 칸(LIST_HEAD_CELL_CLASS) 높이를 바꾸면 함께 바꾼다. */}
          {/* table-fixed — 칸 폭을 머리 행의 열 폭이 정하고 내용(긴 값·헤더 이름·칩)이 넓히지 못한다(WP-1143).
              자동 레이아웃에선 열 폭이 하한일 뿐이라 칸 상한(max-width)에 기대야 했는데, 표 칸의 max-width 는 명세상 정의되지 않아
              브라우저마다 다르다. 모바일은 한 칸 행의 메타 줄(nowrap truncate)이 표를 넓히던 것을 같은 이유로 막는다(WP-194).
              기본 밖의 열을 켜면 제목이 16rem 아래로 줄지 않게 표 최소 폭을 열 폭 합으로 잡아 가로 스크롤시킨다(사이클 구간 목록과 같다). */}
          <table
            className="w-full table-fixed text-sm"
            style={isMobile || minWidthRem == null ? undefined : { minWidth: `${minWidthRem}rem` }}
            role="table"
            aria-rowcount={segments ? (hasMore ? -1 : entries.length + 1) : undefined}
            // 창 렌더링 중 초점이 있는 행·그룹 머리를 기억해 창 밖으로 나가도 DOM 에 남긴다(위 pinned). 둘 밖(표 머리 등)으로 가면 비운다.
            onFocusCapture={windowEnabled ? (e) => trackFocusedEntry(e.target) : undefined}
            onBlurCapture={windowEnabled ? releaseFocusPin : undefined}
          >
            {!isMobile && (
              <thead className="sticky top-0 z-10 bg-background shadow-[inset_0_-1px_0_var(--color-border)]">
                {/* 이 행의 w-* 가 열 폭이다(table-fixed) — 폭을 주지 않은 제목 칸이 남은 폭을 가져간다. */}
                {/* 열 머리 모양은 공용 LIST_HEAD_CELL_CLASS — 사이클 구간 목록 헤더·내 작업과 같다(WP-919). */}
                <tr aria-rowindex={segments ? 1 : undefined}>
                  <th className={cn(LIST_HEAD_CELL_CLASS, 'w-9')}>
                    {!isAll && (
                      <SelectAllCheckbox
                        checked={allSelected}
                        indeterminate={someSelected}
                        onChange={toggleSelectAll}
                        aria-label="전체선택"
                        data-testid="issue-select-all"
                        className="h-4 w-4"
                      />
                    )}
                  </th>
                  {/* 상태·우선순위는 아이콘 컬럼 — 헤더 라벨은 sr-only, 정렬 단추는 화살표만 보인다(WP-1238). */}
                  <SortableTh className={cn(LIST_HEAD_CELL_CLASS, 'w-9')} head={headSort} sortKey="status" label="상태" srOnlyLabel>
                    <span className="sr-only">상태</span>
                  </SortableTh>
                  {/* 선택 열(우선순위 등)은 열 정의(issueListColumnDefs)에서 — ID 왼쪽 / 제목 뒤 순서로 그린다(WP-270). */}
                  {columnHeadCells(columnDefs.left, { thClass: LIST_HEAD_CELL_CLASS, headSort })}
                  {/* 「ID」 글자를 행의 키 글자(유형 아이콘 뒤)에 맞춘다. */}
                  <th className={cn(LIST_HEAD_CELL_CLASS, LIST_ID_HEAD_INDENT_CLASS, 'w-28')}>ID</th>
                  {/* 제목 하한(16rem)은 표 최소 폭(위 style)이 지킨다 — 기본 열 구성에선 걸지 않아 좁은 데스크톱(1024px)에서 가로 스크롤 없이 제목이 줄어든다. */}
                  <th className={LIST_HEAD_CELL_CLASS}>제목</th>
                  {columnHeadCells(columnDefs.right, { thClass: LIST_HEAD_CELL_CLASS, headSort })}
                  <th className={cn(LIST_HEAD_CELL_CLASS, 'w-8')}><span className="sr-only">작업</span></th>
                </tr>
              </thead>
            )}
            {groups ? (
              groups.map((g, gi) => {
                const count = headerCount(groupBy, g.key, g.issues.length, countsMap, countsLoading, countsProvisional, rowsUpdated);
                // 이 그룹이 차지하는 항목 구간 [start, end) — 머리 한 칸 + (접히지 않았으면) 행들, 끝은 다음 그룹의 시작.
                const start = groupStarts[gi];
                const end = groupStarts[gi + 1] ?? entries.length;
                return (
                  <tbody key={g.key} data-testid={`list-group-${g.key}`} data-row-group={g.key}>
                    {clipSegments(segments, start, end).map((part) => {
                      if (part.kind === 'spacer') return renderSpacer(part.from, part.to);
                      // 머리 항목
                      if (part.index === start) {
                        return (
                          <tr key={`head-${g.key}`} className="bg-muted/40 border-b" data-group-head={g.key} aria-rowindex={ariaRowIndexOf(start)}>
                            <td
                              colSpan={listColSpan}
                              className="px-1 py-0"
                            >
                              <button
                                type="button"
                                onClick={() => toggleGroup(g.key)}
                                aria-expanded={!collapsed.has(g.key)}
                                data-testid={`list-group-toggle-${g.key}`}
                                className="flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded text-left text-xs font-semibold text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-lg:min-h-11"
                              >
                                <ChevronRight
                                  className={cn('size-3.5 shrink-0 transition-transform', !collapsed.has(g.key) && 'rotate-90')}
                                  aria-hidden="true"
                                />
                                {/* 에픽 그룹은 ◆ 를 에픽 유형 색으로 — 행 메타·칩과 같은 표식(색 = 첫 이슈 부모 에픽의 유형 토큰). */}
                                {g.key.startsWith('epic-') && (
                                  <span className={cn('shrink-0', epicGroupColor(g.issues[0]))} aria-hidden="true">
                                    ◆
                                  </span>
                                )}
                                <span className="min-w-0 truncate">{g.label}</span>
                                {/* 총계 로딩 중에만 수를 두지 않는다 — 행 수를 잠깐 보여주고 총계로 바꾸는 깜빡임 제거(WP-1929 리뷰).
                                    로딩이 끝나면 총계, 실패했거나 키가 없으면 불러온 행 수로 뜬다(headerCount). */}
                                {count != null && (
                                  <span className="shrink-0 font-normal" data-testid={`list-group-count-${g.key}`}>
                                    {count}
                                  </span>
                                )}
                              </button>
                            </td>
                          </tr>
                        );
                      }
                      // 행 항목 — 머리 다음부터 그룹 안 순서(start+1 이 첫 행).
                      const it = g.issues[part.index - start - 1];
                      return (
                        <IssueRow
                          key={it.id}
                          issue={it}
                          projectKey={listProjectKey}
                          selected={selected.has(it.number)}
                          onToggleSelect={toggleSelected}
                          {...rowScopeProps}
                          // 다중 담당자 이슈는 여러 그룹에 보이므로 그룹별로 드래그 id 를 구분한다.
                          dragScope={g.key}
                          menuOpen={rowActions.menuIssueNumber === it.number}
                          selectionMode={isMobile && selected.size > 0}
                          hideEpic={hideEpic}
                          columns={columnDefs}
                          ariaRowIndex={ariaRowIndexOf(part.index)}
                        />
                      );
                    })}
                  </tbody>
                );
              })
            ) : (
              <tbody>
                {clipSegments(segments, 0, items.length).map((part) => {
                  if (part.kind === 'spacer') return renderSpacer(part.from, part.to);
                  // 평면 목록은 항목 인덱스가 곧 items 인덱스다.
                  const it = items[part.index];
                  return (
                    <IssueRow
                      key={it.id}
                      issue={it}
                      projectKey={listProjectKey}
                      selected={selected.has(it.number)}
                      onToggleSelect={toggleSelected}
                      {...rowScopeProps}
                      menuOpen={rowActions.menuIssueNumber === it.number}
                      selectionMode={isMobile && selected.size > 0}
                      hideEpic={hideEpic}
                      columns={columnDefs}
                      ariaRowIndex={ariaRowIndexOf(part.index)}
                    />
                  );
                })}
              </tbody>
            )}
          </table>
          {/* 목록 끝 — 자동 로드, 다음 페이지 실패 시에만 다시 시도(공용 LoadMoreFooter, WP-183) */}
          <LoadMoreFooter query={searchQuery} root={scrollEl} enabled={!allGroupsCollapsed} data-testid="issue-list-more" />
        </div>
      </RefreshingResults>
      {/* 모바일 일괄 작업 바(fixed, 약 56px)가 마지막 행을 가리지 않게 같은 높이만큼 비운다. */}
      <BulkBarSpacer active={selected.size > 0} />
      {/* 액션 시트는 표 밖 형제로 — 행 안에 두면 시트 클릭이 행 이벤트로 새어 든다. */}
      {rowActions.sheets}
    </div>
  );
}
