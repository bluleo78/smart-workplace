// 에이전트 그룹 목록·변경 훅(WP-2916). 성공하면 에이전트 목록(agentKeys.all)과 그룹 목록을 함께 다시 읽는다 —
// 소속·순서가 두 곳에 걸쳐 있기 때문이다.

import { type QueryClient,useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

import {
  createAgentGroup,
  deleteAgentGroup,
  listAgentGroups,
  renameAgentGroup,
  reorderAgentGroups,
  setAgentGroup,
} from "../../api/agents";
import { extractApiErrorCode, handleApiError, isConflictError } from "../../lib/api-error";
import type { AgentGroup } from "../../types/agent";
import { agentGroupKeys, agentKeys } from "./agentKeys";
import { isLastPendingMutation } from "./isLastPendingMutation";
import { invalidateAllProjectMembers } from "./useProjectMembers";

// 키 팩토리는 agentKeys.ts — 기존 import 가 그대로 되도록 다시 내보낸다.
export { agentGroupKeys };

/** 이름 중복(409) 서버 코드 — 호출부가 입력 아래 문구로 보이므로 토스트에서 뺀다. */
const NAME_TAKEN_CODE = "AGENT_GROUP_NAME_TAKEN";

/** 그룹 목록 — 화면 순서대로. */
export function useAgentGroups() {
  return useQuery({ queryKey: agentGroupKeys.all, queryFn: listAgentGroups });
}

/**
 * 에이전트가 가리키는 그룹이 받은 그룹 목록에 없으면(다른 관리자가 만든 그룹) 그룹 목록을 다시 받는다(WP-2916 리뷰 후속).
 * 같은 모르는 id 묶음은 한 번만 받는다 — 받아도 없으면 되풀이하지 않게. 모두 아는 그룹이 되면 기록이 비어, 나중에 같은 id 가 다시 모르는
 * 그룹이 되면 또 받는다. 목록 탭(여러 에이전트)과 AI 상세(한 에이전트)가 같은 규칙을 쓴다.
 */
export function useRefetchGroupsIfUnknown(groupIds: readonly (number | null | undefined)[], groups: AgentGroup[] | undefined) {
  const qc = useQueryClient();
  const lastKey = useRef("");
  // 그룹 목록을 받기 전에는 판단하지 않는다(null). 받은 뒤에는 모르는 id 를 정렬해 이은 문자열 — 효과의 의존값을 원시값으로 둔다.
  const known = groups ? new Set(groups.map((g) => g.id)) : null;
  const missingKey = known
    ? [...new Set(groupIds.filter((id): id is number => id != null && !known.has(id)))].sort((a, b) => a - b).join(",")
    : null;
  useEffect(() => {
    if (missingKey == null || missingKey === lastKey.current) return;
    lastKey.current = missingKey;
    if (missingKey !== "") void qc.invalidateQueries({ queryKey: agentGroupKeys.all });
  }, [missingKey, qc]);
}

/** 두 목록(에이전트·그룹)을 다시 읽게 한다 — 돌려준 약속은 그룹 목록을 받으면 끝난다. 에이전트 목록은 기다리지 않는다. */
function refetchBoth(qc: QueryClient) {
  // 구성원 응답이 그룹 이름·순서를 실으므로 고르는 곳 목록도 다시 읽는다(WP-2917).
  invalidateAllProjectMembers(qc);
  void qc.invalidateQueries({ queryKey: agentKeys.all });
  return qc.invalidateQueries({ queryKey: agentGroupKeys.all });
}

/** 두 목록을 다시 읽게 한다 — 기다리지 않는다. */
function invalidateBoth(qc: QueryClient) {
  void refetchBoth(qc);
}

/** 실패 토스트 — 이름 중복은 호출부가 보여 주므로 건너뛴다. */
function onNameError(fallback: string) {
  return (e: unknown) => {
    if (extractApiErrorCode(e) === NAME_TAKEN_CODE) return;
    handleApiError(e, fallback);
  };
}

/** 그룹 만들기 — agentId 가 있으면 그 에이전트를 바로 넣는다. 호출부가 mutateAsync 로 409 를 받아 입력 아래에 보일 수 있다. */
export function useCreateAgentGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; agentId?: number }) => createAgentGroup(body),
    onSuccess: () => invalidateBoth(qc),
    onError: onNameError("그룹을 만들지 못했습니다"),
  });
}

/** 그룹 이름 바꾸기. */
export function useRenameAgentGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) => renameAgentGroup(id, name),
    onSuccess: () => invalidateBoth(qc),
    onError: onNameError("그룹 이름을 바꾸지 못했습니다"),
  });
}

