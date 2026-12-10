// src/components/filter/FilterChip.tsx
// 값이 1개 이상인 facet 의 칩. 본문 클릭=값 편집 팝오버, ×=해당 facet 값 전부 비움.
import { X } from 'lucide-react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { cn, objectParticle } from '@/lib/utils';

import { summarizeFacet } from './facetSummary';
import { FILTER_FOCUS_RING_INSET } from './focusRing';
import { RemoteFacetValueList } from './RemoteFacetValueList';
import type { FacetDef, FacetValue } from './types';

export function FilterChip({
  facet,
  selected,
  onToggle,
  onClear,
}: {
  facet: FacetDef;
  selected: FacetValue[];
  onToggle: (value: FacetValue) => void;
  onClear: () => void;
}) {
  // 값 요약: 첫 선택값의 render/label + 나머지 개수. 옵션에 없는 값은 「(알 수 없음)」(#609), AND 결합은 「모두 포함」(#626).
  const { firstOpt, isUnresolved, extra, isAndCombine, text } = summarizeFacet(facet, selected);

  // 칩 본문 트리거·× 단추의 포커스 링은 칩 안쪽(ring-inset)에 그린다 — 바깥으로 그리면 링이 글자에 붙고 칩 테두리·옆 단추와 겹친다(WP-2471).
  // 칩 크기·글자 위치는 링을 넣기 전과 같게 둔다: 컨테이너 py-0.5 로 높이 30px(× 단추 24px 가 정함)를 지키고, 트리거는 self-stretch 로 그 높이를 채워
  // 세로 여백이 링(3px)보다 넓은 4px 가 되게 하며, 오른쪽 여백 pr-1 은 -mr-1 로 흐름에서 상쇄해 글자–× 간격 4px 를 지킨다(왼쪽은 pl-0.5 + pl-1.5 = 기존 pl-2).
  return (
    <div
      className="inline-flex items-center gap-1 rounded-full border bg-accent/40 py-0.5 pl-0.5 pr-1 text-xs"
      data-testid={`filter-chip-${facet.key}`}
      title={isAndCombine ? `선택한 ${facet.label}${objectParticle(facet.label)} 모두 가진 항목만 표시` : undefined}
    >
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn('-mr-1 inline-flex items-center gap-1 self-stretch rounded-full pl-1.5 pr-1', FILTER_FOCUS_RING_INSET)}
            data-testid={isAndCombine ? `filter-chip-${facet.key}-and` : undefined}
          >
            <span className="text-muted-foreground">{facet.label}:</span>
            {firstOpt?.render ?? (
              <span className={isUnresolved ? 'italic text-muted-foreground' : undefined}>
                {text}
              </span>
            )}
            {extra > 0 &&
              (isAndCombine ? (
                <span className="text-muted-foreground">
                  외 {extra} <span className="font-medium">(모두 포함)</span>
                </span>
              ) : (
                <span className="text-muted-foreground">+{extra}</span>
              ))}
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-64 p-2" align="start" aria-label={`${facet.label} 선택`}>
          <RemoteFacetValueList facet={facet} selected={selected} onToggle={onToggle} />
        </PopoverContent>
      </Popover>
      <button
        type="button"
        aria-label={`${facet.label} 필터 제거`}
        data-testid={`filter-chip-${facet.key}-remove`}
        className={cn('rounded-full p-1.5 hover:bg-accent', FILTER_FOCUS_RING_INSET)}
        onClick={onClear}
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}
