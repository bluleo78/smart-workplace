// 프로젝트 개발 연동 설정 API 클라이언트(WP-2343) — 프로젝트 키 경로.

import type { ProjectDevSyncSettings, UpdateProjectDevSyncRequest } from '../types/projectDevSync';
import { client } from './client';

export const projectDevSyncApi = {
  get: (projectKey: string) => client.get<ProjectDevSyncSettings>(`/projects/${projectKey}/dev-sync`),
  update: (projectKey: string, body: UpdateProjectDevSyncRequest) =>
    client.patch<ProjectDevSyncSettings>(`/projects/${projectKey}/dev-sync`, body),
};
