// src/components/filter/QuickFilterBar.tsx
// 빠른 필터 칩 줄(WP-1020, Jira 식) — 자주 쓰는 facet 을 칩으로 바로 보이고, 칩을 한 번 누르면 값 목록 팝오버가 열린다.
// 예전 「＋ 필터 → 항목 → 값」 3단계를 「칩 → 값」 1단계로 줄였다. 체크는 바로 적용되고 팝오버는 열린 채 남아 여러 값을 연달아 고른다.
// 걸린 칩은 파란색 + 값 요약(「담당자: 김서준 +1 ×」), × 는 그 칩만 비운다. 덜 쓰는 facet 은 「더 보기 ＋」 안에 있고,
// 거기서 칩을 고정·숨길 수 있다(화면별 localStorage). controlled(facets/value/onChange) — 검색·그룹·뷰는 호출부가 옆에 조합한다.
import { ArrowLeft, ChevronDown, Plus, Search, X } from 'lucide-react';
import { type ReactNode, type RefObject, useRef, useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Checkbox } from '@/components/ui/checkbox';
import { cn, objectParticle } from '@/lib/utils';
import { ASSIGNEE_NONE } from '@/pages/projects/hooks/assigneeFacet';

import { facetSearchable, summarizeFacet } from './facetSummary';
import { FacetValueList } from './FacetValueList';
import { FILTER_FOCUS_RING, FILTER_FOCUS_WITHIN_RING } from './focusRing';
import type { FacetDef, FacetValue } from './types';
import { usePopoverStepFocus } from './usePopoverStepFocus';
import { type QuickFilterInput, useQuickFilter } from './useQuickFilter';
import { useRemoteQueryReset } from './useRemoteQueryReset';

// 직접 만든 <button> 의 키보드 포커스 링(3px, ring-ring/50 — shadcn Button 과 같은 값)은 필터 공용 상수 FILTER_FOCUS_RING(focusRing.ts)을 쓴다(WP-2470·2471).

/** 걸린 칩의 값 요약 — 「담당자: 김서준 +1」. 라벨처럼 AND 로 묶이는 facet 은 「외 N (모두 포함)」. 옵션에 없는 값은 흐리게 「(알 수 없음)」. */
export function QuickChipLabel({ facet, selected }: { facet: FacetDef; selected: FacetValue[] }) {
  if (selected.length === 0) return <>{facet.label}</>;
  const s = summarizeFacet(facet, selected);
  return (
    <>
      {facet.label}:{' '}
      <span className={cn('max-w-40 truncate', s.isUnresolved && 'italic opacity-70')}>{s.text}</span>
      {s.extra > 0 && (s.isAndCombine ? <span>외 {s.extra} (모두 포함)</span> : <span>+{s.extra}</span>)}
    </>
  );
}

/** 선택 개수 문구 — 담당자 「미지정」은 사람이 아니므로 사람 수에서 빼고 「1명 · 미지정」처럼 나눠 보인다. */
function selectedCountText(facet: FacetDef, selected: FacetValue[]): string {
  const unit = facet.countUnit ?? '개';
  if (facet.key !== 'assignee' || !selected.includes(ASSIGNEE_NONE)) return `${selected.length}${unit}`;
  const people = selected.length - 1;
  return people > 0 ? `${people}${unit} · 미지정` : '미지정';
}

/** 칩 팝오버 본문 — 검색칸 + 체크 목록 + 「N개 선택 · 고르는 즉시 적용 / 선택 해제」. 「더 보기」에서 고른 facet 도 같은 본문을 쓴다. */
function QuickFacetPanel({
  facet,
  selected,
  onToggle,
  onClear,
}: {
  facet: FacetDef;
  selected: FacetValue[];
  onToggle: (v: FacetValue) => void;
  onClear: () => void;
}) {
  // 팝오버가 닫히면 이 본문이 내려가 검색어도 비워진다.
  const [query, setQuery] = useState('');
  // 서버 검색 facet(보고자)은 입력을 호출부에 넘기고, 패널이 닫히면 검색어를 비운다(WP-2493).
  useRemoteQueryReset(facet);
  return (
    <div className="space-y-2" data-testid={`quick-filter-panel-${facet.key}`}>
      {facetSearchable(facet) && (
        <label className={cn('flex h-8 items-center gap-2 rounded-md border px-2', FILTER_FOCUS_WITHIN_RING)}>
          <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              facet.remoteSearch?.onQueryChange(e.target.value);
            }}
            placeholder={`${facet.label} 검색`}
            aria-label={`${facet.label} 검색`}
            data-testid={`quick-filter-search-${facet.key}`}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </label>
      )}
      <FacetValueList facet={facet} selected={selected} onToggle={onToggle} query={query} />
      <div className="flex items-center justify-between gap-2 border-t pt-2 text-xs text-muted-foreground">
        <span>{selected.length > 0 ? `${selectedCountText(facet, selected)} 선택 · 고르는 즉시 적용` : '고르는 즉시 적용'}</span>
        {selected.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            data-testid={`quick-filter-clear-${facet.key}`}
            className={cn('rounded-sm font-medium text-primary hover:underline', FILTER_FOCUS_RING)}
          >
            선택 해제
          </button>
        )}
      </div>
    </div>
  );
}

