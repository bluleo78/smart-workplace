// 서버 검색 facet(FacetDef.remoteSearch)의 검색어를 패널이 닫힐 때 비운다 — 검색칸 입력은 패널 안 상태라 닫히면 사라지는데,
// 호출부가 쥔 서버 검색어는 남아 다음에 열었을 때 옛 검색 결과가 보이는 것을 막는다.
import { useEffect, useRef } from 'react';

import type { FacetDef } from './types';

/** facet 이 서버 검색을 하는 동안(패널이 열려 있는 동안) 붙여 두면, facet 이 바뀌거나 패널이 내려갈 때 검색어를 ''로 되돌린다. */
export function useRemoteQueryReset(facet: FacetDef | null): void {
  const onQueryChange = facet?.remoteSearch?.onQueryChange;
  const latest = useRef(onQueryChange);
  // 최신 콜백을 effect 에서 따라 둔다(렌더 중 ref 쓰기 금지) — 정리 함수가 닫힐 때의 최신 콜백을 부른다.
  useEffect(() => {
    latest.current = onQueryChange;
  });
  const key = facet?.remoteSearch ? facet.key : null;
  useEffect(() => {
    if (key === null) return;
    return () => latest.current?.('');
  }, [key]);
}
