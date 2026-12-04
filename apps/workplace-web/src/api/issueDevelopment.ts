// 이슈 개발 정보 API 클라이언트(WP-2341) — 프로젝트 키·이슈 번호 경로, 읽기 전용.

import type { IssueDevelopment } from '../types/issueDevelopment';
import { client } from './client';

export const issueDevelopmentApi = {
  get: (projectKey: string, number: number) =>
    client.get<IssueDevelopment>(`/projects/${projectKey}/issues/${number}/development`),
};
