// 대화 묶음 펼침 조회(WP-2982) — 묶음 행을 펼칠 때 그 대화에 속한 모든 메일(최신순)을 받는다.
// 펼친 행에서만 부르므로 enabled 로 켜고 끈다. 목록 캐시('mail-messages')와 분리된 키라 읽음 낙관 갱신이 닿지 않는다.
import { queryOptions, useQuery } from '@tanstack/react-query';

import { getMailConversation } from '../../api/mailMessages';
import { mailMessageKeys } from './mailMessageKeys';

/**
 * 대화 조회의 키·요청 — 펼친 행의 훅(useMailConversation)과 목록 화면의 유지 사본 다시 세기(qc.fetchQuery)가 같은 캐시를 쓰게 한 곳에 둔다.
 */
export function mailConversationQueryOptions(id: number) {
  return queryOptions({
    queryKey: mailMessageKeys.conversation(id),
    queryFn: ({ signal }) => getMailConversation(id, signal),
  });
}

/**
 * 한 메일이 속한 대화의 모든 메일. id 가 없거나 enabled=false 면 요청하지 않는다.
 * 새 메일·읽음·별표 변화는 대화 키(['mail','conversation'])를 무효화해 다시 받는다 —
 * SSE 메일 변경(lib/resourceInvalidation 의 mail 핸들러)과 한 통 읽음 전환(useToggleRead)이 맡는다.
 */
export function useMailConversation(id: number | null, enabled: boolean) {
  return useQuery({
    ...mailConversationQueryOptions(id ?? 0),
    enabled: enabled && id != null,
  });
}
