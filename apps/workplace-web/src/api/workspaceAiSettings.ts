// WP-3175 관리자 워크스페이스 AI 설정 엔드포인트 — 웹 검색 허용. 관리자만 부를 수 있다(아니면 403).
import type { WorkspaceAiSettings } from '../types/aiSuggestions';
import { client } from './client';

/** 현재 허용 값 — 서버에 저장된 행이 없으면 허용(true)으로 온다. */
export async function getWorkspaceAiSettings(): Promise<WorkspaceAiSettings> {
  const { data } = await client.get<WorkspaceAiSettings>('/admin/workspace-ai-settings');
  return data;
}

/** 허용 값 저장 — 저장된 값을 돌려받는다. */
export async function updateWorkspaceAiSettings(body: WorkspaceAiSettings): Promise<WorkspaceAiSettings> {
  const { data } = await client.put<WorkspaceAiSettings>('/admin/workspace-ai-settings', body);
  return data;
}
