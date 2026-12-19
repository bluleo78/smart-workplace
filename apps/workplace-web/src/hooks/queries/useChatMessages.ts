// chat 메시지 cursor 페이징.
// 실시간 갱신은 SSE(useChatStream)가 담당 → 폴링 제거. 재연결 catch-up 은 staleTime 만료 후 refetch.
// initialData 는 ChatThread 응답의 recentMessages 로 호출처에서 seeded.

import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';

import { chatApi } from '../../api/chat';
import { failedWithoutData } from '../../lib/queryFailure';
import type { ChatMessagePage } from '../../types/chat';
import { chatKeys } from './chatKeys';

interface UseChatMessagesOptions {
  threadId: number | undefined;
  // 초기 시드. 첫 페이지를 thread 응답의 recentMessages 로 채울 때 사용.
  initialFirstPage?: ChatMessagePage;
  // 시드를 받아 온 시각 — 미리 받아 둔 오래된 스레드 응답이면 바로 다시 읽게 한다(WP-365).
  initialDataUpdatedAt?: number;
}

export function useChatMessages({
  threadId,
  initialFirstPage,
  initialDataUpdatedAt,
}: UseChatMessagesOptions) {
  const qc = useQueryClient();
  const queryKey = threadId ? chatKeys.messages(threadId) : ['chat', 'messages', 'idle'];

  // WP-3064: 목록이 데이터 없이 실패한 뒤에는 시드를 initialData 로 넘기지 않는다.
  // TanStack Query 는 state.data 가 없는 동안 setOptions(initialData) 를 성공으로 적용해 캐시를 채우는데,
  // 그러면 failedWithoutData 가 거짓이 되어 실패 안내(다시 시도)가 사라지고 시드된 메시지만 남는다.
  // 라이브에서 재현된 경로 — 목록 500 후 전송이 성공하면 서버가 그 글을 SSE 로 되돌려 주고,
  // 핸들러가 스레드 캐시의 recentMessages 를 갱신해 시드가 다시 생긴다. 실패 안내는 재조회로 목록을 다시 받을 때까지 남겨야 한다.
  const state = qc.getQueryState(queryKey);
  const seedBlocked = failedWithoutData({
    data: state?.data,
    errorUpdateCount: state?.errorUpdateCount ?? 0,
    isPlaceholderData: (state as { isPlaceholderData?: boolean } | undefined)?.isPlaceholderData,
  });

  return useInfiniteQuery<ChatMessagePage>({
    queryKey,
    enabled: !!threadId,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      chatApi.getMessages(threadId!, pageParam as string | undefined).then((r) => r.data),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // 시드 직후 5초 동안은 stale 로 보지 않아 즉시 refetch 가 일어나지 않는다.
    staleTime: 5_000,
    refetchOnWindowFocus: false,
    initialData:
      !seedBlocked && initialFirstPage
        ? { pages: [initialFirstPage], pageParams: [undefined] }
        : undefined,
    initialDataUpdatedAt,
  });
}
