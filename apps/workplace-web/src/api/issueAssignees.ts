// 이슈 담당자 API — 집합 교체(PUT, 일괄 지정용)와 증분 변경(PATCH, 편집기용).

import type { UserSummary } from '../types/user';
import { client } from './client';

// 담당자 집합을 교체한다. userIds 는 빈 배열이면 모두 제거.
// 시작 조건에 맞는 담당이면 서버가 같은 요청 안에서 워크플로우를 자동 시작한다(WP-2120) — 웹은 시작 여부를 보내지 않는다.
// 응답은 정렬된 새 담당자 목록.
export async function replaceIssueAssignees(projectKey: string, number: number, userIds: number[]): Promise<UserSummary[]> {
  const { data } = await client.put<UserSummary[]>(`/projects/${projectKey}/issues/${number}/assignees`, { userIds });
  return data;
}

// 담당자 증분 변경(WP-2642) — 편집기가 바꾼 것(add·remove)만 보낸다. 서버가 지금 집합에 그만큼만 반영해
// 편집기를 열어 둔 사이 다른 사람·AI 가 넣은 담당이 지워지지 않는다. 자동 시작 등 부수효과는 PUT 과 같다. 응답은 정렬된 새 담당자 목록.
export async function patchIssueAssignees(
  projectKey: string,
  number: number,
  body: { add: number[]; remove: number[] },
): Promise<UserSummary[]> {
  const { data } = await client.patch<UserSummary[]>(`/projects/${projectKey}/issues/${number}/assignees`, body);
  return data;
}
