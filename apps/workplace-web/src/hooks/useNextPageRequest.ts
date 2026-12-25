// 다음 쪽 요청과 「연결이 끊겨 멈춤」 판정 — 목록 끝을 그리는 화면이 함께 쓴다(WP-3370, WP-3401).
// 연결이 끊기면 다음 쪽 요청은 실패하지 않고 멈추며(paused), 다시 연결되면 TanStack 이 알아서 이어 받는다(메일 이전 메일만 useFetchOlderMail 이 들고 있다가 보낸다).
import type { FetchNextPageOptions } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

import type { LoadMoreQuery } from '@/hooks/useLoadMoreSentinel';
import { useResetOnChange } from '@/hooks/useResetOnChange';

// 다음 쪽 요청이 연결 끊김으로 멈췄을 때의 문구.
export const NEXT_PAGE_PAUSED_LABEL = '연결이 끊겨 더 불러오지 못했습니다';
// 첫 묶음이나 목록 다시 받기가 멈췄을 때의 문구 — 이어 받는 것이 아니라 「더」를 뺀다.
export const LIST_PAUSED_LABEL = '연결이 끊겨 불러오지 못했습니다';
// 끊김 안내의 설명 — 목록·본문 안내가 함께 쓴다(WP-3473·WP-3513).
export const LIST_PAUSED_DESCRIPTION = '다시 연결되면 저절로 불러옵니다.';

export type NextPageQuery = LoadMoreQuery & {
  // 직접 만든 어댑터는 주지 않아도 된다 — 그러면 멈춤을 알리지 않는다(WP-3370).
  isPaused?: boolean;
  // 다음 쪽의 멈춤만 정확히 아는 어댑터가 준다 — 있으면 추측(요청했는지 + isPaused) 대신 이 값을 쓴다(WP-3401).
  isNextPagePaused?: boolean;
};

// resetKey: 컴포넌트는 그대로인데 가리키는 목록이 바뀌는 곳(검색 팔레트의 탭·검색어)이 준다 — 바뀌면 앞 목록에서 요청한 기억을 지운다.
export function useNextPageRequest(query: NextPageQuery, resetKey?: string) {
  // WP-3370: 백그라운드 재조회가 멈춰도 isPaused 는 똑같이 true 라, 이 화면이 다음 쪽을 요청했는지 따로 기억한다.
  const [requested, setRequested] = useResetOnChange(resetKey, false);
  const { fetchNextPage } = query;
  // 센티널 effect 의 의존성이라 참조를 안정시킨다.
  const requestNextPage = useCallback(
    (options?: FetchNextPageOptions) => {
      setRequested(true);
      return fetchNextPage(options);
    },
    [fetchNextPage, setRequested],
  );
  // 요청이 끝나면(도는 중·멈춤 → 둘 다 아님) 잊는다 — 뒤에 멈춘 재조회가 옛 요청 때문에 알려지지 않게.
  // effect 대신 렌더 중 보정.
  const busy = query.isFetching || query.isPaused === true;
  const [wasBusy, setWasBusy] = useState(busy);
  if (wasBusy !== busy) {
    setWasBusy(busy);
    if (!busy) setRequested(false);
  }
  // 멈춘 채 검색어 등이 바뀌어 첫 쪽부터 기다리는 목록(다음 쪽 없음)에는 말하지 않는다.
  const paused = query.hasNextPage && (query.isNextPagePaused ?? (requested && query.isPaused === true));
  return { paused, requestNextPage };
}
