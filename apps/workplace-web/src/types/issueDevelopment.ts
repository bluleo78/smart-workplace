// 이슈 개발 정보 DTO(WP-2341) — 서버 IssueDevelopmentResponse 와 1:1(필드 이름 그대로).
// 시각은 ISO 문자열(없으면 null), 주소·작성자·파이프라인 상태도 서버가 비워 보낼 수 있어 null 을 허용한다.

/** MR 상태 — 서버는 OPENED | MERGED | CLOSED 를 보낸다(그 밖의 값이 와도 화면은 원문으로 버티게 라벨 함수가 string 을 받는다). */
export type MrState = 'OPENED' | 'MERGED' | 'CLOSED';

/** 이슈 목록 「MR 상태」 필터 값(WP-2342) — 응답 값 MrState 에 「MR 가 하나도 없음」(NONE)이 더해진다. URL·서버 쿼리 mrState 의 토큰과 같다. */
export type MrFilterState = MrState | 'NONE';

/** 머지 리퀘스트 — updatedAt 은 GitLab 갱신 일시. */
export interface DevMergeRequest {
  iid: number;
  title: string;
  state: MrState;
  sourceBranch: string;
  targetBranch: string;
  /** GitLab 파이프라인 상태 원문(success·failed·running …) — 파이프라인이 없으면 null. */
  pipelineStatus: string | null;
  url: string | null;
  author: string | null;
  updatedAt: string | null;
}

/** 브랜치 — committedAt 은 브랜치 마지막 커밋 일시. */
export interface DevBranch {
  name: string;
  url: string | null;
  committedAt: string | null;
}

/** 커밋 — title 은 커밋 메시지 첫 줄. */
export interface DevCommit {
  sha: string;
  title: string;
  author: string | null;
  url: string | null;
  committedAt: string | null;
}

/** 이슈 개발 정보 — 이슈 키가 든 GitLab 브랜치·커밋·MR 과 프로젝트 동기화 상태. */
export interface IssueDevelopment {
  /** 조회 대상 프로젝트인가(저장소가 GitLab 이고 동기화가 켜져 있다) — false 면 세 목록은 빈 배열. */
  connected: boolean;
  /** 프로젝트 동기화 켬 여부. */
  enabled: boolean;
  /** 마지막 성공 시각 — 동기화한 적 없으면 null. */
  lastSyncedAt: string | null;
  /** 마지막 실패 사유 — 정상이면 null. */
  lastError: string | null;
  mergeRequests: DevMergeRequest[];
  branches: DevBranch[];
  commits: DevCommit[];
}
