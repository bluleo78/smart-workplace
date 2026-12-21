// 이슈/댓글/이력 관련 타입 — 백엔드 DTO 와 1:1 매칭.

import type { SuspendReason } from '@/lib/suspendReason';

import type { IssueAttachment } from './attachment';
import type { ComponentSummary } from './component';
import type { IssueFieldEntry } from './customField';
import type { MrFilterState, MrState } from './issueDevelopment';
import type { IssueRecurrenceSummary } from './issueRecurrence';
import type { IssueTypeSummary } from './issueType';
import type { LabelSummary } from './label';
import type { MentionResponse, ReactionResponse } from './messaging';
import type { UserSummary } from './user';
import type { VersionSummary } from './version';

/** 이슈 상태 값 — 위젯 설정 값 검증 등 허용 목록이 필요한 곳은 이 배열에서 파생한다(WP-3126). */
export const ISSUE_STATUSES = ['TODO', 'IN_PROGRESS', 'DONE', 'CANCELED'] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
/**
 * 이슈 우선순위 값 — 표시 순서(매우 높음 → 매우 낮음)로 둔다(WP-886). 모든 프로젝트 공통 고정 5단계이고 서버 IssuePriorities.ORDER·DB CHECK(V211) 와 같다.
 * Jira 이전(Highest·Lowest)과 긴급 결함을 「높음」과 따로 거르려 3단계에서 HIGHEST·LOWEST 를 더했다. 선택지·필터·정렬 순위는 이 배열에서 파생한다.
 */
export const ISSUE_PRIORITIES = ['HIGHEST', 'HIGH', 'MID', 'LOW', 'LOWEST'] as const;
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number];

// 자식 이슈가 응답에 포함하는 부모 요약 (Phase 4a).
export interface ParentRef {
  number: number;
  title: string;
  type: IssueTypeSummary;
  // 부모 이슈의 현재 상태 — 필터로 부모(에픽) 행이 응답에 없어도 취소 여부를 알 수 있게 서버가 싣는다(WP-247).
  // 이력 등 다른 payload 에는 없을 수 있어 선택.
  status?: IssueStatus;
  // 부모의 프로젝트 상태 id·이름·색(WP-869) — 구 서버 응답엔 없어 선택.
  statusId?: number;
  statusName?: string;
  statusColor?: string | null;
  // 부모의 프로젝트 키(WP-1038) — 에픽 부모는 다른 프로젝트에 있을 수 있다. 구 응답·같은 프로젝트면 없을 수 있어 자식 키로 대신한다.
  projectKey?: string | null;
  // 조회자가 읽을 수 없는 프로젝트의 부모(WP-1038) — 번호 0·제목 없음으로 존재만 알린다. 링크·키를 만들지 않는다.
  hidden?: boolean;
  // 부모가 에픽이 아닐 때(=하위 태스크의 스토리 부모) 그 부모의 에픽(할아버지) 요약(WP-1692) — 같은 ParentRef 모양, 가려질 수 있다.
  // 없으면 키 자체가 없고, 구 서버 응답에도 없어 선택.
  epic?: ParentRef | null;
}

// 이슈(주로 에픽)의 활성 하위 목록 응답(WP-1038) — 다른 프로젝트 하위는 각자 projectKey 를 싣는다.
// 조회자가 읽을 수 없는 프로젝트의 하위는 items 에서 빠지고 hiddenCount 로만 센다(진행률 childCount 는 모두 센다).
// WP-1684: 열린 것/끝난 것을 state 로 나눠 100건씩 받는다 — items 는 그 페이지(만든 순서), closedCount·hiddenCount 는 페이지와 상관없이 전체 기준.
// closedCount·nextCursor 는 구 서버 응답엔 없어 선택(없으면 0·다음 없음).
export interface EpicChildrenResponse {
  items: IssueResponse[];
  hiddenCount: number;
  /** 조회자가 볼 수 있는 끝난(완료·취소 범주) 하위 수 — 「완료 n건」. */
  closedCount?: number;
  /** 다음 페이지 커서(불투명 문자열) — 없으면 null/생략. */
  nextCursor?: string | null;
}

/** 하위 목록 조회 조건(WP-1684) — open = 할 일·진행 중 범주, closed = 완료·취소 범주. */
export type ChildrenState = 'open' | 'closed';

// 의존성 응답에 임베드되는 이슈 요약 (Phase 4b).
// blockedBy/blocks 양쪽에서 동일 모양으로 사용된다.
export interface IssueLinkSummary {
  number: number;
  // hidden(조회자가 상대 프로젝트를 읽을 수 없음)이면 서버가 제목을 싣지 않아 null (WP-2509).
  title: string | null;
  status: string;
  // hidden 이면 서버가 유형도 싣지 않아 null (WP-2509 리뷰 후속) — 읽기 전에 null 을 확인한다.
  type: IssueTypeSummary | null;
  // 선행 이슈의 마감일 — 후행 이슈 날짜 선택 시 모순(선행보다 이른 날짜) 판정용 (#669, soft 경고 정책).
  dueDate: string | null;
  // 링크된 이슈의 프로젝트 상태 id·이름·색(WP-869) — 구 서버 응답엔 없어 선택.
  statusId?: number;
  statusName?: string;
  statusColor?: string | null;
  // 상대 이슈의 프로젝트 키 — 다른 프로젝트 차단(WP-2508)에서 키(KEY-N) 표시·삭제 대상 지정에 쓴다. 구 서버 응답엔 없어 선택.
  projectKey?: string | null;
  // 읽을 수 없는 프로젝트의 이슈 — 키·제목·링크 없이 상태만 보인다. 집계에는 포함된다.
  hidden?: boolean;
}

