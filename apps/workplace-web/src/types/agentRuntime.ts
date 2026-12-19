// AI 실행(WP-1245) — 백엔드 agentruntime DTO 와 1:1 매칭되는 타입.
// 실행 템플릿(코드 YAML)·AI 실행 설정(원하는 상태 + runner 가 본 상태)·실행 위치(runner 를 설치한 클러스터 네임스페이스).

import type { CredentialProvider } from './providerCredential';

/** 템플릿 종류 — SERVER=서버가 이슈·멘션에 바로 답하는 지금 방식(「기본」), WORKSPACE=Works 가 작업 공간을 띄워 돌린다. */
export type AgentTemplateKind = 'SERVER' | 'WORKSPACE';

export interface AgentTemplateOption {
  value: string;
  label: string;
}

/** 템플릿이 선언한 설정 칸 — 화면은 이 정의대로 칸을 그린다(템플릿 이름을 모른다). */
export interface AgentTemplateConfigField {
  key: string;
  label: string;
  type: 'select' | 'text';
  options: AgentTemplateOption[];
  /**
   * select 칸의 선택지를 어디서 채울지(WP-1405) — account-models 면 그 AI 에 연결된 계정의 모델 목록으로 채운다.
   * options 는 그때 맨 앞에 두는 별칭이자 목록을 받지 못할 때의 기본 선택지다. 없으면 options 만 쓴다.
   */
  optionsFrom?: 'account-models' | null;
  default: string | null;
  required: boolean;
}

export interface AgentTemplate {
  name: string;
  version: string;
  kind: AgentTemplateKind;
  card: { title: string; description: string; skills: string[] };
  image: string | null;
  /** 필요한 것 — claude·genia·chatgpt·gemini(이 AI 의 AI 계정)·repo(저장소 토큰). */
  requires: string[];
  /**
   * 이 템플릿이 쓰는 AI 계정 종류 — 서버가 requires 에서 정한다(claude→anthropic, genia, chatgpt, gemini). AI 계정이 필요 없으면 null.
   * 화면은 템플릿 이름이나 requires 값을 해석하지 않고 이 값만 본다.
   */
  account?: CredentialProvider | null;
  config: AgentTemplateConfigField[];
  resources: {
    cpuRequest: string | null;
    memoryRequest: string | null;
    cpuLimit: string | null;
    memoryLimit: string | null;
    workDisk: string | null;
  } | null;
}

/** 실행 위치 연결 — PENDING=설치 대기(한 번도 안 붙음), CONNECTED=연결됨, DISCONNECTED=끊김. */
export type LocationConnection = 'PENDING' | 'CONNECTED' | 'DISCONNECTED';

export interface AgentLocation {
  id: number;
  name: string;
  description: string | null;
  isDefault: boolean;
  /** 이 실행 환경에서 동시에 실행할 수 있는 AI 수(최대 AI 수). */
  capacity: number;
  /** 네임스페이스 ResourceQuota 가 통째로 담을 수 있는 AI 수(WP-1819) — 사용분은 빼지 않은 총량. null = 쿼터 없음·모름. */
  quotaCapacity: number | null;
  /** 지금 이 실행 환경에서 실행 중인 AI 수. */
  used: number;
  /** 이 실행 환경을 쓰도록 설정된 AI — 기본 실행 환경이면 실행 환경을 고르지 않은 AI 도 포함(「AI」 열). */
  agents: { id: number; name: string }[];
  /** 이 실행 환경을 직접 고른 실행 설정 수 — 서버 삭제 거절 조건과 같은 판정에 쓴다(기본 환경을 고르지 않은 AI 는 세지 않는다). */
  settingCount: number;
  connection: LocationConnection;
  lastSeenAt: string | null;
  /** 토큰 앞부분(rt_xxxx) — 어느 토큰이 설치됐는지 맞춰 보는 용도. */
  tokenPrefix: string | null;
  /** CPU·메모리 사용량을 잴 수 있는지(WP-1280) — false 면 그 클러스터에 metrics-server 가 없다, null 은 아직 모름. */
  metricsAvailable: boolean | null;
}

/** 위치 생성·토큰 재발급 응답 — plaintextToken 은 이때 한 번만 온다. */
export interface AgentLocationTokenResponse {
  location: AgentLocation;
  plaintextToken: string;
}

export type AgentDesired = 'RUN' | 'STOP';
export type AgentApplyMode = 'IDLE' | 'NOW';

/**
 * 화면 상태(서버가 원하는 상태 + 본 상태로 계산) — APPLY_PENDING=새 설정이 쉴 때 반영되길 기다림.
 * RECONNECTING=Works 에 접속하지 않아 실행기가 한 번 다시 띄우는 중, CONNECT_FAILED=다시 띄운 뒤에도 접속하지 않아 멈춤(WP-3034) —
 * 두 상태 모두 Pod 는 떠 있다.
 * OFF_UNCONFIRMED=끈 AI 의 실행 위치 연결이 10분 넘게 끊겨 정지를 확인하지 못한 채 꺼진 것으로 본다(WP-3056) — 화면은 OFF 와 같이 다룬다.
 */
