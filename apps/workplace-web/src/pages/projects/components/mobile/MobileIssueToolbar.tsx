// 모바일 이슈 목록 한 줄 툴바(WP-194) — 데스크톱 ViewChipBar+IssueFilterBar(4줄로 꺾여 화면 40%)를 대체.
// 맨 위: 늘 보이는 키워드 칸(제목·키, WP-1355). 그 아래 가로 스크롤 칩 [뷰 ▾][◆ 에픽][그룹: X][⇅ 정렬] (오른쪽 페이드), 오른쪽 고정: 목록/보드 토글.
// 그 아래 두 번째 줄 = 빠른 필터 칩 줄(WP-1020, MobileQuickFilterRow) — 예전 툴바의 「필터 N」 칩·필터 시트를 대신한다.
// 검색 모드(🔍·취소·점)는 없앴다 — 키워드는 늘 보이고 입력은 300ms 뒤 URL q 에 반영된다.
// 개인 프로젝트(WP-221)는 options(데스크톱 IssueFilterBar 와 같은 IssueFilterBarOptions)·showViewChip=false 로 재사용한다.
import { ChevronDown, LayoutGrid, List } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { FilterLine } from '@/components/filter/FilterLine';
import { MobilePickerSheet } from '@/components/mobile/MobilePickerSheet';
import { FilterInput } from '@/components/ui/filter-input';
import { cn, euroRo } from '@/lib/utils';

import { ISSUE_GROUP_BY_LABEL } from '../../../../lib/issueGrouping';
import type { IssueGroupBy } from '../../../../types/issue';
import { type IssueFilterBarOptions, type IssueFilterControls, useIssueFilterControls } from '../../hooks/useIssueFilterControls';
import { type SavedViewState, useSavedViewState } from '../../hooks/useSavedViewState';
import { IssueConditionChips } from '../IssueConditionChips';
import { HIDE_SCROLLBAR, MOBILE_CHIP } from './chipStyles';
import { MobileQuickFilterRow } from './MobileQuickFilterRow';
import { MobileSortChip } from './MobileSortSheet';
import { MobileViewSheet } from './MobileViewSheet';

type ToolbarProps = {
  projectKey: string;
  epicSlot?: ReactNode;
  /** 필터·그룹 옵션과 목록 토글 라벨·아이콘 — 데스크톱 IssueFilterBar 와 같은 객체(개인 = PERSONAL_FILTER_OPTIONS). 기본 = 팀 동작. */
  options?: IssueFilterBarOptions;
  /** 저장 뷰 칩 노출 — 저장 뷰가 없는 개인 프로젝트는 false(WP-221). */
  showViewChip?: boolean;
};

export function MobileIssueToolbar({ showViewChip = true, ...props }: ToolbarProps) {
  return showViewChip ? <TeamToolbar {...props} /> : <ToolbarBody {...props} />;
}

// 저장 뷰 상태(useSavedViewState)는 팀 툴바만 쓰므로 이 래퍼에서 호출해 본문(ToolbarBody)에 sv 로 넘긴다 — 뷰 칩·뷰 시트가 같은 상태를 본다.
// 개인(showViewChip=false)은 이 래퍼를 거치지 않아 저장 뷰 조회도 없다(WP-221).
function TeamToolbar(props: Omit<ToolbarProps, 'showViewChip'>) {
  const sv = useSavedViewState(props.projectKey);
  return <ToolbarBody {...props} sv={sv} />;
}

