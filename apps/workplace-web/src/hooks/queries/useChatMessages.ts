// chat 메시지 cursor 페이징.
// 실시간 갱신은 SSE(useChatStream)가 담당 → 폴링 제거. 재연결 catch-up 은 staleTime 만료 후 refetch.
// 시드는 ChatThread 응답의 recentMessages 로 호출처에서 placeholder 로 넘긴다.

import { type InfiniteData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { chatApi } from '../../api/chat';
import { failedWithoutDataInCache } from '../../lib/queryFailure';
import type { ChatMessagePage } from '../../types/chat';
import { chatKeys } from './chatKeys';

interface UseChatMessagesOptions {
  threadId: number | undefined;
  // 초기 시드. 첫 페이지를 thread 응답의 recentMessages 로 보여 줄 때 사용 — 빈 목록(빈 페이지)도 넘긴다(WP-3064 리뷰).
  initialFirstPage?: ChatMessagePage;
}

export function useChatMessages({ threadId, initialFirstPage }: UseChatMessagesOptions) {
  const qc = useQueryClient();
  const queryKey = threadId ? chatKeys.messages(threadId) : ['chat', 'messages', 'idle'];

  // WP-3064 리뷰: 시드는 placeholderData 로 넘긴다 — initialData 로 넣으면 쿼리가 「데이터 있음」이 되어
  // 목록 조회가 아예 나가지 않고(shouldLoadOnMount 는 state.data 없음을 본다), 나중에 목록이 실패해도
  // failedWithoutData 가 거짓이 되어 실패 안내(다시 시도)가 안 선다. placeholder 는 관찰자 화면의 자리표시자라
  // 화면은 바로 채우면서(열자마자 최근 메시지·빈 대화 안내, WP-365)도 쿼리 데이터는 비어 있어 목록 GET 은 그대로
  // 나가고, 실패하면 failedWithoutData(오류 횟수 + 데이터 없음)가 참이 된다.
  // 실패한 뒤에는 시드를 넘기지 않는다(오류 뒤 시드 막기) — 실패 안내가 서 있는 동안 갱신된 시드가 그 자리를 대신하지 않게.
  const seedBlocked = failedWithoutDataInCache(qc, queryKey);

  // placeholder 객체는 렌더마다 새로 만들면 관찰자가 매번 새 결과로 다시 계산하므로 참조를 고정한다.
  // initialFirstPage 는 호출처(useMemo)에서 threadQ.data 기준으로 고정되어 있어 시드가 바뀔 때만 새로 만들어진다.
  const placeholder = useMemo<InfiniteData<ChatMessagePage> | undefined>(
    () =>
      !seedBlocked && initialFirstPage
        ? { pages: [initialFirstPage], pageParams: [undefined] }
        : undefined,
    [seedBlocked, initialFirstPage],
  );

  return useInfiniteQuery<ChatMessagePage>({
    queryKey,
    enabled: !!threadId,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      chatApi.getMessages(threadId!, pageParam as string | undefined).then((r) => r.data),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // 시드 직후 5초 동안은 stale 로 보지 않아(캐시가 생긴 뒤) 즉시 refetch 가 일어나지 않는다.
    staleTime: 5_000,
    refetchOnWindowFocus: false,
    placeholderData: placeholder,
  });
}
