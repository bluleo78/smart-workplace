// 이슈 작업 기록(쓴 시간) DTO(WP-2306) — 서버 IssueWorklogResponse 와 1:1. 시간은 정수 분.

export interface IssueWorklog {
  id: number;
  author: { username: string; name: string };
  /** 일한 날 YYYY-MM-DD. */
  workDate: string;
  minutes: number;
  note: string | null;
  createdAt: string;
  /** 고치기 — 남긴 사람만(서버 판정, 클라이언트에서 재파생하지 않는다). */
  canEdit: boolean;
  /** 지우기 — 남긴 사람 또는 프로젝트 관리자. */
  canDelete: boolean;
}

export interface CreateWorklogRequest {
  workDate: string;
  minutes: number;
  note?: string;
  /** 기록 뒤 남은 시간(분) — 생략하면 서버가 저장된 남은 값을 이번 분만큼 줄인다. */
  remainingMinutes?: number;
}

export interface UpdateWorklogRequest {
  workDate?: string;
  minutes?: number;
  note?: string;
  /** true 면 메모를 지운다(note 무시). */
  clearNote?: boolean;
  remainingMinutes?: number;
}