const GROUP_ORDER_MISMATCH_CODE = "AGENT_GROUP_ORDER_MISMATCH";
const GROUP_ORDER_MISMATCH_MESSAGE = "그룹 목록이 바뀌어 다시 불러왔어요 — 다시 순서를 정해 주세요";
const GROUP_REORDER_MUTATION_KEY = [...agentGroupKeys.all, "reorder"] as const;
/** 그룹 순서 저장 실패 토스트의 고정 id — 연달아 실패해도 한 장만 남는다. */
export const GROUP_REORDER_ERROR_TOAST_ID = "agent-group-reorder-error";

/**
 * 그룹 순서 바꾸기 — 낙관적 갱신. 에이전트 순서 훅과 같이 연달아 끌 때를 다룬다: scope 로 저장 요청을 차례로 보내
 * 옛 순서가 나중에 서버에 닿지 않게 하고, 롤백·다시 받기는 대기 중인 저장이 이 한 건뿐일 때(마지막)만 한다
 * (앞 저장의 낡은 스냅샷이 뒤 이동의 낙관적 순서를 덮지 않게). 실패 토스트는 고정 id 로 한 장만, 409 는 전용 문구.
 */
export function useReorderAgentGroups() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: GROUP_REORDER_MUTATION_KEY,
    scope: { id: "agent-group-order" },
    mutationFn: (groupIds: number[]) => reorderAgentGroups(groupIds),
    onMutate: async (groupIds) => {
      // 진행 중인 조회가 낙관적 값을 덮지 않게 먼저 멈춘다.
      await qc.cancelQueries({ queryKey: agentGroupKeys.all });
      const previous = qc.getQueryData<AgentGroup[]>(agentGroupKeys.all);
      if (previous) {
        const byId = new Map(previous.map((g) => [g.id, g]));
        const ordered = groupIds.map((id) => byId.get(id)).filter((g): g is AgentGroup => !!g);
        // 모르는 id·중복이 섞이면 낙관적으로 쓰지 않는다 — 서버 409 와 다시 받기에 맡긴다.
        if (ordered.length === previous.length && new Set(groupIds).size === previous.length) {
          qc.setQueryData<AgentGroup[]>(agentGroupKeys.all, ordered);
        }
      }
      return { previous };
    },
    onError: (e, _ids, ctx) => {
      // 뒤에 대기 중인 저장이 있으면 되돌리지 않는다 — 마지막 저장의 다시 받기가 서버 목록으로 맞춘다.
      if (ctx?.previous && isLastPendingMutation(qc, GROUP_REORDER_MUTATION_KEY)) qc.setQueryData(agentGroupKeys.all, ctx.previous);
      toast.error(
        isConflictError(e) && extractApiErrorCode(e) === GROUP_ORDER_MISMATCH_CODE
          ? GROUP_ORDER_MISMATCH_MESSAGE
          : "그룹 순서를 저장하지 못했습니다",
        { id: GROUP_REORDER_ERROR_TOAST_ID },
      );
    },
    onSettled: () => {
      if (!isLastPendingMutation(qc, GROUP_REORDER_MUTATION_KEY)) return;
      // 그룹 순서가 구성원 응답의 AI 순서를 정하므로 고르는 곳 목록도 다시 읽는다(WP-2917).
      invalidateAllProjectMembers(qc);
      return qc.invalidateQueries({ queryKey: agentGroupKeys.all });
    },
  });
}

/** 그룹 지우기 — 소속 에이전트는 서버가 그룹 없음 맨 끝으로 옮긴다. */
export function useDeleteAgentGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => deleteAgentGroup(id),
    onSuccess: () => {
      toast.success("그룹을 지웠습니다");
      // 그룹 목록을 다시 받을 때까지 끝난 것으로 보지 않는다 — 그동안 남아 있는 머리줄에서 또 지우지 않게(WP-3674).
      // 머리줄은 그룹 목록만 와도 사라지므로, 늦은 에이전트 목록까지 기다리면 그사이 초점이 body 에 있다.
      return refetchBoth(qc);
    },
    onError: (e) => handleApiError(e, "그룹을 지우지 못했습니다"),
  });
}

/** 에이전트의 그룹 바꾸기 — AI 상세·메뉴에서 쓴다. */
export function useSetAgentGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, groupId }: { userId: number; groupId: number | null }) => setAgentGroup(userId, groupId),
    onSuccess: () => invalidateBoth(qc),
    onError: (e) => handleApiError(e, "그룹을 바꾸지 못했습니다"),
  });
}
