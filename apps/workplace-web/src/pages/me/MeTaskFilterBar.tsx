// 프로젝트 횡단 "내 작업"/"AI 위임" 목록용 공통 facet 필터 바.
// 프로젝트별 IssueFilterBar 와 달리 projectKey 가 없으므로 정적 enum(상태·우선순위)만 노출한다.
// (label/cycle/type 은 프로젝트별 동적 옵션 — 횡단 뷰에는 단일 옵션 소스가 없어 제외.)
// URL SearchParams 가 단일 source of truth — 탭(경로 세그먼트)·assignee/reporter(프로그램 인자)와
// 독립적으로 status/priority(+ 걸려 있으면 완료일 closedIn) 만 query 로 읽고 쓴다.
import { useSearchParams } from 'react-router-dom';

import { type FacetDef, type FilterValue, QuickFilterBar } from '@/components/filter';
import { ShowAllClosedToggle } from '@/components/issue/ShowAllClosedToggle';
import { useIsMobile } from '@/hooks/useIsMobile';

import { CLOSED_PRESETS, closedRangeLabel } from '../../lib/closedRange';
import { parseFilters } from '../../lib/issueFilters';
import { ISSUE_PRIORITY_OPTIONS } from '../../lib/issueGrouping';
import { IssueExportButton } from '../projects/components/IssueExportDialog';
import { myTasksExportSource, overridesMyTasksClosedHiding } from './myTasksQuery';

// 상태 옵션 — 백엔드 IssueStatus enum 과 일치. IssueFilterBar 와 동일 라벨 유지.
const STATUS_OPTIONS = [
  { value: 'TODO', label: '할 일' },
  { value: 'IN_PROGRESS', label: '진행 중' },
  { value: 'DONE', label: '완료' },
  { value: 'CANCELED', label: '취소' },
];

// 빠른 필터 칩(WP-1020) — 이 화면의 facet 은 둘뿐이라 둘 다 칩으로 바로 보이고 「더 보기」·칩 고정 메뉴는 없다.
const ME_QUICK_CHIPS: readonly string[] = ['status', 'priority'];

/**
 * showClosedToggle — 「완료 모두 보기」 토글 노출(할당 탭만, WP-916). 내가 만든 탭은 만든 이력이라 완료를 숨기지 않는다.
 * exportTab — 주어지면 오른쪽 끝에 「내보내기」 단추(WP-2314). 구독 탭처럼 내보낼 수 없는 화면은 생략한다.
 */
export function MeTaskFilterBar({
  showClosedToggle = false,
  exportTab,
}: {
  showClosedToggle?: boolean;
  exportTab?: 'assigned' | 'reported';
}) {
  const [params, setParams] = useSearchParams();
  const isMobile = useIsMobile();
  const filters = parseFilters(params);
  // 상태 범주를 직접 고르면 숨김이 이미 풀린다 — 프로젝트 목록처럼 눌린 채 비활성. 판정은 숨김 쿼리와 같은 함수(myTasksQuery).
  const closedHidingOverridden = overridesMyTasksClosedHiding(filters);

  // URL filters → 범용 FilterValue (상태/우선순위만).
  const filterValue: FilterValue = {
    status: filters.statuses,
    priority: filters.priorities,
    closedIn: filters.closedIn ? [filters.closedIn] : [],
  };

  const facets: FacetDef[] = [
    // 범주 facet — 프로젝트 화면 필터 바와 같은 이름(「상태 범주」, WP-808). 여러 프로젝트를 걸치므로 개별 상태 facet 은 없다.
    { key: 'status', label: '상태 범주', options: STATUS_OPTIONS },
    // 우선순위는 공용 5단계 선택지(매우 높음→매우 낮음, WP-886) — 프로젝트 화면 필터와 같은 순서·문구.
    { key: 'priority', label: '우선순위', options: ISSUE_PRIORITY_OPTIONS },
    // 「완료일」 — 개요 탭 「완료한 이슈」·추이 막대가 건 기간(closedIn, WP-1484)이 화면에 보이고 풀 수 있게, 값이 걸렸을 때만 칩으로 둔다.
    // 걸리지 않았을 땐 넣지 않는다 — 이 화면엔 「더 보기」 메뉴가 없고, 완료일을 고르는 길은 개요 탭이다.
    ...(filters.closedIn
      ? [
          {
            key: 'closedIn',
            label: '완료일',
            single: true,
            options: CLOSED_PRESETS.map((p) => ({ value: p.value, label: closedRangeLabel(p.value) })),
            valueLabel: (v) => closedRangeLabel(String(v)) || undefined,
          } satisfies FacetDef,
        ]
      : []),
  ];

  // FilterValue → URL. status/priority 만 갱신하고 다른 query 키(있다면)는 보존.
  // setParams(query-only) 이므로 탭 경로 세그먼트는 그대로 유지된다.
  function handleFilterChange(next: FilterValue) {
    const p = new URLSearchParams(params);
    const statuses = (next.status ?? []) as string[];
    const priorities = (next.priority ?? []) as string[];
    if (statuses.length) p.set('status', statuses.join(','));
    else p.delete('status');
    if (priorities.length) p.set('priority', priorities.join(','));
    else p.delete('priority');
    const closedIn = next.closedIn?.[0];
    if (closedIn != null) p.set('closedIn', String(closedIn));
    else p.delete('closedIn');
    setParams(p, { replace: true });
  }

  // 「완료 모두 보기」 — 프로젝트 목록과 같은 URL 키(closed=all)로 켜고 끈다. 다른 query 키는 보존.
  function toggleShowAllClosed() {
    const p = new URLSearchParams(params);
    if (filters.showAllClosed) p.delete('closed');
    else p.set('closed', 'all');
    setParams(p, { replace: true });
  }

  return (
    <div className="flex flex-wrap items-center gap-2 py-1" data-testid="me-task-filter-bar">
      <QuickFilterBar facets={facets} value={filterValue} onChange={handleFilterChange} defaultChips={ME_QUICK_CHIPS} />
      {/* 모양·문구는 프로젝트 목록 IssueFilterBar 의 토글과 같다. */}
      {showClosedToggle && (
        <ShowAllClosedToggle
          on={filters.showAllClosed}
          overridden={closedHidingOverridden}
          onToggle={toggleShowAllClosed}
          className="ml-auto"
        />
      )}
      {/* 내보내기는 데스크톱 전용(WP-2314) — 모바일에는 단추를 두지 않는다. */}
      {exportTab && !isMobile && (
        <div className={showClosedToggle ? undefined : 'ml-auto'}>
          <IssueExportButton source={myTasksExportSource(exportTab, params)} />
        </div>
      )}
    </div>
  );
}
