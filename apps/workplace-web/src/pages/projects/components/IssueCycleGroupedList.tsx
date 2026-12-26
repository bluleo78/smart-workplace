// 이슈 목록 「사이클」 그룹(#878) — Jira 백로그 방식: 진행 중 사이클 → 예정 사이클 → 백로그(진행 중·예정 사이클 밖) 구간.
// 구간마다 독립 쿼리(현재 필터 + 구간 조건)라 평면 목록 쿼리는 띄우지 않는다. 선택·일괄 작업은 구간을 가로질러 공유한다
// (한 이슈가 여러 사이클에 속하면 각 구간에 모두 보이고, 선택 상태도 이슈 number 로 하나를 공유한다).

import { useCallback, useMemo, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { useIsMobile } from '@/hooks/useIsMobile';
import { cn } from '@/lib/utils';

import { useCycleProgress, useCycles } from '../../../hooks/queries/useCycles';
import { useProjectStatusList } from '../../../hooks/queries/useProjectStatuses';
import { useIssueSelection } from '../../../hooks/useIssueSelection';
import { buildCycleSections } from '../../../lib/issueCycleSections';
import { filterOnlyKey, hasFilterConditions, withDefaultIssueScope, withListOrder } from '../../../lib/issueFilters';
import { DEFAULT_COLUMNS, type IssueListColumnKey } from '../../../lib/issueListColumns';
import { sortOf } from '../../../lib/issueSort';
import { failedWithoutData } from '../../../lib/queryFailure';
import type { CycleProgress, CycleStatus } from '../../../types/cycle';
import type { IssueFilters } from '../../../types/issue';
import { useBulkBarFocusReturn } from '../hooks/useBulkBarFocusReturn';
import { useClosedHidingNotice } from '../hooks/useClosedHidingNotice';
import { RETURN_FOCUS_RING_CLASS, useIssueReturnFocus, useOpenedGroupKey } from '../hooks/useIssueReturnFocus';
import { useIssueRowActions } from '../hooks/useIssueRowActions';
import { useSetIssueSort } from '../hooks/useIssueSortParam';
import { BulkBarSpacer, IssueBulkActions } from './IssueBulkActions';
import {
  CycleSectionColumnHead,
  type CycleSectionReturnState,
  CycleSectionSkeletonRows,
  IssueCycleSection,
} from './IssueCycleSection';
import { IssueFilterEmptyState } from './IssueFilterEmptyState';
import { issueListMinWidthRem, useColumnDefs } from './issueListColumnDefs';
import { IssueLoadErrorState } from './IssueLoadErrorState';

/** 목록 로딩 스켈레톤 — 구간 헤더 모양 + 행 3줄. 초기 로딩(캐시 없음) 동안 · 명시 `?group=cycle` 진입 ·
 * ProjectDetailPage 의 판정 대기(pending)에 쓴다(#878 — 판정이 끝나기 전엔 평면 목록을 그리지 않는다). */
export function IssueCycleListSkeleton() {
  return (
    <div className="space-y-3" data-testid="issue-list-pending" aria-busy="true" aria-label="이슈 목록 불러오는 중">
      {[0, 1].map((i) => (
        <div key={i} className="overflow-hidden rounded-md border pl-3">
          <div className="-ml-3 flex items-center gap-3 bg-muted/40 py-2 pl-12 pr-3">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="ml-auto h-3 w-24" />
          </div>
          <table className="w-full border-t">
            <tbody>
              <CycleSectionSkeletonRows />
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

// 종료돼도 구간에 남는 사이클 상태 — 진행 중·예정 구간은 종료 이슈를 숨기지 않는다(cycleSectionFilters).
const SECTION_VISIBLE_CYCLES: readonly CycleStatus[] = ['ACTIVE', 'PLANNED'];

export function IssueCycleGroupedList({
  projectKey,
  filters,
  canDrag = false,
  canEdit = canDrag,
  columns = DEFAULT_COLUMNS,
}: {
  projectKey: string;
  filters: IssueFilters;
  /** 보일 선택 열 키(표시 순서, WP-270) — 미지정이면 기본 열. 참조가 바뀌면 행이 다시 그려지니 안정된 배열을 넘긴다. */
  columns?: IssueListColumnKey[];
  /** 프로젝트 멤버만 행을 에픽 패널로 끌 수 있다 — 평면 목록과 같은 행(IssueRow)이라 동작도 같다. */
  canDrag?: boolean;
  // 길게 누르기 액션(상태·에픽) 권한 — 모바일에선 canDrag 가 꺼져도 멤버면 true. 미지정 시 canDrag(개인 화면 호환).
  canEdit?: boolean;
}) {
  const isMobile = useIsMobile();
  const cycles = useCycles(projectKey);
  // 선택 열 정의 — 모든 구간·상단 열 이름 행이 같은 정의를 쓴다. 커스텀 필드 열이 있을 때만 필드 정의를 불러온다.
  const columnDefs = useColumnDefs(projectKey, columns);
  const minWidthRem = issueListMinWidthRem(columnDefs.defs);
  const progress = useCycleProgress(projectKey);

  // 다중 선택 — 이슈 number 집합(구간 공통). 필터(직렬화 값)가 바뀌면 이전 기준 선택은 의미가 없어 초기화한다.
  // 열 머리 정렬(WP-1238) — 평면 목록과 같은 URL 값. 구간 쿼리는 filters 의 정렬을 그대로 실어 구간마다 서버 순서로 그린다.
  const setSort = useSetIssueSort();
  const { sort: sortKey, direction: sortDirection } = filters;
  // 정렬 두 값만 의존한다 — 다른 필터가 바뀌어도 머리 칸이 다시 그려지지 않게.
  const headSort = useMemo(() => ({ sort: sortOf({ sort: sortKey, direction: sortDirection }), onSort: setSort }), [sortKey, sortDirection, setSort]);

  // 정렬(WP-1238)은 필터가 아니라 뺀다 — 정렬만 바꿔도 일괄 선택이 풀리거나, 정렬만 고른 빈 구간에 필터 빈 상태가 뜨지 않게.
  // 구간별로 화면에 그려진 이슈 번호 — 고른 이슈를 화면 순서(구간 순서 × 구간 안 순서)로 내보내는 데 쓴다(WP-2313).
  const [visibleBySection, setVisibleBySection] = useState<Record<string, number[]>>({});
  const reportVisible = useCallback((sectionKey: string, numbers: number[]) => {
    setVisibleBySection((prev) => {
      const before = prev[sectionKey] ?? [];
      if (before.length === numbers.length && before.every((n, i) => n === numbers[i])) return prev;
      return { ...prev, [sectionKey]: numbers };
    });
  }, []);
  const filterKey = filterOnlyKey(filters);
  // WP-2457: 필터 빈 상태 판정은 hasFilterConditions(closed=all 은 보기 옵션이라 제외). filterKey 는 선택 초기화 키로만 쓴다.
  const hasActiveFilters = hasFilterConditions(filters);
  // 선택 범위 키 — 표시 옵션(하위 태스크 숨김)은 filterOnlyKey 에서 빠지므로 따로 이어 붙인다.
  // 안 그러면 「하위 태스크 표시」를 꺼서 행이 사라져도 선택이 남아 보이지 않는 이슈에 일괄 작업이 간다(WP-2346).
  const selectionScopeKey = filters.subtasksOff ? `${filterKey}|subtasks=off` : filterKey;
  const { selected, toggle: toggleSelected, clear: clearSelected, settleBulk } = useIssueSelection(selectionScopeKey);

  // 모바일 길게 누르기 액션 — 시트는 구간 밖(목록 레벨)에서 하나만 소유한다.
  // 종료 이슈 숨김 안내(WP-606) — 종료 이슈를 숨기는 구간은 백로그뿐이라(진행 중·예정 구간은 소속 전체를 보인다)
  // 진행 중·예정 사이클 어디에도 없는 이슈를 종료했을 때만 숨겨진다.
  const closedHiding = useClosedHidingNotice(!!withDefaultIssueScope(filters).hideInactiveClosed, SECTION_VISIBLE_CYCLES);
  // 행 메뉴 상태 선택지 — 프로젝트 상태 목록(WP-808).
  const statuses = useProjectStatusList(projectKey);
  // 목록 요소 — 구간이 하나도 없으면 빈 상태를 감싼 칸.
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  // 일괄 바가 사라질 때의 초점 복귀(WP-3663).
  const bulkBarRef = useBulkBarFocusReturn(rootEl, selected);
  const rowActions = useIssueRowActions({
    projectKey, canEdit, statuses, onSelect: (i) => toggleSelected(i.number), isSelected: (i) => selected.has(i.number),
    selected, onBulkSettled: settleBulk, closedHiding, listRoot: rootEl,
  });

  const sections = useMemo(
    () => buildCycleSections(cycles.data ?? [], filters.cycleIds),
    [cycles.data, filters.cycleIds],
  );

  // 구간 펼침 상태 — 사용자가 토글한 구간만 기록하고 나머지는 구간 기본값(진행 중·백로그 펼침, 예정 접힘)을 따른다.
  // 상세를 닫고 돌아온 화면이면 열었던 구간은 펼친 채 시작한다(WP-3283) — 기본이 접힌 예정 구간에서 연 행도 다시 찾게. 모바일은 키가 null 이라 그대로다.
  const openedGroupKey = useOpenedGroupKey();
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>(() =>
    openedGroupKey ? { [openedGroupKey]: true } : {},
  );
  const isExpanded = (key: string, fallback: boolean) => expandedOverrides[key] ?? fallback;
  const toggleExpanded = useCallback(
    (key: string) => {
      setExpandedOverrides((prev) => {
        const def = sections.find((s) => s.key === key);
        const current = prev[key] ?? def?.defaultExpanded ?? false;
        return { ...prev, [key]: !current };
      });
    },
    [sections],
  );

  // 펼친 구간 중 마지막 위치 — 이 구간만 끝에서 자동 로드한다(WP-876).
  const lastExpanded = sections.reduce((last, s, i) => (isExpanded(s.key, s.defaultExpanded) ? i : last), -1);

  const progressById = useMemo(() => {
    const m = new Map<number, CycleProgress>();
    (progress.data ?? []).forEach((p) => m.set(p.cycleId, p));
    return m;
  }, [progress.data]);

  // 남은 일수(D-N) 기준 — 렌더마다 새 Date 를 만들면 구간끼리 자정 경계에서 어긋날 수 있어 한 번만 잡는다.
  const [now] = useState(() => new Date());

  // 상세를 닫고 돌아오면 열었던 구간의 행에 초점을 돌린다(WP-3283). 구간마다 따로 받으므로 상태를 키별로 모은다.
  const [returnStates, setReturnStates] = useState<Record<string, CycleSectionReturnState>>({});
  const reportReturnState = useCallback((sectionKey: string, state: CycleSectionReturnState | null) => {
    setReturnStates((prev) => {
      if ((prev[sectionKey] ?? null) === state) return prev;
      const next = { ...prev };
      if (state) next[sectionKey] = state;
      else delete next[sectionKey];
      return next;
    });
  }, []);
  // 펼친 구간이 모두 확정돼야 「빠졌다」고 판정한다 — 아직 상태를 알리지 않은 구간은 미확정이다.
  const returnSettled =
    cycles.data != null &&
    !cycles.isFetching &&
    sections.every((s) => !isExpanded(s.key, s.defaultExpanded) || !!returnStates[s.key]?.settled);
  const returnPager = useCallback(
    (groupKey: string | null) => (groupKey ? (returnStates[groupKey] ?? null) : null),
    [returnStates],
  );
  const returnFocus = useIssueReturnFocus({ root: rootEl, settled: returnSettled, enabled: !isMobile, pager: returnPager });

  // 사이클 목록을 못 불러오면 구간을 만들 수 없다 — 백로그만 남은 목록이나 「사이클 없음」 대신 실패로 알린다(WP-858).
  // 구간별 이슈 실패는 각 구간(IssueCycleSection)이 따로 알린다. 스켈레톤보다 먼저 본다 — 다시 부르는 동안에도 안내를 둔다(WP-893).
  // 구간 순서 × 구간 안 순서 — 화면에 그려진 순서대로 이은 번호(WP-2313).
  const screenOrder = sections.flatMap((s) => visibleBySection[s.key] ?? []);

  if (failedWithoutData(cycles)) {
    return <IssueLoadErrorState queries={[cycles]} />;
  }
  if (cycles.isLoading) return <IssueCycleListSkeleton />;

  // 사이클 필터로 고른 사이클이 목록에 없으면(삭제 등) 보여줄 구간이 없다 — 평면 목록 빈 상태와 같은 구성(필터 지우기 포함).
  if (sections.length === 0) {
    return (
      // 감싸는 칸은 행이 빠졌을 때의 초점 대상(WP-3283) — 빈 상태 컴포넌트는 다른 화면과 함께 써 그대로 둔다.
      <div ref={setRootEl} className={RETURN_FOCUS_RING_CLASS}>
        <IssueFilterEmptyState
          title="조건에 맞는 사이클이 없습니다"
          description="선택한 사이클이 삭제되었을 수 있습니다. 필터를 지워 보세요."
        />
      </div>
    );
  }

  return (
    // 바깥 = 보이는 폭(슬롯 폭)의 크기 컨테이너(@container) — 안쪽 표가 넓어져도 구간 헤더·빈 문구·「더 보기」·일괄 작업 바는
    // `100cqw`(보이는 폭)에 맞추고 sticky left 로 왼쪽에 붙어 가로 스크롤해도 화면 안에 남는다(WP-270).
    // 모바일은 컨테이너를 걸지 않는다 — 레이아웃 격리가 모바일 일괄 작업 바(fixed)의 기준을 이 요소로 바꿔 버린다.
    <div
      ref={setRootEl}
      data-testid="issue-cycle-grouped-list"
      className={cn(!isMobile && '@container', RETURN_FOCUS_RING_CLASS)}
      onClickCapture={returnFocus.onClickCapture}
    >
      {/* 최소 폭 — 구간 표는 table-fixed 라 열 합이 화면보다 넓어도 표가 넓어지지 않고 제목 칸만 0 으로 줄어든다.
          기본 밖의 열이 켜지면 안쪽을 「열 폭 합 + 구간 왼쪽 여백(pl-3)·테두리」 이상으로 잡아, 바깥 슬롯(ProjectDetailPage, overflow-auto)이
          가로 스크롤한다. 기본 열 구성이면 null — 지금처럼 제목 칸이 줄어든다. */}
      <div style={isMobile || minWidthRem == null ? undefined : { minWidth: `calc(${minWidthRem}rem + 0.75rem + 2px)` }}>
      {/* 일괄 작업 바 — 데스크톱은 보이는 폭으로 위·왼쪽에 붙인다(바 자신의 sticky top 은 이 감싸개가 대신한다). */}
      {/* data-sticky-bulk-bar — 데스크톱에서 선택이 있어 바가 sticky 로 떠 있을 때만 단다(WP-2070).
          슬롯(ProjectDetailPage)이 :has 로 이 표지를 보고 scroll-padding-top 을 줘, Shift+Tab 으로 오르는 초점이 바 뒤로 가려지지 않게 한다. */}
      <div
        className={cn(!isMobile && 'sticky top-0 left-0 z-20 w-[100cqw]')}
        data-sticky-bulk-bar={!isMobile && selected.size > 0 ? '' : undefined}
      >
        <IssueBulkActions projectKey={projectKey} filters={withListOrder(withDefaultIssueScope(filters), 'cycle')} columns={columns} selected={selected} orderedNumbers={screenOrder} onClear={clearSelected} onSettled={settleBulk} closedHiding={closedHiding} barRef={bulkBarRef} />
      </div>
      {/* 컬럼명 — 구간마다 반복하지 않고 첫 구간 위에 한 번만. 구간과 같은 테두리·여백(border+pl-3)으로 컬럼을 맞춘다.
          정렬 단추(WP-1238)가 있어 보조기기에서 숨기지 않는다 — 숨기면 초점은 가는데 읽히지 않는다(aria-hidden-focus).
          구간 테이블마다 있는 0 높이 폭 정의 행(스크린리더용 컬럼명)은 그대로 두고, 이 표는 「정렬」 이름으로 구분한다. */}
      {!isMobile && (
        <div className="border border-transparent pl-3" data-testid="list-cycle-column-head">
          <table className="w-full table-fixed" aria-label="열 정렬">
            <CycleSectionColumnHead visible columns={columnDefs} headSort={headSort} />
          </table>
        </div>
      )}
      <div className="flex flex-col gap-3">
        {sections.map((def, i) => (
          <IssueCycleSection
            key={def.key}
            def={def}
            expanded={isExpanded(def.key, def.defaultExpanded)}
            onToggleExpanded={toggleExpanded}
            projectKey={projectKey}
            filters={filters}
            hasActiveFilters={hasActiveFilters}
            progress={def.kind === 'cycle' ? progressById.get(def.cycle.id) : undefined}
            now={now}
            selected={selected}
            onToggleSelect={toggleSelected}
            canDrag={canDrag}
            onLongPress={rowActions.open}
            onOpenMenu={rowActions.openMenu}
            menuIssueNumber={rowActions.menuIssueNumber}
            selectionMode={isMobile && selected.size > 0}
            hideEpic={filters.parentNumber != null}
            // 자동 로드는 펼친 구간 중 마지막만 — 위 구간이 스크롤로 자라 아래 구간 행 앞에 끼어들지 않게(WP-876).
            // 접힌 구간은 푸터가 없으니 i >= lastExpanded 로 충분하다.
            autoLoadMore={i >= lastExpanded}
            columns={columnDefs}
            onVisibleNumbers={reportVisible}
            onReturnState={reportReturnState}
          />
        ))}
      </div>
      </div>
      {/* 모바일 일괄 작업 바(fixed, 약 56px)가 마지막 행을 가리지 않게 같은 높이만큼 비운다. */}
      <BulkBarSpacer active={selected.size > 0} />
      {rowActions.sheets}
    </div>
  );
}
