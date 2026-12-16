// AGENT 유저 목록 + 생성/삭제 mutation. queryKey 는 ['agents'] 단일.

import { hashKey, keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  renameAgent,
  reorderAgents,
  setAgentRuntime,
} from "../../api/agents";
import { extractApiErrorCode, handleApiError, isConflictError } from "../../lib/api-error";
import type { AgentResponse, AgentRuntime } from "../../types/agent";
import { agentGroupKeys, agentKeys } from "./agentKeys";
import { isLastPendingMutation } from "./isLastPendingMutation";
import { invalidateAllProjectMembers } from "./useProjectMembers";

// 키 팩토리는 agentKeys.ts — 기존 import 가 그대로 되도록 다시 내보낸다.
export { agentKeys };

// includePersonal=true 면 개인 비서(자동 생성 AGENT)까지 포함해 조회한다.
// options.enabled=false 면 조회하지 않는다(WP-2476 — 필요할 때만 부르는 보조 조회용). 기본 true.
// options.keepPrevious=true 면 includePersonal 을 바꿔 새 목록을 받는 동안 이전 목록을 그대로 둔다
// (WP-2480 — 목록 화면의 「개인 비서 표시」 토글 중 표·공통 비서 배너가 사라졌다 다시 생기지 않게). 기본 false.
export function useAgents(
  includePersonal = false,
  { enabled = true, keepPrevious = false }: { enabled?: boolean; keepPrevious?: boolean } = {},
) {
  return useQuery({
    queryKey: agentKeys.list(includePersonal),
    queryFn: () => listAgents(includePersonal),
    enabled,
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  });
}

// 에이전트 한 명 — 상세 페이지용. id 가 숫자가 아니면(잘못된 주소) 부르지 않는다.
export function useAgent(id: number | null) {
  return useQuery({
    queryKey: agentKeys.detail(id ?? 0),
    queryFn: () => getAgent(id!),
    enabled: id != null,
  });
}

export function useCreateAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: createAgent,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: agentKeys.all });
      toast.success("에이전트를 추가했습니다");
    },
    // 실패 토스트는 두지 않는다 — 새 에이전트 창이 서버 거절을 창 안 오류 줄로 보인다(WP-1559).
  });
}

// AGENT 이름/식별자 변경. 성공 시 목록 갱신 + 토스트.
export function useRenameAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      userId,
      ...body
    }: { userId: number } & Parameters<typeof renameAgent>[1]) =>
      renameAgent(userId, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: agentKeys.all });
      toast.success("에이전트를 변경했습니다");
    },
    onError: (e) => handleApiError(e, "에이전트 변경에 실패했습니다"),
  });
}

export function useDeleteAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteAgent,
    onSuccess: (result, userId) => {
      // 지운 AI 의 상세 조회는 다시 읽지 않는다 — 상세 화면이 목록으로 넘어가기 전에 404 로 「찾을 수 없어요」가 잠깐 뜨지 않게.
      const deletedDetail = result === "DELETED" ? agentKeys.detail(userId) : null;
      qc.invalidateQueries({
        queryKey: agentKeys.all,
        predicate: (q) => deletedDetail == null || q.queryHash !== hashKey(deletedDetail),
      });
      // 남은 기록이 있는 AI 는 서버가 삭제 대신 사용을 중지한다(WP-705) — 무엇이 일어났는지 그대로 알린다.
      toast.success(
        result === "DEACTIVATED"
          ? "남은 기록이 있어 삭제 대신 사용을 중지했습니다"
          : "에이전트를 삭제했습니다",
      );
    },
    onError: (e) => handleApiError(e, "에이전트 삭제에 실패했습니다"),
  });
}

// 실행 방식(내부·외부) 변경. 409(비서 지정 등) 사유는 서버 message 를 handleApiError 가 토스트로 보여준다.
export function useSetAgentRuntime() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      userId,
      runtime,
    }: {
      userId: number;
      runtime: AgentRuntime;
    }) => setAgentRuntime(userId, runtime),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: agentKeys.all });
      toast.success("실행 방식을 변경했습니다");
    },
    onError: (e) => handleApiError(e, "실행 방식 변경에 실패했습니다"),
  });
}

/** 순서 저장 409(목록이 그 사이 바뀜) 서버 코드 — 서버 AgentOrderMismatchException.CODE. */
const ORDER_MISMATCH_CODE = "AGENT_ORDER_MISMATCH";
const ORDER_MISMATCH_MESSAGE = "에이전트 목록이 바뀌어 다시 불러왔어요 — 다시 순서를 정해 주세요";
/** 순서 저장 404(그 사이 다른 관리자가 그룹을 지움) 서버 코드. */
const GROUP_NOT_FOUND_CODE = "AGENT_GROUP_NOT_FOUND";
const GROUP_CHANGED_MESSAGE = "그룹이 바뀌었어요. 목록을 새로 불러왔어요.";
const REORDER_MUTATION_KEY = [...agentKeys.all, "reorder"] as const;
/** 순서 저장 실패 토스트의 고정 id — 연달아 옮기다 대기 중인 저장이 줄줄이 실패해도 토스트가 한 장만 남게(같은 id 는 새 문구로 바뀐다). */
export const REORDER_ERROR_TOAST_ID = "agent-reorder-error";

