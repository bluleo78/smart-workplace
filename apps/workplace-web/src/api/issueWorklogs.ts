// 이슈 작업 기록 API 클라이언트(WP-2306) — 프로젝트 키·이슈 번호 경로.

import type { CreateWorklogRequest, IssueWorklog, UpdateWorklogRequest } from '../types/issueWorklog';
import { client } from './client';

const base = (projectKey: string, number: number) => `/projects/${projectKey}/issues/${number}/worklogs`;

export const issueWorklogsApi = {
  list: (projectKey: string, number: number) => client.get<IssueWorklog[]>(base(projectKey, number)),
  create: (projectKey: string, number: number, data: CreateWorklogRequest) =>
    client.post<IssueWorklog>(base(projectKey, number), data),
  update: (projectKey: string, number: number, id: number, data: UpdateWorklogRequest) =>
    client.patch<IssueWorklog>(`${base(projectKey, number)}/${id}`, data),
  remove: (projectKey: string, number: number, id: number) =>
    client.delete<void>(`${base(projectKey, number)}/${id}`),
};
