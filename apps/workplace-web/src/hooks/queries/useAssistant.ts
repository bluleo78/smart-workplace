// 비서(Assistant) TanStack 훅 — 개인(본인) + 공용(admin) 조회·변경.
// 쓰기 mutation 은 성공 시 해당 캐시만 무효화. 토스트/에러는 호출 측에서 처리.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  cancelGeniaLogin,
  getGeniaLogin,
  startGeniaLogin,
} from '../../api/agentAccounts';
import {
  cancelMyGeniaLogin,
  clearWorkspaceAssistant,
  disableMyAssistant,
  getMyAssistant,
  getMyGeniaLogin,
  getWorkspaceAssistant,
  MY_GENIA_LOGIN_BASE,
  registerMyAssistantCredential,
  setWorkspaceAssistant,
  startMyGeniaLogin,
  updateMyAssistantName,
  updateMyAssistantSettings,
  updateWorkspaceAssistantSettings,
} from '../../api/assistant';
import { getAgentModels, getMyAssistantModels, refreshAgentModels } from '../../api/models';
import { apiErrorStatus, isNotFoundError } from '../../lib/api-error';
import { GENIA_LOGIN_POLL_MS } from '../../lib/geniaLogin';
import type { GeniaLoginResponse, GeniaLoginStartRequest } from '../../types/agentAccount';
import type { UpdateAssistantSettings } from '../../types/assistant';
import type { ProviderCredentialRegisterRequest } from '../../types/providerCredential';

export const assistantKeys = {
  me: ['assistant', 'me'] as const,
  workspace: ['assistant', 'workspace'] as const,
};

// 프로바이더 모델 목록 쿼리키 — 관리자(AGENT별)/본인(개인 비서) 분리.
export const providerModelsKeys = {
  /** 모델 목록 전부 — 계정의 키·주소가 바뀌면(WP-1451) 어느 AI 의 목록이 그 계정을 쓰는지 모르니 통째로 다시 받는다. */
  all: ['providerModels'] as const,
  forAgent: (userId: number | null, accountId?: number | null) => ['providerModels', 'agent', userId, accountId ?? null] as const,
  me: ['providerModels', 'me'] as const,
};

// 개인 비서 상태 조회.
export function useMyAssistant() {
  return useQuery({ queryKey: assistantKeys.me, queryFn: getMyAssistant });
}

// 개인 비서 자격증명 등록(또는 교체) — anthropic(token)/opencode(providerConfig+model) 공통.
// WP-1322: 모델 목록도 함께 무효화한다 — 연결(provider)이 바뀌면 목록이 통째로 달라지는데, 상태만 갱신하면 예전 연결(예: OpenAI 호환)의
// 모델이 드롭다운에 그대로 남았다.
export function useRegisterMyAssistantCredential() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProviderCredentialRegisterRequest) =>
      registerMyAssistantCredential(body),
    onSuccess: () => {
      // 모델 목록 재조회는 기다리지 않는다 — OpenAI 호환은 첫 조회가 수 초 걸려(생각의 깊이 단계 조회) 등록 완료 토스트가 늦어진다.
      void qc.invalidateQueries({ queryKey: providerModelsKeys.me });
      return qc.invalidateQueries({ queryKey: assistantKeys.me });
    },
  });
}

// 개인 비서 설정 변경.
export function useUpdateMyAssistantSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateAssistantSettings) => updateMyAssistantSettings(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: assistantKeys.me }),
  });
}

// 개인 비서 표시 이름 변경.
export function useUpdateMyAssistantName() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => updateMyAssistantName(name),
    onSuccess: () => qc.invalidateQueries({ queryKey: assistantKeys.me }),
  });
}

