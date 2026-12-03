// 이슈 템플릿(WP-2310) API 클라이언트 — 목록(구성원)·추가/고치기/삭제/순서(OWNER).

import type { IssueTemplateMutationBody, IssueTemplateResponse } from '../types/issueTemplate';
import { client } from './client';

export async function listIssueTemplates(
  projectKey: string,
  typeId?: number,
): Promise<IssueTemplateResponse[]> {
  const { data } = await client.get<IssueTemplateResponse[]>(
    `/projects/${projectKey}/issue-templates`,
    { params: typeId === undefined ? undefined : { typeId } },
  );
  return data;
}

export async function createIssueTemplate(
  projectKey: string,
  body: IssueTemplateMutationBody,
): Promise<IssueTemplateResponse> {
  const { data } = await client.post<IssueTemplateResponse>(
    `/projects/${projectKey}/issue-templates`,
    body,
  );
  return data;
}

export async function updateIssueTemplate(
  projectKey: string,
  id: number,
  body: IssueTemplateMutationBody,
): Promise<IssueTemplateResponse> {
  const { data } = await client.patch<IssueTemplateResponse>(
    `/projects/${projectKey}/issue-templates/${id}`,
    body,
  );
  return data;
}

export async function deleteIssueTemplate(projectKey: string, id: number): Promise<void> {
  await client.delete<void>(`/projects/${projectKey}/issue-templates/${id}`);
}

// 한 유형 안의 순서 저장 — ids 는 그 유형 템플릿 전부를 원하는 순서로 담는다.
export async function reorderIssueTemplates(
  projectKey: string,
  typeId: number,
  ids: number[],
): Promise<IssueTemplateResponse[]> {
  const { data } = await client.put<IssueTemplateResponse[]>(
    `/projects/${projectKey}/issue-templates/order`,
    { typeId, ids },
  );
  return data;
}
