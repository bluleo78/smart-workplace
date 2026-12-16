// AI 계정 목록 ADMIN 엔드포인트(WP-1448) — 계정 등록·수정·폐기와 AI → 계정 묶기.
// baseURL `/api/v1` 가 client 에 포함되어 있어 경로는 상대로 작성. 응답에는 원문이 실리지 않는다.

import type {
  AgentAccountCreateRequest,
  AgentAccountGroup,
  AgentAccountResponse,
  AgentAccountUpdateRequest,
  GeniaLoginResponse,
  GeniaLoginStartRequest,
} from '../types/agentAccount';
import { client } from './client';

// 계정 목록 — 사용량(5시간·주간)과 쓰는 AI 가 함께 실린다.
export async function listAgentAccounts(): Promise<AgentAccountResponse[]> {
  const { data } = await client.get<AgentAccountResponse[]>('/admin/agent-accounts');
  return data;
}

// 계정 등록 — 같은 키가 이미 있으면 409.
export async function createAgentAccount(body: AgentAccountCreateRequest): Promise<AgentAccountResponse> {
  const { data } = await client.post<AgentAccountResponse>('/admin/agent-accounts', body);
  return data;
}

// 계정 수정 — 라벨만 또는 원문 교체.
export async function updateAgentAccount(id: number, body: AgentAccountUpdateRequest): Promise<AgentAccountResponse> {
  const { data } = await client.patch<AgentAccountResponse>(`/admin/agent-accounts/${id}`, body);
  return data;
}

// 계정 순서 저장(WP-2822) — 활성 계정 id 전부를 새 순서로 보낸다. 응답은 새 순서의 전체 목록, 목록이 달라졌으면 409(AGENT_ACCOUNT_ORDER_MISMATCH).
// groupIds 는 accountIds 와 같은 길이로 각 계정의 새 소속 그룹(null=그룹 없음, WP-2905). 빼면 서버가 소속을 그대로 둔다.
export async function reorderAgentAccounts(accountIds: number[], groupIds?: (number | null)[]): Promise<AgentAccountResponse[]> {
  const body = groupIds ? { accountIds, groupIds } : { accountIds };
  const { data } = await client.put<AgentAccountResponse[]>('/admin/agent-accounts/order', body);
  return data;
}

// 계정 그룹 목록(WP-2905) — 화면 순서대로.
export async function listAgentAccountGroups(): Promise<AgentAccountGroup[]> {
  const { data } = await client.get<AgentAccountGroup[]>('/admin/agent-account-groups');
  return data;
}

// 그룹 만들기 — accountId 가 있으면 그 계정을 새 그룹에 바로 넣는다. 이름이 쓰였거나 「그룹 없음」이면 409(AGENT_ACCOUNT_GROUP_NAME_TAKEN).
export async function createAgentAccountGroup(name: string, accountId?: number): Promise<AgentAccountGroup> {
  const body = accountId != null ? { name, accountId } : { name };
  const { data } = await client.post<AgentAccountGroup>('/admin/agent-account-groups', body);
  return data;
}

// 그룹 이름 바꾸기 — 없으면 404, 이름이 쓰였으면 409.
export async function renameAgentAccountGroup(id: number, name: string): Promise<AgentAccountGroup> {
  const { data } = await client.patch<AgentAccountGroup>(`/admin/agent-account-groups/${id}`, { name });
  return data;
}

// 그룹 순서 저장 — 모든 그룹 id 를 순서대로. 어긋나면 409(AGENT_ACCOUNT_GROUP_ORDER_MISMATCH).
export async function reorderAgentAccountGroups(groupIds: number[]): Promise<AgentAccountGroup[]> {
  const { data } = await client.put<AgentAccountGroup[]>('/admin/agent-account-groups/order', { groupIds });
  return data;
}

// 그룹 지우기 — 소속 계정은 「그룹 없음」 맨 끝으로 간다.
export async function deleteAgentAccountGroup(id: number): Promise<void> {
  await client.delete<void>(`/admin/agent-account-groups/${id}`);
}

// 계정의 소속 그룹 바꾸기 — null 이면 그룹 없음. 그 그룹의 맨 끝에 놓인다. 응답은 새 순서의 전체 계정 목록.
export async function setAgentAccountGroup(accountId: number, groupId: number | null): Promise<AgentAccountResponse[]> {
  const { data } = await client.put<AgentAccountResponse[]>(`/admin/agent-accounts/${accountId}/group`, { groupId });
  return data;
}

// 계정 폐기 — 이 계정을 쓰는 AI 가 있으면 409.
export async function deleteAgentAccount(id: number): Promise<void> {
  await client.delete<void>(`/admin/agent-accounts/${id}`);
}

// 이 AI 가 묶인 계정 — 안 묶였으면 404(훅이 null 로 바꾼다).
export async function getAgentBoundAccount(userId: number): Promise<AgentAccountResponse> {
  const { data } = await client.get<AgentAccountResponse>(`/admin/agents/${userId}/agent-account`);
  return data;
}

// 이 AI 를 계정에 묶는다 — 작업 공간 실행 방식이 아니면 409, 종류가 안 맞으면 400.
export async function bindAgentAccount(userId: number, accountId: number): Promise<AgentAccountResponse> {
  const { data } = await client.put<AgentAccountResponse>(`/admin/agents/${userId}/agent-account`, { accountId });
  return data;
}

/** Gen:iA 브라우저 로그인 진행 basePath — 관리자 계정용. GeniaBrowserLogin 의 기본 apiBase 와 같은 값이다(WP-2174). */
export const ADMIN_GENIA_LOGIN_BASE = '/admin/agent-accounts/genia-logins';

// Gen:iA 브라우저 로그인 시작(WP-1461) — Microsoft 로그인 주소와 진행 id 를 받는다. Gen:iA 로그인 서버에 닿지 못하면 502.
export async function startGeniaLogin(body: GeniaLoginStartRequest): Promise<GeniaLoginResponse> {
  const { data } = await client.post<GeniaLoginResponse>(ADMIN_GENIA_LOGIN_BASE, body);
  return data;
}

// Gen:iA 브라우저 로그인 진행 상태 — 이 조회가 API 의 Gen:iA 폴링을 일으킨다. 없거나 지워졌으면 404.
export async function getGeniaLogin(id: string): Promise<GeniaLoginResponse> {
  const { data } = await client.get<GeniaLoginResponse>(`${ADMIN_GENIA_LOGIN_BASE}/${encodeURIComponent(id)}`);
  return data;
}

// Gen:iA 브라우저 로그인 취소 — 창을 닫을 때. 없어도 204(멱등).
export async function cancelGeniaLogin(id: string): Promise<void> {
  await client.delete<void>(`${ADMIN_GENIA_LOGIN_BASE}/${encodeURIComponent(id)}`);
}
