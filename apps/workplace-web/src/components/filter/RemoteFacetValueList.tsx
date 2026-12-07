// 값 목록 + 서버 검색칸(WP-2493) — 서버 검색 facet(FacetDef.remoteSearch, 예: 보고자)을 「＋ 필터」·칩 팝오버(타임라인 등)에서도 검색해 고를 수 있게 한다.
// 후보를 서버가 검색어마다 좁혀 주므로 검색칸이 없으면 첫 페이지 밖 후보를 고를 수 없다. 서버 검색이 아닌 facet 은 FacetValueList 를 그대로 그린다(검색칸 없음).
import { Search } from 'lucide-react';
import { useState } from 'react';

import { cn } from '@/lib/utils';

import { facetSearchable } from './facetSummary';
import { FacetValueList } from './FacetValueList';
import { FILTER_FOCUS_WITHIN_RING } from './focusRing';
import type { FacetDef, FacetValue } from './types';
import { useRemoteQueryReset } from './useRemoteQueryReset';

export function RemoteFacetValueList({ facet, selected, onToggle }: { facet: FacetDef; selected: FacetValue[]; onToggle: (value: FacetValue) => void }) {
  // 팝오버가 닫히면 이 컴포넌트가 내려가 검색칸이 비워지고, 호출부가 쥔 서버 검색어도 함께 비운다.
  const [query, setQuery] = useState('');
  useRemoteQueryReset(facet);
  return (
    <div className="space-y-2">
      {facet.remoteSearch && facetSearchable(facet) && (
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
            data-testid={`filter-search-${facet.key}`}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </label>
      )}
      <FacetValueList facet={facet} selected={selected} onToggle={onToggle} query={query} />
    </div>
  );
}