// AI 에이전트 작업 상태 — 서버 AgentWorkState 와 1:1, A2A 1.0 어휘 + 플랫폼 확장(REVIEW·BLOCKED·PAUSED·WAITING·SCHEDULED) (WP-377·WP-450·WP-1024).
// 진행 상태 9종은 어디서나 내려오고, 종료 상태(COMPLETED·FAILED·CANCELED·REJECTED)는 AI 위임 작업 「완료」 보기의
// 대표 작업(진행 중 작업이 없는 이슈의 가장 최근 종료 1건)으로만 내려온다(WP-396).
export type AgentWorkState =
  | 'SUBMITTED'
  | 'WORKING'
  | 'INPUT_REQUIRED'
  | 'AUTH_REQUIRED'
  | 'REVIEW'
  | 'BLOCKED'
  | 'PAUSED'
  | 'WAITING'
  | 'SCHEDULED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELED'
  | 'REJECTED';

// 이슈에 걸린 AI 작업 한 건 — 서버가 급한 순(대표 먼저)으로 내려준다. 종료 작업은 /me/ai-tasks 완료 보기의 대표 1건뿐(WP-396).
export interface AgentWorkView {
  worker: UserSummary;
  // 작업 예정(SUBMITTED) 행은 아직 도구를 몰라 null.
  tool: string | null;
  state: AgentWorkState;
  note: string | null;
  progress: number | null;
  stepsDone: number | null;
  stepsTotal: number | null;
  startedAt: string;
  updatedAt: string;
  // 작업 중(WORKING)인데 2시간 넘게 보고가 없으면 true.
  stale: boolean;
  // 다음 회차 대기(SCHEDULED)인데 예정 시각이 2시간 넘게 지나도록 시작하지 않았으면 true(WP-450).
  overdue?: boolean;
  // 이 행을 보는 사람이 「작업 기록 정리」를 할 수 있으면 true(WP-2834) — 목록 응답(/me/ai-tasks·프로젝트 이슈 목록)만 싣고, 서버가 stale·overdue 와 권한(취소 API 와 같은 규칙)으로 정한다. 웹은 다시 계산하지 않는다.
  viewerCanCancel?: boolean;
  // 다음 회차 시작 예정 시각(ISO) — SCHEDULED 에서만 의미가 있다. 없으면 「다른 작업 뒤 이어서」(WP-450).
  nextRunAt?: string | null;
  // 종료 시각 — 종료 작업(완료 보기의 대표)만, 진행 중이면 서버가 생략한다(WP-396).
  endedAt?: string;
  // 작업 예정(SUBMITTED)인데 넘겨받고 2시간 넘게 시작 보고가 없으면 true(WP-3006) — 판정은 서버, 웹은 다시 계산하지 않는다.
  unreported?: boolean;
  // 담당 AI 가 오프라인(연결 끊김)이면 true(WP-3006). 종료된 행에는 서버가 싣지 않는다.
  workerOffline?: boolean;
  // 담당 AI 연결이 끊긴 시각(ISO) — 모르면 서버가 생략한다(null 과 같게 본다, WP-3006).
  workerOfflineSince?: string | null;
}

/** AI 위임 작업 행의 묶음(WP-375, WP-1211) — /me/ai-tasks 만 싣는다. 모든 행이 묶음 하나에 들고 화면은 묶음마다 머리 줄을 그린다.
 *  epicNumber 가 null 이면 프로젝트의 「에픽 없음」 묶음(하위 진행은 0). */
export interface AiTaskGroup {
  epicNumber: number | null
  size: number
  epicChildCount: number
  epicChildDoneCount: number
  // 부모·하위 가족 정보(WP-1800) — 가족이 아닌 행은 생략.
  family?: AiTaskFamily | null
}

/** AI 위임 작업 가족(WP-1800) — 머리 행은 lastReportAt·stale(가족 전체의 최근 보고), 하위·손자 행은 머리의 이슈 번호 headNumber. */
export interface AiTaskFamily {
  headNumber?: number | null
  lastReportAt?: string | null
  stale?: boolean | null
}

/** AI 위임 작업 행의 프로젝트 정보(WP-426) — /me/ai-tasks 만 싣는다. size 는 필터 적용 후 그 프로젝트의 전체 행 수(불러온 수가 아님). */
export interface AiTaskProject {
  name: string
  size: number
}