// 개인 비서 비활성화. WP-1322: 끊긴 연결의 모델 목록이 다음 연결에 남지 않게 모델 목록 캐시도 지운다(무효화가 아니라 제거 —
// 해제 뒤엔 조회가 비활성(enabled=false)이라 무효화만으로는 옛 데이터가 남아 있다가 새 연결 직후 잠깐 보인다).
export function useDisableMyAssistant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => disableMyAssistant(),
    onSuccess: () => {
      qc.removeQueries({ queryKey: providerModelsKeys.me });
      return qc.invalidateQueries({ queryKey: assistantKeys.me });
    },
  });
}

// 공통 비서 상태 조회.
export function useWorkspaceAssistant() {
  return useQuery({
    queryKey: assistantKeys.workspace,
    queryFn: getWorkspaceAssistant,
  });
}

// 공통 비서 AGENT 유저 지정.
export function useSetWorkspaceAssistant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (agentUserId: number) => setWorkspaceAssistant(agentUserId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: assistantKeys.workspace });
      // 에이전트 목록의 '유형' 컬럼(공통/일반)도 갱신.
      qc.invalidateQueries({ queryKey: ['agents'] });
    },
  });
}

// 공통 비서 설정 변경.
export function useUpdateWorkspaceAssistantSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateAssistantSettings) =>
      updateWorkspaceAssistantSettings(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: assistantKeys.workspace }),
  });
}

// 공통 비서 지정 해제.
export function useClearWorkspaceAssistant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => clearWorkspaceAssistant(),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: assistantKeys.workspace });
      // 에이전트 목록의 '유형' 컬럼(공통/일반)도 갱신.
      qc.invalidateQueries({ queryKey: ['agents'] });
    },
  });
}

// 관리자 — AGENT 의 모델 목록(묶인 계정/저장된 자격증명 기준). WP-1405: 5분 동안 새로 받지 않는다 — 상세 화면을 열 때마다 ai-agent →
// Anthropic 조회를 반복하지 않게. 계정이 바뀌면 키(accountId)가 달라져 새로 받고, 연결·다시 연결·끊기의 무효화도 함께 걸린다.
export function useAgentModels(userId: number | null, accountId?: number | null) {
  return useQuery({
    queryKey: providerModelsKeys.forAgent(userId, accountId ?? null),
    enabled: userId != null,
    staleTime: 5 * 60_000,
    queryFn: () => getAgentModels(userId as number),
    // WP-3014: Gemini 계정 목록을 받는 중(probe=PENDING)이면 5초마다 다시 조회해 새로고침 없이 결과를 보인다.
    // 서버가 5분 지난 PENDING 을 읽을 때 FAILED 로 돌려주므로 조회는 거기서 저절로 멈춘다(상한을 따로 두지 않는다).
    refetchInterval: (query) => (query.state.data?.probe === 'PENDING' ? MODEL_PROBE_POLL_MS : false),
  });
}

/** 받는 중 다시 조회하는 간격(ms). */
const MODEL_PROBE_POLL_MS = 5_000;

/**
 * 관리자 — Gemini 계정 모델 목록 다시 받기(WP-3014). 성공(202)하면 응답(PENDING)을 같은 키의 목록 캐시에 넣어 곧바로 「받는 중」으로 보이고
 * 그 뒤 다시 조회가 이어받는다. 이미 받는 중이라 409 면 오류가 아니므로 던지지 않고 목록을 다시 조회해 받는 중으로 맞춘다(409 처리는 여기 한 곳) —
 * 그 밖의 오류 토스트는 호출 측이 한다.
 *
 * @param accountId useAgentModels 에 준 것과 같은 묶음 계정 id(키가 같아야 같은 캐시를 채운다)
 */
export function useRefreshAgentModels(userId: number | null, accountId?: number | null) {
  const qc = useQueryClient();
  const key = providerModelsKeys.forAgent(userId, accountId ?? null);
  return useMutation({
    mutationFn: async () => {
      try {
        return await refreshAgentModels(userId as number);
      } catch (error) {
        if (apiErrorStatus(error) !== 409) throw error;
        await qc.invalidateQueries({ queryKey: key });
        return null;
      }
    },
    onSuccess: (data) => {
      if (data) qc.setQueryData(key, data);
    },
  });
}

