// 개인 체크리스트 뷰 — 마감 기준 섹션(지남/오늘/이번 주/예정/없음) + 완료(접힘)·취소(접힘) 하단. 본문 폭 전체를 쓴다.
// 서버가 화면 섹션 순서(checklist 정렬, WP-918)로 내려주므로 목록 끝에 닿으면 다음 페이지를 자동으로 붙인다 —
// 새 페이지는 마지막 섹션(또는 그 아래 새 섹션)에만 붙어 위 섹션이 되돌아가지 않는다.
import { ChevronRight, ListChecks, SearchX } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { ListEmptyState } from '@/components/issue/ListEmptyState';
import { LoadErrorState } from '@/components/LoadErrorState';
import { LoadMoreFooter } from '@/components/ui/load-more-footer';
import { Skeleton } from '@/components/ui/skeleton';
import { useIssueSearch } from '@/hooks/queries/useIssueSearch';
import { failedWithoutData } from '@/lib/queryFailure';
import { cn } from '@/lib/utils';
import type { IssueClientGroupBy, IssueFilters, IssueResponse } from '@/types/issue';

import { NO_STATUSES, useProjectStatuses } from '../../../hooks/queries/useProjectStatuses';
import { issueFiltersResetNav } from '../hooks/useResetIssueFilters';
import { AiDelegationBox } from './AiDelegationBox';
import { PersonalChecklistRow } from './PersonalChecklistRow';
import { checklistOrderParams, groupChecklist } from './personalGrouping';

// 섹션 제목 — 한글 제목이라 대문자 변환·자간을 쓰지 않는다.
const SECTION_TITLE_CLASS = 'text-xs font-semibold text-muted-foreground';

// groupBy 에 따라 섹션 재구성 — null=마감 버킷(+완료 접힘), status/priority=평탄 섹션. 취소 접힘은 모든 모드 맨 아래.
// scrollRoot: 목록을 감싼 스크롤 컨테이너 — 무한 로드 sentinel 의 root(DS 05 §A-3). 뷰포트를 root 로 두면 끝에 닿아도 불러오지 않는다.
export function PersonalChecklistView(props: ChecklistViewProps) {
  // AI 위임 상자 쿼리(WP-2636) — 같은 필터에 aiDelegation=only 를 얹어 100건. 본 목록 쿼리는 exclude 라 두 쿼리의 합이 전체다(서버가 나눠 페이지 경계에서도 건수가 어긋나지 않는다).
  // 쿼리를 여기서 들고 있어야 본 목록이 비었을 때 상자가 있는지 알아 빈 상태를 내지 않을 수 있다.
  const q = useIssueSearch(props.projectKey, { ...props.filters, aiDelegation: 'only' }, 100);
  const boxItems = q.data?.pages.flatMap((p) => p.items ?? []).filter((x) => x != null) ?? [];
  return (
    <div className="space-y-5">
      {/* 상자 쿼리 실패는 상자 자리에만 안내 — 0건이면 아무것도 그리지 않는다. */}
      {failedWithoutData(q) ? (
        <LoadErrorState
          variant="inline"
          title="AI 위임 작업을 불러오지 못했습니다"
          queries={[q]}
          className="rounded-lg border"
          testId="ai-box-error"
        />
      ) : (
        <AiDelegationBox projectKey={props.projectKey} items={boxItems} hasMore={q.hasNextPage} />
      )}
      <PersonalChecklistMain {...props} hasBox={boxItems.length > 0} boxPending={q.isPending} />
    </div>
  );
}

type ChecklistViewProps = {
  projectKey: string;
  filters: IssueFilters;
  groupBy: IssueClientGroupBy | null;
  scrollRoot: Element | null;
  /** 빈 상태의 다음 행동 — 헤더 「+ 빠른 추가」와 같은 만들기 대화상자를 연다(DS 06 §B). */
  onCreate: () => void;
  /** 상태 필터에 취소가 걸렸는지 — 걸리면 「취소」 묶음을 펼쳐 둔다(WP-3383). */
  canceledFiltered: boolean;
};

// hasBox — 상자에 항목이 있으면 본 목록이 비어도 빈 상태를 내지 않는다(상자만 보이게).
// boxPending — 상자 쿼리가 아직 대기 중이면 본 목록이 비었을 때 빈 상태 대신 로딩을 낸다(상자가 곧 채워질 수 있어 「작업이 없습니다」가 깜빡이지 않게).