export interface IssueResponse {
  id: number;
  projectKey: string;
  number: number;
  title: string;
  // 상태 범주 — 종료 판정·아이콘·통계는 범주로 한다.
  status: IssueStatus;
  // 프로젝트 상태 id·이름(WP-808) — 화면에 보이는 상태는 이름이고, 보드 컬럼·필터는 id 로 나눈다.
  statusId: number;
  statusName: string;
  // 상태 색 토큰(WP-809) — 아이콘 색. 구 서버 응답엔 없어 선택(없으면 범주 색).
  statusColor?: string | null;
  priority: IssuePriority;
  dueDate: string | null;
  // 타임라인 간트 뷰 시작일 (#620).
  startDate: string | null;
  // 연결된 마일스톤 id — 없으면 null (#620).
  milestoneId: number | null;
  // 마일스톤 이름 — 없으면 null (WP-307, AI 도구용).
  milestoneName?: string | null;
  // 보고자 id — 워크플로우 일정이 만든 시스템 이슈(WP-2185)는 사람 보고자가 없어 null.
  reporterId: number | null;
  // 보고자 요약 — 목록 응답이 싣는다(WP-270 보고자 열). 모르는 사용자면 서버가 생략하고, 롤링 배포 중 구버전 응답에도 없어 optional.
  reporter?: UserSummary | null;
  // 이슈가 속한 사이클 요약 — 목록 응답이 싣는다(WP-270 사이클 열). 구버전 응답엔 없어 optional.
  cycles?: { id: number; name: string; status: string }[];
  createdAt: string;
  updatedAt: string;
  // 종료(DONE·CANCELED) 진입 시각 — 재오픈 시 null (WP-307).
  // 목록·카드·상세의 완료 표기(WP-873)와 완료일 열·필터가 쓴다. 구버전 응답엔 없을 수 있어 optional.
  closedAt?: string | null;
  // #611 낙관적 동시성 토큰 — 수정 요청에 실어 보내면 그 사이 다른 편집이 있었을 때 서버가 409 로 알린다.
  version?: number;
  // 부착된 라벨 — 백엔드가 항상 배열로 내려준다 (없으면 빈 배열).
  labels: LabelSummary[];
  // 붙은 구성요소(WP-933, 목록 순서) — 구버전 서버(롤링 배포 중) 응답엔 없어 optional(읽을 때 `?? []`).
  components?: ComponentSummary[];
  // 붙은 수정 버전·영향 버전(WP-888, 목록 순서) — 구버전 서버 응답엔 없어 optional(읽을 때 `?? []`).
  fixVersions?: VersionSummary[];
  affectsVersions?: VersionSummary[];
  // MR 대표 상태(WP-2342, 열림 > 머지됨 > 닫힘)와 대표 말고 연결된 MR 수 — 목록 응답에만 실리고 MR 가 없으면 서버가 둘 다 생략한다(구서버도 같다).
  mrState?: MrState | null;
  mrExtra?: number;
  // 에픽 색 토큰(WP-1017, 라벨과 같은 12색) — 에픽에 쓴다. 에픽에서 다른 유형으로 바뀐 이슈도 옛 색을 실을 수 있어 읽는 쪽은 유형이 EPIC 일 때만 쓴다.
  // 색을 정하기 전 에픽·구버전 응답엔 없어 optional(없으면 유형 색).
  epicColor?: string | null;
  // 예상 시간(분, WP-2306) — 없으면 null. 구버전 서버 응답엔 없어 optional(읽을 때 `?? null`).
  estimateMinutes?: number | null;
  // 남은 시간 표시값(분) — 저장값, 없으면 max(예상 − 쓴, 0), 예상도 없으면 null.
  remainingMinutes?: number | null;
  // 작업 기록 합계(분) — 기록 없으면 0.
  spentMinutes?: number;
  // 이슈에 부착된 첨부 개수 — N+1 회피용 카운트 (목록 카드 표시).
  attachmentCount: number;
  // 이슈 유형 요약 — 검색·상세 응답에는 항상 채워지지만,
  // POST /issues 응답(생성 직후) 은 null 일 수 있다. list 재조회 시 채워진다.
  type: IssueTypeSummary | null;
  // 다중 담당자 — Phase 3c. 항상 배열 (없으면 빈 배열).
  assignees: UserSummary[];
  // SUBTASK 일 때만 채워지는 부모 요약 (Phase 4a).
  parent: ParentRef | null;
  // 이 이슈를 부모로 가진 자식 SUBTASK 수 (비SUBTASK 만 0 초과 가능).
  childCount: number;
  // 자식 중 DONE 인 SUBTASK 수 — 진행률 표시용.
  childDoneCount: number;
  // 이 이슈를 차단(blocking) 하는 의존성 — 선행 완료 필요 (Phase 4b).
  blockedBy: IssueLinkSummary[];
  // 이 이슈가 차단(blocking) 중인 이슈들 (Phase 4b).
  blocks: IssueLinkSummary[];
  // blockedBy 중 미완료 이슈 존재 여부 — 헤더 ⛔ 배지/카드 마커 분기 (Phase 4b).
  blocked: boolean;
  // 프로젝트 커스텀 필드의 현재 값 목록 (Phase 4c). 정의는 있는데 값이 없는 필드는 빠진다.
  customFields: IssueFieldEntry[];
  // AI 진행 중인 작업 목록(WP-377) — 없으면 생략.
  agentWork?: AgentWorkView[];
  // AI 위임 작업(WP-375) — 에픽 묶음 정보. 묶이지 않은 단독 행은 생략.
  aiGroup?: AiTaskGroup | null;
  // AI 위임 작업(WP-426) — 프로젝트 이름·건수. 이 목록 밖에서는 생략.
  aiProject?: AiTaskProject | null;
  // 내 작업 묶음(WP-915) — 이 목록 밖에서는 생략.
  projectGroup?: AiTaskProject | null;
  // AI 위임 작업(WP-989) — 개인 작업의 반복 요약. 반복이 없거나 이 목록 밖에서는 null·생략.
  recurrence?: IssueRecurrenceSummary | null;
  // AI 위임 작업(WP-2265) — 활성 워크플로우 실행의 지금 노드가 사람 노드일 때의 「사람 차례」. 아니면 null·생략.
  workflowTurn?: WorkflowTurnView | null;
  // AI 위임 작업(WP-2362) — 멈춘(SUSPENDED) 워크플로우 실행의 「조치 필요」. 사람이 풀어야 해서 AI 작업·사람 차례보다 먼저 보인다. 아니면 생략.
  workflowSuspended?: WorkflowSuspendedView;
}

/** 조치 필요(WP-2362) — 워크플로우 실행이 멈춘 지금 노드와 멈춘 까닭·시각. suspendReason 은 까닭을 모르면 null. */
export interface WorkflowSuspendedView {
  nodeKey: string;
  nodeName: string;
  suspendReason: SuspendReason | null;
  suspendedAt: string;
  /** 멈춘 방문의 담당 사용자 — AI 작업 기록이 없어도 담당 칸을 채운다(없으면 빈 목록). */
  assignees?: UserSummary[];
}

/** 사람 차례(WP-2265) — 워크플로우 실행이 사람의 결과 선택을 기다리는 노드. asking 은 질문 대기(returnTo 가 있는 노드). */
export interface WorkflowTurnView {
  nodeKey: string;
  nodeName: string;
  assignees: UserSummary[];
  enteredAt: string;
  asking: boolean;
}

