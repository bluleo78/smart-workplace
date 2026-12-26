// 프로젝트 관련 타입 — 백엔드 ProjectResponse 와 1:1 매칭. 변경 시 동기화 필수.

import type { AgentGroup } from './agent';
import type { UserKind } from './user';

// 프로젝트 유형 — TEAM(팀 공유) | PERSONAL(개인 전용) | OPEN(공개 접수함). 백엔드 ProjectType 과 매칭.
export type ProjectType = 'TEAM' | 'PERSONAL' | 'OPEN';

export interface ProjectResponse {
  id: number;
  key: string;
  name: string;
  description: string | null;
  ownerId: number;
  type: ProjectType;
  // 사용자별 기본 개인 프로젝트 여부 (서버가 자동 생성한 개인 프로젝트).
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  // 목록 화면 집계 — 상세/생성 응답에선 0/빈배열일 수 있음
  issueTotal: number;
  issueDone: number;
  memberCount: number;
  // 멤버 미리보기의 user id — memberNames 와 길이·순서가 같다. 아바타 사람 색·프로필 이미지에 쓴다(WP-3643).
  // 구버전 서버는 undefined → 아바타 없이 인원수만 보인다.
  memberIds?: number[];
  memberNames: string[];
  // 현재 로그인 사용자가 이 프로젝트의 멤버(MEMBER/OWNER) 또는 ADMIN 인지 — 서버 계산 플래그.
  // 보드 drag-to-change-status, 이슈 생성 버튼 노출 게이트에 사용. 재파생 금지.
  viewerIsMember: boolean;
  // 실제 멤버 역할(OWNER/MEMBER/VIEWER, 아니면 null) — viewerIsMember 와 달리 ADMIN 우회가 없다(WP-1011, 외부 AI 가 맡을 프로젝트 고르기).
  viewerRole?: ProjectMemberRole | null;
  // 이 사용자가 프로젝트 버전을 만들고·고치고·출시할 수 있는지(WP-2264) — 서버 판정(테넌트 ADMIN·OWNER+project:manage·version:manage 멤버). 재파생 금지.
  // 구버전 서버는 undefined → 읽기 전용으로 본다.
  viewerCanManageVersions?: boolean;
  // 연결된 저장소(WP-1011) — AI 가 이 프로젝트의 이슈를 처리할 때 쓰는 코드 저장소 주소·기본 브랜치. 없으면 null.
  repositoryUrl?: string | null;
  repositoryBranch?: string | null;
  // 접수함(OPEN) 프로젝트에서 멤버가 아닌 사람도 이슈에 댓글을 달 수 있는지(WP-1495). 구버전 서버는 undefined.
  nonMemberComment?: boolean;
  /** 보기 전용 멤버도 댓글·반응을 쓸 수 있는지(WP-3067). 구버전 서버는 없음. */
  viewerComment?: boolean;
  // 개요 「프로젝트 상태」 AI 요약 갱신 간격(WP-1479). 구버전 서버는 undefined(서버 기본 H2).
  statusSummaryInterval?: StatusSummaryInterval;
}

/** 상태 요약 간격(WP-1479) — 화면 「1시간」「2시간」「4시간」「하루 한 번」. */
export type StatusSummaryInterval = 'H1' | 'H2' | 'H4' | 'DAILY';

// VIEWER = 보기 전용(WP-3066) — 사람 멤버만 가질 수 있다.
export type ProjectMemberRole = 'OWNER' | 'MEMBER' | 'VIEWER';