// 본인 — 개인 비서의 저장된 자격증명 기준 모델 목록. 미설정 상태(409)면 호출측이 enabled=false 로 비활성화.
export function useMyAssistantModels(enabled = true) {
  return useQuery({
    queryKey: providerModelsKeys.me,
    enabled,
    queryFn: () => getMyAssistantModels(),
  });
}

/**
 * Gen:iA 브라우저 로그인 진행 키(WP-2174) — apiBase 를 함께 넣어 관리자(계정 창)·개인 비서(설정 화면)의
 * 진행 캐시가 섞이지 않게 한다. 같은 진행 id 라도 다른 엔드포인트의 진행이므로 둘로 나눈다.
 */
export const geniaLoginKeys = {
  detail: (apiBase: string, id: string | null) => ['geniaLogin', apiBase, id] as const,
};

/** basePath 에 맞는 진행 API — 개인 비서 경로는 My, 그 밖(관리자 기본)은 계정 API. GeniaBrowserLogin 이 화면마다 고른다. */
function geniaLoginApi(apiBase: string) {
  if (apiBase === MY_GENIA_LOGIN_BASE) {
    return { start: startMyGeniaLogin, get: getMyGeniaLogin, cancel: cancelMyGeniaLogin };
  }
  return { start: startGeniaLogin, get: getGeniaLogin, cancel: cancelGeniaLogin };
}

/** Gen:iA 로그인 진행 취소 — 로그인 칸이 사라질 때(창 닫기·연결 방식 바꾸기) 부른다. 없어도 204(멱등). */
export function cancelGeniaLoginAt(apiBase: string, id: string): Promise<void> {
  return geniaLoginApi(apiBase).cancel(id);
}

/** Gen:iA 로그인 시작 — 받은 진행을 상태 캐시에 바로 넣어, 첫 상태 조회를 기다리지 않고 대기 화면을 그린다. */
export function useStartGeniaLoginAt(apiBase: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: GeniaLoginStartRequest) => geniaLoginApi(apiBase).start(req),
    onSuccess: (data) => qc.setQueryData(geniaLoginKeys.detail(apiBase, data.id), data),
  });
}

/**
 * Gen:iA 로그인 진행 상태 — 대기(PENDING) 동안만 2초마다(GENIA_LOGIN_POLL_MS, 관리자 칸과 공유) 다시 묻는다.
 * 이 조회가 API 의 Gen:iA 폴링을 일으킨다. 404(없음·지워짐)는 만료(EXPIRED)로 바꿔 폴링도 멈춘다.
 * 창이 닫히면 바로 버린다(gcTime 0 — 다시 열 때 끝난 진행을 보이지 않게). 성공 콜백·무효화는 호출 측 화면이 한다.
 */
export function useGeniaLoginAt(apiBase: string, id: string | null) {
  return useQuery<GeniaLoginResponse>({
    queryKey: geniaLoginKeys.detail(apiBase, id),
    enabled: id != null,
    queryFn: async () => {
      try {
        return await geniaLoginApi(apiBase).get(id as string);
      } catch (e) {
        if (!isNotFoundError(e)) throw e;
        return {
          id: id as string,
          status: 'EXPIRED' as const,
          authorizeUrl: null,
          expiresAt: '',
          accountId: null,
          accountEmail: null,
          errorMessage: null,
          accessToken: null,
          baseURL: null,
        };
      }
    },
    // 그 밖의 조회 실패(잠깐 끊김)는 TanStack Query 가 마지막 성공 값(PENDING)을 남기므로 계속 묻는다 — 화면이 대기 그대로 굳지 않게.
    refetchInterval: (q) => (q.state.data?.status === 'PENDING' ? GENIA_LOGIN_POLL_MS : false),
    // 시작 응답으로 채운 캐시를 마운트하자마자 다시 묻지 않게 — 다음 조회는 간격을 따른다.
    staleTime: GENIA_LOGIN_POLL_MS,
    retry: false,
    gcTime: 0,
  });
}
