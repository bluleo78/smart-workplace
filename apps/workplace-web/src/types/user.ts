import type { RoleResponse } from './role';

// 사용자 종류 — HUMAN(일반 사용자) | AGENT(AI 워커, 비밀번호 없음 / API 키 로그인).
export type UserKind = 'HUMAN' | 'AGENT';

export interface UserDetailResponse {
  id: number;
  username: string;
  email: string | null;
  name: string;
  isActive: boolean;
  createdAt: string;
  roles: RoleResponse[];
  kind: UserKind;
  // AI 가용성 — 개인/공통 비서 보유 여부. AI affordance 게이트용.
  aiAvailable: boolean;
  // WP-48 비밀번호 보유 여부 — SSO 전용 계정이면 false.
  hasPassword: boolean;
  // 프로필 이미지 주소(WP-1222) — 없으면 null. 표시 주소는 뒤에 크기를 붙인다(lib/avatarImage).
  avatarUrl: string | null;
}


export interface UpdateProfileRequest {
  name: string;
  email?: string;
}

export interface ChangePasswordRequest {
  currentPassword?: string; // WP-48 비밀번호 없는 계정의 최초 설정은 생략
  newPassword: string;
}

export interface SetRolesRequest {
  roleIds: number[];
  /** 화면이 본 현재 역할 id — 서버 값과 다르면 409 MEMBER_CONFLICT(다른 관리자가 먼저 바꿈, WP-2919). 생략하면 검사하지 않는다. */
  expectedRoleIds?: number[];
}

export interface SetActiveRequest {
  active: boolean;
  /** 화면이 본 현재 활성 값 — 서버 값과 다르면 409 MEMBER_CONFLICT(WP-2919). 생략하면 검사하지 않는다. */
  expectedActive?: boolean;
}

// 설정 › 구성원 목록(GET /users, ADMIN 전용)의 행 — 역할 이름 배지용(WP-2633). 백엔드 UserListItemResponse 와 1:1.
export interface UserListItem {
  id: number;
  username: string;
  email: string | null;
  name: string;
  isActive: boolean;
  createdAt: string;
  kind: UserKind;
  roles: { id: number; name: string }[];
}

// 이슈 응답 등에서 사용자 요약을 표현하는 공통 DTO — 백엔드 UserSummary 와 1:1.
export interface UserSummary {
  id: number;
  username: string;
  name: string;
  kind: UserKind;
  // 이 워크스페이스에서 활성인가 — 이슈 담당자만 싣는다(WP-1080). false 면 정지·비활성 계정, 없으면 활성으로 본다.
  active?: boolean;
}

// 구성원(계정) 추가 요청 — 백엔드 CreateMemberRequest 와 1:1. email 은 선택값.
export interface CreateMemberRequest {
  username: string;
  email?: string;
  name: string;
  password?: string; // WP-48 비우면 SSO 전용 구성원
  role: 'ADMIN' | 'USER';
}

// 구성원 추가 응답 — 백엔드 MemberResponse 와 1:1.
export interface MemberResponse {
  userId: number;
  username: string;
  name: string;
  email: string | null;
  role: string;
  status: string;
}
