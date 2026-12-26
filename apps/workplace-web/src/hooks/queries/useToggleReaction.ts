// 리액션 토글. 현재 reacted 상태로 add/remove 결정. 낙관적: 채널·모든 스레드 캐시에서
// 해당 messageId 의 reactions 를 patch. 실패 시 invalidate 로 서버 재동기화.
//
// 주의(#702): reacted 판정은 클릭 시점 렌더 클로저(`message` 인자)가 아니라, mutate() 호출
// 시점에 최신 쿼리 캐시를 다시 읽어 결정한다. 같은 버튼을 짧은 시간 안에 연속 클릭하면(더블
// 클릭 등) 클로저로 캡처된 message.reactions 는 stale 값을 참조해 매 클릭이 동일하게
// "미반응"으로 오판, 카운트가 클릭 횟수만큼 누적된다. 서버는 unique + ON CONFLICT DO NOTHING
// 이라 실제로는 1건만 반영되므로 캐시가 서버와 영구히 어긋난다.
//
// reacted 판정은 TanStack 의 mutationFn(항상 onMutate 이후 실행되어 이미 패치된 캐시를
// 보게 됨) 이 아니라, mutate() 호출 시점(= 클릭 이벤트 핸들러가 동기적으로 실행되는 시점)에
// 단 한 번만 계산해 onMutate/mutationFn 양쪽에 동일한 값으로 전달한다. 이렇게 해야 연속
// 클릭에서도 각 클릭이 "그 순간의" 최신 캐시를 반영해 add/remove 를 올바르게 alternate 한다.
// (onSuccess 에서 매번 invalidate 하는 방식은 성공 시마다 목록을 재조회해 깜빡임을 유발하므로
// 채택하지 않는다 — 위 판정 자체가 누적 오차를 원천 차단하고, onError 의 기존 invalidate 로도
// 실패 시 정합은 충분히 복구된다.)
import {
  type InfiniteData,
  type QueryClient,
  useMutation,
  type UseMutationResult,
  useQueryClient,
} from '@tanstack/react-query';

import { messagingApi } from '../../api/messaging';
import { handleApiError } from '../../lib/api-error';
import { applyReaction } from '../../lib/reactions';
import type { MessagePage, MessageResponse } from '../../types/messaging';
import { messagingKeys } from './messagingKeys';
import { writeAllThreads } from './threadCacheWrite';

interface ToggleReactionArgs {
  message: MessageResponse;
  emoji: string;
}

interface ToggleReactionVars {
  messageId: number;
  emoji: string;
  reacted: boolean;
}

export function useToggleReaction(
  channelId: number,
): Omit<UseMutationResult<void, unknown, ToggleReactionVars>, 'mutate'> & {
  mutate: (args: ToggleReactionArgs) => void;
} {
  const qc = useQueryClient();

  const mutation = useMutation({
    mutationFn: ({ messageId, emoji, reacted }: ToggleReactionVars) =>
      reacted ? messagingApi.removeReaction(messageId, emoji) : messagingApi.addReaction(messageId, emoji),

    onMutate: ({ messageId, emoji, reacted }) => {
      const delta = reacted ? -1 : (1 as 1 | -1);
      patchReactionEverywhere(qc, channelId, messageId, { emoji, delta, isMe: true });
    },

    // 반응자 목록(WP-106) 무효화는 서버 반영 뒤(onSettled)에 한다. onMutate 에서 하면 열려 있는 호버 카드가 POST/DELETE 와
    // 경합해 반영 전 목록을 재조회하고 그대로 30초 fresh 로 캐시한다. 내 토글은 SSE self-echo 가 걸러지므로 여기서 직접 무효화.
    onSettled: (_data, _err, { messageId }) => {
      qc.invalidateQueries({ queryKey: messagingKeys.reactorsOf(messageId) });
    },

    onError: (err, { messageId, emoji, reacted }) => {
      // 낙관 반영을 먼저 거꾸로 쓴다 — 받던 스레드 조회가 끝난 뒤 다시 쓰는 리액션(patchReactionEverywhere)에
      // 실패한 이 토글이 남아, 아래에서 다시 받은 서버 값 위에 얹히지 않게 한다(WP-3678).
      patchReactionEverywhere(qc, channelId, messageId, { emoji, delta: reacted ? 1 : -1, isMe: true });
      // 정합 복구는 서버 재조회로(간단). 채널·스레드 캐시 무효화.
      qc.invalidateQueries({ queryKey: messagingKeys.messages(channelId) });
      qc.invalidateQueries({ queryKey: messagingKeys.threads() });
      handleApiError(err, '리액션 처리에 실패했습니다');
    },
  });

  return {
    ...mutation,
    mutate: ({ message, emoji }: ToggleReactionArgs) => {
      // mutate() 호출 시점(클릭 이벤트가 동기 처리되는 시점)의 최신 캐시로 reacted 판정.
      // onMutate/mutationFn 은 이 값을 그대로 사용하므로 재판정하지 않는다(순서 문제 회피).
      const reacted = isReactedNow(qc, channelId, message, emoji);
      mutation.mutate({ messageId: message.id, emoji, reacted });
    },
  };
}