function ToolbarBody({
  projectKey,
  epicSlot,
  options,
  sv,
}: Omit<ToolbarProps, 'showViewChip'> & { sv?: SavedViewState }) {
  const c = useIssueFilterControls(projectKey, options);
  const [groupOpen, setGroupOpen] = useState(false);
  // 목록 쪽 토글 — 팀 = 「목록」(List), 개인 = 「체크리스트」(ListChecks). 데스크톱 listLabel 기본 '리스트' 와 달리 options.listLabel 이 없으면 모바일 문구는 기존 「목록」.
  const listLabel = options?.listLabel ?? '목록';
  const ListIcon = options?.listIcon ?? List;
  const groupLabel = c.groupBy ? ISSUE_GROUP_BY_LABEL[c.groupBy] : '없음';

  return (
    <div>
      {/* 키워드 칸 — 늘 보인다(WP-1355). 입력 testid 는 예전 검색 입력 것을 이어 쓴다. */}
      <FilterLine
        keyword={
          <FilterInput
            value={c.qDraft}
            onChange={c.setQDraft}
            placeholder="제목·키"
            aria-label="이슈 필터: 제목·키"
            inputTestId="mobile-search-input"
          />
        }
      />
      <div className="flex h-12 items-center gap-1" data-testid="mobile-issue-toolbar">
        {/* 칩 줄 — 넘치면 가로 스크롤, 오른쪽 끝 페이드로 더 있음을 알린다. */}
        <div className="relative min-w-0 flex-1">
          <div className={cn('flex items-center gap-1.5 overflow-x-auto py-2 pr-6', HIDE_SCROLLBAR)}>
            {/* 저장 뷰 칩 — sv 를 받은 팀 툴바만. */}
            {sv && <MobileViewChip projectKey={projectKey} controls={c} sv={sv} />}
            {epicSlot}
            <button type="button" className={MOBILE_CHIP} onClick={() => setGroupOpen(true)} data-testid="mobile-chip-group">
              그룹: {groupLabel}
            </button>
            {/* 정렬(WP-1238) — 데스크톱 정렬 칩과 같은 URL 값. 개인 화면(checklist 순서)은 options.showSort=false 로 숨긴다. */}
            {c.showSort && <MobileSortChip
                sort={c.sort}
                onChange={c.setSort}
                closedLast={c.closedLast}
                subtasks={c.subtasks}
              />}
            {/* 조건 칩(오래 멈춤·기다리는 중·마감 기간, WP-1478) — 개요 링크로 온 조건을 보이고 × 로 푼다. */}
            <IssueConditionChips chips={c.conditionChips} onRemove={c.removeCondition} variant="mobile" />
          </div>
          <div className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-background" aria-hidden="true" />
        </div>
        <button
          type="button"
          onClick={() => c.setView(c.view === 'list' ? 'board' : 'list')}
          aria-label={c.view === 'list' ? '보드로 전환' : `${listLabel}${euroRo(listLabel)} 전환`}
          data-testid="mobile-view-toggle"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground"
        >
          {/* 현재 뷰 아이콘 1개 — 누르면 다른 뷰로 */}
          {c.view === 'list' ? <ListIcon className="size-5" /> : <LayoutGrid className="size-5" />}
        </button>

        <MobilePickerSheet
          open={groupOpen}
          onClose={() => setGroupOpen(false)}
          title="그룹 기준"
          testId="mobile-group-sheet"
          options={c.visibleGroupOptions.map((o) => ({ value: o.value ?? 'none', label: o.label }))}
          value={c.groupBy ?? 'none'}
          onSelect={(v) => c.setGroupBy(v === 'none' ? null : (v as IssueGroupBy))}
        />
      </div>
      <MobileQuickFilterRow controls={c} />
    </div>
  );
}

// 뷰 칩 + 뷰 시트 — 저장 뷰 상태 sv 는 TeamToolbar 가 들고 있다.
// 시트는 Radix 포털이라 칩 줄(가로 스크롤 영역) 안에 둬도 화면에 그대로 뜬다.
function MobileViewChip({ projectKey, controls, sv }: { projectKey: string; controls: IssueFilterControls; sv: SavedViewState }) {
  const [open, setOpen] = useState(false);
  // 뷰 칩 라벨 — 필터 없음=「전체」, 저장 뷰 선택 중=그 이름, 그 외(직접 조건)=「사용자 조건」.
  // 에픽 범위만 걸린 상태도 「전체」(sv.isAllActiveIgnoringEpic — 뷰 시트 「전체」 ✓ 와 같은 판정).
  const viewName = sv.isAllActiveIgnoringEpic ? '전체' : (sv.activeView?.name ?? '사용자 조건');
  return (
    <>
      <button type="button" className={cn(MOBILE_CHIP, 'font-medium')} onClick={() => setOpen(true)} data-testid="mobile-chip-view">
        <span className="max-w-[8rem] truncate">{viewName}</span>
        {/* 고른 뷰의 조건을 바꿨으면 이름 뒤에 「수정됨」 — 저장본과 달라졌음을 보인다(WP-1022). */}
        {sv.isViewDirty && (
          <span className="shrink-0 text-xs font-normal text-muted-foreground" data-testid="mobile-chip-view-modified">
            · 수정됨
          </span>
        )}
        <ChevronDown className="size-3.5" aria-hidden="true" />
      </button>
      <MobileViewSheet open={open} onClose={() => setOpen(false)} projectKey={projectKey} controls={controls} saved={sv} />
    </>
  );
}