export interface IssueCommentResponse {
  id: number;
  issueId: number;
  authorId: number;
  authorName: string;
  // HUMAN (사람) | AGENT (AI). 백엔드 user.kind 와 1:1 (V14). AGENT 코멘트는 UI 에서 시각 구분.
  authorKind: 'HUMAN' | 'AGENT';
  body: string;
  createdAt: string;
  updatedAt: string;
  // 이모지별 반응 집계(WP-504) — 채팅 메시지와 같은 모양. 구버전 서버(롤링 배포 중)는 빠뜨릴 수 있어 읽을 때 `?? []`.
  reactions: ReactionResponse[];
  // 본문 멘션 토큰(<@id>)이 가리키는 사용자(WP-1095) — 서버가 사용자 테이블에서 풀어 준다. 프로젝트에서 빠진 사람도 이름이 있다.
  // 구버전 서버(롤링 배포 중)는 빠뜨릴 수 있어 읽을 때 `?? []`.
  mentions?: MentionResponse[];
}

export type IssueHistoryEventType =
  | 'TITLE_CHANGED'
  | 'STATUS_CHANGED'
  | 'PRIORITY_CHANGED'
  | 'ASSIGNEE_CHANGED'
  | 'ASSIGNEES_CHANGED'
  | 'DUE_DATE_CHANGED'
  | 'LABELS_CHANGED'
  | 'ATTACHMENTS_CHANGED'
  | 'TYPE_CHANGED'
  // 부모 변경/해제 (Phase 4a).
  | 'PARENT_CHANGED'
  // 의존성 추가/제거 (Phase 4b).
  | 'DEPENDENCY_ADDED'
  | 'DEPENDENCY_REMOVED'
  // 커스텀 필드 값 변경 (Phase 4c).
  | 'CUSTOM_FIELD_CHANGED'
  // 타임라인 간트 뷰 시작일/마일스톤 변경 (#620).
  | 'START_DATE_CHANGED'
  | 'MILESTONE_CHANGED'
  // 상태 삭제로 이슈가 다른 상태로 옮겨짐(WP-809) — 이름 전후는 from/toValue.
  | 'STATUS_MIGRATED'
  // 보고자 변경(WP-944) — from/to 는 이전·새 보고자 이름.
  | 'REPORTER_CHANGED'
  // 이슈 사이 관계 추가·삭제(WP-887) — 두 이슈 모두에 남는다. toValue = {typeId, label, other:{projectKey,number,title}|{hidden:true}}.
  | 'RELATION_ADDED'
  | 'RELATION_REMOVED'
  // 외부 링크 추가·수정·삭제(WP-887). toValue = {label, key, title, url}, 수정이면 fromValue 에 이전 값.
  | 'EXTERNAL_LINK_ADDED'
  | 'EXTERNAL_LINK_UPDATED'
  | 'EXTERNAL_LINK_REMOVED'
  // 구성요소 추가·제거(WP-933). toValue = {added:[{id,name}], removed:[{id,name}]} — 당시 이름.
  | 'COMPONENTS_CHANGED'
  // 수정 버전·영향 버전 추가·제거(WP-888). toValue = {added:[{id,name}], removed:[{id,name}]} — 당시 이름.
  | 'FIX_VERSIONS_CHANGED'
  | 'AFFECTS_VERSIONS_CHANGED'
  // 예상 시간 변경(WP-2306) — from/to 는 분 문자열(없으면 null).
  | 'ESTIMATE_CHANGED'
  // 작업 기록 추가·수정·삭제(WP-2306) — 추가 to=분, 수정 from=옛 분·to=새 분, 삭제 from=분.
  | 'WORKLOG_ADDED'
  | 'WORKLOG_UPDATED'
  | 'WORKLOG_DELETED'
  // GitLab MR 열림·머지·닫힘(WP-2340) — toValue = {iid,title,url,source,target} JSON. 행위자 없는 시스템 이력.
  | 'MR_OPENED'
  | 'MR_MERGED'
  | 'MR_CLOSED'
  // 끊긴 AI 작업 기록을 사람이 정리(취소)함(WP-2690) — toValue 는 {workerUsername, workerName, fromState} JSON.
  | 'AGENT_WORK_CANCELED';

export interface IssueHistoryEntry {
  id: number;
  // 행위자 id — 시스템(워크플로우 일정, WP-2185)이 한 일이면 null.
  actorId: number | null;
  actorName: string;
  // HUMAN | AGENT | SYSTEM. 타임라인에서 AGENT 행은 시각 구분. SYSTEM 은 사람 행이 없는 시스템 행위(WP-2185).
  actorKind: 'HUMAN' | 'AGENT' | 'SYSTEM';
  eventType: IssueHistoryEventType;
  fromValue: string | null;
  toValue: string | null;
  createdAt: string;
}

// AI가 탐지한 블로커 배지 — type 별 심각도가 다르다(BLOCKED>OVERDUE>STALE).
export interface IssueBlockerBadge {
  type: 'BLOCKED' | 'OVERDUE' | 'STALE';
  message: string;
}

// 이슈 AI 즉각 컨텍스트 — 백엔드 #517 Task 5/6 완료 후 채워짐. 카드 컴포넌트는 null/undefined 면 미렌더.
export interface IssueAiContext {
  summary: string | null;
  nextAction: string | null;
  generatedAt: string | null;
  blockers: IssueBlockerBadge[];
}

/**
 * 시스템 주체 요약(WP-2185) — 서버 UserSummary.system(). 워크플로우 일정이 만든 이슈처럼 사람 보고자가 없을 때
 * 상세 응답 reporter 에 실린다. 사람으로 가장하지 않으려고 id·username 이 없고 이름은 「시스템」이다.
 */
export interface SystemActorSummary {
  id: null;
  username: null;
  name: string;
  kind: 'SYSTEM';
}

/** 상세 응답의 보고자 — 사람·AI 요약 또는 시스템 요약(WP-2185). */
export type IssueReporter = UserSummary | SystemActorSummary;

/** 워크플로우 일정이 만든 이슈의 출처(WP-2185) — 정의가 지워져도 만들 때의 이름 사본은 남는다(workflowId 는 null). */
export interface IssueScheduleSource {
  workflowId: number | null;
  workflowName: string;
}

/** 시스템 주체의 화면 이름 — 서버 UserSummary.SYSTEM_NAME 과 같다(WP-2185). 목록 응답처럼 요약 없이 reporterId 만 비어 올 때 쓴다. */
export const SYSTEM_ACTOR_NAME = '시스템';

