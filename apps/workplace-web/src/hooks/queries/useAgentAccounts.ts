// AI 계정 목록(WP-1451) — 목록·AI 가 묶인 계정 조회와 등록·수정·폐기·묶기 mutation.
// 목록은 60초마다 다시 받는다 — 「N분 전」·「N시간 M분 뒤 초기화」가 낡지 않고, 서버가 주기적으로 잰 사용률을 따라가게.
// 성공·실패 토스트는 호출 측(창)에서 한다. 여기는 캐시 무효화만.

import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  bindAgentAccount,
  createAgentAccount,
  deleteAgentAccount,
  getAgentBoundAccount,
  listAgentAccounts,
  reorderAgentAccounts,
  updateAgentAccount,
} from '../../api/agentAccounts';
import { isNotFoundError } from '../../lib/api-error';
import type {
  AgentAccountCreateRequest,
  AgentAccountResponse,
  AgentAccountUpdateRequest,
} from '../../types/agentAccount';
import { agentRuntimeKeys } from './agentRuntimeKeys';
import { isLastPendingMutation } from './isLastPendingMutation';
import { providerModelsKeys } from './useAssistant';

/** 계정 목록을 다시 받는 간격(ms). */
const AGENT_ACCOUNTS_REFETCH_MS = 60_000;

export const agentAccountKeys = {
  all: ['agentAccounts'] as const,
  list: () => ['agentAccounts', 'list'] as const,
  /** 이 AI 가 묶인 계정 — 같은 접두어라 all 무효화에 함께 걸린다(계정 수정·폐기가 묶인 계정 표시도 바꾼다). */
  forAgent: (userId: number | null) => ['agentAccounts', 'agent', userId] as const,
};

/** 계정 그룹 목록 키(WP-2905) — 계정 순서 저장 훅과 useAgentAccountGroups 가 서로를 가져오지 않도록 여기 둔다(useAgentAccountGroups 가 다시 내보낸다). */
export const agentAccountGroupKeys = {
  all: ['agent-account-groups'] as const,
};

/** 계정 목록 — 60초마다 다시 받는다. */
export function useAgentAccounts() {
  return useQuery({
    queryKey: agentAccountKeys.list(),
    queryFn: listAgentAccounts,
    refetchInterval: AGENT_ACCOUNTS_REFETCH_MS,
  });
}

/** 이 AI 가 묶인 계정 — 404 는 안 묶인 정상 상태라 null. */
export function useAgentBoundAccount(userId: number | null) {
  return useQuery<AgentAccountResponse | null>({
    queryKey: agentAccountKeys.forAgent(userId),
    enabled: userId != null,
    queryFn: async () => {
      try {
        return await getAgentBoundAccount(userId as number);
      } catch (e: unknown) {
        if (isNotFoundError(e)) return null;
        throw e;
      }
    },
  });
}

/** 계정 등록 — 목록을 다시 받는다. */
export function useCreateAgentAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: AgentAccountCreateRequest) => createAgentAccount(req),
    onSuccess: () => qc.invalidateQueries({ queryKey: agentAccountKeys.list() }),
  });
}

/**
 * 계정 수정 — 라벨·원문이 바뀌면 목록과 AI 별 묶인 계정 표시가 함께 낡으니 계정 키 전부를 무효화한다.
 * 키·주소를 바꿨으면 그 계정으로 받은 모델 목록도 낡는다 — 어느 AI 가 이 계정을 쓰는지 여기서 모르니 모델 목록 전부를 다시 받게 한다.
 */
export function useUpdateAgentAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: AgentAccountUpdateRequest }) => updateAgentAccount(id, body),
    onSuccess: (_data, { body }) => {
      const secretChanged = body.token != null || body.providerConfig != null || body.loginInfo != null;
      if (secretChanged) void qc.invalidateQueries({ queryKey: providerModelsKeys.all });
      return qc.invalidateQueries({ queryKey: agentAccountKeys.all });
    },
  });
}

/** 계정 폐기 — 쓰는 AI 가 있으면 서버가 409 로 거절한다(문구는 호출 측). */
export function useDeleteAgentAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => deleteAgentAccount(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: agentAccountKeys.all }),
  });
}

/** 순서 저장 입력 — groupIds 는 accountIds 와 같은 길이의 새 소속(null=그룹 없음), 빼면 소속 유지(WP-2905). */
export type ReorderAgentAccountsInput = { accountIds: number[]; groupIds?: (number | null)[] };

/**
 * 계정 순서 바꾸기(WP-2822) — 낙관적 갱신. 끌어 놓거나 메뉴로 옮긴 즉시 목록 캐시를 새 순서로 두고,
 * 실패하면 되돌리며 토스트로 알린다(useReorderProjectStatuses 와 같은 방식). 끝나면(성공·실패) 서버 목록으로 맞춘다 —
 * 그 사이 다른 관리자가 계정을 더하거나 지운 것(409 순서 불일치 포함)도 반영된다.
 * 두 번 연달아 옮길 때 앞 저장의 다시 받기·롤백이 뒤 이동을 덮거나 서버에 순서가 뒤바뀌어 도착하지 않게
 * 같은 scope 로 저장을 차례로 보낸다(TanStack Query v5, useMailSettings 와 같은 방식).
 */
