import type { ProjectDevSyncSettings } from '../../src/types/projectDevSync';

// 프로젝트 설정 「GitLab 연동」(WP-2343) 테스트용 객체 팩토리 — vitest·E2E 가 같은 기본값을 쓴다.

/** 연결 안 됨 응답 — 「GitLab 연동」 영역이 없는 기본 상태. msw 기본 핸들러·E2E 인증 스텁이 같이 쓴다. */
export const NOT_CONNECTED_DEV_SYNC: ProjectDevSyncSettings = {
  connected: false,
  autoLink: true,
  autoStatus: false,
  lastSyncedAt: null,
  lastAttemptAt: null,
  lastError: null,
};
