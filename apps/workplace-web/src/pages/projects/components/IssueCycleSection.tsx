// 이슈 목록 사이클 구간(#878) — 헤더(펼침 토글·이름·상태·기간·남은 일수·진행률/건수·목표) + 펼치면 이슈 행 테이블.
// 구간 하나 = <section> 하나로 분리해 두어 이후 드래그 앤 드롭(#881)에서 구간 전체를 드롭 대상으로 감싸기 쉽게 한다.
// 행은 평면 목록과 같은 IssueRow 를 쓰고, 선택 상태는 목록 전체(IssueCycleGroupedList)가 공유한다.

import { useDroppable } from '@dnd-kit/core';
import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';

import { CYCLE_STATUS_BADGE_TYPE } from '@/components/cycle/cycleStatusBadge';
import { LoadErrorState } from '@/components/LoadErrorState';
import { LoadMoreFooter } from '@/components/ui/load-more-footer';
import { StatusBadge } from '@/components/ui/status-badge';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useIsMobile } from '@/hooks/useIsMobile';
import { LIST_HEAD_CELL_CLASS, LIST_ID_HEAD_INDENT_CLASS } from '@/lib/listStyles';
import { cn } from '@/lib/utils';

import { CycleProgressBar } from '../../../components/cycle/CycleProgressBar';
import { cycleSectionQueryKey, useCycleSectionIssues } from '../../../hooks/queries/useCycleSectionIssues';
import { useIssueTotal } from '../../../hooks/queries/useIssueGroupCounts';
import { emptyCycleProgress } from '../../../lib/cycleMeta';
import {
  type CycleDropData,
  cycleSectionDropId,
  type CycleSectionRef,
  type IssueDragData,
  sameCycleSection,
} from '../../../lib/epicDnd';
import {
  backlogSectionFilters,
  type CycleSectionDef,
  cycleSectionFilters,
  remainingLabel,
} from '../../../lib/issueCycleSections';
import { buildIssueTreeRows, type IssueTreeRow, TREE_MAX_ITEMS, TREE_MAX_PAGES } from '../../../lib/issueTree';
import { failedWithoutData } from '../../../lib/queryFailure';
import type { CycleProgress } from '../../../types/cycle';
import { CYCLE_STATUS_LABEL } from '../../../types/cycle';
import type { IssueFilters, IssueResponse } from '../../../types/issue';
import { type ReturnPager, toReturnPager } from '../hooks/useIssueReturnFocus';
import type { OpenRowMenu } from '../hooks/useIssueRowActions';
import { type ColumnDefs, columnHeadCells } from './issueListColumnDefs';
import { IssueRow } from './IssueListRow';
import { type HeadSort, SortableTh } from './IssueSortHeader';

// 구간 안에서 표가 아닌 요소(빈 문구·오류·「더 보기」)를 보이는 폭에 묶는다 — 열이 많아 목록이 가로 스크롤돼도
// 화면 왼쪽에 붙어 보이게(WP-270). 100cqw = 목록 바깥 컨테이너(IssueCycleGroupedList)의 보이는 폭, 2px·0.75rem = 구간 테두리·왼쪽 여백.
// 모바일은 그 @container 가 없고(열 선택·가로 스크롤 없음) cqw 가 뷰포트 폭으로 풀려 구간보다 넓어지므로 클래스를 주지 않는다.
const sectionVisible = (isMobile: boolean) => (isMobile ? undefined : 'sticky left-0 w-[calc(100cqw_-_2px_-_0.75rem)]');

// 기간 짧은 표기(모바일) — yyyy-MM-dd → M/D. 좁은 헤더에서 기간·진행률을 한 줄에 담기 위함.
function shortDate(d: string | null): string {
  if (!d) return '—';
  const [, m, day] = d.split('-').map(Number);
  return `${m}/${day}`;
}

/**
 * 구간 테이블 컬럼 폭 정의 행 — 모든 구간과 목록 상단 컬럼명 행이 같은 폭을 쓰게 공유한다(table-fixed 는 첫 행이 폭을 정한다).
 * visible=false 면 0 높이(스크린리더엔 컬럼명), true 면 목록 상단에 한 번 보이는 컬럼명 행.
 * 선택 열은 평면 목록과 같은 열 정의(issueListColumnDefs)에서 그린다(WP-270) — 문구·폭이 두 곳에서 갈라지지 않게.
 * 데스크톱 전용 — 모바일 행은 컬럼 없는 한 칸 블록이라 호출하는 쪽이 모바일에선 그리지 않는다(WP-194).
 */
