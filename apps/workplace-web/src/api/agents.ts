// AGENT 유저 + API 키 ADMIN 엔드포인트 — 권한 `user:manage` 필요.
// baseURL `/api/v1` 가 client 에 포함되어 있어 경로는 상대로 작성.

import type { AgentDifficulty } from '../lib/agentDifficulty';
import type { AgentGroup, AgentResponse, AgentRuntime } from '../types/agent';
import type { AgentApiKey, AgentApiKeyIssueResponse } from '../types/agentKey';
import type { UserResponse } from '../types/auth';
import type { AvatarCrop, AvatarUploadResponse } from '../types/avatar';
import type {
  ProviderCredentialMeta,
  ProviderCredentialRegisterRequest,
} from '../types/providerCredential';
import { client } from './client';
import { avatarFormData, MULTIPART } from './users';

// AGENT 유저 목록 조회 — kind=AGENT 만 반환됨. 응답엔 유형(type)·소유자(ownerName) 포함.
// includePersonal=false(기본)면 개인 비서(자동 생성 AGENT)는 제외된다.
export async function listAgents(includePersonal = false): Promise<AgentResponse[]> {
  const { data } = await client.get<AgentResponse[]>('/admin/agents', {
    params: includePersonal ? { includePersonal: true } : undefined,
  });
  return data;
}

// 에이전트 순서 저장(WP-2915) — 개인 비서를 뺀 에이전트 id 전부를 새 순서로 보낸다. 응답은 새 순서의 비개인 목록,
// 목록이 달라졌으면 409(AGENT_ORDER_MISMATCH).
// groupIds 는 agentIds 와 같은 길이로 각 에이전트의 새 소속 그룹(null=그룹 없음, WP-2916). 빼면 서버가 소속을 그대로 둔다.
export async function reorderAgents(agentIds: number[], groupIds?: (number | null)[]): Promise<AgentResponse[]> {
  const body = groupIds ? { agentIds, groupIds } : { agentIds };
  const { data } = await client.put<AgentResponse[]>('/admin/agents/order', body);
  return data;
}

// 에이전트 그룹 목록(WP-2916) — 화면 순서대로.
export async function listAgentGroups(): Promise<AgentGroup[]> {
  const { data } = await client.get<AgentGroup[]>('/admin/agent-groups');
  return data;
}

// 그룹 만들기 — agentId 가 있으면 그 에이전트를 새 그룹에 바로 넣는다. 이름이 쓰였으면 409(AGENT_GROUP_NAME_TAKEN).
export async function createAgentGroup(body: { name: string; agentId?: number }): Promise<AgentGroup> {
  const { data } = await client.post<AgentGroup>('/admin/agent-groups', body);
  return data;
}

// 그룹 이름 바꾸기 — 없으면 404, 이름이 쓰였으면 409.
export async function renameAgentGroup(id: number, name: string): Promise<AgentGroup> {
  const { data } = await client.patch<AgentGroup>(`/admin/agent-groups/${id}`, { name });
  return data;
}

// 그룹 순서 저장 — 모든 그룹 id 를 순서대로. 어긋나면 409(AGENT_GROUP_ORDER_MISMATCH).
export async function reorderAgentGroups(groupIds: number[]): Promise<AgentGroup[]> {
  const { data } = await client.put<AgentGroup[]>('/admin/agent-groups/order', { groupIds });
  return data;
}

// 그룹 지우기 — 소속 에이전트는 「그룹 없음」 맨 끝으로 간다.
export async function deleteAgentGroup(id: number): Promise<void> {
  await client.delete<void>(`/admin/agent-groups/${id}`);
}

// 에이전트의 소속 그룹 바꾸기 — null 이면 그룹 없음. 그 그룹의 맨 끝에 놓인다.
export async function setAgentGroup(userId: number, groupId: number | null): Promise<AgentResponse[]> {
  const { data } = await client.put<AgentResponse[]>(`/admin/agents/${userId}/group`, { groupId });
  return data;
}

// AGENT 한 명 조회 — 에이전트 상세 페이지(/settings/agents/:id)가 쓴다. 목록에서 찾지 않아 개인 비서 숨김 필터와 관계없이 열린다.
export async function getAgent(userId: number): Promise<AgentResponse> {
  const { data } = await client.get<AgentResponse>(`/admin/agents/${userId}`);
  return data;
}

// 신규 AGENT 유저 생성. password 없이 username/name/email 만 받음.
export async function createAgent(body: {
  username: string;
  name: string;
  email: string;
}): Promise<UserResponse> {
  const { data } = await client.post<UserResponse>('/admin/agents', body);
  return data;
}

