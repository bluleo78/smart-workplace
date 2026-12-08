// 사이클 API 클라이언트 — 프로젝트 CRUD + 진행 집계 + 이슈 사이클 집합 교체.

import type {
  CycleCompleteCandidates,
  CycleCompleteRequest,
  CycleCompleteResponse,
  CycleProgress,
  CycleRequest,
  CycleResponse,
  CycleReviewResponse,
  CycleSummary,
  MoveIssueCycleResult,
} from '../types/cycle';
import { client } from './client';

// 프로젝트의 사이클 전체 목록 (멤버 권한).
export async function listCycles(projectKey: string): Promise<CycleResponse[]> {
  const { data } = await client.get<CycleResponse[]>(`/projects/${projectKey}/cycles`);
  return data;
}

// OWNER 전용 — 신규 사이클 생성.
export async function createCycle(
  projectKey: string,
  body: CycleRequest,
): Promise<CycleResponse> {
  const { data } = await client.post<CycleResponse>(`/projects/${projectKey}/cycles`, body);
  return data;
}

// OWNER 전용 — 사이클 수정.
export async function updateCycle(
  projectKey: string,
  id: number,
  body: CycleRequest,
): Promise<CycleResponse> {
  const { data } = await client.patch<CycleResponse>(`/projects/${projectKey}/cycles/${id}`, body);
  return data;
}

// OWNER 전용 — 사이클 삭제 (이슈 연결도 cascade).
export async function deleteCycle(projectKey: string, id: number): Promise<void> {
  await client.delete<void>(`/projects/${projectKey}/cycles/${id}`);
}

// 프로젝트 전 사이클 진행 집계.
export async function listCycleProgress(projectKey: string): Promise<CycleProgress[]> {
  const { data } = await client.get<CycleProgress[]>(`/projects/${projectKey}/cycles/progress`);
  return data;
}

// 이슈에 연결된 사이클 요약.
export async function listIssueCycles(
  projectKey: string,
  number: number,
): Promise<CycleSummary[]> {
  const { data } = await client.get<CycleSummary[]>(
    `/projects/${projectKey}/issues/${number}/cycles`,
  );
  return data;
}

// 이슈 사이클 집합 통째 교체.
export async function replaceIssueCycles(
  projectKey: string,
  number: number,
  cycleIds: number[],
): Promise<CycleSummary[]> {
  const { data } = await client.put<CycleSummary[]>(
    `/projects/${projectKey}/issues/${number}/cycles`,
    { cycleIds },
  );
  return data;
}

// 이슈 사이클 이동 — from 해제 + to 추가(그 외 연결 유지). null 은 백로그(진행 중·예정 사이클 밖). 목록 구간 드래그용(#881).
export async function moveIssueCycle(
  projectKey: string,
  number: number,
  fromCycleId: number | null,
  toCycleId: number | null,
): Promise<MoveIssueCycleResult> {
  const { data } = await client.post<MoveIssueCycleResult>(
    `/projects/${projectKey}/issues/${number}/cycles/move`,
    { fromCycleId, toCycleId },
  );
  return data;
}

// 사이클 완료 — 미완료 이슈를 새/예정 사이클로 옮기거나 그대로 두고 사이클을 COMPLETED 로 만든다.
export async function completeCycle(
  projectKey: string,
  cycleId: number,
  body: CycleCompleteRequest,
): Promise<CycleCompleteResponse> {
  const { data } = await client.post<CycleCompleteResponse>(
    `/projects/${projectKey}/cycles/${cycleId}/complete`,
    body,
  );
  return data;
}

// 사이클 완료 후보 — 기간 안에 완료했지만 이 사이클에 없는 이슈(project:manage + 프로젝트 OWNER 권한). 완료 창이 열릴 때마다 새로 읽는다.
export async function fetchCompleteCandidates(
  projectKey: string,
  cycleId: number,
): Promise<CycleCompleteCandidates> {
  const { data } = await client.get<CycleCompleteCandidates>(
    `/projects/${projectKey}/cycles/${cycleId}/complete-candidates`,
  );
  return data;
}

// 사이클 결과(기간 안 완료·이월) 조회 — 멤버 권한(WP-2504).
export async function fetchCycleReview(projectKey: string, cycleId: number): Promise<CycleReviewResponse> {
  const { data } = await client.get<CycleReviewResponse>(`/projects/${projectKey}/cycles/${cycleId}/review`);
  return data;
}