export interface MemberResponse {
  userId: number;
  username: string;
  name: string;
  // HUMAN (사람) | AGENT (AI). assignee 픽커 등에서 시각 구분에 사용.
  kind: UserKind;
  role: ProjectMemberRole;
  // AGENT 후보(개인 프로젝트 assignee 후보)의 합성 row 는 서버가 null 을 내려준다.
  createdAt: string | null;
  // 이 워크스페이스에서 활성인가(전역 비활성·WP-417 정지면 false) — 담당자 후보에서 뺀다(WP-487). 예전 응답·목에는 없을 수 있다.
  active?: boolean;
  // 담당으로 새로 지정할 수 있는가(WP-2639) — 서버가 개인 프로젝트의 허용 밖 AI(일반 AI·남의 개인 비서)에만 false 로 내린다. 예전 응답·목에는 없을 수 있다(없으면 지정 가능).
  assignable?: boolean;
  // 직접 멤버 행인가(WP-1057) — false 면 멤버로 둔 조직도 부서(하위 부서 포함)로만 들어온 사람(조직 역할 MEMBER/VIEWER 중 실효 역할). 담당자·멘션·필터 후보에는
  // 직접 멤버와 똑같이 쓰고, 멤버 관리 표는 직접 멤버 행만 보인다(부서는 부서 행으로). 예전 응답·목에는 없을 수 있다(없으면 직접 멤버).
  direct?: boolean;
  // AI 구성원이 속한 에이전트 그룹(WP-2917) — 서버가 AI 를 설정의 그룹·순서대로 내리며 그룹 없는 AI·사람은 null. 예전 응답에는 없을 수 있다.
  agentGroup?: AgentGroup | null;
}

// 프로젝트 멤버로 둔 조직도 부서 한 줄(WP-1057) — 「개발팀 · 12명 [조직]」. 역할은 멤버 또는 보기 전용(WP-3225, 소유자는 사람에게만).
export interface ProjectMemberGroup {
  groupId: number;
  name: string;
  role: 'MEMBER' | 'VIEWER';
  // 지금 이 부서와 하위 부서에서 들어오는 활성 사람 수(중복 제외).
  memberCount: number;
}

// 조직을 보기 전용으로 바꿀 때의 영향(WP-3225) — 백엔드 MemberGroupViewerImpactResponse 와 매칭.
export interface MemberGroupViewerImpact {
  // 새로 보기 전용이 되는 사람 수.
  affected: number;
  // 직접 멤버이거나 다른 멤버 조직으로 걸려 역할이 그대로인 사람 수.
  unchanged: number;
  // affected 가 담당 중인 열린 이슈 수(최대 50).
  openAssignedIssues: number;
  // 열린 담당 이슈가 50개를 넘어 openAssignedIssues 가 잘렸는가.
  more: boolean;
}

// 새 프로젝트를 만들 때 원본 프로젝트에서 가져올 설정 항목(WP-2975) — 백엔드 ProjectCopyItem enum 과 매칭.
// 값 목록 하나에서 타입·검증(zod enum)·화면 목록을 모두 끌어내 세 곳이 따로 어긋나지 않게 한다.
export const PROJECT_COPY_ITEM_VALUES = [
  'STATUSES', 'ISSUE_TYPES', 'LABELS', 'COMPONENTS', 'FIELDS', 'TEMPLATES', 'MEMBERS', 'WORKFLOWS',
] as const;
export type ProjectCopyItem = (typeof PROJECT_COPY_ITEM_VALUES)[number];

export interface CreateProjectRequest {
  // PERSONAL 은 생략(서버가 키 자동 생성). TEAM 은 필수.
  key?: string;
  name: string;
  description?: string;
  // 미지정 시 서버 기본값 TEAM.
  type?: ProjectType;
  // 설정을 복사해 올 원본 프로젝트 키(WP-2976) — 지정하면 copyItems 도 하나 이상 보낸다. 개인 프로젝트는 쓰지 않는다.
  sourceKey?: string;
  // 원본에서 가져올 설정 항목.
  copyItems?: ProjectCopyItem[];
}

/** 부분 수정 — 보낸 칸만 바뀐다. 저장소 칸은 빈 문자열이면 지운다(WP-1011). */
export interface UpdateProjectRequest {
  name?: string;
  description?: string;
  repositoryUrl?: string;
  repositoryBranch?: string;
  // 비멤버 댓글 허용(WP-1495) — 소유자·ADMIN 만, OPEN 프로젝트만 켤 수 있다.
  nonMemberComment?: boolean;
  /** 보기 전용 멤버도 댓글·반응을 쓸 수 있는지(WP-3067). 구버전 서버는 없음. */
  viewerComment?: boolean;
  // 상태 요약 간격(WP-1479) — 소유자·ADMIN 만.
  statusSummaryInterval?: StatusSummaryInterval;
}

export interface AddMemberRequest {
  userId: number;
  role: ProjectMemberRole;
}

export interface UpdateMemberRoleRequest {
  role: ProjectMemberRole;
}
