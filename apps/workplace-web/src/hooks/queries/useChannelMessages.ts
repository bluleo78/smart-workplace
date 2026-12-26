// 채널 메시지 cursor 페이징. 실시간 갱신은 useMessageStream 이 캐시 직접 갱신.
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { messagingApi } from '../../api/messaging';
import type { MessagePage } from '../../types/messaging';
import { messagingKeys } from './messagingKeys';

// enabled=false 는 구성원이 아닌 채널(WP-3635) — 조회를 끄고 받아 둔 것도 비운다.
export function useChannelMessages(channelId: number | undefined, enabled = true) {
  const qc = useQueryClient();
  const query = useInfiniteQuery<MessagePage>({
    queryKey: channelId ? messagingKeys.messages(channelId) : ['messaging', 'messages', 'idle'],
    enabled: !!channelId && enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      messagingApi.getMessages(channelId!, pageParam as string | undefined).then((r) => r.data),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });

  // 내보내진 뒤 옛 메시지가 남거나, 참여한 뒤 비멤버 때의 403 이 잠깐 보이지 않게 캐시를 초기화한다(WP-3635).
  // 진행 중 요청도 취소되며, 꺼진 조회라 다시 받지 않는다.
  useEffect(() => {
    if (!channelId || enabled) return;
    void qc.resetQueries({ queryKey: messagingKeys.messages(channelId), exact: true });
  }, [qc, channelId, enabled]);

  return query;
}
