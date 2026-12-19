// 프로바이더 모델 목록/프로브 엔드포인트 — Task10 백엔드(AssistantModelsController) 대응.
// 등록 전(probe, 임의 baseURL+apiKey) 과 등록 후(저장된 자격증명 기준 조회) 양쪽 제공.
// baseURL `/api/v1` 가 client 에 포함되어 있어 경로는 상대로 작성.

import type { CredentialProvider, ModelOption, ProviderConfig } from '../types/providerCredential';
import { client } from './client';

// 관리자 — 임의 baseURL+apiKey 로 등록 전 모델 프로브(AGENT 공통, userId 불필요).
// signal: 연결이 바뀌면 앞 요청을 끊기 위한 선택 인자(WP-1900).
export async function probeAgentModels(
  body: { providerConfig: ProviderConfig },
  signal?: AbortSignal,
): Promise<{ models: ModelOption[] }> {
  const { data } = await client.post<{ models: ModelOption[] }>(
    '/admin/agents/models/probe',
    body,
    { signal },
  );
  return data;
}

// 본인(개인 비서) — 임의 baseURL+apiKey 로 등록 전 모델 프로브. signal 은 위와 같다.
export async function probeMyAssistantModels(
  body: { providerConfig: ProviderConfig },
  signal?: AbortSignal,
): Promise<{ models: ModelOption[] }> {
  const { data } = await client.post<{ models: ModelOption[] }>(
    '/users/me/assistant/models/probe',
    body,
    { signal },
  );
  return data;
}

/**
 * 계정 모델 목록 받기 상태(WP-3014) — Gemini(Antigravity) 로그인 계정만 서버가 일회성 Pod 로 목록을 받는다.
 * PENDING=받는 중, FAILED=받지 못함(시간 초과·로그인 실패 등), null/없음=받기와 무관(받음 완료 포함).
 */
export type ModelProbeState = 'PENDING' | 'FAILED' | null;

/** 관리자 모델 목록 응답 — probe 는 Gemini 계정에서만 값이 있다. */
export interface AgentModels {
  provider: CredentialProvider;
  models: ModelOption[];
  probe?: ModelProbeState;
  /** 관리자가 「다시 받기」로 받기를 걸 수 있는가(WP-3014) — 묶인 Gemini 계정만 true. 이관 전 옛 Gemini 연결은 false. */
  canProbe?: boolean;
}

// 관리자 — AGENT 의 저장된 자격증명 기준 모델 목록. anthropic 은 정적 목록, opencode 는 실시간 프로브, gemini 는 받기 상태(probe)를 함께 싣는다.
export async function getAgentModels(userId: number): Promise<AgentModels> {
  const { data } = await client.get<AgentModels>(`/admin/agents/${userId}/models`);
  return data;
}

// 관리자 — Gemini 계정 모델 목록을 다시 받는다(202, 응답은 목록 조회와 같은 모양 — 보통 probe=PENDING).
// 이미 받는 중이면 409(MODEL_PROBE_IN_PROGRESS), Gemini 계정이 아니거나 묶인 계정이 없으면 400(MODEL_PROBE_NOT_SUPPORTED).
export async function refreshAgentModels(userId: number): Promise<AgentModels> {
  const { data } = await client.post<AgentModels>(`/admin/agents/${userId}/models/refresh`);
  return data;
}

// 본인 — 개인 비서의 저장된 자격증명 기준 모델 목록. 개인 비서 미설정이면 409.
export async function getMyAssistantModels(): Promise<{
  provider: CredentialProvider;
  models: ModelOption[];
}> {
  const { data } = await client.get<{ provider: CredentialProvider; models: ModelOption[] }>(
    '/users/me/assistant/models',
  );
  return data;
}
