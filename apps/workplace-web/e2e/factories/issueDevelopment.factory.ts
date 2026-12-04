import type { DevBranch, DevCommit, DevMergeRequest, IssueDevelopment } from '../../src/types/issueDevelopment';

// 이슈 「개발」 탭(WP-2341) 테스트용 객체 팩토리 — vitest·E2E 가 같은 기본값을 쓴다.

/** 연결 안 됨 응답 — 「개발」 탭이 없는 기본 상태(세 목록이 빈 배열). msw 기본 핸들러·E2E 인증 스텁이 같이 쓴다. */
export const NOT_CONNECTED_DEVELOPMENT: IssueDevelopment = {
  connected: false,
  enabled: false,
  lastSyncedAt: null,
  lastError: null,
  mergeRequests: [],
  branches: [],
  commits: [],
};

/** 개발 정보 응답 — 기본은 연결됨 + 빈 목록(목록은 overrides 로 채운다). */
export function createIssueDevelopment(overrides: Partial<IssueDevelopment> = {}): IssueDevelopment {
  return {
    ...NOT_CONNECTED_DEVELOPMENT,
    connected: true,
    enabled: true,
    ...overrides,
  };
}

/** 머지 리퀘스트 — 기본은 열림 + 파이프라인 통과 + 안전한 https 주소. */
export function createDevMergeRequest(overrides: Partial<DevMergeRequest> = {}): DevMergeRequest {
  return {
    iid: 128,
    title: 'WP-12 로그인 개선',
    state: 'OPENED',
    sourceBranch: 'feat/wp-12-x',
    targetBranch: 'main',
    pipelineStatus: 'success',
    url: 'https://gitlab.example.com/g/p/-/merge_requests/128',
    author: 'kim',
    updatedAt: '2026-12-04T00:22:00Z',
    ...overrides,
  };
}

/** 브랜치 — 기본은 주소·커밋 시각이 있는 항목. */
export function createDevBranch(overrides: Partial<DevBranch> = {}): DevBranch {
  return {
    name: 'feat/wp-12-x',
    url: 'https://gitlab.example.com/g/p/-/tree/feat/wp-12-x',
    committedAt: '2026-12-04T00:22:00Z',
    ...overrides,
  };
}

/** 커밋 — 기본은 40자 미만 해시(앞 7자 표기 확인용)·작성자·주소가 있는 항목. */
export function createDevCommit(overrides: Partial<DevCommit> = {}): DevCommit {
  return {
    sha: 'abcdef1234567890',
    title: 'WP-12 로그인 오류 수정',
    author: '박개발',
    url: 'https://gitlab.example.com/g/p/-/commit/abcdef1234567890',
    committedAt: '2026-12-04T00:22:00Z',
    ...overrides,
  };
}