/** 시스템 보고자인지 — 사람 카드·아바타를 그리지 않고 「시스템」으로 보인다(WP-2185). */
export function isSystemReporter(r: IssueReporter | null | undefined): r is SystemActorSummary {
  return r?.kind === 'SYSTEM';
}

/** 상세의 「하위 포함」 시간 합계(WP-2307) — 이 이슈 + 읽을 수 있는 하위 1단계. 하위가 없으면 서버가 null. */
export interface IssueTimeRollup {
  estimateMinutes: number | null;
  spentMinutes: number;
  remainingMinutes: number | null;
  childCount: number;
}

export interface IssueDetailResponse {
  summary: IssueResponse;
  body: string | null;
  comments: IssueCommentResponse[];
  history: IssueHistoryEntry[];
  // 이슈에 부착된 첨부 목록 — 상세 진입 시 함께 응답.
  attachments: IssueAttachment[];
  // AI 즉각 컨텍스트 (#517) — 백엔드 미완료 시 undefined. 카드는 graceful하게 미렌더.
  aiContext?: IssueAiContext | null;
  // 하위 포함 시간 합계(WP-2307) — 자신 + 읽을 수 있는 하위 1단계. 하위가 없거나 구버전 서버면 null/없음.
  timeRollup?: IssueTimeRollup | null;
  // 서버가 내려주는 뷰어 권한 플래그 — 클라이언트에서 재파생하지 않는다.
  // OPEN reporter: viewerCanEditContent=true, viewerCanEditWorkflow=false, viewerCanDelete=true(본인 작성)
  viewerCanLogTime?: boolean;      // 작업 기록 추가 가능(WP-2306) — 서버 판정. 구버전 응답엔 없어 optional
  viewerCanEditContent: boolean;   // 제목·본문 편집 가능 (멤버 또는 OPEN reporter)
  viewerCanEditWorkflow: boolean;  // 상태·우선순위·유형·담당자 변경 가능 (멤버만)
  viewerCanDelete: boolean;        // 이슈 삭제 가능 (reporter 또는 OWNER)
  viewerCanCancelAgentWork?: boolean; // 끊긴 AI 작업 기록 정리 가능(WP-2690) — 담당자·보고자·프로젝트 OWNER·ADMIN. 작업자 본인은 웹이 행마다 더한다. 구버전 응답엔 없어 optional
  // 코멘트 작성 가능(WP-1495) — 멤버, 또는 OPEN 프로젝트가 비멤버 댓글을 허용한 경우. 구버전 서버는 undefined(작성 가능으로 둔다).
  viewerCanComment?: boolean;
  // 보고자(만든 사람) 요약 (WP-272) — 사용자 행이 없으면 null. 구버전 서버(롤링 배포 중)는 undefined 일 수 있다.
  // 워크플로우 일정이 만든 이슈는 시스템 요약(kind SYSTEM, WP-2185).
  reporter?: IssueReporter | null;
  // 워크플로우 일정이 만든 이슈의 출처(WP-2185) — 일정이 만들지 않았거나 구버전 서버면 없음·null.
  scheduleSource?: IssueScheduleSource | null;
  // 보고자를 바꿀 수 있는지(WP-944) — 프로젝트 OWNER·ADMIN 또는 지금 보고자. 구버전 서버는 undefined(읽기 전용으로 둔다).
  viewerCanChangeReporter?: boolean;
  // 유형 변경 응답 전용(WP-2097) — 이번 변경으로 상위가 바뀌었을 때 옛 상위 키(안 바뀌었으면 null·없음).
  // 웹은 아직 이 값을 쓰지 않지만 응답 타입이 서버와 맞아야 한다.
  releasedParentKey?: string | null;
  // 이슈 사이 관계(차단 제외, WP-887) — 조회자가 상대 프로젝트를 읽을 수 있는 것만. 구버전 서버엔 없어 optional(읽을 때 `?? []`).
  relations?: IssueRelationView[];
  // 다른 시스템 이슈로 가는 외부 링크(WP-887). 구버전 서버엔 없어 optional.
  externalLinks?: IssueExternalLinkView[];
}

// ── 이슈 관계(WP-887) ──────────────────────────────────────────────────────────────────

/**
 * 관계 유형 — 워크스페이스 공통. 기본 유형은 code(BLOCKS·RELATES …)가 있고, 관리자가 만든 유형은 code 가 null.
 * 말(label)은 「이 이슈는 ___」의 서술어 — 방향이 있으면 A 쪽(outward)·B 쪽(inward) 두 개, 없으면 outward 하나.
 */
export interface IssueRelationType {
  id: number;
  code: string | null;
  name: string;
  directed: boolean;
  outwardLabel: string;
  inwardLabel: string | null;
  // 외부 링크에만 쓰는 유형(상위 에픽) — 우리 이슈끼리는 걸 수 없다.
  externalOnly: boolean;
  // 숨긴 유형 — 새로 걸 수 없고 이미 걸린 관계는 그대로 보인다.
  hidden: boolean;
  sortOrder: number;
}

/** 관리 화면용 유형 — 쓰이는 곳 수(내부 관계·외부 링크)를 더한다. */
export interface IssueRelationTypeAdmin extends IssueRelationType {
  relationCount: number;
  externalLinkCount: number;
}

/** 사용자 정의 유형 추가·편집 본문. 방향이 없으면 inwardLabel 은 null. */
export interface SaveIssueRelationTypeRequest {
  name: string;
  directed: boolean;
  outwardLabel: string;
  inwardLabel: string | null;
}

/** 관계에서 이 이슈가 A 쪽(source)인지 B 쪽(target)인지 — 방향 없는 유형은 무시된다. */
export type IssueRelationSide = 'source' | 'target';

/** 관계 상대 이슈 요약 — 다른 프로젝트일 수 있어 projectKey 를 싣는다. */
export interface RelatedIssueSummary {
  projectKey: string;
  number: number;
  title: string;
  status: string;
  type: IssueTypeSummary | null;
}