export function CycleSectionColumnHead({ visible = false, columns, headSort }: { visible?: boolean; columns: ColumnDefs; headSort?: HeadSort }) {
  const cell = visible ? LIST_HEAD_CELL_CLASS : 'h-0 p-0 overflow-hidden';
  // 열 머리 정렬(WP-1238) — 목록 위에 한 번 보이는 머리에서만. 구간마다 있는 0 높이 폭 정의 행엔 단추를 두지 않는다(보이지 않는 초점 방지).
  const sortable = visible ? headSort : undefined;
  return (
    <thead>
      <tr className={cn(!visible && 'h-0')}>
        <th className={cn('w-9', cell)}><span className="sr-only">선택</span></th>
        <SortableTh className={cn('w-9', cell)} head={sortable} sortKey="status" label="상태" srOnlyLabel>
          <span className="sr-only">상태</span>
        </SortableTh>
        {columnHeadCells(columns.left, { thClass: cell, hideLabel: !visible, headSort: sortable })}
        {/* 보이는 머리에선 「ID」 글자를 행의 키 글자(유형 아이콘 뒤)에 맞춘다(WP-919). */}
        <th className={cn('w-28', cell, visible && LIST_ID_HEAD_INDENT_CLASS)}><span className={cn(!visible && 'sr-only')}>ID</span></th>
        <th className={cell}><span className={cn(!visible && 'sr-only')}>제목</span></th>
        {columnHeadCells(columns.right, { thClass: cell, hideLabel: !visible, headSort: sortable })}
        <th className={cn('w-8', cell)}><span className="sr-only">작업</span></th>
      </tr>
    </thead>
  );
}

/** 구간 행 로딩 스켈레톤 — 구간 본문과 목록 전체 스켈레톤(IssueCycleListSkeleton)이 같은 모양을 쓴다. */
export function CycleSectionSkeletonRows() {
  return <TableSkeletonRows columns={4} rows={3} widths={['w-4', 'w-12', 'w-full', 'w-6']} />;
}

/** 펼친 구간의 초점 복귀용 상태 — 상세를 닫고 돌아온 목록이 열었던 행을 기다리거나 이어 받는 데 쓴다(WP-3283). */
export interface CycleSectionReturnState extends ReturnPager {
  /** 재조회·이어 받기까지 끝난 확정 결과인가. */
  settled: boolean;
}