export type AgentRuntimeStatus =
  | 'OFF'
  | 'OFF_UNCONFIRMED'
  | 'STARTING'
  | 'RUNNING'
  | 'APPLY_PENDING'
  | 'STOPPING'
  | 'FAILED'
  | 'RECONNECTING'
  | 'CONNECT_FAILED';

/** runner 가 본 상태 + AI 가 스스로 보고한 일 상태. */
export interface AgentObservedState {
  observedGeneration: number | null;
  phase: string | null;
  message: string | null;
  cpuMillicores: number | null;
  memoryBytes: number | null;
  startedAt: string | null;
  observedAt: string | null;
  /** IDLE=대기 · WORKING=작업 중 · BLOCKED=차단됨(AI 보고). */
  agentState: 'IDLE' | 'WORKING' | 'BLOCKED' | null;
  agentIssueKey: string | null;
  /** 칸(프로젝트)별 보고를 합친 현재 이슈 키 전부(WP-1409). 보고가 없으면 빈 배열. */
  agentIssueKeys: string[];
  agentNextCheckAt: string | null;
}

export interface AgentRuntimeSetting {
  agentUserId: number;
  templateName: string;
  templateVersion: string;
  templateMissing: boolean;
  updateAvailable: boolean;
  /** 고른 위치 — null 이면 워크스페이스 기본 위치. */
  locationId: number | null;
  effectiveLocation: AgentLocation | null;
  config: Record<string, string>;
  desired: AgentDesired;
  applyMode: AgentApplyMode;
  generation: number;
  status: AgentRuntimeStatus;
  /**
   * 서버가 판정한 새 설정 적용 시점(WP-2000) — NOW=바로 적용(다시 띄우는 중), AT_IDLE=쉴 때 적용(하던 일을 마치면),
   * null=기다리는 적용 없음. 화면은 이 값만 읽고 상태·보고로 다시 판정하지 않는다.
   */
  pendingApply: 'NOW' | 'AT_IDLE' | null;
  /** 지금 AI 계정을 바꾸면 바로 적용되는지(WP-2000) — false 면 쉴 때 적용. 서버가 판정한다. */
  accountChangeAppliesNow: boolean;
  observed: AgentObservedState | null;
  /** 「새 작업 받기」(WP-1514) — false 면 하던 일은 마치고 대기열에서 새 이슈를 가져가지 않는다. 시작할 때 true 로 돌아간다. */
  acceptNewWork: boolean;
  /** 「동시 진행」(WP-1754) — 이 AI 에 고른 값(1~20). null 이면 템플릿 기본값을 따른다. */
  slotLimit: number | null;
  /** 템플릿 기본 동시 진행 수 — 「n개 (기본)」 표시와 「기본으로 되돌림」 판정에 쓴다. */
  defaultSlotLimit: number;
  /** 실제 적용되는 동시 진행 수(고른 값, 없으면 기본값). */
  effectiveSlotLimit: number;
}

export interface PutAgentRuntimeSettingRequest {
  templateName: string;
  locationId: number | null;
  config: Record<string, string>;
  applyMode?: AgentApplyMode;
}

/** 목록 「실행 방식 · 상태 · 실행 환경」 열의 한 행 요약 — 설정이 있는 AI 만 온다. */
export interface AgentRuntimeSummary {
  agentUserId: number;
  templateName: string;
  /** 템플릿 카드 제목 — 템플릿이 릴리스에서 빠졌으면 null. */
  templateTitle: string | null;
  status: AgentRuntimeStatus;
  agentState: AgentObservedState['agentState'];
  agentIssueKey: string | null;
  /** 칸(프로젝트)별 보고를 합친 현재 이슈 키 전부(WP-1409). 보고가 없으면 빈 배열. */
  agentIssueKeys: string[];
  agentNextCheckAt: string | null;
  /** 실제 실행 위치 이름 — 지정한 위치, 미지정이면 기본 위치의 이름(WP-1513, 기본 위치도 이름이 온다). 기본 위치가 없으면 null. */
  locationName: string | null;
  message: string | null;
  /** 「새 작업 받기」(WP-1514) — false 면 상태 칸에 「새 작업 안 받음」. 옛 서버 응답엔 없을 수 있다. */
  acceptNewWork?: boolean;
  /** 이 AI 가 열린 일 행들에 마지막으로 진행 보고한 시각(WP-3006) — 보고가 없거나 옛 서버 응답이면 null·없음. */
  agentLastReportAt?: string | null;
}

/** AI 한 명의 저장소 토큰(WP-1268) — 호스트마다 하나. 토큰 원문은 서버가 돌려주지 않는다. */
export interface AgentRepoCredential {
  id: number;
  kind: RepoKind;
  host: string;
  createdAt: string;
  /** runner 가 마지막으로 받아 간 때 — 한 번도 안 받았으면 null. */
  lastUsedAt: string | null;
}

/** 저장소 호스트 종류. */
export type RepoKind = 'GITHUB' | 'GITLAB';

/** 이 AI 가 맡는 프로젝트 — 멤버이고 저장소가 연결된 곳(읽기 전용). */
export interface AgentRuntimeProject {
  projectKey: string;
  name: string;
  repositoryUrl: string | null;
  repositoryBranch: string | null;
  /** 저장소 URL 의 호스트(소문자) — 서버가 계산한다. 못 읽으면 null. */
  repositoryHost: string | null;
}