function PersonalChecklistMain({
  hasBox,
  boxPending,
  projectKey,
  filters,
  groupBy,
  scrollRoot,
  onCreate,
  canceledFiltered,
}: ChecklistViewProps & { hasBox: boolean; boxPending: boolean }) {
  // 버킷 경계와 정렬 파라미터는 같은 now 로 — 화면 묶음과 서버 정렬이 같은 날짜를 본다.
  // 파라미터는 쿼리 키에 들어간다: 자정을 넘기거나 그룹을 바꾸면 키가 바뀌어 1페이지부터 다시 받는다(커서에 모드·날짜가 없다).
  const now = new Date();
  // 본 목록은 AI 위임 상자 대상을 뺀다(aiDelegation=exclude, WP-2636).
  // 상태 묶기는 프로젝트 상태 목록(서버 표시 순서)을 따른다 — 보드와 같은 훅. 다른 묶기(마감·우선순위)는 목록이 필요 없어 부르지 않는다.
  // 상태 묶기는 목록이 올 때까지 로딩으로 둔다 — 범주 묶음으로 그렸다가 상태 묶음으로 바뀌며 행이 튀지 않게(WP-2971 리뷰 후속).
  // 목록 조회가 끝내 실패하면(전역 재시도 뒤) 범주 묶음으로 그린다(groupChecklist 의 대체 묶음).
  const statusesQuery = useProjectStatuses(groupBy === 'status' ? projectKey : undefined);
  const statuses = statusesQuery.data ?? NO_STATUSES;
  const statusesPending = groupBy === 'status' && statusesQuery.isPending;
  const q = useIssueSearch(projectKey, { ...filters, aiDelegation: 'exclude' }, 100, true, checklistOrderParams(groupBy, now));
  // IssueBoardView 와 동일한 방어 — items 누락 페이지가 groupChecklist 의 it.status 접근에서 throw 하지 않도록.
  const items = q.data?.pages.flatMap((p) => p.items ?? []).filter((x) => x != null) ?? [];
  const [showDone, setShowDone] = useState(false);
  // 「취소」 펼침 — 취소 필터 여부로 시작하고, 그 값이 바뀌면 새 값으로 되돌린다(그 사이 사용자가 접고 펴는 것은 유지).
  // 렌더 중 상태 보정 패턴(effect 대신).
  const [showCanceled, setShowCanceled] = useState(canceledFiltered);
  const [prevCanceledFiltered, setPrevCanceledFiltered] = useState(canceledFiltered);
  if (prevCanceledFiltered !== canceledFiltered) {
    setPrevCanceledFiltered(canceledFiltered);
    setShowCanceled(canceledFiltered);
  }
  const [, setParams] = useSearchParams();
  // 필터 지우기 — 필터 키만 지우고 뷰·그룹·열린 작업(task)은 남긴다. 오른쪽 패널이 열린 채 필터로 0건이 돼도 패널이 닫히지 않게
  // (프로젝트 목록 useResetIssueFilters 는 task 를 모르므로 여기서 따로 둔다).
  // 지우기 신호도 싣는다 — 대기 중인 검색어 debounce 가 지운 뒤 q 를 되살리지 않게(WP-2125).
  const resetFilters = () => {
    // 이동 옵션을 먼저 만든다 — issueFiltersResetNav() 가 클릭 순간 대기 중 검색어 쓰기를 동기로 접는다(신호가 커밋되기 전 debounce 경합 대비).
    const nav = issueFiltersResetNav();
    setParams((prev) => {
      const next = new URLSearchParams();
      for (const k of ['view', 'group', 'task']) {
        const v = prev.get(k);
        if (v) next.set(k, v);
      }
      return next;
    }, nav);
  };
  // 데이터 없음 — 아이콘·제목·설명·빠른 추가(DS 06 §B 4요소). 취소만 남았으면 빈 상태가 아니라 「취소」 묶음이 보인다(WP-3383).
  const noData = (title: string) => (
    <ListEmptyState
      icon={ListChecks}
      title={title}
      description="빠른 추가로 첫 작업을 만들어 보세요."
      action={{ label: '빠른 추가', onClick: onCreate, testId: 'personal-empty-create' }}
      testId="personal-empty"
    />
  );

  // 첫 페이지 실패 — 빈 상태가 아니라 실패로 알린다(다시 부르는 동안에도 유지, 다음 페이지 실패는 LoadMoreFooter 가 맡는다).
  if (failedWithoutData(q))
    return <LoadErrorState title="작업을 불러오지 못했습니다" queries={[q]} testId="personal-error" />;
  // 로딩 — 행 높이 스켈레톤 3행(표가 아니라 TableSkeletonRows 대신).
  // 상자 쿼리 대기 중에 본 목록이 0건이면 같은 로딩을 낸다 — 빈 상태가 먼저 떴다 사라지는 깜빡임 방지.
  if (q.isPending || statusesPending || (boxPending && items.length === 0))
    return (
      <div className="space-y-1" data-testid="personal-loading" aria-busy="true">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
      </div>
    );
  // 활성 필터(검색어·상태·우선순위·라벨·담당자, 담당자 「미지정」 포함) — 프로젝트 목록 판정(useIssueFilterControls)과 같은 기준.
  // 빈 응답뿐 아니라 「불러온 행은 있지만 보일 섹션이 없음」에도 쓴다(WP-918).
  const hasActiveFilters =
    filters.q !== '' ||
    filters.statuses.length > 0 ||
    filters.statusIds.length > 0 ||
    filters.priorities.length > 0 ||
    filters.labelIds.length > 0 ||
    filters.assigneeIds.length > 0 ||
    filters.includeUnassigned ||
    // 주소로 걸려 온 보고자 조건(WP-2320)도 필터로 센다 — 0건이면 「필터 지우기」 빈 상태가 보이게.
    (filters.reporterIds?.length ?? 0) > 0 ||
    // 주소로 걸려 온 MR 상태 조건(WP-2342)도 필터로 센다 — 0건이면 「필터 지우기」 빈 상태가 보이게.
    (filters.mrStates?.length ?? 0) > 0;
  // 필터 0건 — 데이터 없음과 구분해 필터 지우기를 준다(DS 06 §B).
  const filterEmpty = (
    <ListEmptyState
      icon={SearchX}
      title="일치하는 작업이 없습니다"
      description="다른 키워드나 필터 조건을 사용해 보세요."
      action={{ label: '필터 지우기', onClick: resetFilters, testId: 'personal-empty-reset' }}
      testId="personal-empty-filter"
    />
  );
  // 상자에 항목이 있으면 본 목록이 비어도 빈 상태를 내지 않는다(상자만 보이게, WP-2636).
  if (items.length === 0) return hasBox ? null : hasActiveFilters ? filterEmpty : noData('작업이 없습니다');

  const { sections, collapsedDone, collapsedCanceled } = groupChecklist(items, groupBy, now, statuses);
  // 섹션·완료·취소가 모두 비면 백지 대신 빈 상태 안내 — 필터가 걸렸으면 필터 0건, 아니면 데이터 없음.
  // 다음 페이지가 남았으면 푸터가 이어 불러온다.
  if (sections.length === 0 && collapsedDone.length === 0 && collapsedCanceled.length === 0)
    return (
      <>
        {hasBox ? null : hasActiveFilters ? filterEmpty : noData('표시할 작업이 없습니다')}
        <LoadMoreFooter query={q} root={scrollRoot} data-testid="personal-more" />
      </>
    );

  // 다음 페이지가 남은 동안 마지막으로 그린 섹션(완료·취소 접힘 포함)은 아직 자라는 중이라 건수를 숨긴다 — 그 위 섹션은 완결이라 정확하다.
  const lastKey =
    collapsedCanceled.length > 0 ? 'canceled' : collapsedDone.length > 0 ? 'done' : sections[sections.length - 1]?.key;
  const countOf = (key: string, n: number) =>
    q.hasNextPage && key === lastKey ? null : (
      <span className="ml-1 text-muted-foreground" data-testid={`personal-section-count-${key}`}>{n}</span>
    );

  return (
    <div className="space-y-5" data-testid="personal-checklist">
      {sections.map((g) => (
        <section key={g.key} data-testid={`personal-section-${g.key}`}>
          <h2 className={cn('mb-1 px-2', SECTION_TITLE_CLASS)}>
            {g.label} {countOf(g.key, g.items.length)}
          </h2>
          <div className="space-y-0.5">
            {g.items.map((it) => <PersonalChecklistRow key={it.id} projectKey={projectKey} issue={it} />)}
          </div>
        </section>
      ))}
      {collapsedDone.length > 0 && (
        <CollapsedSection
          projectKey={projectKey}
          testId="done"
          label="완료"
          count={countOf('done', collapsedDone.length)}
          open={showDone}
          onToggle={() => setShowDone((v) => !v)}
          items={collapsedDone}
        />
      )}
      {collapsedCanceled.length > 0 && (
        <CollapsedSection
          projectKey={projectKey}
          testId="canceled"
          label="취소"
          count={countOf('canceled', collapsedCanceled.length)}
          open={showCanceled}
          onToggle={() => setShowCanceled((v) => !v)}
          items={collapsedCanceled}
        />
      )}
      <LoadMoreFooter query={q} root={scrollRoot} data-testid="personal-more" />
    </div>
  );
}

// 접힘 묶음(완료·취소 공용) — 머리 버튼으로 여닫고, 펼쳤을 때만 행을 그린다.
function CollapsedSection({
  projectKey,
  testId,
  label,
  count,
  open,
  onToggle,
  items,
}: {
  projectKey: string;
  testId: 'done' | 'canceled';
  label: string;
  count: ReactNode;
  open: boolean;
  onToggle: () => void;
  items: IssueResponse[];
}) {
  return (
    <section data-testid={`personal-section-${testId}`}>
      <h2 className={cn('px-2', SECTION_TITLE_CLASS)}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex items-center gap-1 hover:text-foreground"
        >
          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} />
          {label} {count}
        </button>
      </h2>
      {open && (
        <div className="mt-1 space-y-0.5">
          {items.map((it) => <PersonalChecklistRow key={it.id} projectKey={projectKey} issue={it} />)}
        </div>
      )}
    </section>
  );
}
