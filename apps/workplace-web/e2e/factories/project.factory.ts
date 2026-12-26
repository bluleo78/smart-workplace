import type { MemberResponse, ProjectResponse } from '../../src/types/project';

// 테스트용 프로젝트 객체 팩토리.
export function createProject(overrides: Partial<ProjectResponse> = {}): ProjectResponse {
  const now = new Date().toISOString();
  return {
    id: 1,
    key: 'WP',
    name: 'Workplace',
    description: 'v1',
    ownerId: 1,
    type: 'TEAM',
    isDefault: false,
    createdAt: now,
    updatedAt: now,
    // 목록 화면 집계 — 기본값(개별 테스트에서 overrides 로 지정).
    issueTotal: 0,
    issueDone: 0,
    memberCount: 0,
    memberIds: [],
    memberNames: [],
    // 기본값: 멤버 — 기존 스펙 회귀 방지. 비멤버 시나리오는 overrides 로 지정.
    viewerIsMember: true,
    nonMemberComment: false,
    viewerComment: false,
    ...overrides,
  };
}

/**
 * 창 렌더링(WP-2881) 테스트용 프로젝트 n 건 — key `P001`…, 이름 `프로젝트 001`…, 번호가 클수록 updatedAt 이 최근이다.
 * 최근순 첫 행은 마지막 번호, 이름순 첫 행은 P001 이라 정렬 결과를 키로 바로 확인할 수 있다(vitest·E2E 공용).
 */
export function createProjects(n: number): ProjectResponse[] {
  const width = Math.max(3, String(n).length);
  return Array.from({ length: n }, (_, i) => {
    const num = String(i + 1).padStart(width, '0');
    return createProject({
      id: i + 1,
      key: `P${num}`,
      name: `프로젝트 ${num}`,
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, i + 1)).toISOString(),
    });
  });
}

// 테스트용 프로젝트 멤버 객체 팩토리.
export function createMember(overrides: Partial<MemberResponse> = {}): MemberResponse {
  const now = new Date().toISOString();
  return {
    userId: 1,
    username: 'tester@example.com',
    name: 'Tester',
    kind: 'HUMAN',
    role: 'OWNER',
    createdAt: now,
    agentGroup: null,
    ...overrides,
  };
}

// AGENT 멤버 팩토리 — 픽커 시각 구분 테스트용.
export function createAgentMember(overrides: Partial<MemberResponse> = {}): MemberResponse {
  return createMember({
    userId: 99,
    username: 'ai-agent',
    name: 'AI Agent',
    kind: 'AGENT',
    role: 'MEMBER',
    ...overrides,
  });
}
