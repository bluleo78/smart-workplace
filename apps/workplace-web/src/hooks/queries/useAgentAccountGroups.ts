// AI 계정 그룹 목록·변경 훅(WP-2905) — 에이전트 그룹 훅(useAgentGroups, WP-2916)과 같은 꼴. 성공하면 계정 목록(agentAccountKeys.all)과
// 그룹 목록을 함께 다시 읽는다 — 소속·순서가 두 곳에 걸쳐 있기 때문이다.

import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  createAgentAccountGroup,
  deleteAgentAccountGroup,
  listAgentAccountGroups,
  renameAgentAccountGroup,
  reorderAgentAccountGroups,
  setAgentAccountGroup,
} from '../../api/agentAccounts';
import { extractApiErrorCode, handleApiError, isConflictError } from '../../lib/api-error';
import type { AgentAccountGroup, AgentAccountResponse } from '../../types/agentAccount';
import { isLastPendingMutation } from './isLastPendingMutation';
import { ACCOUNT_ORDER_MUTATION_KEY, ACCOUNT_ORDER_SCOPE, agentAccountGroupKeys, agentAccountKeys, invalidateAccountsAndGroups } from './useAgentAccounts';

// 키 팩토리는 useAgentAccounts.ts(순서 저장 훅과 순환 import 를 피하려고) — 기존 꼴대로 이 파일에서도 가져갈 수 있게 다시 내보낸다.
export { agentAccountGroupKeys };

/** 이름 중복(409) 서버 코드 — 「그룹 없음」 예약어도 같은 코드다. 호출부가 입력 아래 문구로 보이므로 토스트에서 뺀다. */
const NAME_TAKEN_CODE = 'AGENT_ACCOUNT_GROUP_NAME_TAKEN';

/** 그룹 목록 — 화면 순서대로. */
export function useAgentAccountGroups() {
  return useQuery({ queryKey: agentAccountGroupKeys.all, queryFn: listAgentAccountGroups });
}

/** 두 목록(계정·그룹)을 다시 읽게 한다 — 기다리지 않는다. */
function invalidateBoth(qc: QueryClient) {
  void invalidateAccountsAndGroups(qc);
}

/** 실패 처리 — 이름 중복(409)은 이름 입력(GroupNameInput)이 mutateAsync 로 받아 입력 아래에 보이므로 토스트에서 뺀다. 나머지는 토스트. */
function nameErrorHandler(fallback: string) {
  return (e: unknown) => {
    if (extractApiErrorCode(e) === NAME_TAKEN_CODE) return;
    handleApiError(e, fallback);
  };
}

/** 그룹 만들기 — accountId 가 있으면 그 계정을 바로 넣는다. 호출부가 mutateAsync 로 409 를 받을 수도 있다. */
export function useCreateAgentAccountGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, accountId }: { name: string; accountId?: number }) => createAgentAccountGroup(name, accountId),
    onSuccess: () => invalidateBoth(qc),
    onError: nameErrorHandler('그룹을 만들지 못했습니다'),
  });
}

/** 그룹 이름 바꾸기. */
export function useRenameAgentAccountGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) => renameAgentAccountGroup(id, name),
    // 이름만 바뀌어 계정 목록(사용량 포함, 무거움)은 그대로 — 그룹 목록만 다시 읽는다.
    onSuccess: () => qc.invalidateQueries({ queryKey: agentAccountGroupKeys.all }),
    onError: nameErrorHandler('그룹 이름을 바꾸지 못했습니다'),
  });
}

const GROUP_ORDER_MISMATCH_CODE = 'AGENT_ACCOUNT_GROUP_ORDER_MISMATCH';
const GROUP_ORDER_MISMATCH_MESSAGE = '그룹 목록이 바뀌어 다시 불러왔어요 — 다시 순서를 정해 주세요';
const GROUP_REORDER_MUTATION_KEY = [...agentAccountGroupKeys.all, 'reorder'] as const;
/** 그룹 순서 저장 실패 토스트의 고정 id — 연달아 실패해도 한 장만 남는다. */
export const ACCOUNT_GROUP_REORDER_ERROR_TOAST_ID = 'agent-account-group-reorder-error';

/**
 * 그룹 순서 바꾸기 — 낙관적 갱신. 연달아 끌 때를 다룬다: scope 로 저장 요청을 차례로 보내 옛 순서가 나중에 서버에 닿지 않게 하고,
 * 롤백·다시 받기는 대기 중인 저장이 이 한 건뿐일 때(마지막)만 한다(앞 저장의 낡은 스냅샷이 뒤 이동의 낙관적 순서를 덮지 않게).
 * 실패 토스트는 고정 id 로 한 장만, 409 는 전용 문구.
 */
