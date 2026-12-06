// 공개 채널 참여 mutation → 채널 목록과, 참여한 채널의 상세·멤버·메시지 무효화(비멤버로 받아 둔 캐시가 멤버 기준으로 다시 받아지도록, WP-2453).
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { messagingApi } from '../../api/messaging';
import { handleApiError } from '../../lib/api-error';
import { messagingKeys } from './messagingKeys';

export function useJoinChannel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (channelId: number) => messagingApi.joinChannel(channelId).then((r) => r.data),
    // 무효화를 기다리지 않는다 — 돌려주면 다시 받기(메시지 여러 페이지 포함)가 끝날 때까지 isPending 이 남아 참여 단추가 잠긴다.
    onSuccess: (_data, channelId) => {
      void qc.invalidateQueries({ queryKey: messagingKeys.channels() });
      void qc.invalidateQueries({ queryKey: messagingKeys.detail(channelId) });
      void qc.invalidateQueries({ queryKey: messagingKeys.members(channelId) });
      void qc.invalidateQueries({ queryKey: messagingKeys.messages(channelId) });
    },
    onError: (err) => handleApiError(err, '채널 참여에 실패했습니다'),
  });
}
