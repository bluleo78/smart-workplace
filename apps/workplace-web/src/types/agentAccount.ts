// AI 계정 목록(WP-1448·1449·1451) 타입 — 백엔드 com.workplace.agentaccount.dto 와 1:1.
// AI 마다 따로 넣던 연결 정보를 워크스페이스의 계정 목록 하나로 모으고, AI 는 그중 하나에 묶인다.
// 응답에는 원문·암호문이 절대 실리지 않는다 — 원문(token·providerConfig·loginInfo)은 등록·수정 요청에만 실린다.

import type { CredentialProvider, ProviderConfig } from './providerCredential';

/** 계정 상태 — 정상 · 확인 필요(옛 연결에서 옮겨 와 아직 확인 전인 로그인 계정) · 다시 로그인 필요. */
export type AgentAccountStatus = 'ACTIVE' | 'NEEDS_CHECK' | 'RELOGIN_REQUIRED';

/**
 * 사용량 상태 — 서버(UsageStatusCalculator)가 계정 상태·종류·창 값·조회 기록으로 정한 하나.
 * UNLIMITED = 한도를 조회하지 않는 종류(OpenAI 호환·Gen:iA), UNKNOWN = 아직 한 번도 조회하지 않음.
 */
export type AccountUsageStatus =
  | 'OK'
  | 'NEAR_LIMIT'
  | 'LIMIT_REACHED'
  | 'CHECK_FAILED'
  | 'RELOGIN_REQUIRED'
  | 'UNLIMITED'
  | 'UNKNOWN';

/** 사용량 창 하나(5시간·주간). usedPercent 는 0~100(소수 둘째 자리, 100 을 넘을 수 있다), 시각은 ISO Instant. */
export interface UsageWindow {
  usedPercent: number;
  resetsAt: string | null;
  observedAt: string | null;
  /** Gemini 계정의 Claude·GPT 계열 사용률(WP-3042) — 판정·막대에는 쓰지 않고 title 로만 보인다. 없으면 null·생략. */
  secondaryUsedPercent?: number | null;
  secondaryResetsAt?: string | null;
}

/** 계정 사용량 블록 — 창 값은 마지막 성공 값이라 조회가 실패해도 남아 있을 수 있다. */
export interface AccountUsage {
  status: AccountUsageStatus;
  fiveHour: UsageWindow | null;
  weekly: UsageWindow | null;
  /** 마지막 조회 시도 시각 — 표의 「사용량 확인」 칸. */
  checkedAt: string | null;
  succeededAt: string | null;
  errorCode: string | null;
  /** 마지막 조회 실패 이유(짧은 한국어 문구). */
  errorMessage: string | null;
  /** 이 계정을 쓰는 AI 가 마지막으로 실행 중이던 시각 — 표의 「쓰는 AI」 칸 아래 「마지막 사용」 줄(모든 종류). */
  lastUsedAt: string | null;
}

/** 이 계정을 쓰는 AI 한 명. */
export interface AgentAccountBoundAgent {
  userId: number;
  username: string;
  name: string;
}

/** 계정 메타 응답 — 원문 미포함. accountEmail 은 로그인 계정(ChatGPT·Gen:iA)일 때만 값이 있다. */
export interface AgentAccountResponse {
  id: number;
  provider: CredentialProvider;
  label: string;
  accountEmail: string | null;
  lastRefreshedAt: string | null;
  status: AgentAccountStatus;
  createdAt: string;
  updatedAt: string;
  agents: AgentAccountBoundAgent[];
  usage: AccountUsage | null;
  /** 소속 그룹 id(WP-2905) — 그룹 없음이면 null. 서버가 항상 실어 보내지만 옛 응답·목 데이터에는 없을 수 있어 선택으로 둔다. */
  groupId?: number | null;
}

/** AI 계정 그룹(WP-2905) — 계정 목록을 묶는 이름 붙은 묶음. sortOrder 는 화면 순서. */
export interface AgentAccountGroup {
  id: number;
  name: string;
  sortOrder: number;
}

/** 계정 등록 요청 — 종류별로 token(anthropic)·providerConfig(opencode)·loginInfo(genia·chatgpt·gemini) 중 하나. label 을 비우면 서버가 「<종류> 계정」. */
export interface AgentAccountCreateRequest {
  provider: CredentialProvider;
  token?: string;
  providerConfig?: ProviderConfig;
  label?: string;
  loginInfo?: string;
  /** anthropic — Anthropic 워크스페이스 ID(선택, WP-1496). 다듬어서 비었으면 싣지 않는다. */
  workspaceId?: string;
}

/** 계정 수정 요청 — label 만 보내면 이름만 바꾸고, 원문을 보내면 교체한다. 종류는 바꿀 수 없다. */
export interface AgentAccountUpdateRequest {
  label?: string;
  token?: string;
  providerConfig?: ProviderConfig;
  loginInfo?: string;
  /** anthropic 토큰 교체 때만 — Anthropic 워크스페이스 ID(선택, WP-1496). */
  workspaceId?: string;
}

/** Gen:iA 브라우저 로그인 진행 상태(WP-1461) — 대기 · 성공(계정 저장됨) · 만료 · 실패. */
export type GeniaLoginStatus = 'PENDING' | 'SUCCEEDED' | 'EXPIRED' | 'FAILED';

/** Gen:iA 브라우저 로그인 시작 요청 — label 은 새 계정 이름(비우면 서버 기본), accountId 를 주면 그 계정에 다시 로그인한다. */
export interface GeniaLoginStartRequest {
  label?: string;
  accountId?: number;
}

/**
 * Gen:iA 브라우저 로그인 진행 응답 — 비밀값(code_verifier·state)은 실리지 않는다.
 * authorizeUrl 은 대기(PENDING) 중에만 값이 있고, accountId·accountEmail 은 성공 때, errorMessage 는 실패 때 채워진다.
 */
export interface GeniaLoginResponse {
  id: string;
  status: GeniaLoginStatus;
  authorizeUrl: string | null;
  /** 진행이 끝나는 시각(PENDING)·토큰 만료 시각(SUCCEEDED, 개인 비서) — 같은 필드명에 상태별 의미(WP-2174). */
  expiresAt: string;
  accountId: number | null;
  accountEmail: string | null;
  errorMessage: string | null;
  /** 개인 비서(MY_ASSISTANT) 성공 때 Gen:iA access token — 첫 응답에만 실려 가고 그 뒤 서버가 회수한다. 관리자 진행은 null. */
  accessToken: string | null;
  /** Gen:iA API 기준 주소(서버가 계산) — 웹이 모델 프로브·등록에 그대로 쓴다(WP-2174). */
  baseURL: string | null;
}

/**
 * Gen:iA 로그인 성공 결과(WP-2174) — `onSucceeded` 콜백이 화면에 넘기는 값.
 * 개인 비서는 여기서 받은 토큰·만료·주소로 등록(PUT)을 완성하고, 관리자 진행은 쓰지 않는다.
 */
export interface GeniaLoginSucceeded {
  accessToken: string | null;
  expiresAt: string;
  baseURL: string | null;
}
