// 저장된 뷰 — 백엔드 DTO 와 1:1. query 는 이슈 필터 쿼리스트링(불투명).
export type Visibility = 'PRIVATE' | 'SHARED';

export interface SavedViewResponse {
  id: number;
  name: string;
  query: string;
  visibility: Visibility;
  ownerId: number;
  mine: boolean;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PinnedSavedViewResponse {
  id: number;
  // 「모든 이슈」 뷰(WP-2318)는 프로젝트에 속하지 않아 셋 다 null.
  projectId: number | null;
  projectKey: string | null;
  projectName: string | null;
  name: string;
  query: string;
  createdAt: string;
}

export interface SaveViewRequest {
  name: string;
  query: string;
  visibility: Visibility;
}

// 볼 수 있는 저장 뷰(WP-2319) — 홈 「이슈 목록」 위젯이 고르는 단위. 내 뷰 + 공유받은 뷰, 프로젝트 뷰와 「모든 이슈」 뷰가 섞여 온다.
export interface AccessibleSavedView {
  id: number;
  name: string;
  query: string;
  visibility: Visibility;
  mine: boolean;
  // 「모든 이슈」 뷰는 프로젝트에 속하지 않아 셋 다 null.
  projectId: number | null;
  projectKey: string | null;
  projectName: string | null;
}