// AGENT 이름/식별자/설명(역할)/지시 변경 — username·name·description(WP-455)·instructions(WP-1077).
// description·instructions 는 빈 문자열이면 지우고 빼면 그대로 둔다(description 도 선택 — 맡은 일을 안 고쳤으면 빼서 보낸다, WP-2279). maxDifficulty(WP-2245)도 같다 — "" = 기본으로, HIGH|MID|LOW = 저장. 개인 비서는 백엔드에서 403 거부.
export async function renameAgent(
  userId: number,
  // username·name 도 빼면 서버가 그대로 둔다(WP-2381) — 각 절이 고친 칸만 보낸다.
  body: { username?: string; name?: string; description?: string; instructions?: string; maxDifficulty?: AgentDifficulty | '' },
): Promise<void> {
  await client.put<void>(`/admin/agents/${userId}`, body);
}

// AI 아바타 바꾸기(WP-1222) — 관리자가 이 워크스페이스의 AGENT 아바타를 바꾼다. AGENT 가 아니면 서버가 404.
export async function uploadAgentAvatar(userId: number, file: File, crop?: AvatarCrop): Promise<AvatarUploadResponse> {
  const { data } = await client.put<AvatarUploadResponse>(`/admin/agents/${userId}/avatar`, avatarFormData(file, crop), MULTIPART);
  return data;
}

// AI 아바타를 기본(이니셜)으로 되돌린다.
export async function deleteAgentAvatar(userId: number): Promise<void> {
  await client.delete<void>(`/admin/agents/${userId}/avatar`);
}

// 실행 방식 변경 — 공통·개인 비서는 서버가 409(한국어 message)로 거부한다.
export async function setAgentRuntime(userId: number, runtime: AgentRuntime): Promise<void> {
  await client.put<void>(`/admin/agents/${userId}/runtime`, { runtime });
}

// AGENT 삭제 결과 — DELETED=완전히 지움(키도 함께), DEACTIVATED=남은 기록이 있어 삭제 대신 사용 중지(WP-705).
export type AgentRemovalResult = 'DELETED' | 'DEACTIVATED';

// AGENT 유저 삭제 — 기록이 남은 AI 는 서버가 삭제 대신 사용을 중지하고 그 결과를 돌려준다(WP-705).
export async function deleteAgent(userId: number): Promise<AgentRemovalResult> {
  const { data } = await client.delete<{ result: AgentRemovalResult }>(`/admin/agents/${userId}`);
  return data.result;
}

// 특정 AGENT 의 API 키 목록 (활성/회수 모두 포함).
export async function listAgentKeys(userId: number): Promise<AgentApiKey[]> {
  const { data } = await client.get<AgentApiKey[]>(`/admin/agents/${userId}/keys`);
  return data;
}

// 키 발급 — 응답에 plaintextKey 가 1회만 포함된다.
export async function issueAgentKey(
  userId: number,
  body: { label?: string | null },
): Promise<AgentApiKeyIssueResponse> {
  const { data } = await client.post<AgentApiKeyIssueResponse>(
    `/admin/agents/${userId}/keys`,
    body,
  );
  return data;
}

// 키 회수 — revoked_at 마킹. 인증 hot path 에서 즉시 차단.
export async function revokeAgentKey(userId: number, keyId: number): Promise<void> {
  await client.delete<void>(`/admin/agents/${userId}/keys/${keyId}`);
}

// AGENT 의 active 프로바이더 자격증명 메타 조회 — 평문 미포함. 미등록 시 404.
export async function getAgentProviderCredentialMeta(
  userId: number,
): Promise<ProviderCredentialMeta> {
  const { data } = await client.get<ProviderCredentialMeta>(
    `/admin/agents/${userId}/provider-credential`,
  );
  return data;
}

// 자격증명 등록(또는 재발급 — 기존 active 자동 revoke). 응답에 평문 미포함.
export async function registerAgentProviderCredential(
  userId: number,
  body: ProviderCredentialRegisterRequest,
): Promise<ProviderCredentialMeta> {
  const { data } = await client.post<ProviderCredentialMeta>(
    `/admin/agents/${userId}/provider-credential`,
    body,
  );
  return data;
}

// 자격증명 회수 — idempotent. 회수 후 AGENT 는 LLM 호출 불가 상태.
export async function revokeAgentProviderCredential(userId: number): Promise<void> {
  await client.delete<void>(`/admin/agents/${userId}/provider-credential`);
}