/** 칩 하나 — 틀(Popover·트리거)은 값이 걸려도 그대로 둔다. 틀이 바뀌면 트리거가 다시 마운트돼 고르는 도중 팝오버가 닫힌다. */
function QuickChip({
  facet,
  selected,
  onToggle,
  onClear,
  onOpenChange,
}: {
  facet: FacetDef;
  selected: FacetValue[];
  onToggle: (v: FacetValue) => void;
  onClear: () => void;
  /** 팝오버 열림 변화 — 값 때문에만 보이던 칩이 열린 동안 빠지지 않게 호출부가 기억한다. */
  onOpenChange?: (open: boolean) => void;
}) {
  const active = selected.length > 0;
  const s = active ? summarizeFacet(facet, selected) : null;
  return (
    <Popover onOpenChange={onOpenChange}>
      <div
        className={cn(
          // 테두리는 레이아웃에 참여하면 안 된다(WP-3095) — `border` 는 h-8 안에서 2px 를 차지해
          // 안쪽 `h-full` 트리거가 30px 로 줄고(최소 32px 타겟 미달) 칩과 32px 단추가 같은 줄에서 어긋났다.
          // outline 은 박스를 재지 않아 컨테이너·트리거 모두 32px 이고, `-outline-offset-1` 로 눈에 보이는
          // 테두리 자리는 기존 border 와 같다. outline 은 자식 배경 위에 그려져 호버 배경에도 테두리가 산다.
          'inline-flex h-8 items-center rounded-md text-sm outline-1 -outline-offset-1 outline-border',
          active ? 'outline-primary/40 bg-primary/10 font-medium text-primary' : 'bg-background',
        )}
        data-testid={`quick-filter-${facet.key}`}
        data-active={active || undefined}
        title={s?.isAndCombine ? `선택한 ${facet.label}${objectParticle(facet.label)} 모두 가진 항목만 표시` : undefined}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              'inline-flex h-full items-center gap-1 rounded-md px-2.5 whitespace-nowrap',
              active ? 'pr-1' : 'hover:bg-accent',
              FILTER_FOCUS_RING,
            )}
            data-testid={`quick-filter-${facet.key}-trigger`}
            data-quick-chip-trigger={facet.key}
          >
            <QuickChipLabel facet={facet} selected={selected} />
            {!active && <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />}
          </button>
        </PopoverTrigger>
        {active && (
          <button
            type="button"
            aria-label={`${facet.label} 필터 제거`}
            data-testid={`quick-filter-${facet.key}-remove`}
            className={cn(
              // 최소 32×32 타겟(WP-3095) — 아이콘 14px+좌우 12px 인 26px 폭은 그 기준에 못 미쳤다.
              // min-w-8 로 폭을 32 로 고정하고 justify-center 로 아이콘을 가운데 둔다(칩 폭은 6px 넓어진다).
              'inline-flex h-full min-w-8 items-center justify-center rounded-md px-1.5 hover:bg-primary/15',
              FILTER_FOCUS_RING,
            )}
            onClick={onClear}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <PopoverContent className="w-64 p-2" align="start" aria-label={`${facet.label} 선택`}>
        <QuickFacetPanel facet={facet} selected={selected} onToggle={onToggle} onClear={onClear} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * 「더 보기」가 닫히며 숨을 때 초점을 옆 칩으로 옮긴다(WP-2883 리뷰 후속).
 * 왜: 닫힌 렌더에서 「더 보기」 단추가 사라지면 Radix 가 초점을 돌려줄 트리거가 없어 BODY 로 떨어진다 — 닫기 전에 옮겨 둔다.
 * 대상: 방금 값을 건 facet 의 칩(값을 걸어 칩으로 나간 그 항목), 없으면 줄의 마지막 칩.
 * 「더 보기」 단추(trigger)로 다시 눌러 닫을 때도 초점이 트리거에 있다 — 이것도 팝오버 「안」으로 본다(WP-2889: 숨는 단추라 그대로 두면 BODY 로 떨어진다).
 * 초점이 이미 팝오버 밖으로 나갔으면(바깥 입력칸을 누름·Tab 으로 빠져나감) 사용자가 고른 곳이니 건드리지 않는다(리뷰 지적).
 */
function focusBesideMore(
  bar: HTMLElement | null,
  content: HTMLElement | null,
  trigger: HTMLElement | null,
  facetKey: string | null,
) {
  const current = document.activeElement;
  if (current && current !== document.body && current !== trigger && !content?.contains(current)) return;
  const chips = Array.from(bar?.querySelectorAll<HTMLElement>('[data-quick-chip-trigger]') ?? []);
  (chips.find((el) => el.dataset.quickChipTrigger === facetKey) ?? chips.at(-1))?.focus();
}

/** 「더 보기 ＋」 — 칩으로 안 보이는 facet 목록(고르면 같은 팝오버 안에서 값 목록으로) + 칩 고정·숨김. */
function MoreButton({
  q,
  value,
  barRef,
}: {
  q: ReturnType<typeof useQuickFilter>;
  value: Record<string, FacetValue[]>;
  /** 칩 줄 — 닫히며 숨을 때 초점을 넘길 칩을 여기서 찾는다. */
  barRef: RefObject<HTMLDivElement | null>;
}) {
  const [open, setOpen] = useState(false);
  // 고른 facet key — null 이면 facet 목록 단계. Radix 중첩 Popover 를 피해 한 팝오버 안에서 내용만 바꾼다.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // 고른 facet 은 값이 걸리는 순간 칩으로 나가 「더 보기」 목록에서 빠지므로, 전체 facet 에서 찾는다(팝오버는 열린 채 남는다).
  const active = [...q.chips, ...q.more].find((f) => f.key === activeKey) ?? null;
  // 단계 전환 때 초점을 뒤로 단추/고른 항목 단추로 옮긴다(WP-2883).
  // 훅에는 실제로 보이는 단계의 키를 준다 — 고른 항목이 목록에서 사라져(항목 목록 변경) 값 단계가 닫히는 순간도 전환으로 보게(리뷰 지적).
  const { backRef, containerRef, triggerRef, itemRef } = usePopoverStepFocus(active?.key ?? null, open);
  // 팝오버 내용 — 닫을 때 초점이 아직 안에 있는지(Esc·뒤로) 밖으로 나갔는지 가른다.
  const contentRef = useRef<HTMLDivElement | null>(null);
  // 칩 고정이 없는 줄에서 「더 보기」의 마지막 항목에 값을 걸면 그 항목이 칩으로 나가 더 보기 목록이 빈다 — 열려 있는 동안은
  // 팝오버를 남겨 두어 초점이 함께 사라지지 않게 하고, 닫혀 있을 때만 숨긴다(WP-2883 리뷰).
  const hidesWhenClosed = q.more.length === 0 && !q.customizable;
  // 팝오버 닫기 — 닫히면 숨을 단추라면 Esc·바깥 클릭·뒤로 어느 길이든 먼저 초점을 옆 칩으로 옮긴다(WP-2883 리뷰 후속).
  const close = () => {
    if (hidesWhenClosed) focusBesideMore(barRef.current, contentRef.current, triggerRef.current, activeKey);
    setOpen(false);
    setActiveKey(null);
  };
  if (!open && hidesWhenClosed) return null;

  return (
    <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className={cn(
            'inline-flex h-8 items-center gap-1 rounded-md border border-dashed px-2.5 text-sm whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground',
            FILTER_FOCUS_RING,
          )}
          data-testid="quick-filter-more"
        >
          더 보기
          <Plus className="size-3.5" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent ref={contentRef} className="w-64 p-2" align="start" aria-label="필터 항목 선택">
        {/* 단계 내용을 감싸는 초점 이동 기준 상자(WP-2883) — 클래스 없이 화면 모양은 그대로. */}
        <div ref={containerRef}>
          {active ? (
            <div className="space-y-1">
              <button
                ref={backRef}
                type="button"
                className={cn(
                  'mb-1 inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground',
                  FILTER_FOCUS_RING,
                )}
                // 돌아갈 항목도 칩 고정도 없으면 「모든 필터가 칩으로 보입니다」만 남은 빈 팝오버가 되니 닫는다(WP-2883 리뷰 후속).
                onClick={() => (hidesWhenClosed ? close() : setActiveKey(null))}
                data-testid="quick-filter-back"
              >
                <ArrowLeft className="size-3" aria-hidden />
                {active.label}
              </button>
              <QuickFacetPanel
                facet={active}
                selected={value[active.key] ?? []}
                onToggle={(v) => q.toggle(active.key, v)}
                onClear={() => q.clear(active.key)}
              />
            </div>
          ) : (
            <div className="space-y-2">
              {/* 칩 고정·숨김 — 체크한 facet 은 칩 줄에 바로 보인다. 값이 걸린 facet 은 숨겨도 걸려 있는 동안 칩으로 남는다.
                  고정 목록을 위에 둔다 — 고정할 때마다 아래 「다른 필터」 목록이 줄어도 체크박스 자리가 밀리지 않게. */}
              {q.customizable && (
                <div className="space-y-0.5 border-b pb-2" data-testid="quick-filter-pins">
                  <p className="px-1.5 pb-1 text-xs text-muted-foreground">칩으로 보이기</p>
                  {q.all.map((f) => (
                    <label
                      key={f.key}
                      className="flex cursor-pointer items-center gap-2 rounded p-1.5 text-sm hover:bg-accent"
                      data-testid={`quick-filter-pin-${f.key}`}
                    >
                      <Checkbox
                        checked={q.isPinned(f.key)}
                        onCheckedChange={() => q.togglePin(f.key)}
                        aria-label={`${f.label} 칩으로 보이기`}
                      />
                      {f.label}
                    </label>
                  ))}
                </div>
              )}
              {q.more.length > 0 ? (
                <div className="space-y-0.5">
                  {q.customizable && <p className="px-1.5 pb-1 text-xs text-muted-foreground">다른 필터</p>}
                  {q.more.map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      className={cn(
                        'flex w-full items-center rounded p-1.5 text-left text-sm hover:bg-accent',
                        FILTER_FOCUS_RING,
                      )}
                      data-testid={`quick-filter-more-facet-${f.key}`}
                      data-facet-key={f.key}
                      ref={itemRef}
                      onClick={() => setActiveKey(f.key)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-1.5 py-1 text-xs text-muted-foreground">모든 필터가 칩으로 보입니다</p>
              )}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function QuickFilterBar({
  trailing,
  ...input
}: QuickFilterInput & {
  /** 칩 줄 끝에 한 덩어리로 붙일 요소(예: 「필터 지우기」) — 줄이 넘쳐도 「더 보기」와 함께 내려간다. */
  trailing?: ReactNode;
}) {
  // 열린 칩의 key — 값을 모두 풀어도 닫힐 때까지 칩으로 남긴다.
  const [openKey, setOpenKey] = useState<string | null>(null);
  const q = useQuickFilter(input, openKey);
  const { value } = input;
  const barRef = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={barRef} className="flex flex-wrap items-center gap-1.5" data-testid="quick-filter-bar">
      {q.chips.map((f) => (
        <QuickChip
          key={f.key}
          facet={f}
          selected={value[f.key] ?? []}
          onToggle={(v) => q.toggle(f.key, v)}
          onClear={() => q.clear(f.key)}
          onOpenChange={(open) => setOpenKey((cur) => (open ? f.key : cur === f.key ? null : cur))}
        />
      ))}
      {/* 「더 보기」·trailing 은 한 덩어리 — 고를 facet 도 고정 메뉴도 없으면(내 작업처럼 칩이 전부) 「더 보기」는 닫혀 있을 때 스스로 숨는다(MoreButton). */}
      <div className="flex shrink-0 items-center gap-1.5">
        <MoreButton q={q} value={value} barRef={barRef} />
        {trailing}
      </div>
    </div>
  );
}