/** 이슈 상세의 관계 한 줄. label 은 이 이슈 쪽 말, side 는 이 이슈가 어느 쪽인지(방향 없는 유형은 늘 source). */
export interface IssueRelationView {
  id: number;
  typeId: number;
  typeCode: string | null;
  label: string;
  side: IssueRelationSide;
  issue: RelatedIssueSummary;
}

/** 이슈 상세의 외부 링크 한 줄. key 는 선택(Jira 키 등). side 는 이 이슈가 어느 쪽인지(방향 없는 유형은 늘 source). */
export interface IssueExternalLinkView {
  id: number;
  typeId: number;
  typeCode: string | null;
  label: string;
  side: IssueRelationSide;
  url: string;
  key: string | null;
  title: string;
}

/** 관계 대상 찾기 결과 한 건 — 현재 이슈 자신도 섞일 수 있어 화면이 거른다. */
export type IssueLookupItem = RelatedIssueSummary;

/** 관계 추가 본문 — target 은 상대 이슈(다른 프로젝트 가능). */
export interface AddIssueRelationRequest {
  typeId: number;
  side: IssueRelationSide;
  target: { projectKey: string; number: number };
}

/** 외부 링크 추가·수정 본문. 수정 때 side 를 빼면 저장된 방향을 지킨다(URL 은 수정에서 무시). */
export interface SaveIssueExternalLinkRequest {
  typeId: number;
  side?: IssueRelationSide;
  url?: string;
  key?: string | null;
  title: string;
}

export interface CreateIssueRequest {
  title: string;
  body?: string;
  priority?: IssuePriority;
  dueDate?: string;
  // 다중 담당자 — Phase 3c. 생략/빈배열/null 모두 "지정 안함" 의미.
  assigneeIds?: number[] | null;
  // 이슈 유형 id — 생략 시 백엔드가 TASK 로 fallback.
  typeId?: number | null;
  // 같은 프로젝트 부모 number — SUBTASK 의 부모 태스크, 일반 이슈의 상위 에픽(Phase 4a). EPIC 에 동봉하면 400.
  parentNumber?: number | null;
  // 다른 프로젝트 에픽을 상위 에픽으로 둘 때의 부모 키(예: PLAN-3, WP-1038) — 일반 이슈만. parentNumber 와 함께 보내지 않는다.
  parentKey?: string;
  // 타임라인 간트 뷰 시작일 (#620).
  startDate?: string;
  // 처음 상태(WP-464) — 보드 컬럼의 「이슈 추가」가 그 컬럼 상태로 만든다. 생략 시 할 일. 할 일 외 지정은 멤버 전용.
  status?: IssueStatus;
  // 처음 프로젝트 상태 id(WP-808) — status(범주)보다 우선한다.
  statusId?: number;
  // 구성요소 id(WP-933) — 구성원만. 담당자 없이 만들면 서버가 구성요소 담당자를 자동으로 붙인다.
  componentIds?: number[];
  // 만들 때 붙일 라벨 id(WP-2311) — 비면 생략. 서버는 프로젝트 라벨만 받는다.
  labelIds?: number[];
}

export interface UpdateIssueRequest {
  title?: string;
  body?: string;
  status?: IssueStatus;
  // 프로젝트 상태 id(WP-808) — status(범주)보다 우선한다.
  statusId?: number;
  priority?: IssuePriority;
  dueDate?: string;
  // dueDate 단독 비우기 플래그 — true 면 dueDate 무시.
  clearDueDate?: boolean;
  // 타임라인 간트 뷰 시작일 (#620).
  startDate?: string;
  // startDate 단독 비우기 플래그 — true 면 startDate 무시.
  clearStartDate?: boolean;
  // 연결할 마일스톤 id.
  milestoneId?: number;
  // milestoneId 단독 비우기(연결 해제) 플래그.
  clearMilestone?: boolean;
  // 예상 시간(분, WP-2306) — 0 초과. 바꾸면 서버가 저장된 남은 값을 지운다.
  estimateMinutes?: number;
  // 예상 시간 단독 비우기 플래그 — true 면 estimateMinutes 무시.
  clearEstimate?: boolean;
  // 남은 시간(분, 0 이상) — 같은 요청에 예상을 함께 주면 이 값이 이긴다.
  remainingMinutes?: number;
  // 저장된 남은 시간 비우기(예상 − 쓴 으로 돌아간다).
  clearRemaining?: boolean;
  // #611 마지막으로 읽은 이슈 version — 생략하면 서버가 충돌 검사를 하지 않는다.
  // 단, 제목·본문(WP-2113)은 실제로 값이 바뀌면 생략해도 409 — 에코(같은 값)·다른 필드 단독·첨부 전용은 그대로 통과한다.
  version?: number;
}

export interface CreateCommentRequest { body: string }
export interface UpdateCommentRequest { body: string }

// 이슈 검색 응답 — cursor 기반 페이지네이션.
export interface IssueSearchResponse {
  items: IssueResponse[];
  nextCursor: string | null;
  hasMore: boolean;
}