export function IssueCycleSection({
  def,
  expanded,
  onToggleExpanded,
  projectKey,
  filters,
  hasActiveFilters,
  progress,
  now,
  selected,
  onToggleSelect,
  canDrag = false,
  onLongPress,
  onOpenMenu,
  menuIssueNumber = null,
  selectionMode = false,
  hideEpic = false,
  autoLoadMore = true,
  columns,
  onVisibleNumbers,
  onReturnState,
}: {
  def: CycleSectionDef;
  expanded: boolean;
  onToggleExpanded: (key: string) => void;
  projectKey: string;
  /** 사용자 필터(URL) — 구간 조건은 이 안에서 덧붙인다. */
  filters: IssueFilters;
  /** 사용자 필터가 걸려 있는지 — 빈 구간 문구를 "조건에 맞는 이슈 없음"으로 바꾼다. */
  hasActiveFilters: boolean;
  progress: CycleProgress | undefined;
  /** 남은 일수 기준 시각 — 목록이 한 번 정해 모든 구간이 같은 날짜로 계산하게 한다. */
  now: Date;
  selected: Set<number>;
  onToggleSelect: (number: number) => void;
  /** 프로젝트 멤버만 행을 끌 수 있다(에픽 패널·다른 사이클 구간으로). */
  canDrag?: boolean;
  /** 모바일 길게 누르기 액션(IssueCycleGroupedList 가 시트를 소유) — 없으면 비활성. */
  onLongPress?: (issue: IssueResponse) => void;
  /** 「⋯」·우클릭 행 메뉴(WP-273) — 목록이 메뉴를 소유한다. */
  onOpenMenu?: OpenRowMenu;
  /** 데스크톱 메뉴가 열린 이슈 번호 — 그 행을 강조한다. */
  menuIssueNumber?: number | null;
  selectionMode?: boolean;
  /** 특정 에픽 필터 중 — 행의 에픽 표시 생략(WP-194). */
  hideEpic?: boolean;
  /**
   * 구간 끝에서 다음 페이지를 자동으로 불러올지(WP-876). 마지막 구간만 true — 위 구간이 스크롤로 자라면
   * 이미 보이는 아래 구간 앞에 행이 끼어들어 순서가 섞이므로, 그 위 구간은 「더 보기」를 눌러야 불러온다.
   */
  autoLoadMore?: boolean;
  /** 선택 열 정의(WP-270) — 목록(IssueCycleGroupedList)이 한 번 만들어 모든 구간이 같은 열·폭을 쓴다. */
  columns: ColumnDefs;
  /** 이 구간이 화면에 그리는 이슈 번호(위→아래 순서)를 알린다 — 접힌 구간은 빈 배열. 고른 이슈를 화면 순서로 내보내려는 목록이 쓴다(WP-2313). */
  onVisibleNumbers?: (sectionKey: string, numbers: number[]) => void;
  /** 초점 복귀용 상태를 알린다 — 접히거나 사라지면 null. */
  onReturnState?: (sectionKey: string, state: CycleSectionReturnState | null) => void;
}) {
  const bodyId = useId();
  // 모바일은 @container·가로 스크롤이 없어 헤더·「더 보기」에 sticky/cqw 폭을 주지 않는다(sectionVisible 주석 참고).
  const isMobile = useIsMobile();
  const cycle = def.kind === 'cycle' ? def.cycle : null;
  const sectionFilters = useMemo(
    () => (cycle ? cycleSectionFilters(filters, cycle.id) : backlogSectionFilters(filters)),
    [filters, cycle],
  );
  const query = useCycleSectionIssues(projectKey, sectionFilters, expanded);
  const items = useMemo(
    () => query?.data?.pages.flatMap((p) => p.items ?? []).filter((x) => x != null) ?? [],
    [query?.data],
  );

  // 하위 태스크 묶기(WP-2652) — 같은 구간의 하위를 상위 바로 아래에 들여쓰려면 구간 이슈를 전부 받아야 한다(상위가 뒤 페이지에 있을 수 있음).
  // 묶기를 끄는 경우(평면 폴백):
  //  - 「하위 태스크 표시」를 끈 목록(하위가 응답에 없음)
  //  - 큰 구간 — 받기 전에 총건수(첫 페이지 뒤 useIssueTotal)가 TREE_MAX_ITEMS 를 넘으면 자동 받기 없이 바로 평면 + 「더 보기」, 그리고 받다가 그 상한에 닿아도 평면
  //  - 받아도 늘지 않는 빈 페이지·같은 cursor 반복·자동 받기 쪽수 초과(서버 이상 방어)
  //  - 트리로 자리 잡기 전에 다음 페이지 오류(받은 만큼 평면 + 다시 시도). 자리 잡은 뒤의 오류는 트리를 그대로 두고 푸터의 다시 시도만 보인다.
  // 위 포기 사유(상한·정지·총건수 초과)는 그 쿼리 키(treeKey)가 이어지는 동안 고정한다 — 마지막 페이지를 받아 hasNextPage 가 꺼져도 평면 행이 트리로 한꺼번에 재배열되지 않게.
  // 폴백이면 지금까지의 평면 행 + 기존 푸터 그대로다.
  // 하위가 응답에 실제로 포함되는 조건(sectionFilters 기준)일 때만 묶는다 — 「하위 태스크 표시」 끔, 최상위만(topLevel)·SUBTASK 제외 유형 필터는
  // 하위가 응답에 없어 묶을 것이 없으니 전량 받기 없이 평면 + 「더 보기」로 둔다. 에픽 필터(parent=N&descendants=true)는 스토리와 그 하위가 함께 오므로 묶는다.
  const treeWanted = expanded && !filters.subtasksOff && !sectionFilters.topLevel && !sectionFilters.excludeSubtasks;
  const nextPageFailed = !!query?.isFetchNextPageError;
  // 필터를 바꾼 직후엔 items·hasNextPage 가 앞 필터의 placeholder 데이터다 — 그 값으로 상한·정지·총건수 초과를 판단하거나 포기 키를 박지 않고(새 결과가 오면 다시 판단), 이어 받기도 하지 않는다.
  const placeholder = !!query?.isPlaceholderData;
  const hasNext = !!query?.hasNextPage && !placeholder;
  const pages = query?.data?.pages;

  // 첫 받기 상태 — 첫 받기가 끝나기 전에만 스켈레톤을 보인다(행을 그리면 상위가 나중에 도착해 순서가 튄다).
  // 트리를 한 번 그린 뒤 재조회(무효화)로 다시 이어 받게 돼도 이미 그린 행을 스켈레톤으로 되돌리지 않고, 현재 items 로 트리를 그리며 조용히 이어 받는다.
  // 접으면(treeKey=null)·필터가 바뀌면(키 변경) 첫 받기·포기 상태를 모두 되돌린다.
  const treeKey = expanded ? JSON.stringify(cycleSectionQueryKey(projectKey, sectionFilters)) : null;
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const [giveUpKey, setGiveUpKey] = useState<string | null>(null);
  const settled = treeKey !== null && settledKey === treeKey;

  const capped = hasNext && items.length >= TREE_MAX_ITEMS;
  const stalled =
    hasNext &&
    !!pages &&
    (pages.length > TREE_MAX_PAGES ||
      (pages.at(-1)?.items ?? []).length === 0 ||
      // 같은 cursor 가 또 오면 더 받아도 같은 페이지다.
      (pages.at(-1)?.nextCursor != null && pages.slice(0, -1).some((p) => p.nextCursor === pages.at(-1)?.nextCursor)));
  const failedBeforeSettle = nextPageFailed && !settled;
  const eligible = treeWanted && giveUpKey !== treeKey && !capped && !stalled && !failedBeforeSettle;

  // 총건수 — 첫 페이지만 받은 상태에서 큰 구간인지 가른다(자동 받기 전). 묶기를 하게 되면(모으는 중) 끄고, 평면이면 기존대로 「더 보기」 문구·백로그 건수용.
  const needProbe = eligible && hasNext && pages?.length === 1;
  // 백로그(!cycle)는 묶는 중에도 총건수를 유지한다 — 헤더 건수가 「50건+ → 100건+」로 오르지 않고 첫 페이지 뒤 바로 정확하게.
  const totalQuery = useIssueTotal(
    projectKey,
    sectionFilters,
    needProbe || (!!query?.hasNextPage && (!autoLoadMore || !cycle) && (!eligible || !cycle)),
    needProbe,
  );
  // 캐시에 남은 옛 총건수(예: 예전에 600건이었던 구간)로 판정하지 않고, 첫 페이지 뒤 새로 받은 값만 쓴다 — 받는 동안은 기다린다.
  const totalFresh = totalQuery.data != null && !totalQuery.isFetching;
  // 새로 받은 총건수는 쿼리 키(treeKey)별로 기억한다 — 여러 페이지가 캐시된 채 되살아나면 첫 페이지만 받은 상태(needProbe)를 거치지 않아
  // 총건수를 새로 받지 않으므로, 캐시에 남은 옛 값을 overTotal 판정에 쓰지 않게 이 키에서 받은 값만 쓴다.
  const [freshTotal, setFreshTotal] = useState<{ key: string; n: number } | null>(null);
  // 한 번에 계산해 한 번만 보정한다 — 키가 막 바뀐 렌더에서 「새로 받은 값 저장」과 「옛 키 비우기」가 잇달아 서로 덮지 않게.
  // 접거나 키가 바뀔 때마다 기억을 비운다 — 필터를 바꿨다 돌아와도 옛 값이 아니라 그때 새로 받은 값으로 판정하게.
  const nextFreshTotal =
    needProbe && totalFresh && treeKey !== null
      ? freshTotal?.key === treeKey && freshTotal.n === totalQuery.data
        ? freshTotal
        : { key: treeKey, n: totalQuery.data ?? 0 }
      : freshTotal?.key === treeKey
        ? freshTotal
        : null;
  if (nextFreshTotal !== freshTotal) setFreshTotal(nextFreshTotal);
  const overTotal = eligible && freshTotal?.key === treeKey && freshTotal.n > TREE_MAX_ITEMS;
  const awaitingTotal = needProbe && (totalQuery.isPending || totalQuery.isFetching);

  const giveUp = capped || stalled || overTotal;
  // 키가 바뀌면(접힘 포함) 다른 키의 포기 기록은 비우고, 이 키가 포기 조건이면 박는다 — 필터를 왕복해도 옛 기록이 되살아나지 않게.
  const nextGiveUpKey = treeKey !== null && giveUp ? treeKey : giveUpKey === treeKey ? giveUpKey : null;
  if (nextGiveUpKey !== giveUpKey) {
    // 렌더 중 상태 보정(이전 값과 비교하는 정식 패턴) — 한 박자 늦으면 평면→트리 깜빡임이 생긴다.
    setGiveUpKey(nextGiveUpKey);
  }
  const flat = !treeWanted || giveUp || giveUpKey === treeKey || failedBeforeSettle;
  // 이어 받는 중 — 다음 페이지가 남았고 묶기를 포기하지 않았다. 푸터(「더 보기」)는 이동안 숨긴다. 오류 때는 푸터의 다시 시도가 보여야 하므로 뺀다.
  const collecting = !flat && !!query && hasNext && !nextPageFailed;

  const ready = !!query && !query.isLoading && !query.isPlaceholderData && !collecting && !flat;
  const nextSettledKey = treeKey !== null && ready ? treeKey : settledKey === treeKey ? settledKey : null;
  if (nextSettledKey !== settledKey) {
    setSettledKey(nextSettledKey);
  }
  const gathering = collecting && !settled;

  // 다음 페이지 자동 이어 받기 — 총건수를 기다리지 않고, 한 번에 한 페이지만(받는 중·재조회 중 중복 호출 금지), 재조회를 취소하지 않는다(cancelRefetch: false).
  // 오류가 나면 collecting 이 꺼져 멈추므로 실패 요청을 무한 반복하지 않는다. 재시도는 푸터 버튼이 맡고, 성공하면 다시 이어 받아 트리로 돌아온다.
  const fetchNextPage = query?.fetchNextPage;
  const fetchBusy = !!query?.isFetching;
  const autoFetch = collecting && !awaitingTotal;
  useEffect(() => {
    if (autoFetch && !fetchBusy) void fetchNextPage?.({ cancelRefetch: false });
  }, [autoFetch, fetchBusy, fetchNextPage, items.length]);

  // 그릴 행 — 묶음이면 상위 아래 하위 순서, 폴백이면 받은 순서 그대로.
  const rows = useMemo<IssueTreeRow[]>(
    () => (flat ? items.map((issue) => ({ issue, treeChild: false })) : buildIssueTreeRows(items)),
    [flat, items],
  );

  // 화면에 그려지는 번호를 위로 알린다(WP-2313) — 접히면 비우고, 사라질 때도 비운다. 전량 받는 중엔 행이 없으니 빈 배열.
  const defKey = def.key;
  useEffect(() => {
    onVisibleNumbers?.(defKey, expanded && !gathering ? rows.map((r) => r.issue.number) : []);
    return () => onVisibleNumbers?.(defKey, []);
  }, [onVisibleNumbers, defKey, expanded, gathering, rows]);

  // 초점 복귀용 상태(WP-3283) — 값이 바뀔 때만 새 객체를 만들어 목록이 되풀이해 다시 그려지지 않게 한다.
  // 첫 조회 실패(받는 중이 아님)도 확정이다 — 미확정으로 두면 목록 어디에도 초점을 주지 못한다. 실패하면 hasNext 가 없어 collecting 은 꺼진다.
  const returnSettled = (!!query?.data || !!query?.isError) && !fetchBusy && !placeholder && !collecting;
  // 묶기용 자동 이어 받기 중에는 그쪽에 맡긴다.
  const canLoadMore = hasNext && !collecting;
  const loadedCount = items.length;
  const returnState = useMemo<CycleSectionReturnState | null>(
    () =>
      expanded
        ? {
            settled: returnSettled,
            ...toReturnPager(loadedCount, canLoadMore, fetchNextPage),
          }
        : null,
    [expanded, returnSettled, loadedCount, canLoadMore, fetchNextPage],
  );
  useEffect(() => {
    onReturnState?.(defKey, returnState);
    return () => onReturnState?.(defKey, null);
  }, [onReturnState, defKey, returnState]);

  const active = cycle?.status === 'ACTIVE';
  const title = cycle ? cycle.name : '백로그';
  // 남은 일수는 진행 중 사이클에만 의미가 있다(예정·완료는 기간만).
  const remaining = active && cycle ? remainingLabel(cycle.endDate, now) : null;
  // 드래그 이동(#881) — 구간 전체(헤더 포함, 접혀도)가 드롭 대상. 구간 식별 + 이 구간 검색 캐시 키를 실어
  // 행(출발)과 구간(도착)이 같은 정보로 낙관적 이동을 한다. 완료 사이클(사이클 필터로만 보임)은 드롭 불가.
  const sectionRef = useMemo<CycleSectionRef>(
    () => ({
      cycle: cycle ? { id: cycle.id, name: cycle.name, status: cycle.status } : null,
      queryKey: cycleSectionQueryKey(projectKey, sectionFilters),
      // 종료 이슈 숨김 여부는 백로그로 보낼 때의 안내에만 쓴다.
      hidesClosed: !cycle && !!sectionFilters.hideInactiveClosed,
    }),
    [cycle, projectKey, sectionFilters],
  );
  const dropDisabled = cycle?.status === 'COMPLETED';
  const { setNodeRef, isOver, active: dragging } = useDroppable({
    id: cycleSectionDropId(def.key),
    data: { cycleSection: sectionRef, keyboardExactOnly: true } satisfies CycleDropData,
    disabled: dropDisabled,
  });
  // 드래그 중인 행이 사이클 구간 출신일 때만 반응 — 보드 카드·평면 목록 행은 출발 구간을 몰라 이동할 수 없다.
  const dragFrom = (dragging?.data.current as IssueDragData | undefined)?.cycleSection;
  const fromHere = dragFrom != null && sameCycleSection(dragFrom, sectionRef);
  const dropTarget = isOver && !!dragFrom && !fromHere;
  const blocked = !!dragFrom && dropDisabled;
  // 백로그 헤더 건수 — 로드된 행 수이고, 다음 페이지가 남았으면 "+" 로 하한임을 알린다.
  // 사이클 구간은 건수 대신 진행률을 보인다 — 행은 에픽을 뺀 범위(하위 태스크는 「하위 태스크 표시」를 끌 때만 뺀다)라 progress(전체 기준)와 숫자가 어긋날 수 있기 때문.
  // 다음 페이지가 남았으면 같은 필터의 전체 수를 따로 센다(WP-1231) — 「더 보기」에 「전체 N건 중 M건 표시」, 백로그 헤더에 정확한 건수.
  // 모두 불러왔으면 행 수가 곧 전체라, 자동 로드 사이클 구간은 수를 보일 곳이 없어 요청하지 않는다.
  // 총계와 행은 따로 받아 잠깐 어긋날 수 있어(낙관적 이동·SSE) 불러온 행 수보다 작게 보이지 않게 한다.
  const total = totalQuery.data != null ? Math.max(totalQuery.data, items.length) : undefined;
  const backlogCount =
    !cycle && query?.data
      ? `${query.hasNextPage ? (total ?? `${items.length}+`) : items.length}건`
      : null;
  const moreHint = query?.hasNextPage
    ? total != null
      ? `전체 ${total}건 중 ${items.length}건 표시`
      : `${items.length}건 표시 중`
    : undefined;

  const emptyText = sectionEmptyText(hasActiveFilters, cycle !== null, progress?.total ?? 0, !!filters.subtasksOff, !!filters.showAllClosed);

  const hasPeriod = !!cycle && !!(cycle.startDate || cycle.endDate);

  return (
    <section
      ref={setNodeRef}
      data-testid={`list-cycle-section-${def.key}`}
      // 묶음 표식 — 상세에서 돌아올 때 열었던 구간의 행을 다시 찾는다(WP-3283).
      data-row-group={def.key}
      data-drop-target={dropTarget ? 'true' : undefined}
      data-drop-blocked={blocked ? 'true' : undefined}
      data-active={active ? 'true' : undefined}
      data-expanded={expanded ? 'true' : 'false'}
      aria-label={title}
      // 모든 구간이 같은 테두리·왼쪽 여백(pl-3)을 가져 컬럼이 어긋나지 않는다. 진행 중 강조선은 그 여백 위에 겹쳐 그리는
      // before: 오버레이라 레이아웃에 영향이 없다(border-l-4 를 쓰면 진행 중 구간만 컬럼이 밀린다).
      className={cn(
        // overflow-clip(hidden 아님) — hidden 은 구간을 스크롤 컨테이너로 만들어 안쪽 sticky left(헤더 등)가 바깥 슬롯 가로 스크롤에 붙지 못한다.
        'relative min-w-0 overflow-clip rounded-md border pl-3 transition-colors',
        // z-10 — 진행 중 강조선이 sticky(=위치 지정)로 바뀐 헤더 배경 아래로 가려지지 않게.
        active && "before:absolute before:inset-y-0 before:left-0 before:z-10 before:w-1 before:bg-primary before:content-['']",
        // 드롭 대상 강조 — 구간 전체 테두리+틴트(ring-inset 은 레이아웃을 밀지 않는다).
        dropTarget && 'bg-primary/10 ring-2 ring-primary ring-inset',
        blocked && 'opacity-50',
      )}
    >
      {/* 헤더 — 기존 그룹 헤더(bg-muted/40)와 같은 톤, 진행 중만 옅은 primary 틴트로 강조. -ml-3 pl-3 로 배경을 왼쪽 여백까지 채운다. */}
      <div
        className={cn(
          '-ml-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 pl-3 pr-3',
          // 데스크톱만 sticky left-0 + 보이는 폭(100cqw − 테두리) — 열이 많아 목록이 가로 스크롤돼도 이름·기간·진행률이 화면 안에 남는다(WP-270).
          // 모바일엔 @container 가 없어 cqw 가 뷰포트 폭이 되므로 쓰지 않는다(헤더가 구간보다 넓어져 잘림).
          !isMobile && 'sticky left-0 w-[calc(100cqw_-_2px)]',
          active ? 'bg-primary/5 dark:bg-primary/10' : 'bg-muted/40',
        )}
        data-testid={`list-cycle-header-${def.key}`}
      >
        <div className="flex min-w-0 flex-[1_1_12rem] items-center">
          {/* 행 체크박스 컬럼(w-9)과 같은 폭의 빈 슬롯 — 제목을 행 제목 열에 맞춘다. 구간(사이클)은 이슈가 아니므로
              행과 같은 체크박스를 두지 않는다(이슈 선택으로 오인). */}
          <span className="w-9 shrink-0" aria-hidden="true" />
          <button
            type="button"
            onClick={() => onToggleExpanded(def.key)}
            aria-expanded={expanded}
            // 접힌 동안엔 본문이 렌더되지 않으므로 존재하지 않는 id 를 가리키지 않게 뺀다.
            aria-controls={expanded ? bodyId : undefined}
            data-testid={`list-cycle-toggle-${def.key}`}
            className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              className={cn(
                'size-4 shrink-0 text-muted-foreground transition-transform',
                expanded && 'rotate-90',
              )}
              aria-hidden="true"
            />
            <span className="min-w-0 truncate text-sm font-semibold" title={title}>
              {title}
            </span>
            {cycle && (
              <StatusBadge
                type={CYCLE_STATUS_BADGE_TYPE[cycle.status] ?? 'unknown'}
                className="shrink-0"
                data-testid={`list-cycle-badge-${def.key}`}
              >
                {active && <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />}
                {CYCLE_STATUS_LABEL[cycle.status] ?? cycle.status}
              </StatusBadge>
            )}
            {backlogCount && (
              <span
                className="shrink-0 text-xs text-muted-foreground tabular-nums"
                data-testid={`list-cycle-count-${def.key}`}
              >
                {backlogCount}
              </span>
            )}
            {/* 드롭 안내 — 이름 바로 뒤(토글 안). 헤더 오른쪽 끝에 두면 드래그 중 떠 있는 에픽 패널에 가려진다.
                스크린리더는 DndContext 안내 문구가 대상을 읽어 주므로 여기선 숨긴다. */}
            {dropTarget && (
              <span
                aria-hidden="true"
                className="shrink-0 text-xs font-medium text-primary"
                data-testid={`list-cycle-drop-hint-${def.key}`}
              >
                여기에 놓아 이동
              </span>
            )}
            {blocked && (
              <span
                aria-hidden="true"
                className="shrink-0 text-xs text-destructive"
                data-testid={`list-cycle-drop-blocked-${def.key}`}
              >
                완료된 사이클에는 놓을 수 없음
              </span>
            )}
          </button>
        </div>
        {/* 메타(기간·남은 일수·진행률) — 한 줄. 좁은 화면에선 이름 아래 줄로 내려가며 제목 첫 글자에 맞춰 들여쓴다
            (체크박스 슬롯 w-9 + chevron 1rem + gap 0.5rem = 3.75rem). 기간은 짧은 표기(M/D)로 줄여 한 줄에 담는다. */}
        {cycle && (
          <div className="flex min-w-0 items-center gap-x-3 pl-[3.75rem] text-xs text-muted-foreground sm:pl-0">
            {hasPeriod && (
              <>
                <span className="tabular-nums sm:hidden">
                  {shortDate(cycle.startDate)} ~ {shortDate(cycle.endDate)}
                </span>
                <span className="hidden tabular-nums sm:inline" data-testid={`list-cycle-period-${def.key}`}>
                  {cycle.startDate ?? '—'} ~ {cycle.endDate ?? '—'}
                </span>
              </>
            )}
            {remaining && (
              <span
                data-testid={`list-cycle-remaining-${def.key}`}
                aria-label={remaining.ariaLabel}
                className={cn(
                  'shrink-0 font-medium tabular-nums',
                  remaining.overdue ? 'text-destructive' : 'text-primary',
                )}
              >
                {remaining.text}
              </span>
            )}
            <CycleProgressBar
              compact
              progress={progress ?? emptyCycleProgress(cycle.id)}
            />
          </div>
        )}
        {/* 목표 — 넓은 화면에서만(좁은 화면은 헤더를 두 줄로 유지). 제목 첫 글자에 맞춰 들여쓴다. */}
        {cycle?.goal && (
          <p
            className="hidden w-full truncate pl-[3.75rem] text-xs text-muted-foreground sm:block"
            title={cycle.goal}
            data-testid={`list-cycle-goal-${def.key}`}
          >
            {cycle.goal}
          </p>
        )}
      </div>

      {expanded && (
        <div id={bodyId} className="border-t" data-testid={`list-cycle-body-${def.key}`}>
          <SectionBody
            query={query}
            rows={rows}
            gathering={gathering}
            emptyText={emptyText}
            testKey={def.key}
            projectKey={projectKey}
            selected={selected}
            onToggleSelect={onToggleSelect}
            canDrag={canDrag}
            onLongPress={onLongPress}
            onOpenMenu={onOpenMenu}
            menuIssueNumber={menuIssueNumber}
            selectionMode={selectionMode}
            hideEpic={hideEpic}
            columns={columns}
            // 완료 사이클 구간의 행은 사이클 이동에서 뺀다 — 끝난 스프린트 이력을 드래그 한 번으로 바꾸고, 되돌리기(완료 사이클
            // 재연결)도 서버가 거부해 복구할 수 없다. 에픽 패널로 끄는 것은 그대로 허용.
            cycleSection={dropDisabled ? undefined : sectionRef}
          />
          {/* 구간 끝 — 마지막 구간은 자동 로드, 그 위 구간은 「더 보기」 버튼. 다음 페이지 실패 시 다시 시도(공용 LoadMoreFooter, WP-183) */}
          {query && !collecting && (
            <LoadMoreFooter
              query={query}
              manualLabel={autoLoadMore ? undefined : '이 구간 이슈 더 보기'}
              manualHint={moreHint}
              className={cn('px-3 py-2', sectionVisible(isMobile))}
              data-testid={`list-cycle-more-${def.key}`}
            />
          )}
        </div>
      )}
    </section>
  );
}

