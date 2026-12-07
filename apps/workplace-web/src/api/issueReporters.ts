// 이슈 보고자 후보 API(WP-2493) — 이슈 필터 「보고자」 facet 이 쓴다.
import type { UserKind } from '../types/user';
import { client } from './client';

/** 그 프로젝트 이슈의 보고자 한 명 — 프로젝트 멤버 여부와 무관(OPEN 프로젝트의 비멤버·AI 포함). */
export interface IssueReporterOption {
  userId: number;
  username: string;
  name: string;
  kind: UserKind;
}

export const issueReportersApi = {
  /** 보고자 후보 — search 는 이름·username·이메일 부분일치(서버), size 기본 20(최대 50), ids 는 쉼표 id 목록(그 사용자 중 보고자만, 선택값 이름 조회용). */
  list: (projectKey: string, params: { search?: string; size?: number; ids?: string } = {}) =>
    client.get<IssueReporterOption[]>(`/projects/${projectKey}/issues/reporters`, { params }),
};
