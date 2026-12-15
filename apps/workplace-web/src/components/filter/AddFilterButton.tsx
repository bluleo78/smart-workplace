// src/components/filter/AddFilterButton.tsx
// [＋ 필터] 단일 Popover. step 1=facet 목록, step 2=선택 facet 의 값 체크리스트.
// Radix 중첩 Popover 회피(포커스/dismiss 충돌) — 한 Popover 안에서 내용만 교체.
import { Plus } from 'lucide-react';
import { useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { FILTER_FOCUS_RING } from './focusRing';
import { RemoteFacetValueList } from './RemoteFacetValueList';
import type { FacetDef, FacetValue, FilterValue } from './types';
import { usePopoverStepFocus } from './usePopoverStepFocus';

/** 방향 고정 팝오버와 화면 끝 사이 여백(px). */
const SIDE_EDGE_GAP = 12;

export function AddFilterButton({
  facets,
  value,
  onToggle,
  side,
}: {
  facets: FacetDef[];
  value: FilterValue;
  onToggle: (key: string, v: FacetValue) => void;
  /** 팝오버 방향 고정. 지정하면 충돌 회피(뒤집기)를 끄고, 대신 남은 높이 안에서 스크롤한다. */
  side?: 'top' | 'bottom';
}) {
  // 방향 고정(모바일 필터 시트) 때 화면 끝과 띄울 여백(px) — 목록이 화면 아래끝까지 늘어나 둥근 모서리가 시트 끝에 잘렸다(WP-873).
  // Radix 는 이 여백을 뺀 높이를 --radix-popover-content-available-height 로 준다(탭바가 보이면 래퍼가 그 높이를 더한다).
  const edgeGap = side ? SIDE_EDGE_GAP : undefined;
  const [open, setOpen] = useState(false);
  // 선택된 facet key(2-step). null = facet 목록 단계.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const active = facets.find((f) => f.key === activeKey) ?? null;
  // 칩으로만 보이는 facet(menuHidden)은 항목 목록에서 뺀다 — 고를 값이 없는 빈 항목이 생기지 않게(WP-2403).
  const menuFacets = facets.filter((f) => !f.menuHidden);
  // 단계 전환 때 초점을 뒤로 단추/고른 항목 단추로 옮긴다(WP-2883).
  // 훅에는 실제로 보이는 단계의 키를 준다 — 고른 항목이 목록에서 사라져(프로젝트 전환·비동기 로드) 값 단계가 닫히는 순간도 전환으로 보게(리뷰 지적).
  const { backRef, containerRef, triggerRef, itemRef } = usePopoverStepFocus(active?.key ?? null, open);

  // 팝오버를 닫을 때 항상 facet 목록 단계로 초기화.
  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) setActiveKey(null);
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button ref={triggerRef} variant="outline" size="sm" data-testid="add-filter-trigger">
          <Plus className="h-4 w-4" />
          필터
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="필터 항목 선택"
        className={cn(
          'w-64 p-2',
          // 방향 고정 시 화면 밖으로 넘치지 않게 Radix 가 계산한 남은 높이까지만 쓰고, 스크롤은 안쪽 상자가 한다 —
          // 바깥 여백(p-2)은 고정이라 스크롤된 항목이 테두리·둥근 모서리에 붙어 잘려 보이지 않는다.
          side && 'flex max-h-(--radix-popover-content-available-height) flex-col',
        )}
        align="start"
        side={side}
        avoidCollisions={side ? false : undefined}
        collisionPadding={edgeGap}
      >
        <div ref={containerRef} className={cn(side && 'min-h-0 overflow-y-auto')}>
          {active == null ? (
            <div className="space-y-0.5">
              {menuFacets.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  // WP-2889 와 같은 제거 감지 — 초점 항목이 facets 변경으로 빠지면 남은 항목으로 초점을 옮긴다.
                  ref={itemRef}
                  className={cn('flex w-full items-center gap-2 rounded p-1.5 text-left text-sm hover:bg-accent', FILTER_FOCUS_RING)}
                  data-testid={`add-filter-facet-${f.key}`}
                  data-facet-key={f.key}
                  onClick={() => setActiveKey(f.key)}
                >
                  {f.label}
                  {(value[f.key]?.length ?? 0) > 0 && (
                    <span className="ml-auto text-xs text-muted-foreground">
                      {value[f.key].length}
                    </span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-1">
              <button
                ref={backRef}
                type="button"
                className={cn('mb-1 rounded text-xs text-muted-foreground hover:text-foreground', FILTER_FOCUS_RING)}
                onClick={() => setActiveKey(null)}
              >
                ← {active.label}
              </button>
              <RemoteFacetValueList
                facet={active}
                selected={value[active.key] ?? []}
                onToggle={(v) => onToggle(active.key, v)}
              />
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
