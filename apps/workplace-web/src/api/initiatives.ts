// 이니셔티브(WP-2511) 조회 API — 담긴 에픽 요약과 미완료 이슈(커서). 에픽 담기·빼기는 기존 updateIssueParent 를 쓴다.

import type { InitiativeOpenIssuesResponse, InitiativeSummaryResponse } from '../types/issue';
import { client } from './client';

export const initiativesApi = {
  /** 이니셔티브의 담긴 에픽 요약. 이니셔티브가 아니면 서버가 400. */
  summary: (projectKey: string, number: number): Promise<InitiativeSummaryResponse> =>
    client
      .get<InitiativeSummaryResponse>(`/projects/${projectKey}/issues/${number}/initiative-summary`)
      .then((r) => r.data),

  /** 담긴 에픽들의 미완료 하위 이슈 한 페이지(size 1~100, 서버 기본 100). */
  openIssues: (
    projectKey: string,
    number: number,
    params: { cursor?: string; size?: number } = {},
  ): Promise<InitiativeOpenIssuesResponse> =>
    client
      .get<InitiativeOpenIssuesResponse>(`/projects/${projectKey}/issues/${number}/initiative-open-issues`, { params })
      .then((r) => r.data),
};