/** 계정 순서·소속 저장의 mutation scope — 순서 저장과 그룹 옮기기(useSetAgentAccountGroup)가 같은 차례로 서버에 가게 한다(WP-2905). */
export const ACCOUNT_ORDER_SCOPE = 'agent-account-order';
/** 같은 차례(scope)의 순서 저장·그룹 옮기기를 함께 세는 mutation 키 — 실패한 건이 마지막 대기 건일 때만 캐시를 되돌리게(WP-2905 리뷰 후속). */
export const ACCOUNT_ORDER_MUTATION_KEY = ['agent-account-order'] as const;

/** 계정·그룹 두 목록을 다시 읽는다 — 소속·순서가 두 곳에 걸쳐 있어 순서 저장·그룹 훅(useAgentAccountGroups)이 함께 쓴다. */
export function invalidateAccountsAndGroups(qc: QueryClient) {
  return Promise.all([qc.invalidateQueries({ queryKey: agentAccountKeys.all }), qc.invalidateQueries({ queryKey: agentAccountGroupKeys.all })]);
}

export function useReorderAgentAccounts() {
  const qc = useQueryClient();
  const key = agentAccountKeys.list();
  return useMutation({
    mutationKey: ACCOUNT_ORDER_MUTATION_KEY,
    scope: { id: ACCOUNT_ORDER_SCOPE },
    mutationFn: ({ accountIds, groupIds }: ReorderAgentAccountsInput) => reorderAgentAccounts(accountIds, groupIds),
    onMutate: async ({ accountIds, groupIds }) => {
      // 진행 중인 조회(60초 다시 받기)가 낙관적 값을 덮어쓰지 않게 먼저 멈춘다.
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<AgentAccountResponse[]>(key);
      if (previous) {
        const byId = new Map(previous.map((a) => [a.id, a]));
        const ordered = accountIds.map((id) => byId.get(id)).filter((a): a is AgentAccountResponse => !!a);
        // id 가 어긋나면(그 사이 목록이 바뀜) 낙관 갱신하지 않는다 — 서버가 409 로 거절하고 다시 받는다.
        if (ordered.length === previous.length) {
          // groupIds 가 accountIds 와 같은 길이로 왔으면 각 줄의 groupId 도 함께 새 소속으로 바꾼다(WP-2905).
          const regrouped =
            groupIds && groupIds.length === accountIds.length ? ordered.map((a, i) => ({ ...a, groupId: groupIds[i] })) : ordered;
          qc.setQueryData<AgentAccountResponse[]>(key, regrouped);
        }
      }
      return { previous };
    },
    onError: (_err, _ids, ctx) => {
      // 뒤에 같은 차례의 순서 저장·그룹 옮기기가 기다리면 되돌리지 않는다 — 그 낙관 소속·순서를 지우지 않게. 마지막 건의 다시 받기가 맞춘다(WP-2905 리뷰 후속).
      if (ctx?.previous && isLastPendingMutation(qc, ACCOUNT_ORDER_MUTATION_KEY)) qc.setQueryData(key, ctx.previous);
      toast.error('순서를 바꾸지 못했어요');
    },
    // 소속이 바뀌었을 수 있고 그 사이 다른 관리자가 그룹을 지웠을 수도 있어 그룹 목록도 함께 다시 받는다.
    // 대기 건이 남았으면 다시 받지 않는다 — 서버 값이 대기 중인 낙관 순서를 잠깐 덮어 되돌아 보이지 않게, 마지막 건에서만(WP-2905 리뷰 후속).
    onSettled: () => {
      if (isLastPendingMutation(qc, ACCOUNT_ORDER_MUTATION_KEY)) return invalidateAccountsAndGroups(qc);
    },
  });
}

/**
 * 이 AI 를 계정에 묶는다 — 목록(쓰는 AI 칸)은 다시 받고, 이 AI 의 묶인 계정은 응답(묶인 계정)으로 바로 채운다(한 번 더 받지 않게).
 * 묶으면 서버가 작업 공간을 다시 시작하므로 이 AI 의 실행 상태(상태 섹션·목록 요약)도 다시 받는다.
 */
export function useBindAgentAccount(userId: number | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId: number) => bindAgentAccount(userId as number, accountId),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: agentAccountKeys.list() });
      qc.setQueryData(agentAccountKeys.forAgent(userId), data);
      if (userId != null) void qc.invalidateQueries({ queryKey: agentRuntimeKeys.setting(userId) });
      void qc.invalidateQueries({ queryKey: agentRuntimeKeys.summaries });
    },
  });
}

// Gen:iA 브라우저 로그인 훅(시작·상태·취소)은 WP-2174 에서 useAssistant 쪽으로 옮겼다 — apiBase 파라미터 하나로
// 관리자 계정 창(기본 경로)과 개인 비서 설정 화면(/users/me/assistant/genia-logins)이 같은 상태머신을 쓴다.