export function useReorderAgentAccountGroups() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: GROUP_REORDER_MUTATION_KEY,
    scope: { id: 'agent-account-group-order' },
    mutationFn: (groupIds: number[]) => reorderAgentAccountGroups(groupIds),
    onMutate: async (groupIds) => {
      // 진행 중인 조회가 낙관적 값을 덮지 않게 먼저 멈춘다.
      await qc.cancelQueries({ queryKey: agentAccountGroupKeys.all });
      const previous = qc.getQueryData<AgentAccountGroup[]>(agentAccountGroupKeys.all);
      if (previous) {
        const byId = new Map(previous.map((g) => [g.id, g]));
        const ordered = groupIds.map((id) => byId.get(id)).filter((g): g is AgentAccountGroup => !!g);
        // 모르는 id·중복이 섞이면 낙관적으로 쓰지 않는다 — 서버 409 와 다시 받기에 맡긴다.
        if (ordered.length === previous.length && new Set(groupIds).size === previous.length) {
          qc.setQueryData<AgentAccountGroup[]>(agentAccountGroupKeys.all, ordered);
        }
      }
      return { previous };
    },
    onError: (e, _ids, ctx) => {
      // 뒤에 대기 중인 저장이 있으면 되돌리지 않는다 — 마지막 저장의 다시 받기가 서버 목록으로 맞춘다.
      if (ctx?.previous && isLastPendingMutation(qc, GROUP_REORDER_MUTATION_KEY)) qc.setQueryData(agentAccountGroupKeys.all, ctx.previous);
      toast.error(
        isConflictError(e) && extractApiErrorCode(e) === GROUP_ORDER_MISMATCH_CODE
          ? GROUP_ORDER_MISMATCH_MESSAGE
          : '그룹 순서를 저장하지 못했습니다',
        { id: ACCOUNT_GROUP_REORDER_ERROR_TOAST_ID },
      );
    },
    onSettled: () => {
      if (isLastPendingMutation(qc, GROUP_REORDER_MUTATION_KEY)) return qc.invalidateQueries({ queryKey: agentAccountGroupKeys.all });
    },
  });
}

/** 그룹 지우기 — 소속 계정은 서버가 그룹 없음 맨 끝으로 옮긴다. */
export function useDeleteAgentAccountGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => deleteAgentAccountGroup(id),
    onSuccess: () => {
      toast.success('그룹을 지웠습니다');
      // 그룹 목록을 다시 받을 때까지 끝난 것으로 보지 않는다 — 그동안 남아 있는 머리줄에서 또 지우지 않게(WP-3674).
      // 머리줄은 그룹 목록만 와도 사라지므로, 늦은 계정 목록까지 기다리면 그사이 초점이 body 에 있다.
      void qc.invalidateQueries({ queryKey: agentAccountKeys.all });
      return qc.invalidateQueries({ queryKey: agentAccountGroupKeys.all });
    },
    onError: (e) => handleApiError(e, '그룹을 지우지 못했습니다'),
  });
}

/** 계정의 그룹 바꾸기 — 메뉴에서 쓴다. groupId null 이면 그룹 없음. */
export function useSetAgentAccountGroup() {
  const qc = useQueryClient();
  const key = agentAccountKeys.list();
  return useMutation({
    // 순서 저장(useReorderAgentAccounts)과 같은 scope 로 차례로 보낸다 — 그룹 옮기기 직후 끌기·위/아래 이동의 순서 저장이
    // 낡은 소속(groupIds) 스냅숏을 들고 먼저 도착해 방금 옮긴 소속을 되돌리지 않게 한다.
    mutationKey: ACCOUNT_ORDER_MUTATION_KEY,
    scope: { id: ACCOUNT_ORDER_SCOPE },
    mutationFn: ({ accountId, groupId }: { accountId: number; groupId: number | null }) => setAgentAccountGroup(accountId, groupId),
    // 캐시의 groupId 를 먼저 바꿔 둔다 — 뒤이은 순서 저장이 새 소속으로 groupIds 를 만들게. 실패하면 되돌린다.
    onMutate: async ({ accountId, groupId }) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<AgentAccountResponse[]>(key);
      if (previous) qc.setQueryData<AgentAccountResponse[]>(key, previous.map((a) => (a.id === accountId ? { ...a, groupId } : a)));
      return { previous };
    },
    // 실패하면 되돌리되, 뒤에 같은 차례의 순서 저장·그룹 옮기기가 기다리면 그 낙관 갱신을 지우지 않게 두고 마지막 건의 다시 받기에 맡긴다(WP-2905 리뷰 후속).
    onError: (e, _vars, ctx) => {
      if (ctx?.previous && isLastPendingMutation(qc, ACCOUNT_ORDER_MUTATION_KEY)) qc.setQueryData(key, ctx.previous);
      handleApiError(e, '그룹을 바꾸지 못했습니다');
    },
    // 대기 건이 남았으면 마지막 건에서만 다시 읽는다(서버 값이 대기 중인 낙관 값을 덮지 않게). 두 목록을 함께 읽는다 — 앞선 순서 저장이
    // 대기 때문에 건너뛴 그룹 목록 다시 받기를 대신 맡고, 옮기려던 그룹이 그 사이 지워졌으면(404) 메뉴에서도 빠지게(WP-2905 리뷰 후속).
    onSettled: () => {
      if (isLastPendingMutation(qc, ACCOUNT_ORDER_MUTATION_KEY)) invalidateBoth(qc);
    },
  });
}