// 필터 상태 — URL 의 SearchParams 와 1:1 매핑되는 정규화된 형태.
export interface IssueFilters {
  q: string;
  // 「상태 범주」 필터 — 범주 값(TODO·IN_PROGRESS·DONE·CANCELED) OR. URL·서버 키는 예전 그대로 status.
  statuses: string[];
  // 「상태」 필터 — 프로젝트 상태 id OR(WP-808). URL·서버 키 statusId. 범주 필터와는 AND 로 묶인다.
  statusIds: number[];
  priorities: string[];
  assigneeIds: number[];
  includeUnassigned: boolean;
  // 보고자 OR 필터(WP-2320) — 고른 사용자 중 누군가가 보고한 이슈. URL·서버 키 reporter. 비면 필드를 두지 않는다(stale 처럼).
  reporterIds?: number[];
  // MR 상태 OR 필터(WP-2342) — 이슈의 대표 MR 상태가 고른 값 중 하나(NONE 은 MR 가 하나도 없음). URL·서버 키 mrState. 비면 필드를 두지 않는다(reporterIds 처럼).
  mrStates?: MrFilterState[];
  dueFrom: string | null;
  dueTo: string | null;
  // 다중 라벨 AND 필터 — 모든 라벨이 부착된 이슈만 매칭.
  labelIds: number[];
  // 다중 사이클 OR 필터 — 선택된 사이클 중 하나에 속한 이슈 매칭.
  cycleIds: number[];
  // 구성요소 OR 필터(WP-933) — 고른 구성요소 중 하나라도 붙은 이슈. URL·서버 키 component.
  componentIds: number[];
  // 「구성요소 없음」 — component 파라미터의 none 토큰. componentIds 와 OR.
  componentNone: boolean;
  // 수정 버전·영향 버전 OR 필터(WP-888) — URL·서버 키 fixVersion·affectsVersion. 두 필터는 서로 AND, 각 none 토큰은 그 필터의 id 와 OR.
  fixVersionIds: number[];
  fixVersionNone: boolean;
  affectsVersionIds: number[];
  affectsVersionNone: boolean;
  // 다중 마일스톤 OR 필터 — 선택된 마일스톤 중 하나에 연결된 이슈 매칭 (#620).
  milestoneIds: number[];
  // 다중 유형 OR 필터 — 선택된 유형 중 하나에 속한 이슈 매칭.
  typeIds: number[];
  // 특정 부모(번호) 의 자식만 보기 (Phase 4a) — UI 노출은 deferred, URL 직렬화만.
  parentNumber: number | null;
  // 최상위(부모 없는) 이슈만 보기 (Phase 4a) — URL 에 topLevel=true 로 명시될 때만 켜진다(에픽 패널 「에픽 미할당」).
  topLevel: boolean;
  // 차단된(blocked) 이슈만 보기 (Phase 4b) — UI 노출 deferred, URL 직렬화만.
  blocked: boolean;
  // SUBTASK 유형 이슈를 목록에서 제외 — 목록 뷰 기본값(에픽 자식 등 비SUBTASK 는 유지).
  excludeSubtasks: boolean;
  // EPIC 유형 이슈 제외 — URL 로 직렬화하지 않는 파생 필드. 보드·목록 기본 범위(withDefaultIssueScope)만 주입한다.
  excludeEpics?: boolean;
  // 완료일 기간(WP-873) — 프리셋 토큰('last-week' 등) 또는 'YYYY-MM-DD~YYYY-MM-DD'. URL closedIn. 서버엔 closedFrom/closedTo 로 풀어 보낸다.
  closedIn: string | null;
  // 「완료 모두 보기」 토글 — URL closed=all. 끄면(기본) 활성 사이클 밖 종료 이슈를 보드·목록에서 숨긴다(#876).
  showAllClosed: boolean;
  // 활성 사이클 밖 종료(DONE·CANCELED) 이슈 제외 — URL 비직렬화 파생 필드. withDefaultIssueScope 만 주입한다.
  hideInactiveClosed?: boolean;
  // 백로그 이슈 포함 — 진행 중·예정 사이클에 연결되지 않은 이슈(완료 사이클에만 남은 이슈 포함). URL 비직렬화 파생 필드로,
  // 목록 사이클 그룹의 백로그 구간만 주입하며 cycle 파라미터에 'null' 토큰으로 송신한다(#878). 이름은 토큰 도입 당시 그대로 둔다.
  cycleUnassigned?: boolean;
  // 「오래 멈춤」(WP-1478) — 진행 중인데 7일 동안 상태 변경·댓글이 없는 이슈만. URL·서버 키 stale=true(true 만 받는다).
  // 프로젝트 개요의 「살펴볼 이슈 › 오래 멈춤」과 서버가 같은 조건 함수를 쓴다. 선택 필드라 손으로 만드는 필터 객체는 건드리지 않아도 된다.
  stale?: boolean;
  // 「기다리는 중」(WP-1478) — AI 가 답을 기다리거나(INPUT_REQUIRED) 닫히지 않은 선행 이슈에 막힌 열린 이슈만. URL·서버 키 waiting=true.
  waiting?: boolean;
  // AI 위임 필터(WP-2636) — only: AI 에게 맡긴 열린 이슈만, exclude: 그 밖만. URL 이 아니라 개인 체크리스트가 코드로 주입한다. 서버 키 aiDelegation.
  aiDelegation?: 'only' | 'exclude';
  // 정렬 기준(WP-1238) — URL sort. 없으면(기본) 서버 기본 정렬(수정일 내림차순)이라 키를 보내지 않는다. 화면은 한 기준만 고른다.
  // 필터가 아니라 표시 옵션이다 — 「필터 있음」 판정(빈 상태·「전체」 칩)은 withoutViewOrder 로 뺀 뒤 본다.
  // 선택 필드라 손으로 만드는 필터 객체(에픽 범위·하위 목록 등)는 건드리지 않아도 기존처럼 정렬 없이 보낸다.
  sort?: IssueSortKey;
  // 정렬 방향 — URL direction. sort 가 있을 때만 의미가 있다(parseFilters 가 sort 없이 온 값은 버린다).
  direction?: IssueSortDirection;
  // 「끝난 이슈 아래로」 끔(WP-2103) — URL closedLast=off. 기본은 켜짐이라 꺼진 때만 필드를 둔다(예전 필터 객체와 같은 모양).
  // 정렬처럼 필터가 아니라 표시 옵션이다(withoutViewOrder 가 뺀다).
  closedLastOff?: true;
  // 「하위 태스크 숨김」(WP-2346) — URL subtasks=off. 목록·보드 기본 범위는 하위 태스크(SUBTASK)를 부모와 같이 보이므로(기본 켜짐),
  // 끈 때만 필드를 둔다(예전 필터 객체와 같은 모양). 끄면 withDefaultIssueScope 가 서버 excludeSubtasks 로 바꿔 보낸다.
  // 정렬·closedLastOff 처럼 필터가 아니라 표시 옵션이다(withoutViewOrder 가 뺀다).
  subtasksOff?: true;
  // 끝난(DONE·CANCELED) 이슈를 정렬 맨 뒤로 보내라는 서버 요청값 — URL 비직렬화 API 전용 주입값. withListOrder 만 주입하고 searchIssues 가 closedLast=true 로 보낸다.
  closedLast?: true;
}

