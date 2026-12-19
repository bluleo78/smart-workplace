// 메시지 작성 mutation + optimistic UI. 임시 id 는 음수. onSuccess 시 서버 id 로 치환(임시 행이 사라졌으면 삽입) + id dedup
// (SSE self-echo 가 같은 id 를 먼저 넣었을 수 있음). onError 시 그 전송의 임시 행만 걷고(스냅숏 복원 X — 다른 전송·SSE 행 보존, WP-1872) + toast.
import { type InfiniteData, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { messagingApi } from '../../api/messaging';
import { handleApiError } from '../../lib/api-error';
import { failedWithoutData } from '../../lib/queryFailure';
import type {
  CreateMessageRequest,
  MessagePage,
  MessageResponse,
  UserKind,
} from '../../types/messaging';
import { withLatestLinkPreviews } from './linkPreviewCache';
import { messagingKeys } from './messagingKeys';
import { beginOptimisticSend, finishOptimisticSend, optimisticSendKey, removeOptimisticRow, settleOptimisticRow } from './optimisticRows';

interface MeContext {
  id: number;
  name: string;
  kind: UserKind;
}

export function useCreateMessage(channelId: number, me: MeContext) {
  const qc = useQueryClient();

  return useMutation({
    // 같은 대화의 진행 중 전송 수를 세어 목록 복구를 마지막 전송 뒤 한 번만 하게 한다(WP-1872).
    mutationKey: optimisticSendKey(messagingKeys.messages(channelId)),
    mutationFn: (payload: CreateMessageRequest) =>
      messagingApi.createMessage(channelId, payload).then((r) => r.data),

    onMutate: async (payload) => {
      const key = messagingKeys.messages(channelId);
      // 조회 취소 + 복구 필요 표시(캐시 없음/진행 중 조회). 스냅숏은 들고 가지 않는다.
      await beginOptimisticSend(qc, key);

      const tempId = -Math.floor(Math.random() * 1_000_000_000);
      const optimistic: MessageResponse = {
        id: tempId,
        channelId,
        authorId: me.id,
        authorName: me.name,
        authorKind: me.kind,
        body: payload.body,
        mentions: [], // optimistic — 서버 응답 시 실제값으로 치환
        parentMessageId: null, // 메인 컴포저는 최상위 메시지만 작성
        replyCount: 0,
        unreadReplyCount: 0, // optimistic 메시지는 본인 작성이므로 미읽음 없음
        followed: false, // 팔로우 여부는 서버 응답에서 결정
        reactions: [],
        attachments: [], // optimistic — 서버 응답 시 실제값으로 치환
        driveLinks: [], // optimistic — 서버 응답 시 실제값으로 치환 (#80)
        createdAt: new Date().toISOString(),
        editedAt: null,
        deleted: false,
      };

      // 목록 조회가 이미 실패해 데이터가 없으면 합성 캐시를 만들지 않는다(WP-3052) — 만들면 화면의
      // 「메시지를 불러오지 못했습니다」가 사라지고 보낸 메시지 하나만 남아 대화가 비어 보인다.
      // 전송 뒤 복구 재조회(beginOptimisticSend 가 표시)가 목록을 다시 받는다.
      // 판정은 화면의 실패 안내와 같은 공용 규칙(failedWithoutData)으로 한다 — 둘이 어긋나면 안내와 캐시가 따로 논다.
      const state = qc.getQueryState(key);
      const listFailed = failedWithoutData({ data: state?.data, errorUpdateCount: state?.errorUpdateCount ?? 0 });

      qc.setQueryData<InfiniteData<MessagePage>>(key, (old) => {
        if (!old) {
          if (listFailed) return old;
          return {
            pages: [{ items: [optimistic], nextCursor: null, hasMore: false }],
            pageParams: [undefined],
          };
        }
        const [first, ...rest] = old.pages;
        return { ...old, pages: [{ ...first, items: [optimistic, ...first.items] }, ...rest] };
      });

      // listFailed 면 화면에 낙관 행이 없다 — 성공을 따로 알린다(onSuccess).
      return { tempId, listFailed };
    },

    onSuccess: (saved, _payload, ctx) => {
      const key = messagingKeys.messages(channelId);
      // POST 응답은 링크 미리보기를 가져오기 전 상태다(WP-874) — echo 에 이미 붙은 미리보기 SSE 값을 살린다.
      const next = withLatestLinkPreviews(qc, channelId, saved);
      // 임시 행이 사라졌으면 저장 행을 넣고, 복구가 필요하면 마지막 전송 뒤 목록을 다시 부른다(WP-1872).
      if (ctx) settleOptimisticRow(qc, key, ctx.tempId, next, 'start');
      // 목록이 실패한 채 보낸 메시지는 화면에 흔적이 없어(낙관 행 없음) 복구 재조회까지 실패하면 보냈는지 알 수 없다 —
      // 다시 보내 중복되지 않게 전송 성공을 토스트로 알린다(WP-3052 리뷰 후속).
      if (ctx?.listFailed) toast.success('메시지를 보냈습니다 — 목록을 다시 불러오면 대화에 보입니다');
    },

    onError: (err, _payload, ctx) => {
      // 이 전송의 임시 행만 걷는다. 목록 복구는 마지막 전송이 끝날 때 한 번(WP-1872).
      if (ctx) removeOptimisticRow(qc, messagingKeys.messages(channelId), ctx.tempId);
      // onMutate 가 표시만 남기고 실패했으면(ctx 없음) 표시를 풀고 목록을 되살린다.
      else finishOptimisticSend(qc, messagingKeys.messages(channelId));
      handleApiError(err, '메시지 전송에 실패했습니다');
    },
  });
}
