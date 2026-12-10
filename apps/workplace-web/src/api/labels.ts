// 라벨 API 클라이언트 — 프로젝트 CRUD + 이슈 라벨 증분 변경.

import type { LabelResponse, LabelSummary } from '../types/label';
import { client } from './client';

// 프로젝트의 라벨 전체 목록 (멤버 권한).
export async function listLabels(projectKey: string): Promise<LabelResponse[]> {
  const { data } = await client.get<LabelResponse[]>(`/projects/${projectKey}/labels`);
  return data;
}

// 프로젝트 멤버 — 신규 라벨 생성(WP-394).
export async function createLabel(
  projectKey: string,
  body: { name: string; colorToken: string },
): Promise<LabelResponse> {
  const { data } = await client.post<LabelResponse>(`/projects/${projectKey}/labels`, body);
  return data;
}

// OWNER 또는 만든 사람 — 이름/색상 변경.
export async function updateLabel(
  projectKey: string,
  id: number,
  body: { name: string; colorToken: string },
): Promise<LabelResponse> {
  const { data } = await client.patch<LabelResponse>(`/projects/${projectKey}/labels/${id}`, body);
  return data;
}

// OWNER 또는 만든 사람 — 라벨 삭제 (이슈 부착도 cascade).
export async function deleteLabel(projectKey: string, id: number): Promise<void> {
  await client.delete<void>(`/projects/${projectKey}/labels/${id}`);
}

// 라벨이 붙은 이슈 수 — 삭제 확인창의 영향 안내(WP-488).
export async function getLabelIssueCount(projectKey: string, id: number): Promise<number> {
  const { data } = await client.get<{ count: number }>(`/projects/${projectKey}/labels/${id}/issue-count`);
  return data.count;
}

// 이슈 라벨 증분 변경(WP-2642) — 편집기가 바꾼 것(add·remove)만 보낸다. 서버가 지금 집합에 그만큼만 반영해
// 편집기를 열어 둔 사이 다른 사람·AI 가 붙인 라벨이 지워지지 않는다. 응답은 갱신 뒤 라벨 목록.
export async function patchIssueLabels(
  projectKey: string,
  number: number,
  body: { add: number[]; remove: number[]; addNames?: string[] },
): Promise<LabelSummary[]> {
  const { data } = await client.patch<LabelSummary[]>(`/projects/${projectKey}/issues/${number}/labels`, body);
  return data;
}
