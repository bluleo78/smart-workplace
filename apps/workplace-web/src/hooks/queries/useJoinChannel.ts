// 공개 채널 참여 mutation → 채널 목록과, 참여한 채널의 상세·멤버·메시지 무효화(비멤버로 받아 둔 캐시가 멤버 기준으로 다시 받아지도록, WP-2453).
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { messagingApi } from '../../api/messaging';
import { handleApiError } from '../../lib/api-error';
import type { ChannelResponse } from '../../types/messaging';
import { messagingKeys } from './messagingKeys';

export function useJoinChannel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (channelId: number) => messagingApi.joinChannel(channelId).then((r) => r.data),
    // 무효화를 기다리지 않는다 — 돌려주면 다시 받기(메시지 여러 페이지 포함)가 끝날 때까지 isPending 이 남고, 부르는 쪽의
    // mutate onSuccess(멤버 창의 읽음 기준점 고정 등)도 그만큼 늦어진다.
    // 탐색 결과 캐시는 그 자리에서 member 로 고친다 — 다시 받기 전에도 탐색 창의 그 줄이 「참여 중」이 되어 「참여」가 다시 눌리지 않게(WP-2453 리뷰 후속).
    onSuccess: (_data, channelId) => {
      qc.setQueriesData<ChannelResponse[]>({ queryKey: messagingKeys.discoverAll() }, (list) =>
        list?.map((c) => (c.id === channelId ? { ...c, member: true } : c)),
      );
      // 채널 상세도 같다 — 탐색 창에서 참여한 채널을 열 때 옛 비멤버 상세로 참여 안내가 먼저 비치지 않게(WP-3635).
      qc.setQueryData<ChannelResponse>(messagingKeys.detail(channelId), (c) =>
        c && !c.member ? { ...c, member: true, role: c.role ?? 'MEMBER' } : c,
      );
      void qc.invalidateQueries({ queryKey: messagingKeys.channels() });
      void qc.invalidateQueries({ queryKey: messagingKeys.discoverAll() });
      void qc.invalidateQueries({ queryKey: messagingKeys.detail(channelId) });
      void qc.invalidateQueries({ queryKey: messagingKeys.members(channelId) });
      void qc.invalidateQueries({ queryKey: messagingKeys.messages(channelId) });
    },
    // 그 사이 채널이 보관·비공개·삭제로 바뀌어 거절됐을 수 있다 — 상세를 다시 받아 소용없는 「참여」가 남지 않게 한다(WP-3635).
    onError: (err, channelId) => {
      handleApiError(err, '채널 참여에 실패했습니다');
      void qc.invalidateQueries({ queryKey: messagingKeys.detail(channelId) });
    },
  });
}