/** 받아 둔 쪽들에서 메시지를 찾는다. */
const findInPages = (data: InfiniteData<MessagePage> | undefined, messageId: number) =>
  data?.pages.flatMap((p) => p.items).find((m) => m.id === messageId);

/** 채널 캐시 + 모든 스레드 캐시에서 messageId 로 메시지를 찾는다(없으면 undefined). */
export function findMessageInCache(
  qc: ReturnType<typeof useQueryClient>,
  channelId: number,
  messageId: number,
): MessageResponse | undefined {
  const channelData = qc.getQueryData<InfiniteData<MessagePage>>(messagingKeys.messages(channelId));
  const fromChannel = findInPages(channelData, messageId);
  if (fromChannel) return fromChannel;

  const threadCaches = qc.getQueriesData<InfiniteData<MessagePage>>({
    queryKey: messagingKeys.threads(),
  });
  for (const [, data] of threadCaches) {
    const fromThread = findInPages(data, messageId);
    if (fromThread) return fromThread;
  }
  return undefined;
}

/** emoji 에 대한 현재 reacted 여부를 최신 캐시에서 판정(캐시에 없으면 closure 값으로 fallback). */
function isReactedNow(
  qc: ReturnType<typeof useQueryClient>,
  channelId: number,
  message: MessageResponse,
  emoji: string,
): boolean {
  const latest = findMessageInCache(qc, channelId, message.id) ?? message;
  return latest.reactions.find((r) => r.emoji === emoji)?.reacted ?? false;
}

/** 리액션 하나의 변화 — applyReaction 의 인자. */
interface ReactionChange {
  emoji: string;
  delta: 1 | -1;
  isMe: boolean;
}

/**
 * 채널 메시지 캐시 + 모든 스레드 캐시에서 messageId 의 리액션에 변화를 적용한다.
 *
 * 스레드를 받는 중이면 그 결과가 조회 시작 때의 값으로 덮으므로 끝난 뒤 다시 쓰되(writeThread), 리액션은 더하고 빼는 값이라
 * 응답에 이미 든 것을 두 번 세면 안 된다(WP-3678).
 * - 내 것(isMe): 내가 눌렀는지(reacted)로 안다 — 이미 바라는 상태면 그대로 둔다. 실패를 되돌릴 때도 그사이 바뀐 것을 또 빼지 않는다.
 * - 남의 것: 그 이모지가 「적용하기 직전 값」이면 빠진 것이라 다시 적용하고, 「적용한 값」이면 든 것이라 둔다. 여러 변화가 이어졌으면
 *   차례로 맞물린다. 둘 다 아니면(그사이 다른 변화가 섞임·처음 받은 답글) 알 수 없어 서버 값을 다시 받는다.
 */
export function patchReactionEverywhere(
  qc: QueryClient,
  channelId: number,
  messageId: number,
  { emoji, delta, isMe }: ReactionChange,
) {
  /** 변화를 적용한 캐시 — 메시지가 없거나 내 것이 이미 바라는 상태면 undefined(바꿀 것 없음). */
  const apply = (old: InfiniteData<MessagePage>): InfiniteData<MessagePage> | undefined => {
    const reactions = findInPages(old, messageId)?.reactions;
    if (!reactions) return undefined;
    if (isMe && (reactions.find((r) => r.emoji === emoji)?.reacted ?? false) === delta > 0) return undefined;
    const next = applyReaction(reactions, emoji, delta, isMe);
    return {
      ...old,
      pages: old.pages.map((p) => ({ ...p, items: p.items.map((m) => (m.id === messageId ? { ...m, reactions: next } : m)) })),
    };
  };
  /** 그 이모지의 값을 견줄 수 있는 글자로 — 메시지가 없으면 undefined. */
  const stateOf = (data: InfiniteData<MessagePage> | undefined): string | undefined => {
    const reactions = findInPages(data, messageId)?.reactions;
    if (!reactions) return undefined;
    const reaction = reactions.find((r) => r.emoji === emoji);
    return reaction ? `${reaction.count}:${reaction.reacted}` : 'none';
  };

  qc.setQueryData<InfiniteData<MessagePage>>(messagingKeys.messages(channelId), (old) => old && (apply(old) ?? old));
  // 내 것은 apply 가 이미 바라는 상태인지 보므로 다시 쓸 때도 그대로 부른다.
  if (isMe) {
    writeAllThreads(qc, () => apply);
    return;
  }
  writeAllThreads(qc, (query) => {
    let before: string | undefined;
    let after: string | undefined;
    return (old, again) => {
      if (!again) {
        const next = apply(old);
        before = stateOf(old);
        after = stateOf(next ?? old);
        return next;
      }
      const now = stateOf(old);
      if (now === undefined || now === after) return undefined;
      if (now === before) return apply(old);
      queueMicrotask(() => void qc.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false }));
      return undefined;
    };
  });
}