/** 순서 저장 입력 — groupIds 는 agentIds 와 같은 길이의 새 소속(null=그룹 없음), 빼면 소속 유지(WP-2916). */
export type ReorderAgentsInput = { agentIds: number[]; groupIds?: (number | null)[] };

/**
 * 에이전트 순서 바꾸기(WP-2915) — 낙관적 갱신. 보낸 id(개인 비서 제외)가 캐시의 비개인 줄과 정확히 같을 때만
 * 개인 비서 표시 여부(includePersonal false/true) 두 캐시 모두를 새 순서로 바꾸고, 개인 비서 줄은 뒤에 그대로 둔다.
 * id 가 어긋나면(그 사이 목록이 바뀜) 건드리지 않아 서버 409 와 다시 받기에 맡긴다. 실패하면 이전 값으로 되돌리고 토스트,
 * 끝나면 서버 목록으로 맞춘다.
 * 연달아 옮길 때: scope 는 저장 요청(mutationFn)만 차례로 보내고 onMutate 는 곧바로 돈다. 그래서 앞 저장의 롤백·다시 받기가
 * 뒤 이동의 낙관적 순서를 덮을 수 있으므로, 대기 중인 순서 저장이 이 한 건뿐일 때(마지막 저장)만 롤백·다시 받기를 한다.
 * 뒤에 저장이 남았으면 건너뛰고 마지막 저장이 끝날 때 서버 목록으로 맞춘다.
 */
export function useReorderAgents() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: REORDER_MUTATION_KEY,
    scope: { id: "agent-order" },
    mutationFn: ({ agentIds, groupIds }: ReorderAgentsInput) => reorderAgents(agentIds, groupIds),
    onMutate: async ({ agentIds, groupIds }) => {
      // 진행 중인 조회(30초 다시 받기 등)가 낙관적 값을 덮어쓰지 않게 먼저 멈춘다.
      await Promise.all([
        qc.cancelQueries({ queryKey: agentKeys.list(false) }),
        qc.cancelQueries({ queryKey: agentKeys.list(true) }),
      ]);
      const previous: [readonly unknown[], AgentResponse[]][] = [];
      for (const include of [false, true]) {
        const key = agentKeys.list(include);
        const prev = qc.getQueryData<AgentResponse[]>(key);
        if (!prev) continue;
        previous.push([key, prev]);
        const regular = prev.filter((a) => a.type !== "PERSONAL");
        const byId = new Map(regular.map((a) => [a.id, a]));
        const ordered = agentIds.map((id) => byId.get(id)).filter((a): a is AgentResponse => !!a);
        // 중복 id 가 있으면 길이만 맞아도 한 에이전트가 두 번 나오고, 모르는 id 는 ordered 에서 빠져 길이가 어긋난다 — 둘 다 낙관적으로 쓰지 않는다.
        if (ordered.length !== regular.length || new Set(agentIds).size !== regular.length) continue;
        // groupIds 가 agentIds 와 같은 길이로 왔으면 각 줄의 groupId 도 함께 새 소속으로 바꾼다(WP-2916).
        const regrouped =
          groupIds && groupIds.length === agentIds.length
            ? ordered.map((a, i) => ({ ...a, groupId: groupIds[i] }))
            : ordered;
        qc.setQueryData<AgentResponse[]>(key, [...regrouped, ...prev.filter((a) => a.type === "PERSONAL")]);
      }
      return { previous };
    },
    onError: (e, _ids, ctx) => {
      // 뒤에 대기 중인 저장이 있으면 되돌리지 않는다 — 뒤 이동의 낙관적 순서를 덮고, 마지막 저장의 다시 받기가 맞춘다.
      if (isLastPendingMutation(qc, REORDER_MUTATION_KEY)) ctx?.previous.forEach(([key, data]) => qc.setQueryData(key, data));
      const groupGone = extractApiErrorCode(e) === GROUP_NOT_FOUND_CODE;
      // 지워진 그룹 때문에 실패하면 그룹 목록도 다시 읽는다 — 에이전트 목록은 마지막 저장의 onSettled 가 다시 읽는다.
      if (groupGone) qc.invalidateQueries({ queryKey: agentGroupKeys.all });
      toast.error(
        groupGone
          ? GROUP_CHANGED_MESSAGE
          : isConflictError(e) && extractApiErrorCode(e) === ORDER_MISMATCH_CODE
            ? ORDER_MISMATCH_MESSAGE
            : "순서를 저장하지 못했습니다",
        { id: REORDER_ERROR_TOAST_ID },
      );
    },
    onSettled: () => {
      if (!isLastPendingMutation(qc, REORDER_MUTATION_KEY)) return;
      // 에이전트 순서가 구성원 응답의 AI 순서를 정하므로 고르는 곳 목록도 다시 읽는다(WP-2917).
      invalidateAllProjectMembers(qc);
      return qc.invalidateQueries({ queryKey: agentKeys.all });
    },
  });
}