// 이슈 목록 정렬 기준(WP-1238) — 서버 목록 API 의 sort 토큰과 같은 이름. 빈 값(마감 없음·담당자 없음)은 서버가 방향과 무관하게 맨 뒤로 보낸다.
export const ISSUE_SORT_KEYS = ['updatedAt', 'dueDate', 'priority', 'createdAt', 'status', 'assignee', 'reporter', 'estimate', 'remaining'] as const;
export type IssueSortKey = (typeof ISSUE_SORT_KEYS)[number];
export type IssueSortDirection = 'asc' | 'desc';

// 프로젝트 상세에서 이슈 목록을 표시하는 두 가지 뷰.
export type IssueView = 'list' | 'board';

/** AI 분류 제안 응답 — 폼 채우기 전용, DB 저장 없음 */
export interface IssueAiClassifyResponse {
  /** 제안 유형. 개인 프로젝트면 null */
  type: 'TASK' | 'BUG' | 'STORY' | 'CHORE' | null;
  /** 제안 우선순위 */
  priority: IssuePriority;
  /** 제안 라벨 이름 목록 */
  labels: string[];
  /** 분류 이유 한 문장 */
  reason: string;
}

// 보드/리스트 그룹 기준 (#58). null = 그룹 없음(평탄 리스트 / 상태 보드).
// view 와 동일하게 IssueFilters 와 분리된 URL 쿼리스트링 키('group')로 다룬다.
// 'cycle'(#878)은 팀 목록 전용 — 구간(진행 중·예정·백로그)마다 서버 쿼리를 따로 두므로 클라이언트 그룹핑 대상이 아니다.
export type IssueGroupBy = 'status' | 'assignee' | 'reporter' | 'priority' | 'cycle' | 'epic';

// 클라이언트에서 받은 이슈를 묶는 그룹 기준 — 보드·개인 체크리스트·평탄 목록 그룹이 쓴다(cycle 제외).
export type IssueClientGroupBy = Exclude<IssueGroupBy, 'cycle'>;

// 이슈 목록(IssueListView)이 묶는 기준 — 클라이언트 그룹 + 「모든 이슈」(WP-2316) 전용 'project'(여러 프로젝트의 행을 프로젝트별로 묶는다).
// 주소 group 값·그룹 메뉴 라벨(IssueGroupBy)은 늘리지 않아 프로젝트·보드 화면의 타입은 그대로다.
export type IssueListGroupBy = IssueClientGroupBy | 'project';

// 서버가 그룹별 총계를 내는 기준(WP-472) — 에픽 그룹은 「에픽 없음」 필터가 없어 대상이 아니다.
export type IssueCountableGroupBy = Exclude<IssueClientGroupBy, 'epic'>;

// 서버 group-counts 의 groupBy 값 — 프로젝트 목록의 상태 그룹은 statusId 별로 센다(WP-808, 키 = statusId 문자열).
export type IssueGroupCountsBy = IssueCountableGroupBy | 'statusId' | 'project';

// 목록 그룹별 총계 응답(WP-472). key 는 상태(범주)·statusId·우선순위 값, assignee 면 담당자 user id 문자열(담당자 없음은 null). 0건 그룹은 없다.
export interface IssueGroupCountsResponse {
  groupBy: IssueGroupCountsBy;
  groups: { key: string | null; count: number }[];
}

// 「모든 이슈」 이름 필터 선택지(WP-2317) — GET /me/issue-filter-options?project=. 이름 오름차순·대소문자 무시 중복 제거(서버).
export interface IssueFilterOptions {
  labels: { name: string; colorToken: string | null }[];
  statuses: { name: string; category: IssueStatus }[];
  types: { name: string; icon: string | null; colorToken: string | null; system: boolean }[];
  members: { userId: number; username: string; name: string; kind: 'HUMAN' | 'AGENT'; active: boolean }[];
}

// URL group 파라미터 원값 — 'none' 은 "그룹 없음" 명시(#878). 부재(null)는 화면별 기본값에 맡긴다.
export type IssueGroupParam = IssueGroupBy | 'none';

// ── 이니셔티브(WP-2511) — 서버 initiative-summary / initiative-open-issues 응답 ──

/** 이니셔티브에 담긴 에픽 한 줄 — 진척(childDone/childTotal)·기간·미완료 수는 그 에픽 하위 기준. */
export interface InitiativeEpicRow {
  key: string;
  projectKey: string;
  number: number;
  title: string;
  status: string;
  statusName: string;
  statusColor: string;
  startDate: string | null;
  dueDate: string | null;
  childTotal: number;
  childDone: number;
  openCount: number;
}

/** 이니셔티브 요약 — 담긴 에픽 수·가려진 에픽 수·전체 진척·기간·미완료 수와 에픽 목록. */
export interface InitiativeSummaryResponse {
  epicCount: number;
  hiddenEpicCount: number;
  childTotal: number;
  childDone: number;
  openCount: number;
  startDate: string | null;
  dueDate: string | null;
  epics: InitiativeEpicRow[];
}

/** 담긴 에픽들의 미완료 하위 이슈 한 건. */
export interface InitiativeOpenIssue {
  key: string;
  projectKey: string;
  number: number;
  title: string;
  status: string;
  statusName: string;
  statusColor: string;
  epicKey: string;
}

/** 미완료 이슈 한 페이지(커서). */
export interface InitiativeOpenIssuesResponse {
  items: InitiativeOpenIssue[];
  nextCursor: string | null;
}