// 빈 구간 문구 — 필터가 걸려 비었으면 그 사실이 가장 정확하다. 필터 없이 사이클 행이 0인데 진행률엔 이슈가 있으면
// 하위 이슈만 있다는 뜻이라 알려 0행과 진행률의 모순을 풀어준다.
// 백로그 = 진행 중·예정 사이클 밖(완료 사이클에만 남은 이슈 포함) — 문구도 "사이클에 넣지 않은" 이 아니라 그 정의대로.
function sectionEmptyText(
  hasActiveFilters: boolean,
  isCycle: boolean,
  progressTotal: number,
  subtasksOff: boolean,
  showAllClosed: boolean,
): string {
  if (hasActiveFilters) return '조건에 맞는 이슈가 없습니다';
  // 「하위 태스크 표시」를 끈 채면 하위 태스크만 남은 구간도 비어 보인다 — 끈 사실을 알려 켜게 한다(WP-2346 리뷰 후속).
  if (subtasksOff) return '표시할 이슈가 없습니다 (「하위 태스크 표시」가 꺼져 있습니다)';
  // 「완료 모두 보기」(closed=all)는 필터가 아니라 보기 옵션이라 이 분기까지 온다 — 끝난 이슈도 보이는 상태이므로 「미완료」 문구가 맞지 않는다(WP-2457 리뷰 후속).
  if (!isCycle) return showAllClosed ? '진행 중·예정 사이클에 없는 이슈가 없습니다' : '진행 중·예정 사이클에 없는 미완료 이슈가 없습니다';
  if (progressTotal > 0) return `표시할 상위 작업이 없습니다 (하위 이슈 ${progressTotal}건 포함)`;
  return '이 사이클에 배정된 작업이 없습니다';
}

