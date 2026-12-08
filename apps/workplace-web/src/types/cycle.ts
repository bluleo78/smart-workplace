// 사이클 관련 타입 — 백엔드 DTO 와 1:1 매칭.

import type { IssueStatus, ParentRef } from './issue';
import type { IssueTypeSummary } from './issueType';
import type { UserSummary } from './user';

export const CYCLE_STATUSES = ['PLANNED', 'ACTIVE', 'COMPLETED'] as const;
export type CycleStatus = (typeof CYCLE_STATUSES)[number];

// 사이클 상태 한국어 레이블 매핑 — 백엔드 enum 값을 UI 문구로 변환.
// 모든 화면(목록 구간·타임라인 기간·사이클 피커·사이클 관리)이 이 이름을 그대로 쓴다(WP-490).
export const CYCLE_STATUS_LABEL: Record<CycleStatus, string> = {
  PLANNED: '예정',
  ACTIVE: '진행 중',
  COMPLETED: '완료됨',
};

// 사이클 단건 응답.
export interface CycleResponse {
  id: number;
  projectId: number;
  name: string;
  goal: string | null;
  startDate: string | null; // ISO date (yyyy-MM-dd)
  endDate: string | null;
  status: CycleStatus;
  // 팀 가용량(분) — 없으면 null(WP-2308).
  capacityMinutes: number | null;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null; // 완료 처리한 시각(ISO) — 완료 전·구 응답엔 없다(WP-2504).
}

// 이슈에 연결된 사이클 요약.
export interface CycleSummary {
  id: number;
  name: string;
  status: CycleStatus;
}

// 생성/수정 공통 요청 본문.
export interface CycleRequest {
  name: string;
  goal?: string | null;
  // 기간은 필수(WP-1316) — yyyy-MM-dd. 서버도 비면 400.
  startDate: string;
  endDate: string;
  status?: CycleStatus;
  // 팀 가용량(분) — 폼은 늘 싣는다(전체 덮어쓰기). null 이면 지운다(WP-2308).
  capacityMinutes?: number | null;
  // true 면 서버가 가용량을 지운다 — 수정에서 capacityMinutes 가 없으면 기존 값을 유지하므로(옛 클라이언트 보호) 빈 칸은 이 값으로 지운다.
  clearCapacity?: boolean;
}

// 사이클 진행 집계.
export interface CycleProgress {
  cycleId: number;
  total: number;
  done: number;
  byStatus: Record<string, number>;
  // 담은 양·쓴 시간·남은 시간 합(분, 없으면 0) — 막대·집계 문구용(WP-2308).
  estimateMinutes: number;
  spentMinutes: number;
  remainingMinutes: number;
}

// 이슈 사이클 이동 결과 (#881) — 이동 후 집합 + 실제 적용한 차분(되돌리기는 이 차분만 역적용한다).
export interface MoveIssueCycleResult {
  cycles: CycleSummary[];
  removedFrom: boolean;
  addedTo: boolean;
}

// 사이클 완료 시 미완료 이슈의 이동처 — 새 사이클 / 예정 사이클 / 이동 없음(백로그).
export type CompleteDestination = 'NEW' | 'SCHEDULED' | 'NONE';

// 사이클 완료 요청 — destination 에 따라 나머지 필드를 쓴다. 날짜는 yyyy-MM-dd.
export interface CycleCompleteRequest {
  destination: CompleteDestination;
  targetCycleId?: number;
  startImmediately?: boolean;
  newCycleName?: string;
  newCycleStartDate?: string;
  newCycleEndDate?: string;
  /** 기간 안에 완료했지만 이 사이클에 없던 이슈 중 같이 넣을 번호(WP-2497). */
  includeIssueNumbers?: number[];
}

// 사이클 완료 응답 — 완료된 사이클과 이동처 사이클(NONE 이면 null).
export interface CycleCompleteResponse {
  completedCycle: CycleResponse;
  targetCycle: CycleResponse | null;
  /** 완료 요청으로 새로 넣은 이슈 수. */
  includedCount: number;
}

// 완료 후보가 이미 속한 다른 사이클 — 넣으면 그 사이클에서 빠진다.
export interface CompleteCandidateCycle {
  id: number;
  name: string;
}

// 사이클 기간 안에 완료했지만 이 사이클에 없는 이슈 한 건. closedAt 은 ISO 시각 문자열.
export interface CompleteCandidate {
  number: number;
  title: string;
  closedAt: string;
  otherCycles: CompleteCandidateCycle[];
}

// 완료 후보 조회 응답 — items 는 서버 상한(200건)까지, total 은 전체 수.
export interface CycleCompleteCandidates {
  total: number;
  items: CompleteCandidate[];
}

// 사이클 결과 항목의 이월 결과 — 다음 사이클로 넘김 / 나중에 완료 / 넘기지 않음(WP-2504).
export type CycleReviewOutcome = 'CARRIED' | 'DONE_LATER' | 'NOT_CARRIED';

// 사이클 결과 화면의 이슈 한 건 — 서버 CycleReviewResponse.Item 과 1:1.
export interface CycleReviewItem {
  key: string;
  number: number;
  title: string;
  type: IssueTypeSummary | null;
  status: IssueStatus;
  statusId: number | null;
  statusName: string | null;
  statusColor: string | null;
  closedAt: string | null;
  assignees: UserSummary[];
  parent: ParentRef | null;
  outcome: CycleReviewOutcome | null;
  targetCycle: CycleSummary | null;
}

// 사이클 결과 요약 — 완료·남은(이월) 건수와 이월처별 건수.
export interface CycleReviewSummary {
  total: number;
  completed: number;
  rest: number;
  notCarried: number;
  carriedTo: { cycle: CycleSummary; count: number }[];
}

// 사이클 결과 응답 — GET /projects/{key}/cycles/{id}/review.
export interface CycleReviewResponse {
  cycle: CycleResponse;
  ended: boolean;
  cutoff: string | null;
  summary: CycleReviewSummary;
  completed: CycleReviewItem[];
  rest: CycleReviewItem[];
}
