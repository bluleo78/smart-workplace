// 연달아 보내는 순서 저장의 「마지막 건」 판정(WP-2915·2916) — 에이전트·그룹 순서 훅이 함께 쓴다.

import type { MutationKey, QueryClient } from "@tanstack/react-query";

/** 지금 끝나는 변경이 같은 키의 대기 중인 마지막 건인가 — 끝나는 중인 자신도 아직 pending 으로 세어진다. */
export function isLastPendingMutation(qc: QueryClient, mutationKey: MutationKey): boolean {
  return qc.isMutating({ mutationKey }) === 1;
}