// 구간 본문 — 로딩 스켈레톤 / 오류(다시 시도) / 빈 문구 / 이슈 테이블.
function SectionBody({
  query,
  rows,
  gathering,
  emptyText,
  testKey,
  projectKey,
  selected,
  onToggleSelect,
  canDrag,
  onLongPress,
  onOpenMenu,
  menuIssueNumber,
  selectionMode,
  hideEpic,
  cycleSection,
  columns,
}: {
  query: ReturnType<typeof useCycleSectionIssues>;
  /** 그릴 행(묶음이면 상위 아래 하위 순서). */
  rows: IssueTreeRow[];
  /** 전량을 받는 중 — 행 대신 스켈레톤. */
  gathering: boolean;
  emptyText: string;
  testKey: string;
  projectKey: string;
  selected: Set<number>;
  onToggleSelect: (number: number) => void;
  canDrag: boolean;
  onLongPress?: (issue: IssueResponse) => void;
  onOpenMenu?: OpenRowMenu;
  menuIssueNumber: number | null;
  selectionMode: boolean;
  hideEpic: boolean;
  /** 이 구간 — 행 드래그 데이터의 출발 구간(사이클 이동 from). 없으면 사이클 이동 불가(완료 구간). */
  cycleSection: CycleSectionRef | undefined;
  columns: ColumnDefs;
}) {
  const isMobile = useIsMobile();
  // 첫 페이지 실패만 오류 화면 — 다음 페이지 실패는 받은 행을 두고 LoadMoreFooter 가 다시 시도를 보인다(WP-183).
  // 스켈레톤보다 먼저 failedWithoutData 로 본다 — 다시 부르는 동안에도 안내를 두어 키보드 초점을 지키고,
  // 성공하면 공용 안내가 불러온 행으로 초점을 옮긴다(WP-893). 구간 안 한 줄이라 배너 모양.
  if (query && failedWithoutData(query)) {
    return (
      <LoadErrorState
        variant="banner"
        title="이슈를 불러오지 못했습니다."
        queries={[query]}
        testId={`list-cycle-error-${testKey}`}
        className={sectionVisible(isMobile)}
      />
    );
  }
  if (!query || query.isLoading || gathering) {
    return (
      <table className="w-full" aria-busy="true" aria-label="이슈 불러오는 중">
        <tbody>
          <CycleSectionSkeletonRows />
        </tbody>
      </table>
    );
  }
  if (rows.length === 0) {
    return (
      <p className={cn('px-3 py-3 text-sm text-muted-foreground', sectionVisible(isMobile))} data-testid={`list-cycle-empty-${testKey}`}>
        {emptyText}
      </p>
    );
  }
  return (
    // table-fixed — 긴 제목이 표 폭을 밀어내지 않고 말줄임되며, 구간마다 컬럼 폭이 같아 정렬이 맞는다.
    <table className="w-full table-fixed text-sm">
      {/* 모바일 행은 컬럼 없는 한 칸(colSpan) 블록이라 컬럼 헤더를 두지 않는다(WP-194). */}
      {!isMobile && <CycleSectionColumnHead columns={columns} />}
      <tbody className="[&>tr:last-child]:border-b-0">
        {rows.map(({ issue: it, treeChild }) => (
          <IssueRow
            key={it.id}
            issue={it}
            treeChild={treeChild}
            projectKey={projectKey}
            selected={selected.has(it.number)}
            onToggleSelect={onToggleSelect}
            canDrag={canDrag}
            onLongPress={onLongPress}
            onOpenMenu={onOpenMenu}
            menuOpen={menuIssueNumber === it.number}
            selectionMode={selectionMode}
            hideEpic={hideEpic}
            // 한 이슈가 여러 사이클 구간에 동시에 보일 수 있어(M:N) 구간 키로 드래그 id 를 구분한다.
            dragScope={testKey}
            cycleSection={cycleSection}
            columns={columns}
          />
        ))}
      </tbody>
    </table>
  );
}
