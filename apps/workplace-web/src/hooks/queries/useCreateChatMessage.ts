// 메시지 작성 mutation + optimistic UI.
// 임시 메시지 id 는 음수 (UI 키로만 쓰임) — onSuccess 시 서버 응답 id 로 replace(임시 행이 사라졌으면 insert).
// onError 시 그 전송의 임시 행만 걷고(스냅숏 복원 X — 다른 전송·SSE 행 보존, WP-1872) + toast.
// 다른 사람의 동시 메시지는 SSE(useChatStream)가 캐시에 넣으므로 onSettled 재요청은 두지 않는다 (네트워크 절약).

import { type InfiniteData,useMutation, useQueryClient } from '@tanstack/react-query';

import { chatApi } from '../../api/chat';
import type { MentionCandidate } from '../../components/mentions/types';
import { handleApiError } from '../../lib/api-error';
import { hydrateMentions } from '../../lib/chat-mentions';
import { failedWithoutDataInCache } from '../../lib/queryFailure';
import type {
  ChatMessagePage,
  ChatMessageResponse,
  CreateChatMessageRequest,
  UserKind,
} from '../../types/chat';
import { chatKeys } from './chatKeys';
import { beginOptimisticSend, finishOptimisticSend, optimisticSendKey, removeOptimisticRow, settleOptimisticRow } from './optimisticRows';

interface MeContext {
  id: number;
  name: string;
  kind: UserKind;
}

export function useCreateChatMessage(
  threadId: number,
  me: MeContext,
  // 낙관적 메시지의 멘션 칩 이름에 쓰는 후보 — 이슈챗은 참여자 + 프로젝트 AI(WP-1492)를 넘긴다.
  members: MentionCandidate[],
  // 목록 캐시가 아직 없을 때(첫 조회 진행 중·시드만 있는 상태) 낙관 행의 바닥으로 삼을 첫 페이지(WP-3064 리뷰).
  // 없으면 합성 1페이지가 낙관 행만 남겨, 열자마자 시드로 보던 메시지가 전송하는 순간 사라졌다가 재조회 뒤 되돌아왔다.
  fallbackFirstPage?: ChatMessagePage,
) {
  const qc = useQueryClient();

  return useMutation({
    // 같은 대화의 진행 중 전송 수를 세어 목록 복구를 마지막 전송 뒤 한 번만 하게 한다(WP-1872).
    mutationKey: optimisticSendKey(chatKeys.messages(threadId)),
    mutationFn: (payload: CreateChatMessageRequest) =>
      chatApi.createMessage(threadId, payload).then((r) => r.data),

    onMutate: async (payload) => {
      const key = chatKeys.messages(threadId);
      // 조회 취소 + 복구 필요 표시(캐시 없음/진행 중 조회). 스냅숏은 들고 가지 않는다.
      await beginOptimisticSend(qc, key);

      // WP-3064: 목록이 이미 실패했다면 합성 1페이지를 만들지 않는다 — 실패 안내가 보이게 목록은 그대로 두고,
      // 전송 끝난 뒤 복구 재조회로 진짜 목록을 되살린다(합성 캐시는 data 를 채워 실패 판정을 지운다).
      if (failedWithoutDataInCache(qc, key)) return undefined;

      const tempId = -Math.floor(Math.random() * 1_000_000_000);
      const optimistic: ChatMessageResponse = {
        id: tempId,
        threadId,
        authorId: me.id,
        authorName: me.name,
        authorKind: me.kind,
        body: payload.body,
        // optimistic 단계에서도 멘션 칩이 올바른 이름으로 보이도록 멤버 목록으로 hydrate (#43).
        mentions: hydrateMentions(payload.body, members),
        attachments: [], // #358: optimistic 단계에서는 빈 배열 (Task 11에서 정제)
        driveLinks: [], // #358: optimistic 단계에서는 빈 배열 (Task 11에서 정제)
        createdAt: new Date().toISOString(),
        editedAt: null,
        deleted: false,
      };

      qc.setQueryData<InfiniteData<ChatMessagePage>>(key, (old) => {
        if (!old) {
          // 캐시가 아직 없으면(첫 조회 진행 중) 시드 첫 페이지를 바닥으로 삼는다 — 시드 메시지가 전송 중 사라지지 않게.
          const base = fallbackFirstPage ?? { items: [], nextCursor: null, hasMore: false };
          return {
            pages: [{ ...base, items: [optimistic, ...base.items] }],
            pageParams: [undefined],
          };
        }
        const [first, ...rest] = old.pages;
        return {
          ...old,
          pages: [{ ...first, items: [optimistic, ...first.items] }, ...rest],
        };
      });

      return { tempId };
    },

    onSuccess: (saved, _payload, ctx) => {
      const key = chatKeys.messages(threadId);
      // 임시 행 → 서버 메시지 치환(없으면 삽입, SSE echo 와 id dedup), 복구가 필요하면 마지막 전송 뒤 목록 재조회(WP-1872).
      if (ctx) settleOptimisticRow(qc, key, ctx.tempId, saved, 'start');
      else finishOptimisticSend(qc, key);
    },

    onError: (err, _payload, ctx) => {
      // 이 전송의 임시 행만 걷는다. 목록 복구는 마지막 전송이 끝날 때 한 번(WP-1872).
      if (ctx) removeOptimisticRow(qc, chatKeys.messages(threadId), ctx.tempId);
      // onMutate 가 표시만 남기고 실패했으면(ctx 없음) 표시를 풀고 목록을 되살린다.
      else finishOptimisticSend(qc, chatKeys.messages(threadId));
      handleApiError(err, '메시지 전송에 실패했습니다');
    },
  });
}
