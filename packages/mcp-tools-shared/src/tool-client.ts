// src/tool-client.ts — 공유 도메인 도구가 호출하는 구조적 클라이언트 인터페이스(#846).
//
// 두 앱(workplace-mcp = PAT 신원, workplace-ai-agent = X-On-Behalf-Of 에이전트 신원)은 같은 REST 경로를 부르고
// 인증 방식만 다르다. 그래서 클라이언트는 "경로 호출 + 응답 래퍼 벗기기"까지만 맡고 **raw 를 그대로 반환**한다.
// LLM 에 보여줄 형태로 가공(식별자 이름 바꾸기·필드 고르기)은 공유 도구 핸들러가 한 곳에서 한다 —
// 가공이 앱마다 클라이언트에 흩어져 있던 것이 드리프트의 원인이었다(연락처 id→userId 를 한쪽만 하던 식).
import type { CurrentUserClient, ProjectMetaClient } from './resolve.js';
import type { MAIL_CATEGORIES } from './schemas.js';
import type { ShowAs } from './show-as.js';
import type { STAGED_COPY_SOURCES } from './source-fields.js';

/** 구성원 디렉터리 행(GET /members). 핸들러가 username·userId·name 을 읽으므로 그 필드만 타입으로 고정한다. */
export interface MemberRow {
  userId: number;
  username: string;
  name: string;
  kind?: string;
  active?: boolean;
  /** AI 의 설명(역할)·실행 방식 INTERNAL|EXTERNAL(WP-455). 사람은 null. */
  description?: string | null;
  agentRuntime?: string | null;
  /** AI 의 지시(WP-1077) — 서버가 AI 본인의 단건 조회(GET /members/{내 id})에만 싣는다. */
  instructions?: string | null;
  /** AI 의 동시 진행 자리(WP-1205) — 쓰는 자리·상한·자리를 쥔 이슈 키. 지시와 같이 AI 본인 단건 조회에만 실린다. */
  slots?: { used: number; limit: number; issues: string[] };
  /** AI 가 맡을 수 있는 이슈 난이도 HIGH|MID|LOW 와 출처 SET|DEFAULT(WP-2245) — 서버가 AI 행에만 싣고 사람 행에는 없다. toMemberView 가 rest 로 그대로 통과시킨다. */
  maxDifficulty?: 'HIGH' | 'MID' | 'LOW';
  maxDifficultySource?: 'SET' | 'DEFAULT';
  [key: string]: unknown;
}

/**
 * 번호 페이지(Spring Page) 응답을 벗긴 결과 — GET /projects·/members 가 준다(WP-352).
 * 서버 PageResponse 는 { content, page, size, totalElements, totalPages } 라 "마지막 페이지 여부" 필드가 없어 totalPages 로 가른다.
 * 핸들러가 이 값으로 { items, total, hasMore?, nextPage? } 를 만들어 잘림을 LLM 에 알린다.
 */
export interface PageResult<T> {
  items: T[];
  /** 전체 건수(서버 totalElements). 서버가 안 주는 bare 배열 응답이면 undefined. */
  total?: number;
  /** 다음 페이지가 더 있는가 — page + 1 < totalPages. */
  hasMore: boolean;
  /** 이 응답의 페이지 번호(0 기준). */
  page: number;
}

/** 커서 페이지 응답 — GET /me/issues·/messaging/channels/{id}/messages 가 { items, nextCursor, hasMore } 로 준다(WP-352). */
export interface CursorPage<T> {
  items: T[];
  /** 다음 페이지를 읽을 커서. 더 없으면 서버가 null — 핸들러가 출력에서 생략한다. */
  nextCursor?: string | null;
  hasMore?: boolean;
}

/** 구성원 검색 파라미터 — GET /members 쿼리와 1:1. */
export interface MemberSearchParams {
  search?: string;
  kind: 'HUMAN' | 'AGENT' | 'ALL';
  includeInactive?: boolean;
  page: number;
  size: number;
}

/** 연락처 목록 파라미터 — GET /contacts 쿼리와 1:1. */
export interface ContactListParams {
  search?: string;
  type?: 'MEMBER' | 'EXTERNAL';
  organization?: string;
  title?: string;
  favorite?: boolean;
  cursor?: string;
  limit: number;
}

/** 일정 행(GET /calendar/events) — 제안 카드 충돌 표시가 읽는 필드만 고정한다. */
export interface EventRow {
  id: number;
  title: string;
  startsAt: string;
  endsAt: string;
  [key: string]: unknown;
}

/** 이슈 목록 행(GET /me/issues) — toIssueListItem 이 읽는 필드만 고정한다(서버 IssueResponse 부분집합). */
export interface IssueRow {
  id?: number;
  issueKey?: string;
  /** 화면 주소(WP-1523) — 생성 응답에만 서버가 싣는다(목록 행에는 없다). */
  url?: string;
  projectKey?: string;
  number?: number;
  title?: string;
  /** 상태 범주(TODO·IN_PROGRESS·DONE·CANCELED). */
  status?: string;
  /** 프로젝트 상태 이름(WP-807) — 범주 안의 개별 상태(예: 검토 중). */
  statusName?: string | null;
  priority?: string;
  assignees?: { username?: string; name?: string; kind?: string; [key: string]: unknown }[] | null;
  dueDate?: string | null;
  startDate?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  closedAt?: string | null;
  /** 서버는 유형 요약 객체({id,name,...})를 준다 — 뷰가 이름만 뽑는다. */
  type?: { name?: string; [key: string]: unknown } | null;
  labels?: { name?: string; [key: string]: unknown }[] | null;
  /** 구성요소 요약(WP-933) — 뷰가 이름만 뽑는다. */
  components?: { name?: string; [key: string]: unknown }[] | null;
  /** 수정·영향 버전 요약(WP-888) — 뷰가 이름만 뽑는다. */
  fixVersions?: { name?: string; [key: string]: unknown }[] | null;
  affectsVersions?: { name?: string; [key: string]: unknown }[] | null;
  milestoneName?: string | null;
  /** 가져올 때 받은 원본 시스템 키(WP-1239) — 가져오지 않은 이슈는 null. */
  sourceKey?: string | null;
  /** 연결된 MR 의 대표 상태(WP-2342) — MR 이 없으면 키가 없다(서버가 생략). */
  mrState?: string | null;
  /** 대표 MR 외에 접힌 MR 건수(WP-2342) — 없으면 키가 없다. */
  mrExtra?: number;
  // WP-1038 부모는 다른 프로젝트 에픽일 수 있어 projectKey 를 싣고, 조회자가 읽을 수 없으면 hidden=true(번호·제목 없음).
  parent?: { number?: number; title?: string; status?: string; projectKey?: string; hidden?: boolean; [key: string]: unknown } | null;
  childCount?: number;
  childDoneCount?: number;
  blocked?: boolean;
  /** AI 작업 진행(WP-377) — 없으면 키 자체가 없다. */
  agentWork?: Record<string, unknown>[] | null;
  /** 속한 사이클 요약(WP-1456) — 서버는 시작일 최신순으로 id·name·status·기간을 준다. 뷰는 name·status 만 싣는다. */
  cycles?: { name?: string; status?: string; [key: string]: unknown }[] | null;
  [key: string]: unknown;
}

/** 이슈 목록 쿼리 — GET /me/issues 에 그대로 실리는 문자열화 가능한 값만. */
export type IssueListQuery = Record<string, string | number | boolean>;

/**
 * AI 작업 보고 입력 상태 목록(WP-377, A2A 1.0 어휘) — 단일 정의. zod 스키마(`schemas.ts`)와 아래 타입이 모두 여기서 나온다.
 * 뒤 네 값(COMPLETED·FAILED·CANCELED·REJECTED)은 종료 상태라 보고하면 작업 기록이 끝난다.
 * SCHEDULED(다음 회차 대기, WP-450)는 `nextRunAt` 을 함께 보낼 수 있는 유일한 상태다. WAITING(대기 중, WP-1024)은 다른 사람·AI 의 차례를
 * 기다리는 상태 — 무엇을 기다리는지는 note 에 적는다.
 * 조회 뷰에는 진행 중 상태 9종(여기 입력의 앞 8종 + SUBMITTED=시작 전)만 나온다.
 */
export const AGENT_WORK_STATE_INPUTS = [
  'WORKING',
  'INPUT_REQUIRED',
  'AUTH_REQUIRED',
  'BLOCKED',
  'PAUSED',
  'REVIEW',
  'WAITING',
  'SCHEDULED',
  'COMPLETED',
  'FAILED',
  'CANCELED',
  'REJECTED',
] as const;

/** AI 작업 보고 입력 상태 — {@link AGENT_WORK_STATE_INPUTS} 의 원소. */
export type AgentWorkStateInput = (typeof AGENT_WORK_STATE_INPUTS)[number];

/** PUT .../agent-work 본문 — 준 필드만 서버로 간다. */
export interface ReportAgentWorkBody {
  state?: AgentWorkStateInput;
  note?: string;
  progress?: number;
  stepsDone?: number;
  stepsTotal?: number;
  message?: string;
  /** 다음 실행 시각(ISO 날짜시각, 오프셋 포함) — state 가 SCHEDULED 일 때만(WP-450). */
  nextRunAt?: string;
  /** message 챗 글에 붙일 스테이징 파일 id(upload_file) — message 가 있을 때만(WP-515). */
  fileIds?: number[];
  /** 질문 글 아래 칩으로 보일 답 선택지 2~4개(각 40자 이내, 추천이 첫 번째) — INPUT_REQUIRED + message 일 때만(WP-1569). */
  options?: string[];
}

/** PUT .../agent-work 응답 — work 는 raw AgentWorkView(끝났으면 null), ended 는 이번 보고로 기록이 끝났는지. */
export interface AgentWorkReport {
  work: Record<string, unknown> | null;
  ended: boolean;
  /** 서버가 보고한 상태를 바꿔 저장했을 때 원래 상태(WP-1217 — 사람에게 보낸(글 맨 앞 멘션) WAITING 은 INPUT_REQUIRED 로 저장). 바꾸지 않았으면 null. */
  coercedFrom?: string | null;
}

/** 관계 유형 행(GET /issue-relation-types, IssueRelationTypeResponse) — 도구가 읽는 필드. 숨긴 유형(hidden)도 함께 온다. */
export interface IssueRelationTypeRow {
  id: number;
  /** 기본 유형 코드(BLOCKS·RELATES·DUPLICATES·CLONES·CAUSES·PARENT_EPIC) — 사용자 정의 유형이면 null. */
  code: string | null;
  name: string;
  directed: boolean;
  /** A 쪽(`source`) 이슈가 말하는 서술어. */
  outwardLabel: string;
  /** B 쪽(`target`) 이슈가 말하는 서술어 — 방향 없는 유형이면 null. */
  inwardLabel: string | null;
  /** 외부 링크로만 쓰는 유형(상위 에픽 등). */
  externalOnly: boolean;
  hidden: boolean;
  sortOrder: number;
}

/** 관계 유형 조회(WP-887) — add_issue_relation 이 유형 이름·코드를 id 로 풀고 get_project 가 유형 목록을 싣는다. */
export interface IssueRelationTypeClient {
  /** GET /issue-relation-types — 로그인한 누구나 읽는다. 숨긴 유형도 오므로 걸 수 있는지는 호출자가 hidden 으로 가른다. */
  listIssueRelationTypes(): Promise<IssueRelationTypeRow[]>;
}

/**
 * 이슈 도구 — issueKey(WP-12) 기준. 코멘트 API 의 숫자 issue id 해석은 구현(rest-client)이 흡수한다.
 * 구성원 검색(searchMembers)은 report_agent_work 가 글의 @username 을 멘션으로 바꾸는 데(WP-1009), update_issue 의 보고자를
 * 오픈 프로젝트의 비멤버로 넓혀 찾는 데(WP-1012) 쓴다. 프로젝트 조회(getProject)는 update_issue 가 보고자 프로젝트의 유형(OPEN)을 보려고 쓴다.
 */
export interface IssueToolClient
  extends ProjectMetaClient,
    CurrentUserClient,
    IssueRelationTypeClient,
    Pick<MemberToolClient, 'searchMembers'>,
    Pick<ProjectToolClient, 'getProject'> {
  /** GET .../chat/thread — 이슈 챗 스레드 id(없으면 서버가 만든다, WP-373). */
  getIssueChatThreadId(issueKey: string): Promise<number>;
  /**
   * GET .../chat/thread 를 캐시 없이 — 스레드 id 와 현재 참여자(members, 서버 ChatMemberResponse 원형)(WP-1009). 참여자는 바뀌므로
   * 캐시하지 않고, 받은 스레드 id 는 getIssueChatThreadId 캐시에 넣는다.
   */
  getIssueChatThread(issueKey: string): Promise<{ threadId: number; members: Record<string, unknown>[] }>;
  /**
   * GET /chat/threads/{id}/messages — after 가 있으면 그 뒤를, 없으면 afterMine(내 마지막 글 직전 5개 + 그 뒤)을 오름차순으로(WP-373).
   * 래퍼({ items, nextCursor, hasMore })를 그대로 둔다. nextCursor 는 hasMore 일 때 마지막 메시지 id 문자열.
   */
  listIssueChatMessages(
    threadId: number,
    q: { after?: number; limit?: number },
  ): Promise<{ items: Record<string, unknown>[]; nextCursor?: string | null; hasMore: boolean; truncated?: boolean }>;
  /** POST /chat/threads/{id}/messages — 이슈 챗에 글을 남긴다(WP-719). 쓰기 권한은 댓글과 같고, 처음 쓰면 서버가 대화에 참여시킨다. */
  addIssueChatMessage(threadId: number, body: string, fileIds?: number[]): Promise<void>; // WP-1816: fileIds = upload_file 로 올린 첨부
  /** 이슈 상세 — 백엔드 raw JSON 반환(정규화는 도구 핸들러가 normalizeIssueDetail 로 수행). */
  getIssueDetail(issueKey: string): Promise<unknown>;
  /** 이슈 생성 — 생성 응답 raw 반환. */
  createIssue(projectKey: string, body: Record<string, unknown>): Promise<unknown>;
  /** 내용/상태/우선순위/날짜 PATCH. */
  updateIssueContent(issueKey: string, body: Record<string, unknown>): Promise<unknown>;
  /**
   * 유형 변경 — parent 를 주면 같은 요청에서 부모도 바꾼다(WP-745: SUBTASK 로 바꿀 때 부모가 필수).
   * parent 는 같은 프로젝트 부모 번호(number) 또는 다른 프로젝트 에픽 키(string, WP-1038).
   * opts.relateToReleasedParent 를 켜면 유형 변경으로 상위가 풀릴 때 옛 상위와 관련 관계를 같은 트랜잭션에서 남긴다
   * (WP-2097, 생략 = 끄기). 응답 releasedParentKey 는 옵션과 무관하게 이번 변경으로 상위가 바뀌었을 때만 옛 상위 키(안 바뀌면 null).
   */
  setIssueType(
    issueKey: string,
    typeId: number,
    parent?: number | string,
    opts?: { relateToReleasedParent?: boolean; convertSubtasksToTypeId?: number },
  ): Promise<{ releasedParentKey: string | null }>;
  /** 부모 지정 — 같은 프로젝트 번호(number)·다른 프로젝트 에픽 키(string, WP-1038), null 이면 해제. */
  setIssueParent(issueKey: string, parent: number | string | null): Promise<void>;
  replaceIssueAssignees(issueKey: string, assigneeIds: number[]): Promise<unknown>;
  /** PUT .../reporter — 보고자 바꾸기(WP-944). */
  changeIssueReporter(issueKey: string, userId: number): Promise<void>;
  /** PATCH .../assignees — 증분(WP-2642). add 중 없는 것만 넣고 remove 중 있는 것만 뺀다. */
  patchIssueAssignees(issueKey: string, body: { add: number[]; remove: number[] }): Promise<unknown>;
  /** PATCH .../labels — 증분(WP-2642). addNames 는 이름으로 붙일 라벨로, 없으면 서버가 같은 트랜잭션에서 만든다. */
  patchIssueLabels(issueKey: string, body: { add: number[]; remove: number[]; addNames?: string[] }): Promise<unknown>;
  /** PUT .../labels — 집합 교체. labelNames(WP-394)는 이름으로 붙일 라벨로, 없으면 서버가 같은 트랜잭션에서 만든다. */
  replaceIssueLabels(issueKey: string, labelIds: number[], labelNames?: string[]): Promise<unknown>;
  /** PUT .../components — 집합 교체(WP-933). 응답은 구성요소 요약 배열. 보관된 것을 새로 붙이면 서버가 400(이미 붙은 것 유지는 허용). */
  replaceIssueComponents(issueKey: string, componentIds: number[]): Promise<unknown>;
  /** PUT .../versions — 준 종류만 집합 교체(WP-888, 생략한 종류는 유지). 보관 버전을 새로 붙이면 서버가 400. */
  replaceIssueVersions(issueKey: string, body: { fixVersionIds?: number[]; affectsVersionIds?: number[] }): Promise<unknown>;
  addComment(issueKey: string, body: string): Promise<void>;
  editComment(issueKey: string, commentId: number, body: string): Promise<void>;
  /** POST .../comments/{id}/reactions — 이미 눌렀으면 no-op(멱등), emoji 1~32자(WP-504). 도구는 react 가 reacted 로 고른다(WP-812). */
  addCommentReaction(issueKey: string, commentId: number, emoji: string): Promise<void>;
  /** DELETE .../comments/{id}/reactions?emoji= — 누른 적 없으면 no-op(멱등)(WP-504). */
  removeCommentReaction(issueKey: string, commentId: number, emoji: string): Promise<void>;
  /** PUT .../agent-work — 담당 이슈에 대한 AI 작업 보고(WP-377). message 가 있으면 호출마다 이슈 챗에 글이 올라가 재시도는 중복 글을 만든다(멱등 아님). */
  reportAgentWork(issueKey: string, body: ReportAgentWorkBody): Promise<AgentWorkReport>;
  /**
   * PUT /agent-work/review-notes — 검토 대기(REVIEW) AI 작업 행의 note 만 바꾼다(WP-2444). 상태·알림·이슈 챗은 그대로.
   * 같은 입력을 다시 보내도 결과가 같다(멱등). 바뀐 이슈 키 목록을 돌려준다.
   */
  updateReviewNotes(body: { issueKeys: string[]; note: string }): Promise<{ updated: string[] }>;
  /** 갱신된 상세 raw 반환. otherProjectKey 는 상대가 다른 프로젝트일 때만 준다(WP-2508). */
  addIssueDependency(issueKey: string, otherNumber: number, direction: 'blocks' | 'blockedBy', otherProjectKey?: string): Promise<unknown>;
  removeIssueDependency(issueKey: string, otherNumber: number, direction: 'blocks' | 'blockedBy', otherProjectKey?: string): Promise<void>;
  /**
   * POST .../relations — 이슈 사이 관계(차단 제외)를 건다. 서버는 갱신된 관계 목록(IssueRelationView[])을 돌려준다(WP-887).
   * side 는 이 이슈가 A(source) 쪽인지 B(target) 쪽인지, target 의 projectKey 는 다른 프로젝트일 때 준다. 읽을 수 없는 상대·차단·숨긴 유형은 400.
   */
  addIssueRelation(issueKey: string, body: { typeId: number; side: 'source' | 'target'; target: { projectKey: string; number: number } }): Promise<unknown[]>;
  /** DELETE .../relations/{relationId} — 거는 것과 같은 규칙(주소 이슈 편집 + 상대 읽기). */
  removeIssueRelation(issueKey: string, relationId: number): Promise<void>;
  /** POST .../external-links — 다른 시스템 이슈 링크를 붙인다. 응답은 갱신된 링크 목록(IssueExternalLinkView[]). 같은 이슈에 같은 URL 은 하나. */
  addIssueExternalLink(issueKey: string, body: { typeId: number; side: 'source' | 'target'; url: string; key?: string; title: string }): Promise<unknown[]>;
  /** DELETE .../external-links/{linkId}. */
  removeIssueExternalLink(issueKey: string, linkId: number): Promise<void>;
  /** PUT .../cycles — 사이클 집합 교체(빈 배열=전부 해제). */
  replaceIssueCycles(issueKey: string, cycleIds: number[]): Promise<unknown>;
  /** GET .../cycles — 이슈에 연결된 사이클 요약(id·name·status). get_issue_detail 동봉용(WP-176). */
  getIssueCycles(issueKey: string): Promise<{ id: number; name: string; status: string }[]>;
  /** POST .../worklogs — 작업 기록 추가(WP-2306). 본문 {workDate, minutes, note?, remainingMinutes?} → 만든 기록. */
  createIssueWorklog(issueKey: string, body: { workDate: string; minutes: number; note?: string; remainingMinutes?: number }): Promise<unknown>;
  /** POST/DELETE .../watch — 멱등(이미 워치 중이면 no-op). 도구는 watch_issue 하나이고 watching 값으로 핸들러가 둘 중 하나를 고른다(WP-421). */
  watchIssue(issueKey: string): Promise<void>;
  unwatchIssue(issueKey: string): Promise<void>;
  /** GET .../watchers — 워처 목록(WatcherResponse: userId·username·name). get_issue_detail 동봉용(WP-356). */
  getIssueWatchers(issueKey: string): Promise<{ username: string; name?: string; [key: string]: unknown }[]>;
  /** GET .../drive-links — 연결된 드라이브 파일(DriveLinkResponse raw). get_issue_detail 동봉용(WP-356). */
  getIssueDriveLinks(issueKey: string): Promise<Record<string, unknown>[]>;
  /**
   * GET .../development — GitLab MR·브랜치·커밋 연결 요약(WP-2340, IssueDevelopmentResponse raw). get_issue_detail 동봉용.
   * 404·조회 실패는 null — 개발 정보는 부가 정보라 상세 조회를 막지 않는다.
   */
  getIssueDevelopment(issueKey: string): Promise<Record<string, unknown> | null>;
  /**
   * GET .../initiative-summary — 이니셔티브에 담긴 에픽 요약(WP-2512, InitiativeSummaryResponse raw).
   * get_issue_detail 이 INITIATIVE 일 때만 부른다. 실패는 호출 쪽이 흡수한다.
   */
  getInitiativeSummary(issueKey: string): Promise<InitiativeSummaryApi>;
  /** PUT .../fields — 준 필드만 바꾼다(value null = 비우기). 응답은 갱신된 상세(WP-356). */
  updateIssueFields(issueKey: string, values: { defId: number; value: unknown }[]): Promise<unknown>;
  /** POST .../drive-links — 이미 연결돼 있으면 서버가 무시한다(멱등). 드라이브 스페이스 VIEWER 이상 필요(WP-356). */
  addIssueDriveLink(issueKey: string, driveFileId: number): Promise<void>;
  /**
   * POST .../attachments/claim — upload_file 로 스테이징한 파일을 이슈 첨부로 붙인다(WP-422). 만료·남의 파일이면 서버가 거절한다.
   * update_issue 는 WP-1780 부터 내용 PATCH 의 fileIds 를 쓰고, 이 메서드는 claim 엔드포인트와 짝으로 남겨 둔다.
   */
  claimIssueAttachments(issueKey: string, fileIds: number[]): Promise<unknown>;
  /**
   * POST .../claim — 대기열 라벨이 붙은 이슈를 호출 AI 가 가져간다(WP-800). 한 트랜잭션에서 호출자를 담당자에 추가하고 그 라벨을 뗀다.
   * 응답은 ClaimIssueResponse(UserSummary·LabelSummary raw) — 도구가 username·라벨 이름으로 줄인다. 거절은 409 + errors.code.
   */
  claimIssue(issueKey: string, queueLabel: string): Promise<{ assignees: unknown[]; labels: unknown[] }>;
  /**
   * POST /projects/{key}/issue-templates — 이슈를 템플릿으로 저장한다(WP-2356). 구성원도 만들 수 있고(isDefault 는 항상 false),
   * 이름이 같은 유형 안에서 겹치면 409, 프로젝트 소속이 아닌 라벨이면 400. 응답은 IssueTemplateResponse(raw) — 도구가 필요한 필드만 줄인다.
   */
  createIssueTemplate(
    projectKey: string,
    body: { typeId: number; name: string; body: string | null; defaultPriority: string | null; isDefault: boolean; labelIds: number[] },
  ): Promise<unknown>;
}

/** 노트 페이지 요약 행(GET /wiki/spaces/{id}/pages) — 트리 조립에 쓰는 필드만 고정한다. */
export interface WikiPageRow {
  id: number;
  parentId: number | null;
  title: string;
  position: number;
  [key: string]: unknown;
}

/** 노트 첨부 클레임 응답 한 건(WP-424·WP-1545). image 가 없는(옛 서버) 응답은 이미지로 본다 — 그때는 이미지만 받았다. */
export interface WikiClaimedAttachment {
  fileId: number;
  url: string;
  originalName?: string;
  mimeType?: string;
  sizeBytes?: number;
  image?: boolean;
}

/** 노트 최근·즐겨찾기 행의 공통 필드(서버 DTO 그대로, WP-1766). */
export interface WikiPageRowBase {
  pageId: number;
  title: string;
  spaceId: number;
  spaceName: string;
  ancestorTitles: string[];
  url: string;
}

/** GET /wiki/recent 의 행 — 최근 열람·편집한 노트. */
export interface WikiRecentPageRow extends WikiPageRowBase {
  lastAction: 'OPEN' | 'EDIT';
  lastAt: string;
}

/** GET /wiki/starred 의 행 — 즐겨찾기한 노트. */
export interface WikiStarredPageRow extends WikiPageRowBase {
  starredAt: string;
}

/** 노트 도구 클라이언트. readStagedTextFile 은 WorkflowToolClient 것을 그대로 쓴다(WP-2629 — create/update_wiki_page 의 bodyFileId·htmlFileId) — 시그니처가 갈라지지 않게. */
export interface WikiToolClient extends Pick<WorkflowToolClient, 'readStagedTextFile'> {
  listWikiSpaces(): Promise<unknown>;
  /** GET /wiki/search — 서버가 최근 수정순 최대 50건으로 자른다(상한을 알리는 일은 핸들러). 배열 원형. spaceId 가 있으면 그 스페이스만(WP-357). */
  searchWikiPages(query: string, spaceId?: number): Promise<unknown>;
  /** GET /wiki/pages/{id}. opts.base=false 면 서버가 병합 기준본을 남기지 않는다(WP-2505 — 저장 기준으로 안 쓰는 읽기). */
  getWikiPage(pageId: number, opts?: { base?: boolean }): Promise<unknown>;
  /** GET /wiki/pages/{id}/summary — 저장된 AI 요약과 상태만 읽는다(WP-357). 생성은 POST 라 부르지 않는다(AI 호출 없음). */
  getWikiPageSummary(pageId: number): Promise<unknown>;
  /** GET /wiki/pages/{id}/revisions — 현재 판 + 저장된 판 최신순(서버 상한 200). 원형 그대로(가공은 핸들러, WP-357). */
  listWikiRevisions(pageId: number): Promise<unknown>;
  /** POST /wiki/pages/{id}/revisions/{version}/restore — 그 판의 본문으로 복원(제목 유지). 응답은 저장과 같은 페이지 상세(WP-357). */
  restoreWikiRevision(pageId: number, version: number): Promise<unknown>;
  createWikiPage(spaceId: number, body: { parentId: number | null; title: string }): Promise<unknown>;
  /** 부분 수정 — title/body 생략 시 서버가 현재 값을 유지한다(version 만 필수, 불일치면 409). */
  updateWikiPage(pageId: number, body: { version: number; title?: string; body?: string }): Promise<unknown>;
  /** POST /wiki/spaces/{id}/html-pages — 원본 HTML 을 그대로 보관하는 「HTML 문서」 페이지를 만든다(WP-1307). */
  createWikiHtmlPage(spaceId: number, body: { parentId: number | null; title: string; html: string }): Promise<unknown>;
  /** PUT /wiki/pages/{id}/html — HTML 문서 원본을 바꾼다(WP-1307). version 불일치 409, 노트면 409, 5MB 초과 413. */
  saveWikiHtml(pageId: number, body: { version: number; title?: string; html: string }): Promise<unknown>;
  /**
   * POST /wiki/pages/{id}/attachments/claim — upload_file 로 스테이징한 파일을 노트 첨부로 묶는다(WP-424, 이미지 외 파일은 WP-1545).
   * 응답 url 을 본문에 쓴다. image 는 서버가 매직바이트로 확인한 이미지인지 — 이미지는 ![alt](url), 그 밖은 [이름](url).
   * 이제 모든 파일 형식을 클레임한다 — 이름(claimWikiImages)은 호환을 위해 그대로 둔다.
   */
  claimWikiImages(pageId: number, fileIds: number[]): Promise<WikiClaimedAttachment[]>;
  /** GET /wiki/spaces/{id}/pages — 평면 목록(parentId·position). 트리 조립은 핸들러(#850). */
  listWikiPages(spaceId: number): Promise<WikiPageRow[]>;
  /** GET /wiki/pages/{id}/backlinks — 래퍼 { items } 를 벗긴 배열. */
  getWikiBacklinks(pageId: number): Promise<unknown>;
  /** PATCH /wiki/pages/{id}/move — parentId null=루트, position 은 서버가 0..형제수로 자른다. */
  moveWikiPage(pageId: number, body: { parentId: number | null; position: number }): Promise<void>;
  /** GET /wiki/recent?cursor — 내가 최근 열람·편집한 노트(WP-1766). 읽기만 — /open 은 부르지 않는다. */
  listRecentWikiPages(cursor?: string): Promise<CursorPage<WikiRecentPageRow>>;
  /** GET /wiki/starred?cursor — 내 즐겨찾기 노트(WP-1766). */
  listStarredWikiPages(cursor?: string): Promise<CursorPage<WikiStarredPageRow>>;
}

/** 도움말 검색 결과 한 건(GET /help/search 의 results[]) — manual 도구가 id·path·title·summary 로 줄인다(WP-1510). */
export interface ManualSearchHit {
  chapter: string;
  sectionId: string;
  label: string;
  title: string;
  snippet: string;
  /** 장 최상위부터 그 절까지 화면 칸 이름(label 이 없으면 title). */
  path: string[];
  [key: string]: unknown;
}

/**
 * 제품 매뉴얼(도움말) 읽기(WP-1510). 관리자 전용 장은 서버가 호출자 역할로 가린다(검색에서 빠지고, 절 조회는 없는 id 와 같은 404).
 */
export interface HelpToolClient {
  /** GET /help/search?q= — 의미·키워드 검색 결과(서버 기본 8건). */
  searchManual(query: string): Promise<{ mode?: string; results: ManualSearchHit[] }>;
  /** GET /help/sections/{id} — 절 하나의 원문(markdown)·그림 표식·링크. id 는 경로 조각으로 인코딩한다(대체 id 에 `#` 이 들어간다). */
  getManualSection(id: string): Promise<unknown>;
}

/** 결재선 단계 종류(WP-3197) — 서버 StepKind: 결재·합의·참조. */
export type ApprovalStepKind = 'APPROVAL' | 'AGREEMENT' | 'REFERENCE';

/** 결재 목록함 — 서버 ApprovalBox 와 같은 값. */
export type ApprovalBox =
  | 'PENDING'
  | 'UPCOMING'
  | 'REFERENCE'
  | 'DONE'
  | 'DEPARTMENT'
  | 'MY_IN_PROGRESS'
  | 'MY_APPROVED'
  | 'MY_REJECTED'
  | 'MY_WITHDRAWN'
  | 'MY_DRAFTS';

/** 결재 양식의 칸 하나 — 서버 FormField. */
export interface ApprovalFormField {
  key: string;
  label: string;
  type: 'TEXT' | 'TEXTAREA' | 'NUMBER' | 'MONEY' | 'DATE' | 'DATE_RANGE' | 'SELECT' | 'USER';
  required: boolean;
  options: string[];
  help: string;
}

/** 결재 양식 — 서버 ApprovalForm 과 1:1. defaultLine 의 userId 는 도구 출력에 싣지 않는다. */
export interface ApprovalFormRow {
  id: number;
  builtInCode: string | null;
  name: string;
  description: string;
  bodyTemplate: string;
  fields: ApprovalFormField[];
  defaultLine: { orgApprovers: boolean; steps: { kind: ApprovalStepKind; userId: number }[] | null };
  enabled: boolean;
  sortOrder: number;
  version: number;
  updatedAt: string;
}

export type ApprovalStatus = 'DRAFT' | 'IN_PROGRESS' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';

/** 결재 목록의 문서 한 줄 — 서버 ApprovalDocumentSummary 와 1:1. */
export interface ApprovalSummaryRow {
  id: number;
  docNumber: string | null;
  formName: string;
  title: string;
  drafterId: number;
  drafterName: string;
  status: ApprovalStatus;
  doneSteps: number;
  totalSteps: number;
  urgent: boolean;
  submittedAt: string | null;
  updatedAt: string;
  version: number;
}

/** 결재 문서 상세 — 서버 ApprovalDocument 와 1:1. 단건 조회와 쓰기 응답이 같은 모양이다. */
export interface ApprovalDetailRow {
  id: number;
  docNumber: string | null;
  status: ApprovalStatus;
  formId: number;
  formName: string;
  fields: ApprovalFormField[];
  title: string;
  body: string;
  fieldValues: Record<string, unknown>;
  urgent: boolean;
  drafterId: number;
  drafterName: string;
  draftDeptId: number | null;
  draftDeptName: string | null;
  sourceDocumentId: number | null;
  line: {
    seq: number;
    kind: ApprovalStepKind;
    userId: number;
    userName: string;
    state: 'WAITING' | 'CURRENT' | 'APPROVED' | 'AGREED' | 'REJECTED' | 'DISAGREED' | 'REFERENCE';
    held: boolean;
    comment: string | null;
    actedAt: string | null;
  }[];
  history: {
    action: 'SUBMIT' | 'APPROVE' | 'AGREE' | 'DISAGREE' | 'REJECT' | 'HOLD' | 'WITHDRAW' | 'REDRAFT';
    actorId: number | null;
    actorName: string | null;
    stepSeq: number | null;
    comment: string | null;
    at: string;
  }[];
  version: number;
  submittedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  myActions: string[];
  currentApproverUnavailable: boolean;
}

/** 임시 저장 만들기·고치기 본문 — 서버 ApprovalDocumentRequest. 고치기에서 생략한 항목은 지금 값을 유지한다. */
export interface ApprovalDocumentBody {
  formId?: number;
  title?: string;
  body?: string;
  fieldValues?: Record<string, unknown>;
  urgent?: boolean;
  line?: { kind: ApprovalStepKind; userId: number }[];
  version?: number;
}

/** 결재 API(WP-3197). 쓰기의 version 은 낙관적 잠금 값이다(낡으면 409). */
export interface ApprovalToolClient {
  /** GET /approval/forms — 사용 중인 양식. */
  listApprovalForms(): Promise<ApprovalFormRow[]>;
  getApprovalForm(formId: number): Promise<ApprovalFormRow>;
  /** GET /approval/documents — 목록함 한 쪽. page 는 0부터. */
  listApprovals(p: { box: ApprovalBox; page: number; size: number }): Promise<{ items: ApprovalSummaryRow[]; total: number; page: number; size: number }>;
  getApproval(id: number): Promise<ApprovalDetailRow>;
  createApprovalDraft(body: ApprovalDocumentBody): Promise<ApprovalDetailRow>;
  updateApprovalDraft(id: number, body: ApprovalDocumentBody): Promise<ApprovalDetailRow>;
  submitApproval(id: number, version: number): Promise<ApprovalDetailRow>;
  withdrawApproval(id: number, body: { version: number; comment?: string }): Promise<ApprovalDetailRow>;
}

/**
 * 일정 생성·수정 본문 — 서버 CalendarEventRequest 와 1:1(WP-348). 수정(PATCH)도 전체 교체라 같은 모양이다:
 * null·생략한 선택 필드는 서버에서 비워진다(reminderMinutes 생략=리마인더 제거). 단 recurrenceRule·showAs 는 예외다: showAs 는 생략하면 현재 값을 유지하고, recurrenceRule 은 키를 생략하면 수정은 현재 반복을 유지하고(생성은 단일 일정), null 이면 반복을 끈다(WP-3351).
 * calendarId 는 싣지 않는다 — 생성은 기본 캘린더(항상 로컬), 수정은 소속 캘린더를 유지한다.
 */
export interface CalendarEventBody {
  title: string;
  description?: string | null;
  startsAt: string;
  endsAt: string;
  allDay: boolean;
  location?: string | null;
  color?: string | null;
  reminderMinutes?: number | null;
  recurrenceRule?: string | null;
  /** 표시 형식(WP-2928): free|workingElsewhere|tentative|busy|oof. 생략하면 서버가 생성은 busy, 수정은 현재 값 유지로 처리한다. */
  showAs?: ShowAs;
  /** 초대할 참석자 user id(생성 전용). 수정에 실으면 서버가 400 으로 거절한다 — 참석자 변경은 참석자 API 로. */
  attendeeUserIds?: number[];
}

/** 반복 일정 수정 범위 — 서버 EditScope 와 같은 값. */
export type EventEditScope = 'THIS' | 'THIS_AND_FOLLOWING' | 'ALL';

/** GET /calendar/free-busy 응답(WP-3170) — 사용자별 바쁜 구간만(제목·장소·일정 id 없음). */
export type FreeBusyRaw = {
  users: { userId: number; username: string; name: string; busy: { start: string; end: string; kind: 'BUSY' | 'TENTATIVE' }[] }[];
};

export interface CalendarToolClient {
  listEvents(from: string, to: string): Promise<EventRow[]>;
  /** GET /calendar/free-busy — 사용자 id 들의 [from,to) 바쁜 구간. excludeEventId 는 그 일정을 바쁨에서 뺀다(일정 수정 시 자기 자신 제외). */
  getFreeBusy(userIds: number[], from: string, to: string, excludeEventId?: number): Promise<FreeBusyRaw>;
  /**
   * GET /calendar/events/{id}?occurrenceDate= — 일정 상세. 반복 일정은 occurrenceDate(회차 원래 시작 시각)를 줘야 그 회차에 이어진
   * 노트(note)가 실린다(WP-1704). 없으면 싣지 않는다.
   */
  getEvent(eventId: number, occurrenceDate?: string): Promise<unknown>;
  /** PATCH /calendar/events/{id}/rsvp — 내가 초대받은 일정에만 응답한다(아니면 404). */
  rsvpEvent(eventId: number, status: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE'): Promise<void>;
  /** POST /calendar/events?notify= — 생성된 일정(CalendarEventResponse). notify=false 면 초대 알림을 보내지 않는다(WP-348). */
  createEvent(body: CalendarEventBody, opts: { notify: boolean }): Promise<unknown>;
  /** PATCH /calendar/events/{id}?scope=&occurrenceDate= — 전체 교체. 수정된 일정을 돌려준다. */
  updateEvent(
    eventId: number,
    body: CalendarEventBody,
    opts: { scope: EventEditScope; occurrenceDate?: string },
  ): Promise<unknown>;
  /** POST /calendar/events/{id}/attendees?notify= — 주최자만. notify=false 면 초대 알림을 보내지 않는다. */
  addEventAttendees(eventId: number, userIds: number[], opts: { notify: boolean }): Promise<void>;
  /** DELETE /calendar/events/{id}/attendees/{userId} — 주최자만. */
  removeEventAttendee(eventId: number, userId: number): Promise<void>;
  /**
   * PUT /calendar/events/{id}/note?occurrenceDate= — 일정(반복이면 그 회차)에 노트를 잇는다(WP-1704). 이미 이어진 노트는 바뀐다.
   * 이어진 노트 카드({note})를 돌려준다. 못 읽는 노트는 없는 노트와 같은 404, 읽기 전용 일정 409, 취소된 회차 400.
   */
  linkEventNote(eventId: number, pageId: number, occurrenceDate?: string): Promise<{ note?: unknown }>;
  /** DELETE /calendar/events/{id}/note?occurrenceDate= — 연결만 끊는다(노트는 남는다). 연결이 없어도 성공(WP-1704). */
  unlinkEventNote(eventId: number, occurrenceDate?: string): Promise<void>;
}

export interface MailToolClient {
  listMailAccounts(): Promise<unknown>;
  listMail(
    accountId: number,
    params: { folder: string; limit: number; query?: string; unread?: boolean; category?: string; needsReply?: boolean; flagged?: boolean },
  ): Promise<unknown>;
  getMail(messageId: number): Promise<unknown>;
  /** GET /mail/messages/{id}/conversation — 같은 대화(스레드)의 메일을 최신순으로 최신 200통까지(휴지통·스팸 메일함과 앱 발송 사본 제외·그 밖의 모든 메일함, 각 행에 folderName). 남의 메일이면 404(WP-2981). */
  getMailConversation(messageId: number): Promise<unknown[]>;
  /** GET .../summary — 없으면 생성해 캐시한다(메일 원문은 바꾸지 않음). */
  getMailSummary(messageId: number): Promise<unknown>;
  /** POST .../reply-draft — 초안 본문만 돌려준다(저장·발송 없음). */
  draftMailReply(messageId: number): Promise<unknown>;
  /** POST .../issue-draft — 이슈 초안·후보 프로젝트만 돌려준다(저장 없음). */
  draftIssueFromMail(messageId: number): Promise<unknown>;
  /** GET .../linked-issue — 이 메일로 만든 이슈. 없으면 null. */
  getMailLinkedIssue(messageId: number): Promise<{ issueKey: string } | null>;
  /** POST .../issue — 메일을 이슈로 만들고 백레퍼런스를 남긴다. 이미 만든 메일이면 서버가 409(#859). */
  promoteMailToIssue(
    messageId: number,
    body: {
      projectKey: string;
      title: string;
      body?: string;
      priority?: string;
      assigneeIds?: number[];
      /** WP-356: 유형·라벨(이름은 핸들러가 id 로 해석). 서버가 이슈 생성과 같은 트랜잭션에서 붙인다. */
      typeId?: number;
      labelIds?: number[];
      /** WP-394: 이름으로 붙일 라벨 — 없으면 서버가 이슈와 같은 트랜잭션에서 만든다(이미 승격된 메일이면 만들지 않는다). */
      labelNames?: string[];
      /** WP-954: 보고자 — SENDER 면 보낸 사람, 생략이면 나. */
      reporter?: 'SENDER';
    },
  ): Promise<{ issueKey: string }>;
  /** POST /mail/messages/{id}/read — 명시적 읽음 처리(WP-146). 사용자가 요청할 때만 쓴다. */
  markMailRead(messageId: number): Promise<void>;
  /** POST /mail/messages/{id}/unread — 안 읽음으로 되돌린다(WP-187 서버 API, WP-357). 읽음 처리와 같이 원본 메일 서버로 역동기화된다. */
  markMailUnread(messageId: number): Promise<void>;
  /** PUT /mail/messages/{id}/flag — 별표 켜기/끄기(WP-1741). 읽음처럼 원본 메일 서버(IMAP \Flagged·Graph flag)로 역동기화된다. 남의 메일이면 404. */
  setMailFlagged(messageId: number, flagged: boolean): Promise<void>;
  /** POST /mail/accounts/{id}/messages/move(target RESTORE) — 휴지통 메일을 원래 메일함(없으면 받은편지함)으로 되살린다(WP-1681). 건별 결과를 요청 순서로 준다. */
  restoreMail(accountId: number, messageIds: number[]): Promise<{ results: { messageId: number; ok: boolean; error?: string }[] }>;
  /**
   * PUT /mail/messages/{id}/category — 내 메일 분류를 바꾼다(WP-1341, 내 사본만). null 이면 직접 정한 분류를 지워 AI 분류로 되돌린다.
   * 응답 aiCategory 는 바꾼 뒤의 유효 분류, categoryByMe 는 직접 정한 분류인지, learnable 은 웹이 교정 학습을 부를지 여부다. 5종 밖이면 400, 남의 메일이면 404.
   */
  setMailCategory(
    messageId: number,
    category: (typeof MAIL_CATEGORIES)[number] | null,
  ): Promise<{ aiCategory: string | null; categoryByMe: boolean; learnable: boolean }>;
  /** POST /mail/accounts/{id}/sync — INBOX 증분 동기화(원본 메일 서버에 접속). 소유 계정만(아니면 404), 이미 진행 중이면 서버가 빈 결과. */
  syncMail(accountId: number): Promise<unknown>;
  /** GET /mail/accounts/{id}/sync-status — 진행 중 여부(phase LIST/BODIES/IDLE). 서버는 이미 진행 중이면 sync 를 빈 결과로 돌려주므로 구분용(WP-353). */
  getMailSyncStatus(accountId: number): Promise<{ phase: string; total: number; done: number; running: boolean }>;
  /** GET /mail/todo-suggestions?status= — 내 메일 할 일 제안(WP-2391)과 상태별 건수·기본 프로젝트 키(WP-2396). */
  listMailTodos(status: MailTodoStatus): Promise<MailTodoListRaw>;
  /** POST /mail/todo-suggestions/{id}/accept — 제안을 내 이슈로 담는다(done:true 면 만든 이슈를 바로 닫는 「완료로 담기」, WP-2973). 이미 처리됐으면 409, 남의 제안이면 404, 프로젝트 멤버가 아니면 400. */
  acceptMailTodo(
    id: number,
    body: { projectKey: string; title?: string; dueDate?: string; clearDueDate?: boolean; done?: boolean },
  ): Promise<{ issueKey: string }>;
  /** POST /mail/todo-suggestions/{id}/dismiss — 「할 일 아님」 처리(204). 되돌릴 수 없다. */
  dismissMailTodo(id: number): Promise<void>;
  /**
   * POST /mail/todo-suggestions/{id}/complete — 이미 처리한 제안을 이슈 없이 「완료」로 옮긴다(204, WP-2973). 이미 처리됐으면 409(TODO_ALREADY_DECIDED), 남의 제안이면 404.
   * 되돌리기(reopen)는 앱 완료 탭에서만 — 도구로 열지 않는다.
   */
  completeMailTodo(id: number): Promise<void>;
}

/** 메일 할 일 제안 상태(서버 MailTodoSuggestion status 에 자동 완료 DONE 포함). */
export type MailTodoStatus = 'SUGGESTED' | 'ACCEPTED' | 'DONE' | 'DISMISSED';

/** GET /mail/todo-suggestions 응답 — 행은 가공 전 원본(뷰 변환은 toMailTodoView). */
export interface MailTodoListRaw {
  items: Record<string, unknown>[];
  suggestedCount: number;
  acceptedCount: number;
  doneCount: number;
  defaultProjectKey: string | null;
}

// ── 게시판(WP-3169) ──
/** 서버 PersonRef — userId 는 도구 출력에 싣지 않는다. */
export interface BoardPersonRow {
  userId?: number | null;
  name: string;
  kind?: string | null;
}

export interface BoardSummaryRow {
  id: number;
  name: string;
  description?: string | null;
  scope: string;
  departmentName?: string | null;
  canWrite: boolean;
}

export interface BoardPostListRow {
  id: number;
  boardId: number;
  boardName: string;
  title: string;
  author: BoardPersonRow;
  createdAt: string;
  commentCount: number;
  hasAttachment: boolean;
  summary: string;
  mustRead: boolean;
  pinned: boolean;
  url?: string;
  /** 첨부로만 맞은 검색 결과의 그 첨부(WP-3451). 이름만 맞으면 excerpt 는 null. */
  matchedAttachment?: { fileName: string; excerpt: string | null } | null;
}

/** 서버 PageResponse 그대로. */
export interface BoardPage {
  content: BoardPostListRow[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

export interface BoardPostDetailRow extends Omit<BoardPostListRow, 'summary' | 'matchedAttachment'> {
  body: string;
  mentions: unknown[];
  attachments: { fileId: number; name: string }[];
  updatedAt: string;
  edited: boolean;
  mustReadUntil?: string | null;
  confirmedAt?: string | null;
  canConfirm: boolean;
  aiDrafted: boolean;
}

export interface BoardDraftRow {
  id: number;
  boardName: string;
  title: string;
  reviewer: BoardPersonRow;
  url?: string;
}

/** 게시판 도구(board-tools)가 쓰는 메서드. 초안 게시·「확인」·조회수 메서드는 일부러 두지 않는다. */
export interface BoardToolClient extends CurrentUserClient, Pick<MemberToolClient, 'getMember' | 'searchMembers'> {
  /** GET /boards — 내가 읽을 수 있는 게시판. */
  listBoards(): Promise<BoardSummaryRow[]>;
  listBoardPosts(boardId: number, p: { q?: string; page: number; size: number }): Promise<BoardPage>;
  listRecentBoardPosts(p: { q?: string; page: number; size: number }): Promise<BoardPage>;
  listMustReadPosts(p: { page: number; size: number }): Promise<BoardPage>;
  getBoardPost(postId: number): Promise<BoardPostDetailRow>;
  createBoardPostDraft(boardId: number, body: { title: string; body: string; reviewer?: string }): Promise<BoardDraftRow>;
  /** POST /boards/{boardId}/posts — 옮긴 글 게시(WP-3447). authorId·createdAt 은 테넌트 관리자만 정할 수 있다(아니면 403). */
  createBoardPost(
    boardId: number,
    body: { title: string; body: string; authorId: number; createdAt: string; attachmentFileIds?: number[] },
  ): Promise<BoardPostDetailRow>;
}

export interface MemberToolClient {
  /** 행 배열만 — 담당자·멘션·참석자 해석처럼 한 건을 찾는 내부 용도(페이지 정보가 필요 없다). */
  searchMembers(params: MemberSearchParams): Promise<MemberRow[]>;
  /** search_members 도구용 — 전체 건수·다음 페이지 여부를 함께 돌려준다(WP-352). */
  searchMembersPage(params: MemberSearchParams): Promise<PageResult<MemberRow>>;
  /**
   * GET /members/{userId} — 구성원 단건(비활성·AI 포함, 다른 테넌트면 404). get_member 의 "me" 가 쓴다(WP-376) — 호출자 id 로 바로 읽어,
   * 짧은 username 이 부분일치 검색 첫 페이지 밖으로 밀려 "없음" 이 되는 일을 막는다.
   */
  getMember(userId: number): Promise<MemberRow>;
  getMemberContact(userId: number): Promise<unknown>;
  /**
   * GET /ai-agents/availability?usernames=a,b — 후보 AI 의 가용성(접속·런타임·자리·진행 중 작업 수·assignable/reason)을 한 번에 읽는다(WP-2247).
   * 응답 { agents, notFound } 를 그대로 돌려준다(숫자 userId 가 없다). 0명·51명 이상은 서버가 400.
   */
  getAgentAvailability(usernames: string[]): Promise<unknown>;
  /** 응답 래퍼 { items, nextCursor } 를 그대로 반환(가공은 핸들러). */
  listContacts(params: ContactListParams): Promise<unknown>;
  getExternalContact(externalId: number): Promise<unknown>;
  /**
   * GET /messaging/channels/{id}/members — 채널 멤버 전체(페이지 없음, 채널 멤버만 403). search_members 의 channelId 옵션이 쓴다(WP-355).
   * 행에는 숫자 userId 와 함께 username 이 있다(서버가 싣는다) — 뷰 가공(userId 제거)은 핸들러.
   */
  listChannelMembers(channelId: number): Promise<ChannelMemberRow[]>;
}

/** 채널 멤버 행(ChannelMemberResponse) — 핸들러가 읽는 필드만 고정한다. */
export interface ChannelMemberRow {
  userId: number;
  username: string;
  name: string;
  kind?: string;
  role?: string;
  [key: string]: unknown;
}

/** 연락처 대상(즐겨찾기·그룹 멤버) — MEMBER=user.id, EXTERNAL=contact_entry.id. 서버 FavoriteRequest/AddMemberRequest 와 1:1. */
export interface ContactTarget {
  targetType: 'MEMBER' | 'EXTERNAL';
  targetId: number;
}

/** 그룹 상세 멤버 행(UserGroupMemberSummary) — 뷰 가공(숫자 id → username/externalId)이 읽는 필드만 고정한다. */
export interface UserGroupMemberRow {
  targetType: 'MEMBER' | 'EXTERNAL';
  targetId: number;
  name: string;
  email?: string | null;
  title?: string | null;
  organization?: string | null;
  /** MEMBER 만(#839). EXTERNAL 은 null. */
  username?: string | null;
  /** 이 조직의 리더인지(WP-1327) — 조직도 조직의 MEMBER 만 참. */
  leader?: boolean;
}

/** 그룹 트리 노드·상세 공통 필드(UserGroupNode/UserGroupDetail). */
interface UserGroupRowBase {
  id: number;
  code?: string | null;
  name: string;
  parentId?: number | null;
  ownerId?: number | null;
  visibility: 'SHARED' | 'PERSONAL';
  sortOrder?: number;
}

/** 그룹 트리 노드(UserGroupNode). */
export interface UserGroupNodeRow extends UserGroupRowBase {
  children?: UserGroupNodeRow[];
}

/** 그룹 상세(UserGroupDetail) — 직속 멤버 포함. */
export interface UserGroupDetailRow extends UserGroupRowBase {
  members?: UserGroupMemberRow[];
}

/**
 * 연락처 부가 기능(#839) — 즐겨찾기·필터 facets·사용자 그룹. 권한은 서버가 강제한다(그룹: SHARED=user-group:manage,
 * PERSONAL=소유자).
 */
export interface ContactToolClient {
  /** GET /contacts/facets — { organizations, titles } 원형. */
  getContactFacets(): Promise<unknown>;
  /** POST/DELETE /contacts/favorites — 멱등. */
  addContactFavorite(target: ContactTarget): Promise<void>;
  removeContactFavorite(target: ContactTarget): Promise<void>;
  /** GET /user-groups — { shared, personal } 트리 원형. */
  listUserGroups(): Promise<{ shared?: UserGroupNodeRow[]; personal?: UserGroupNodeRow[] }>;
  getUserGroup(groupId: number): Promise<UserGroupDetailRow>;
  createUserGroup(body: {
    name: string;
    parentId?: number;
    visibility: 'SHARED' | 'PERSONAL';
    code?: string;
    sortOrder?: number;
  }): Promise<UserGroupDetailRow>;
  /** PATCH /user-groups/{id} — 부분 수정(생략=유지). 최상위 이동은 moveToRoot, 코드 비우기는 clearCode 플래그. */
  updateUserGroup(
    groupId: number,
    body: {
      name?: string;
      parentId?: number;
      moveToRoot?: boolean;
      code?: string;
      clearCode?: boolean;
      sortOrder?: number;
    },
  ): Promise<UserGroupDetailRow>;
  addUserGroupMember(groupId: number, target: ContactTarget): Promise<UserGroupDetailRow>;
  removeUserGroupMember(groupId: number, target: ContactTarget): Promise<void>;
  /**
   * POST /contacts/external — 외부 연락처 생성(owner=호출자). 이름+이메일이 겹치면 서버가 409 경고를 주고 force=true 면 강행한다(#790).
   * force 는 쿼리 파라미터이며 미지정/false 면 붙이지 않는다.
   */
  createExternalContact(body: ExternalContactBody, force?: boolean): Promise<unknown>;
  /** PATCH /contacts/external/{id} — 부분 수정(생략=유지, 빈 문자열=비우기). force 의미는 생성과 같다. */
  updateExternalContact(externalId: number, body: Partial<ExternalContactBody>, force?: boolean): Promise<unknown>;
}

/** 외부 연락처 본문 — 서버 ExternalContactRequest 와 1:1. */
export interface ExternalContactBody {
  name: string;
  email?: string;
  phone?: string;
  organization?: string;
  title?: string;
  notes?: string;
  visibility: 'SHARED' | 'PERSONAL';
}

export interface MessagingToolClient {
  /** GET /messaging/channels — 서버가 내 채널 전체를 한 번에 준다(페이지 없음 — 자르는 일은 핸들러). */
  listChannels(): Promise<unknown>;
  /** GET /messaging/channels/{id}/messages — 최신순 커서 페이지. cursor 는 이전 응답의 nextCursor(WP-352). */
  listChannelMessages(channelId: number, params: { limit: number; cursor?: string }): Promise<CursorPage<unknown>>;
  /**
   * parentMessageId 가 있으면 그 스레드에 답한다. body 는 첨부만 보낼 때 생략한다(서버가 본문도 첨부도 없으면 400).
   * attachments.fileIds 는 upload_file 로 스테이징한 파일(서버 공용 클레임이 검증), driveFileIds 는 연결할 드라이브 파일이다(WP-423).
   */
  addChannelMessage(channelId: number, body: string | undefined, parentMessageId?: number, attachments?: { fileIds?: number[]; driveFileIds?: number[] }): Promise<unknown>;
  /**
   * GET /messaging/messages/{id}/replies — 오래된 순 커서 페이지 원형(#850).
   * 래퍼를 벗기지 않는다: hasMore 를 버리면 긴 스레드의 최신 답글이 잘린 걸 모른 채 요약하게 된다.
   */
  getThreadReplies(messageId: number, params: { limit: number; cursor?: string }): Promise<ThreadReplyPage>;
  /** GET /messaging/channels/{id} — 나가기 전 공개 여부 확인용. */
  getChannel(channelId: number): Promise<{ id: number; name?: string; visibility?: string; kind?: string }>;
  /** POST /messaging/channels — 생성자가 OWNER 가 된다. 이름 중복은 409. */
  createChannel(body: { name: string; visibility: 'PUBLIC' | 'PRIVATE' }): Promise<unknown>;
  /** POST /messaging/dms — 같은 참여자 DM 이 있으면 그것을 돌려준다(find-or-create). */
  openDm(userIds: number[]): Promise<{ id: number; participants?: { name: string; [key: string]: unknown }[] }>;
  /** POST /messaging/channels/{id}/leave — 이미 비멤버면 no-op, OWNER 는 409. */
  leaveChannel(channelId: number): Promise<void>;
  /** POST /messaging/dms/{id}/hide — 내 DM 목록에서만 숨긴다(WP-1676). 멱등. 새 메시지·openDm 이면 다시 보인다. DM 이 아니면 400, 비멤버·없음은 404. */
  hideDm(channelId: number): Promise<void>;
  /**
   * POST /messaging/channels/{id}/members — MEMBER 로 추가(WP-349). 이미 멤버면 no-op(역할 유지, ON CONFLICT DO NOTHING).
   * 채널 OWNER·ADMIN 또는 시스템 ADMIN 만, DM 은 거부.
   */
  addChannelMember(channelId: number, userId: number): Promise<void>;
  /** POST /messaging/channels/{id}/join — 공개 채널만(비공개 403), 이미 멤버면 no-op(WP-355). */
  joinChannel(channelId: number): Promise<void>;
  /** POST /messaging/messages/{id}/reactions — 이미 눌렀으면 no-op(멱등), 채널 멤버만. emoji 1~32자(WP-355). 도구는 react 가 reacted 로 고른다(WP-421·WP-812). */
  addReaction(messageId: number, emoji: string): Promise<void>;
  /** DELETE /messaging/messages/{id}/reactions?emoji= — 누른 적 없으면 no-op(멱등)(WP-355). */
  removeReaction(messageId: number, emoji: string): Promise<void>;
  /**
   * PATCH /messaging/messages/{id} — 작성자만(403), 본문 4000자 이하. 저장된 메시지 행(MessageResponse) 원형을 돌려준다(WP-355).
   * keepFileIds(WP-1679): 남길 첨부 fileId — 지금 붙은 첨부의 부분집합이어야 하고(아니면 400) 나머지 첨부는 빠진다. undefined 면 첨부 그대로.
   */
  updateChannelMessage(messageId: number, body: string, keepFileIds?: number[]): Promise<unknown>;
  /** POST /messaging/channels/{id}/read — 채널 멤버만. 읽음 위치를 max(기존, uptoMessageId) 로 올린다(WP-355). */
  markChannelRead(channelId: number, uptoMessageId: number): Promise<void>;
  /** GET /messaging/channels/discover — 공개·비아카이브 채널을 이름·키워드로 검색한 배열(비배열 응답은 빈 배열). */
  discoverChannels(q: string): Promise<unknown[]>;
}

export interface DriveToolClient {
  listDriveSpaces(): Promise<unknown>;
  /**
   * 응답 { folders, files } 원형 — 파일 행 식별자 가공은 toDriveItemsView(핸들러). page 를 주면 서버가 폴더 먼저·파일 다음 순서에서
   * offset 부터 limit 개만 돌려주고(WP-352), 생략하면 전체다.
   */
  listDriveItems(spaceId: number, parentId?: number, page?: { limit: number; offset: number }): Promise<unknown>;
  /** GET /drive/spaces/{id}/search — 서버가 폴더·파일 각각 최대 200건으로 자른다(상한을 알리는 일은 핸들러). */
  searchDrive(spaceId: number, q: string): Promise<unknown>;
  /** GET /drive/locations?fileId= — 드라이브 파일이 있는 공간·폴더(folderId null=공간 루트). 삭제 확인 카드가 이름을 찾는다(WP-3638). */
  getDriveFileLocation(driveFileId: number): Promise<{ spaceId: number; folderId: number | null }>;
  /** GET /drive/folders/{id}/path — 루트→대상 순의 조상 경로(마지막이 그 폴더). 삭제 확인 카드가 이름을 읽는다(WP-3638). */
  getDriveFolderPath(folderId: number): Promise<{ id: number; name: string }[]>;
  /** GET /drive/files/{id}/summary — { summary, status, reason } 원형(#850). */
  getDriveFileSummary(driveFileId: number): Promise<unknown>;
  /** GET /drive/search — 추출 텍스트 내용 검색. 응답 { hits, semantic } 원형(hit 의 core fileId 제거는 핸들러). */
  searchDriveContent(params: { q: string; spaceId?: number; limit: number }): Promise<DriveContentSearchResult>;
  /** GET /drive/spaces/{id}/trash — 휴지통 루트 항목(래퍼 { items } 를 벗긴 배열). */
  listDriveTrash(spaceId: number): Promise<DriveTrashRow[]>;
  /** POST /drive/files|folders/{id}/restore — 같은 삭제 묶음이 함께 복원된다. */
  restoreDriveFile(driveFileId: number): Promise<void>;
  restoreDriveFolder(folderId: number): Promise<void>;
  /** POST /drive/spaces/{id}/folders — parentId null=스페이스 루트. 같은 위치에 같은 이름이 있으면 서버가 409. 생성된 폴더 반환. */
  createDriveFolder(spaceId: number, parentId: number | null, name: string): Promise<unknown>;
  /** PATCH /drive/folders/{id} — 이름 변경. 변경된 폴더 반환. */
  renameDriveFolder(folderId: number, name: string): Promise<unknown>;
  /**
   * PATCH /drive/folders/{id}/move — targetParentId null=스페이스 루트, 자신·하위로는 거부. targetSpaceId 생략이면 같은 공간(204 → null),
   * 다른 공간이면 양쪽 EDITOR 가 필요하고 끊긴 공유 링크 수를 돌려준다(WP-3319).
   */
  moveDriveFolder(folderId: number, targetParentId: number | null, targetSpaceId?: number): Promise<DriveMoveResult | null>;
  /** PATCH /drive/files/{id}/move — targetFolderId null=스페이스 루트. 같은 이름 충돌이면 409. 공간·반환 규칙은 moveDriveFolder 와 같다. */
  moveDriveFile(driveFileId: number, targetFolderId: number | null, targetSpaceId?: number): Promise<DriveMoveResult | null>;
  /** PATCH /drive/files/{id} — 파일 이름 변경(WP-335). 같은 폴더에 같은 이름의 활성 파일이 있으면 409. 변경된 파일 행 반환. */
  renameDriveFile(driveFileId: number, name: string): Promise<unknown>;
  /** POST /drive/files/{id}/copy — targetFolderId(null=루트)로 복사, targetSpaceId 생략이면 같은 공간. 같은 이름이 있으면 409. 새 파일 행 반환. */
  copyDriveFile(driveFileId: number, targetFolderId: number | null, targetSpaceId?: number): Promise<unknown>;
  /** POST /drive/folders/{id}/copy — 폴더와 하위 전부를 targetParentId(null=루트) 밑으로 복사, targetSpaceId 생략이면 같은 공간. 새 폴더 행 반환. */
  copyDriveFolder(folderId: number, targetParentId: number | null, targetSpaceId?: number): Promise<unknown>;
  /** GET /drive/files/{id}/versions — 최신 버전이 먼저 온다(version_no DESC). read_file 의 이미지 크기 확인과 같은 호출. */
  listDriveFileVersions(driveFileId: number): Promise<DriveFileVersionRow[]>;
  /** GET /drive/files/{id}/backlinks — 파일을 링크한 이슈·메시지 중 호출자가 볼 수 있는 것만. */
  listDriveFileBacklinks(driveFileId: number): Promise<DriveBacklinkRow[]>;
  /** POST /drive/spaces/{id}[/folders/{folderId}]/import-attachment — 이슈·채팅 첨부(core file id)를 드라이브 파일로 가져온다. 생성된 파일 행 반환. */
  importAttachmentToDrive(spaceId: number, folderId: number | null, fileId: number): Promise<unknown>;
  /**
   * POST /mail/attachments/{id}/save-to-drive — 내 메일 첨부를 드라이브 파일로 저장한다(WP-1400). folderId 가 null 이면 공간 루트.
   * 메일 첨부는 core file 행이 없어 import-attachment 를 쓸 수 없다. 같은 이름이 있으면 409. 생성된 파일 행 반환.
   */
  saveMailAttachmentToDrive(mailAttachmentId: number, spaceId: number, folderId: number | null): Promise<unknown>;
  /**
   * POST /drive/files/{id}/download-link — VIEWER 이상. 로그인 없이 한 번만 받을 수 있는 10분짜리 서명 링크를 만든다(WP-369).
   * 공개 GET 은 전송 전에 링크를 소비하고 Range 를 무시한다 — 끊기면 새 링크가 필요하다.
   */
  createDriveDownloadLink(driveFileId: number): Promise<DriveDownloadLink>;
  /**
   * POST /drive/spaces/{id}/upload-link — EDITOR 이상, folderId null=루트(폴더는 같은 공간). 한 번만 쓸 수 있는 10분짜리 PUT 링크(WP-369).
   * name 은 서버가 정리해 링크에 묶는다(응답 name 이 실제 저장 이름). 같은 이름이 있으면 PUT 이 새 버전을 만든다.
   */
  createDriveUploadLink(spaceId: number, folderId: number | null, name: string): Promise<DriveUploadLink>;
  /**
   * POST /drive/spaces/{id}/files/text — EDITOR 이상. content(UTF-8, 10MB 이하)로 텍스트 파일을 만든다(WP-369).
   * MIME 은 서버가 이름으로 정한다(md·csv·json·html·svg·xml 등 확장자대로, 그 밖은 text/plain — WP-1323). 같은 이름이 있으면 새 버전 — 그때는 updateDriveTextFile 과 같은 규칙(텍스트가
   * 아니거나 읽은 텍스트가 원문과 다르면 409, MIME 은 확장자 표 → 지금 형식 순)이다. DriveFileResponse 원형 반환.
   */
  createDriveTextFile(spaceId: number, folderId: number | null, name: string, content: string): Promise<unknown>;
  /**
   * POST /drive/files/{id}/text — EDITOR 이상. 기존 드라이브 파일에 content 로 새 버전을 올린다(WP-369 Task 3). 200, DriveFileResponse 원형
   * (id·이름·폴더 그대로, versionCount+1). 현재 버전이 텍스트가 아니면(pdf·docx 등), 또는 원본을 글자로 읽을 수 없으면(원본 없음·10MB 초과·UTF-8 아님 — WP-1339)
   * 서버가 409(업로드 링크로 올리라는 안내). mimeType 은 보내지 않는다 — 서버가 지금 형식을 유지한다(xml 계열과 octet-stream 만 이름의 확장자로 다시 정한다).
   */
  updateDriveTextFile(driveFileId: number, content: string): Promise<unknown>;
  /**
   * POST /drive/files/{id}/upload-link — EDITOR 이상, 본문 없음. 그 파일에 묶인 일회용 10분 PUT 링크(201, 업로드 링크와 같은 모양).
   * PUT 은 이름 검색 없이 그 파일의 새 버전이 되고, 이름·폴더는 그대로다(발급 뒤 이름이 바뀌어도 같은 파일).
   */
  createDriveVersionUploadLink(driveFileId: number): Promise<DriveUploadLink>;
  /**
   * GET /drive/recent — 내가 최근 열거나 올린 파일(최근 순, WP-1699). limit 은 서버 1~50(생략하면 50), cursor 는 앞 응답의 nextCursor.
   * 둘 다 있을 때만 쿼리에 싣는다. 응답 { items, nextCursor } 원형(행 가공은 toDriveRecentView).
   */
  listRecentDriveFiles(params: { limit?: number; cursor?: string }): Promise<CursorPage<DriveRecentFileRow>>;
  /** GET /drive/starred — 내 별표 항목(별표한 순, 한 쪽 50건 고정 — 서버에 limit 이 없다, WP-1698). cursor 는 앞 응답의 nextCursor. */
  listStarredDriveItems(cursor?: string): Promise<CursorPage<DriveStarredItemRow>>;
  /** PUT /drive/stars 본문 {kind, id} — 별표 넣기(멱등, 204). 볼 수 없거나 없는 항목·kind 와 어긋난 id 는 404. */
  starDriveItem(target: DriveStarTarget): Promise<void>;
  /** DELETE /drive/stars 본문 {kind, id} — 내 별표만 지운다(멱등, 204 — 별표가 없거나 볼 수 없어도 조용히 끝난다). */
  unstarDriveItem(target: DriveStarTarget): Promise<void>;
}

/** 별표 대상(WP-1698 서버 계약 DriveStarRequest). id 는 kind 가 FILE 이면 드라이브 파일 id, FOLDER 면 폴더 id. */
export interface DriveStarTarget {
  kind: 'FILE' | 'FOLDER';
  id: number;
}

/** 「최근」 한 줄(WP-1699 서버 계약 DriveRecentFileResponse). fileId 는 core file id 라 도구 응답에 내보내지 않는다(#840). */
export interface DriveRecentFileRow {
  driveFileId: number;
  fileId: number;
  name: string;
  folderId: number | null;
  folderPath: { id: number; name: string }[] | null;
  lastAction: string;
  lastAt: string | null;
  starred: boolean;
  [key: string]: unknown;
}

/** 「별표」 한 줄(WP-1698 서버 계약 DriveStarredItemResponse). 파일에만·폴더에만 있는 값은 다른 쪽에서 null 이다. */
export interface DriveStarredItemRow {
  kind: 'FILE' | 'FOLDER';
  id: number;
  name: string;
  fileId: number | null;
  path: string | null;
  updatedAt: string | null;
  starredAt: string | null;
  [key: string]: unknown;
}

/**
 * 스테이징 파일(WP-421) — 이슈·메시지·노트 쓰기 도구의 fileIds 에 넘길 임시 첨부를 먼저 올려 둔다. 어느 도메인에 붙일지는 클레임(fileIds) 때
 * 그 도메인이 자기 권한으로 정하므로 여기서는 인증만 필요하다. 24시간(expiresAt) 안에 붙이지 않으면 서버 만료 정리가 지운다.
 */
export interface FileToolClient {
  /** POST /staged-files/text — 201. UTF-8 텍스트로 저장(MIME 은 서버가 이름으로: md·txt·csv·json 등 — html·svg·xml 은 text/plain, WP-1323). StagedFileResponse 원형. */
  createStagedTextFile(name: string, content: string): Promise<StagedFile>;
  /** POST /staged-files/upload-link — 201. 10분짜리 일회용 PUT 링크(평문 토큰은 이 응답에서만). StagedUploadLinkResponse 원형. */
  createStagedUploadLink(name: string): Promise<StagedUploadLink>;
  /**
   * POST /staged-files/copy — 201(WP-1705). 읽을 수 있는 첨부(이슈 첨부·본문 이미지, 이슈 챗 첨부, 드라이브 파일)를 서버 안에서 복사해 스테이징한다.
   * 읽기 권한은 source 의 도메인이 보고(없으면 404/403), 25MB 를 넘거나 필드가 틀리면 400. name 을 주지 않으면 원본 이름. StagedFileResponse 원형.
   */
  copyToStagedFile(req: StagedCopyRequest): Promise<StagedFile>;
}

/** 스테이징 복사 출처(WP-1705) — read_file 의 source 중 서버가 복사를 지원하는 셋. */
export type StagedCopySourceName = (typeof STAGED_COPY_SOURCES)[number];

/**
 * 스테이징 복사 요청(WP-1705 서버 계약 CopyStagedFileRequest). source 별 필수: issue → issueKey·attachmentId,
 * issue_chat → issueKey·messageId·attachmentId, drive → driveFileId. 쓰지 않는 필드는 보내지 않는다.
 */
export interface StagedCopyRequest {
  source: StagedCopySourceName;
  issueKey?: string;
  messageId?: number;
  attachmentId?: number;
  driveFileId?: number;
  name?: string;
}

/** 스테이징 파일 응답(WP-421 서버 계약 StagedFileResponse) — 텍스트 만들기와 링크 PUT 이 같은 모양으로 준다. */
export interface StagedFile {
  fileId: number;
  name: string;
  sizeBytes: number;
  mimeType: string;
  expiresAt: string;
}

/** 스테이징 업로드 링크 응답(WP-421 서버 계약 StagedUploadLinkResponse). maxBytes 는 일률 25MB(목적지 상한은 클레임에서 다시 본다). */
export interface StagedUploadLink {
  url: string;
  method: 'PUT';
  expiresAt: string;
  maxBytes: number;
  name: string;
  singleUse: boolean;
}

/** 다운로드 링크 발급 응답(WP-369 서버 계약). 사용자 id 는 없다. */
export interface DriveDownloadLink {
  url: string;
  expiresAt: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  singleUse: boolean;
}

/** 업로드 링크 발급 응답(WP-369 서버 계약). maxBytes 는 이름의 범주 상한과 25MB 중 작은 값, name 은 서버가 정리한 실제 저장 이름. */
export interface DriveUploadLink {
  url: string;
  method: 'PUT';
  expiresAt: string;
  maxBytes: number;
  name: string;
  singleUse: boolean;
}

/**
 * 추출 텍스트 구간 읽기 응답(WP-242 서버 계약 ExtractedTextSlice) — 이슈 첨부·드라이브 파일(WP-346)·챗 첨부가 같은 모양이다.
 * status 가 READY 가 아니면 text·totalChars·nextOffset 은 null 이고 reasonCode·reason 만 채운다.
 * fileId 는 core file.id 다 — 드라이브 표면에는 내보내지 않는다(#840, 핸들러가 driveFileId 로 바꾼다).
 */
export type ExtractionStatus = 'PENDING' | 'READY' | 'SKIPPED' | 'FAILED' | 'NONE';
export interface ExtractedTextSlice {
  fileId: number;
  status: ExtractionStatus;
  offset: number;
  totalChars: number | null;
  /** 서버가 null 을 줄 수 있다 — 소비자는 false 로 취급한다. */
  truncated: boolean | null;
  nextOffset: number | null;
  text: string | null;
  /** SKIPPED·FAILED 사유 코드(ExtractionReasons.Code). 이미지는 'IMAGE', 글자 없는 PDF 는 'SCANNED_PDF'. */
  reasonCode: string | null;
  reason: string | null;
  /** PDF 전체 쪽수(WP-250) — PDF 가 아니거나 아직 모르면(이전 추출 행) null. 응답에 없을 수도 있어 선택 필드다. */
  pageCount?: number | null;
}

/** 구간 읽기 범위 — 생략한 값은 쿼리에 싣지 않아 서버 기본값(offset 0, limit 32000)을 따른다. */
export interface TextRange {
  offset?: number;
  limit?: number;
}

/** 파일 원본 바이트 + 응답 Content-Type(파라미터 포함 원문 — 비교 전에 잘라 쓴다). */
export interface FileBytes {
  data: Uint8Array;
  mimeType: string;
  /** PDF 페이지 이미지(/view, WP-250)일 때 서버가 X-Page-Count 로 알려 준 전체 쪽수 — 원본·이미지 변환본에는 없다. */
  pageCount?: number;
}

/** 드라이브 파일 버전 행(DriveFileVersionResponse) — 현재 버전 크기로 이미지 크기 상한을 내려받기 전에 확인한다. */
export interface DriveFileVersionRow {
  versionNo: number;
  sizeBytes: number;
  current: boolean;
  [key: string]: unknown;
}

/** 드라이브 파일 백링크 행(BacklinkResponse) — sourceType 은 ISSUE·MESSAGE 등. */
export interface DriveBacklinkRow {
  sourceType: string;
  label: string;
  deepLink: string;
  [key: string]: unknown;
}

/**
 * 첨부·파일 내용 읽기(WP-346) — read_file 이 쓴다. 텍스트는 서버가 추출해 둔 구간을 읽고, 이미지는 서버 변환본(/view, WP-250)을 받는다
 * (이미지 블록으로 모델에 넘기려고 — 메일 첨부도 같다, WP-388). 권한은 서버가 강제한다(이슈: 프로젝트 멤버, 드라이브: 스페이스 VIEWER).
 */
export interface AttachmentToolClient {
  /** GET /projects/{key}/issues/{n}/attachments/{fileId}/text. */
  readIssueAttachmentText(issueKey: string, fileId: number, range: TextRange): Promise<ExtractedTextSlice>;
  /** GET /drive/files/{id}/text. */
  readDriveFileText(driveFileId: number, range: TextRange): Promise<ExtractedTextSlice>;
  /** GET /wiki/pages/{pageId}/attachments/{fileId}/text(WP-358) — 공간 VIEWER 이상, 비멤버는 404. */
  readWikiAttachmentText(pageId: number, fileId: number, range: TextRange): Promise<ExtractedTextSlice>;
  /** GET /messaging/channels/{id}/messages/{msgId}/attachments/{fileId}/text(WP-358) — 채널 멤버만(비멤버 403). */
  readMessageAttachmentText(channelId: number, messageId: number, fileId: number, range: TextRange): Promise<ExtractedTextSlice>;
  /** GET /board-posts/{postId}/attachments/{fileId}/text(WP-3450) — 게시판을 읽을 수 있어야 한다(아니면 403, 그 글의 첨부가 아니면 404). */
  readBoardAttachmentText(postId: number, fileId: number, range: TextRange): Promise<ExtractedTextSlice>;
  /** GET /mail/attachments/{attachmentId}/text(WP-358) — 본인 소유 첨부만(아니면 404). 응답 fileId 는 요청한 attachmentId 다. 첫 호출은 PENDING. */
  readMailAttachmentText(attachmentId: number, range: TextRange): Promise<ExtractedTextSlice>;
  /** 이슈 챗 첨부 텍스트(WP-373) — 스레드 id 는 이슈 키로 구한다. GET /chat/threads/{id}/attachments/{fileId}/text. */
  readIssueChatAttachmentText(issueKey: string, messageId: number, fileId: number, range: TextRange): Promise<ExtractedTextSlice>;
  // ── 모델 입력용 이미지(WP-250) — GET …/view. page(1부터)는 PDF 쪽이고 쿼리로, 없으면 이미지 변환본(HEIC·큰 이미지 등).
  //    서버 4xx·5xx 는 한국어 사유가 message 에 실린 오류로 던진다(예: 범위 밖 쪽 400, 손상 422, 렌더 실패 503).
  /** GET /projects/{key}/issues/{n}/attachments/{fileId}/view[?page=N]. */
  viewIssueAttachment(issueKey: string, fileId: number, page?: number): Promise<FileBytes>;
  /** GET /drive/files/{id}/view[?page=N]. */
  viewDriveFile(driveFileId: number, page?: number): Promise<FileBytes>;
  /** GET /wiki/pages/{pageId}/attachments/{fileId}/view[?page=N]. */
  viewWikiAttachment(pageId: number, fileId: number, page?: number): Promise<FileBytes>;
  /** GET /messaging/channels/{id}/messages/{msgId}/attachments/{fileId}/view[?page=N]. */
  viewMessageAttachment(channelId: number, messageId: number, fileId: number, page?: number): Promise<FileBytes>;
  /** GET /board-posts/{postId}/attachments/{fileId}/view[?page=N](WP-3450). */
  viewBoardAttachment(postId: number, fileId: number, page?: number): Promise<FileBytes>;
  /** 이슈 챗 첨부(WP-373) — 스레드 id 는 이슈 키로 구한다. GET /chat/threads/{id}/attachments/{fileId}/view[?page=N]. */
  viewIssueChatAttachment(issueKey: string, fileId: number, page?: number): Promise<FileBytes>;
  /** 메일 첨부(WP-388) — 본인 소유만(아니면 404). 서버가 요청마다 원본을 받아 그린다. GET /mail/attachments/{attachmentId}/view[?page=N]. */
  viewMailAttachment(attachmentId: number, page?: number): Promise<FileBytes>;
}

/** 휴지통 항목 — type 에 따라 id 가 drive_file.id(FILE) 또는 폴더 id(FOLDER)다. 뷰가 이름을 나눠 붙이므로 그 필드를 고정한다. */
export interface DriveTrashRow {
  type: 'FILE' | 'FOLDER';
  id: number;
  [key: string]: unknown;
}

/** 스레드 답글 한 페이지 — 핸들러가 nextCursor 를 따라 모으고 행을 줄이므로 그 필드만 고정한다. */
export interface ThreadReplyPage {
  items: Record<string, unknown>[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** 드라이브 내용 검색 응답 — hit 의 core fileId 를 핸들러가 지우므로 그 필드를 타입으로 고정한다(#840). */
export interface DriveContentSearchResult {
  hits: { fileId: number; [key: string]: unknown }[];
  [key: string]: unknown;
}

/** 다른 공간으로 이동한 결과(WP-3319) — 이동하면서 끊긴 외부·사내 공유 링크 수. */
export interface DriveMoveResult {
  revokedExternalLinks: number;
  revokedInternalLinks: number;
}

/** 알림 행(GET /notifications) — 뷰 가공(숫자 id 제거·이슈키 조립)이 읽는 필드만 고정한다. */
export interface NotificationRow {
  id: number;
  read: boolean;
  actorId?: number | null;
  issueId?: number | null;
  commentId?: number | null;
  projectKey?: string | null;
  issueNumber?: number | null;
  [key: string]: unknown;
}

/**
 * 알림 목록의 keyset 커서(WP-2390) — 직전 페이지 마지막 행의 (정렬 시각, id) — 인박스는 createdAt, 보관함은 archivedAt.
 * 서버가 이 값 뒤부터 읽어, 페이지 사이에 새 알림이 끼어도 같은 행을 다시 주거나 건너뛰지 않는다.
 * at 은 서버가 준 마이크로초 문자열을 그대로 되돌려 보낸다(밀리초로 자르면 같은 행이 다시 걸린다).
 */
export interface NotificationPageCursor {
  at: string;
  id: number;
}

/** 알림 도구 — 호출자 본인의 알림만 다룬다(서버가 recipientId=callerId 로 격리). */
export interface NotificationToolClient {
  /** 최신순 페이지. cursor(필요하면 offset 병기)로 이어 읽는다(서버에 안 읽음 필터가 없어 unreadOnly 는 핸들러가 넘겨 가며 모은다). */
  listNotifications(params: { limit: number; offset: number; cursor?: NotificationPageCursor }): Promise<NotificationRow[]>;
  /** 보관함 목록(WP-1690) — 최근 보관순. 행 모양은 listNotifications 와 같다. */
  listArchivedNotifications(params: { limit: number; offset: number; cursor?: NotificationPageCursor }): Promise<NotificationRow[]>;
  countUnreadNotifications(): Promise<number>;
  /** 멱등 — 이미 읽었거나 남의 알림이면 서버가 0행 처리한다. */
  markNotificationRead(notificationId: number): Promise<void>;
  /** 한 이슈의 내 알림을 모두 읽음으로(WP-720). */
  markIssueNotificationsRead(issueKey: string): Promise<void>;
  markAllNotificationsRead(): Promise<void>;
  /** 내 읽은 알림을 모두 보관한다(WP-1689) — 실제로 보관된 알림 id 목록. 안 읽은 알림은 그대로 둔다. */
  archiveReadNotifications(): Promise<number[]>;
}

/**
 * 홈 개요(get_home_overview, WP-357)가 읽는 서버 엔드포인트 — 모두 읽기 전용이고 AI 를 새로 호출하지 않는다(저장된 값·집계).
 * 원형을 그대로 돌려주고 뷰 가공(숫자 ID 제거·이름 바꾸기)은 핸들러가 한다.
 */
export interface HomeToolClient {
  /** GET /me/activity — { items, nextCursor }. 내가 담당·워치하는 이슈의 생성(CREATED, id 음수 — WP-3531)과 최근 이력. size 는 서버가 1..50 으로 자른다. */
  getHomeActivity(params: { cursor?: string; size: number }): Promise<unknown>;
  /** GET /me/priority-items — 저장된 AI 우선순위 배치 결과(점수 내림차순) 의 items 배열. */
  getPriorityItems(): Promise<unknown>;
  /** GET /me/mail-summary — { unreadCount, needsReplyCount, classificationActive, recent }. recent 는 안 읽은 메일 최대 5건. */
  getHomeMailSummary(): Promise<unknown>;
  /** GET /me/messaging-summary — { unreadConversationCount, needsReplyCount, aiAttentionCount, attentionCount, recent }. recent 는 최대 5건. */
  getMessagingSummary(): Promise<unknown>;
  /** GET /messaging/threads/inbox — { items:[{rootMessage, channelName, lastReplyAt}], nextCursor, hasMore }(keyset). */
  getThreadInbox(params: { cursor?: string; limit: number }): Promise<unknown>;
}

/** 사이클 결과 응답(CycleReviewResponse, WP-2503) — 핸들러가 읽는 필드만 적는다(나머지는 무시). */
export interface CycleReviewPerson { username?: string; name?: string }
export interface CycleReviewItem {
  key: string;
  title?: string;
  status?: string;
  statusName?: string;
  closedAt?: string | null;
  assignees?: CycleReviewPerson[];
  parent?: { number?: number; title?: string | null; projectKey?: string; hidden?: boolean } | null;
  outcome?: string | null;
  targetCycle?: { name: string } | null;
}
export interface CycleReview {
  cycle: { name: string; status?: string; startDate?: string | null; endDate?: string | null; completedAt?: string | null };
  ended: boolean;
  cutoff?: string | null;
  summary: { total: number; completed: number; rest: number; notCarried: number; carriedTo: { cycle: { name: string }; count: number }[] };
  completed: CycleReviewItem[];
  rest: CycleReviewItem[];
}

export interface ProjectToolClient extends ProjectMetaClient, IssueRelationTypeClient {
  /** GET /projects/{key}/cycles/{id}/review — 사이클 결과(완료·이월·남은) 한 번에(WP-2503). */
  getCycleReview(projectKey: string, cycleId: number): Promise<CycleReview>;
  /** GET /projects — Spring 페이지를 PageResult 로 벗긴다(WP-352). */
  listProjects(page: number, size: number): Promise<PageResult<unknown>>;
  getProject(projectKey: string): Promise<Record<string, unknown>>;
  /** PATCH /projects/{key} — 부분 수정(#858). 생략(undefined) 필드는 유지, 설명 비우기는 clearDescription. */
  updateProject(
    projectKey: string,
    body: { name?: string; description?: string; clearDescription?: boolean },
  ): Promise<unknown>;
  /** GET /me/issues — { items, nextCursor, hasMore } 를 그대로 돌려준다(WP-352, 가공은 핸들러). */
  listIssues(query: IssueListQuery): Promise<CursorPage<IssueRow>>;
  /** POST /projects/{key}/issues/export/drive — 필터에 맞는 이슈를 내 드라이브 「내보낸 파일」에 저장한다(WP-2315). 저장 결과 JSON 을 그대로 돌려준다. */
  exportIssuesToDrive(projectKey: string, query: IssueListQuery): Promise<Record<string, unknown>>;
  /** POST /projects — 생성자가 OWNER 가 된다(WP-349). key 중복·지원하지 않는 유형은 409. */
  createProject(body: CreateProjectBody): Promise<unknown>;
  /** POST /projects/{key}/members — 프로젝트 OWNER 만(WP-349). 이미 멤버·비활성·개인 프로젝트에 사람 추가는 409. */
  addProjectMember(
    projectKey: string,
    body: { userId: number; role: 'OWNER' | 'MEMBER' | 'VIEWER' },
  ): Promise<{ userId: number; username: string; name?: string; role?: string; [key: string]: unknown }>;
  /** POST /projects/{key}/{labels|milestones|cycles} — 라벨·마일스톤·사이클 생성(WP-356). 이름 중복은 409. */
  createProjectMeta(projectKey: string, kind: ProjectMetaKind, body: Record<string, unknown>): Promise<unknown>;
  /** PATCH /projects/{key}/{kind}/{id} — 서버는 본문 전체로 덮어쓴다(생략=비움). 병합은 핸들러가 한다(WP-356). */
  updateProjectMeta(projectKey: string, kind: ProjectMetaKind, id: number, body: Record<string, unknown>): Promise<unknown>;
  /** POST /projects/{key}/versions/{id}/release — 버전 출시(WP-1005). 출시일은 본문 > 기존 출시 예정일 > 오늘 순. OWNER(project:manage)·ADMIN 또는 version:manage 멤버. */
  releaseProjectVersion(projectKey: string, id: number): Promise<unknown>;
  /** POST /projects/{key}/versions/{id}/unrelease — 출시 취소(WP-1005). 출시일은 남는다. 권한은 출시와 같다. */
  unreleaseProjectVersion(projectKey: string, id: number): Promise<unknown>;
}

/** 프로젝트 메타 종류(WP-356, 버전 WP-1005) — create_project_meta·update_project_meta 의 kind. */
export type ProjectMetaKind = 'label' | 'milestone' | 'cycle' | 'version';

/** 프로젝트 생성 요청 본문 — 서버 CreateProjectRequest 와 1:1(key 는 PERSONAL 이면 서버가 무시하고 자동 생성). */
export interface CreateProjectBody {
  key: string;
  name: string;
  description?: string;
  type?: string;
  /** WP-2975: 설정을 복사해 올 원본 프로젝트 키. 없으면 빈 프로젝트로 만든다. */
  sourceKey?: string;
  /** WP-2975: 가져올 설정 — sourceKey 가 있고 이것이 없으면 서버가 8가지 모두 복사한다. */
  copyItems?: ProjectCopyItem[];
}

/** 원본 프로젝트에서 가져올 수 있는 설정 8가지(WP-2975) — 서버 ProjectCopyItem enum 과 같다. 목록은 이 상수 한 곳이고 타입은 여기서 뽑는다. */
export const PROJECT_COPY_ITEMS = ['STATUSES', 'ISSUE_TYPES', 'LABELS', 'COMPONENTS', 'FIELDS', 'TEMPLATES', 'MEMBERS', 'WORKFLOWS'] as const;
export type ProjectCopyItem = (typeof PROJECT_COPY_ITEMS)[number];

// ── 워크플로우(WP-1988) ──

/** 워크플로우에 나오는 사람 — 서버 WorkflowActor. 도구 응답에는 숫자 id 를 싣지 않고 {username, name} 만 쓴다(id 는 이동 때 담당 지정 해석용). */
export interface WorkflowUserRow {
  id?: number;
  username: string;
  name?: string;
}

/** YAML 검증 문제 한 건 — 서버 WorkflowProblem. line·column 은 YAML 위치. */
export interface WorkflowProblemRow {
  severity: 'ERROR' | 'WARNING';
  code: string;
  message: string;
  line: number;
  column: number;
  nodeKey: string | null;
}

/** GET /issues/{id}/workflow — 이슈의 워크플로우 진행 상태(현재 노드·선택 가능한 결과·지나온 길). 실행이 없으면 runId 등이 null. */
export interface IssueWorkflowViewRow {
  runId: number | null;
  status: string | null;
  /** 이동 때 expectedRevision 으로 되돌려 보내는 낙관적 잠금 값. */
  revision: number;
  workflowId: number | null;
  versionNo: number | null;
  currentNode: {
    key: string;
    name: string;
    type: string;
    roleKey: string | null;
    assignees: WorkflowUserRow[];
    enteredAt: string;
    nodeRunStatus: string;
    instructions: string | null;
    /** 지금 방문이 BLOCKED·FAILED 일 때 멈춘 까닭(WP-2246) — 아니면 null. 옛 서버엔 없을 수 있다. */
    suspendReason?: {
      rule: 'UNRESPONSIVE' | 'BLOCKED' | 'FAILED' | 'VISIT_LIMIT';
      message: string | null;
      /** WP-3035: 반응 없음(UNRESPONSIVE) 멈춤의 세부 까닭 — 멈춤 이벤트의 판정 규칙(PICKUP·SILENCE·OFFLINE 등, OFFLINE 은 담당 AI 가 2시간 넘게 접속하지 않음). 반응 없음이 아니거나 기록이 없으면 null. 옛 서버엔 없을 수 있다. */
      cause?: string | null;
    } | null;
    /** WP-2401: 담당 AI 계정 사용 한도 대기 — 아니면 null. 옛 서버엔 없을 수 있다. */
    limitWait?: { agentNames: string[]; resetsAt: string | null } | null;
    /** WP-2266: 이 노드로 넘겨받은 의견 — 앞 노드가 일반 이동에 남긴 댓글. 없으면 null(옛 서버엔 칸이 없을 수 있다). */
    handoff?: {
      fromNodeKey: string;
      fromNodeName: string | null;
      by: WorkflowUserRow | null;
      at: string;
      commentId: number;
      comment: string;
      /** 의견 본문의 멘션 — <@id> 를 이름으로 풀 때 쓴다. 옛 서버엔 없을 수 있다. */
      mentions?: { id: number; name: string; kind: string }[];
    } | null;
    /** WP-2266: 지금 노드의 대기 질문 속 멘션 — 질문의 <@id> 를 이름으로 풀 때 쓴다. 옛 서버엔 없을 수 있다. */
    questionMentions?: { id: number; name: string; kind: string }[];
  } | null;
  outcomes: {
    key: string;
    /** 표시 이름(WP-2158) — 서버가 풀어 준 값(비지 않음). 이동에는 key 를 쓴다. */
    name: string;
    toNode: string;
    /** options: 선택(choice) 출력의 고를 항목 — 선택 출력이 아니면 null(WP-2181) */
    requiredOutputs: { key: string; name: string; type: string; options?: string[] | null }[];
    /** 필수가 아닌 선택(choice) 출력과 그 항목 — 낸다면 이 중 하나여야 한다. 질문 결과는 빈 목록(WP-2181). 옛 서버엔 없을 수 있다. */
    choiceOutputs?: { key: string; name: string; options: string[] }[];
    requireComment: boolean;
    assignTo: string | null;
    candidateAssignees: WorkflowUserRow[];
    assigneeRequired: boolean | null;
  }[];
  path: { key: string; name: string; outcome: string | null; outcomeName: string | null; actor: WorkflowUserRow | null; enteredAt: string; leftAt: string | null }[];
  remainingNodeKeys: string[];
  context: Record<string, unknown>;
}

/** GET /projects/{id}/workflows 한 행. */
export interface WorkflowSummaryRow {
  id: number;
  name: string;
  enabled: boolean;
  activeVersionNo: number | null;
  /** 초안이 게시본과 달라졌는지. */
  draftChanged: boolean;
  /** 활성 게시본에 수동 시작 트리거가 있는지(WP-2182). 옛 서버는 칸이 없다. */
  manualStart?: boolean;
  /** 활성 게시본에 담당 지정 트리거가 있는지(WP-2182). 옛 서버는 칸이 없다. */
  assignedStart?: boolean;
}

/** GET /workflows/{id} — 활성 버전 요약과 초안 YAML·초안 문제. */
export interface WorkflowDetailRow {
  id: number;
  projectId: number;
  name: string;
  enabled: boolean;
  activeVersion: { no: number; createdAt: string; createdBy: WorkflowUserRow | null } | null;
  draftYaml: string;
  draftUpdatedAt: string;
  draftProblems: WorkflowProblemRow[];
  /** 역할·노드별 담당 지정과 경고(WP-2230). 옛 서버는 칸이 없다. */
  assignments?: WorkflowAssignmentsRow;
}

/** 담당 지정에 나오는 사람 — 서버 WorkflowAssignmentsView.UserRef. 숫자 id 는 도구 응답에 싣지 않는다(no-user-ids). */
export interface WorkflowAssignedUserRow {
  id: number;
  username: string;
  name: string;
  /** 지금 프로젝트의 활성 구성원인가. */
  active: boolean;
}

/** 담당 지정 한 키(역할 또는 `assign: direct` 노드) — 서버 WorkflowAssignmentsView.Entry. */
export interface WorkflowAssignmentEntryRow {
  key: string;
  name?: string | null;
  users: WorkflowAssignedUserRow[];
  /** 지정은 남았는데 초안 YAML 에는 없는 키. */
  unused: boolean;
}

/** GET·PUT /workflows/{id}/assignments 응답 — 서버 WorkflowAssignmentsView. warnings.kind 는 NO_ASSIGNEE·UNUSED·RENAMED_KEY. */
export interface WorkflowAssignmentsRow {
  roles: WorkflowAssignmentEntryRow[];
  nodes: WorkflowAssignmentEntryRow[];
  warnings: { kind: string; key: string; message: string }[];
}

/** 담당 지정 키 종류 — 역할 키(ROLE) 또는 `assign: direct` 노드 키(NODE). */
export type AssignmentKind = 'ROLE' | 'NODE';

/** 초안 저장 때 함께 보내는 키 옮기기 — YAML 에서 키 이름을 바꿀 때 옛 키의 지정을 새 키로 넘긴다. */
export interface AssignmentRenameBody {
  kind: AssignmentKind;
  from: string;
  to: string;
}

/** PUT /workflows/{id}/assignments 본문 — 한 키의 지정을 통째로 바꾼다(빈 목록이면 지운다). */
export interface UpdateAssignmentsBody {
  kind: AssignmentKind;
  key: string;
  userIds: number[];
}

/** POST /issues/{id}/workflow/move 본문 — 서버 MoveRequest 와 1:1. */
export interface MoveWorkflowBody {
  fromNode: string;
  outcome: string;
  outputs?: Record<string, unknown>;
  assigneeIds?: number[];
  comment?: string;
  expectedRevision: number;
  /** 같은 이동의 재시도를 한 번으로 만드는 키. */
  idempotencyKey: string;
  /** 겨눈 실행(view 의 runId). 빠지면 서버가 지금 실행을 겨눈 것으로 본다. */
  runId?: number;
  /** 질문 글 첨부(스테이징 파일 id, WP-2147) — 질문 이동에서만. */
  fileIds?: number[];
  /** 질문 글 답 선택지(WP-2147) — 질문 이동에서만. */
  options?: string[];
}

/** POST /issues/{id}/workflow/recover 본문 — 서버 RecoverRequest 와 1:1(WP-2246). */
export interface RecoverWorkflowBody {
  action: 'RETRY' | 'ON_ERROR' | 'MOVE_TO' | 'CANCEL';
  /** MOVE_TO 에서만 필수. */
  toNode?: string;
  comment?: string;
  expectedRevision: number;
  /** 되돌릴 수 없는 노드를 이미 지난 실행을 앞으로 옮길 때의 확인(MOVE_TO). */
  confirmIrreversible?: boolean;
}

/** POST /issues/{id}/workflow/migrate 본문 — 서버 MigrateRequest 와 1:1(WP-2490). dryRun 이면 검사만. */
export interface MigrateWorkflowBody {
  expectedRevision: number;
  dryRun?: boolean;
}

/** POST /issues/{id}/workflow/migrate 응답 — 서버 WorkflowMigrateResponse. 옮기지 않은 dryRun 이면 migrated=false, workflow 는 지금 뷰. */
export interface WorkflowMigrateResult {
  fromVersionNo: number;
  toVersionNo: number;
  dryRun: boolean;
  migrated: boolean;
  workflow: IssueWorkflowViewRow;
}

/** POST /workflows/{id}/runs/migrate 본문 — 서버 MigrateRunsRequest(WP-2490). fromVersionNo 를 비우면 옛 버전 전부. */
export interface MigrateWorkflowRunsBody {
  fromVersionNo?: number;
  dryRun: boolean;
}

/** 옮기기 호환 검사가 거절한 이유 한 줄 — 서버 MigrationReason. */
export interface WorkflowMigrationReasonRow {
  code: string;
  nodeKey: string | null;
  label: string | null;
  message: string;
}

/** 일괄 옮기기 결과의 실행 한 줄 — 서버 WorkflowRunsMigrateResponse.Item. */
export interface WorkflowRunsMigrateItem {
  runId: number;
  issueKey: string;
  title: string;
  currentNode: string | null;
  currentNodeName: string | null;
  fromVersionNo: number;
  /** 이 건이 옮겨 간(옮길) 버전 번호. */
  toVersionNo: number;
  reasons: WorkflowMigrationReasonRow[];
}

/** POST /workflows/{id}/runs/migrate 응답 — 서버 WorkflowRunsMigrateResponse. */
export interface WorkflowRunsMigrateResult {
  toVersionNo: number;
  dryRun: boolean;
  migrated: WorkflowRunsMigrateItem[];
  rejected: WorkflowRunsMigrateItem[];
  remaining: number;
}

/** POST /issues/{id}/workflow/reassign 본문 — 서버 ReassignRequest 와 1:1(WP-2242). 지금 노드의 담당만 바꾼다. */
export interface ReassignWorkflowBody {
  nodeKey: string;
  expectedRevision: number;
  assigneeIds: number[];
  comment?: string;
}

/** GET /me/workflow-turns 의 한 줄 — 서버 MyWorkflowTurn(WP-1991·WP-2255). handedBy 는 서버 UserSummary 라 숫자 id 가 딸려 온다. */
export interface MyWorkflowTurnRow {
  runId: number;
  issueId: number;
  issueNumber: number;
  issueKey: string;
  title: string;
  projectId: number;
  projectKey: string;
  workflowId: number;
  workflowName: string;
  versionNo: number;
  nodeKey: string;
  nodeName: string | null;
  enteredAt: string;
  handedBy: WorkflowUserRow | null;
  question: string | null;
  asking: boolean;
}

export interface WorkflowToolClient {
  /** GET /issues/{id}/workflow — 이슈 키 → 이슈 id 를 조회해 쓴다. */
  getIssueWorkflow(issueKey: string): Promise<IssueWorkflowViewRow>;
  /** POST /issues/{id}/workflow/start { workflowId, startNode?, assigneeIds? } — 시작 단계·담당은 고를 때만(WP-2911). */
  startIssueWorkflow(issueKey: string, workflowId: number, opts?: { startNode?: string; assigneeIds?: number[] }): Promise<IssueWorkflowViewRow>;
  /** POST /issues/{id}/workflow/move. */
  moveIssueWorkflow(issueKey: string, body: MoveWorkflowBody): Promise<IssueWorkflowViewRow>;
  /** POST /issues/{id}/workflow/recover — 멈춘(SUSPENDED) 실행의 조치. */
  recoverIssueWorkflow(issueKey: string, body: RecoverWorkflowBody): Promise<IssueWorkflowViewRow>;
  /** POST /issues/{id}/workflow/migrate — 진행 중 실행을 지금 게시 버전으로 옮기기·검사(WP-2490). */
  migrateIssueWorkflow(issueKey: string, body: MigrateWorkflowBody): Promise<WorkflowMigrateResult>;
  /** POST /workflows/{id}/runs/migrate — 옛 버전 실행 일괄 옮기기·검사(WP-2490). */
  migrateWorkflowRuns(workflowId: number, body: MigrateWorkflowRunsBody): Promise<WorkflowRunsMigrateResult>;
  /** POST /issues/{id}/workflow/reassign — 진행 중 노드의 담당 바꾸기(WP-2242). 새 실행 뷰를 돌려준다. */
  reassignIssueWorkflow(issueKey: string, body: ReassignWorkflowBody): Promise<IssueWorkflowViewRow>;
  /** GET /me/workflow-turns?nodeType&projectKey — 내가 담당인 활성 노드(nodeType 을 생략하면 호출자가 AI 일 때 AI 노드, 사람일 때 사람 노드 — WP-2814). 응답의 items 를 돌려준다. */
  listMyWorkflowTurns(params: { nodeType?: 'human_task' | 'agent_task'; projectKey?: string }): Promise<MyWorkflowTurnRow[]>;
  /** GET /projects/{pid}/workflows — 프로젝트 키 → id 는 getProject 로 얻는다. */
  listWorkflows(projectKey: string): Promise<WorkflowSummaryRow[]>;
  /** GET /workflows/{id}. */
  getWorkflow(workflowId: number): Promise<WorkflowDetailRow>;
  /** GET /workflows/{id}/versions/{no} 의 sourceYaml. */
  getWorkflowVersionYaml(workflowId: number, versionNo: number): Promise<string>;
  /** POST /projects/{pid}/workflows. */
  createWorkflow(projectKey: string, name: string, yaml: string): Promise<WorkflowDetailRow>;
  /** PATCH /workflows/{id} { name } — 이름만 바꾼다(초안·게시 이력 유지, WP-3326). 겹치면 400 WORKFLOW_NAME_TAKEN. */
  renameWorkflow(workflowId: number, name: string): Promise<WorkflowDetailRow>;
  /**
   * PUT /workflows/{id}/draft { yaml, expectedDraftUpdatedAt? } — 문제가 있어도 초안으로 저장된다.
   * expectedDraftUpdatedAt 을 주면 그사이 초안이 바뀐 경우 409 WORKFLOW_DRAFT_CONFLICT.
   * renames 를 주면 같은 저장에서 담당 지정 키를 옮긴다(WP-2230).
   */
  saveWorkflowDraft(
    workflowId: number,
    yaml: string,
    expectedDraftUpdatedAt?: string,
    renames?: AssignmentRenameBody[],
  ): Promise<{ draftUpdatedAt: string; problems: WorkflowProblemRow[] }>;
  /** PUT /workflows/{id}/assignments — 한 키의 담당 지정을 통째로 바꾼다(멱등, 게시 불필요). 새 요약을 돌려준다. */
  updateWorkflowAssignments(workflowId: number, body: UpdateAssignmentsBody): Promise<WorkflowAssignmentsRow>;
  /**
   * POST /workflows/validate { projectId, yaml, workflowId? } — 저장하지 않는 검증. workflowId 를 주면 그 워크플로우의 게시본이 가리킨
   * 라벨 ID 로 시작 라벨 참조를 검사한다(웹 저장·게시와 같은 판정).
   */
  validateWorkflow(projectKey: string, yaml: string, workflowId?: number): Promise<{ problems: WorkflowProblemRow[] }>;
  /**
   * GET /staged-files/{fileId}/text — 내가 upload_file 로 올려 둔 임시 텍스트(UTF-8)의 내용(WP-2228). 파일은 소비하지 않는다.
   * 남의 파일·없는 파일·만료된 파일은 400(한 문구), UTF-8 이 아니면 400.
   */
  readStagedTextFile(fileId: number): Promise<{ name: string; content: string }>;
  /** POST /workflows/{id}/publish — expectedDraftUpdatedAt 을 주면 그사이 초안이 바뀐 경우 409 WORKFLOW_DRAFT_CONFLICT. */
  publishWorkflow(workflowId: number, expectedDraftUpdatedAt?: string): Promise<{ versionNo: number; runningRunsOnOlderVersions: number }>;
}

/** 이니셔티브 에픽 요약 한 줄(서버 InitiativeSummaryResponse.EpicRow 그대로, WP-2512). */
export interface InitiativeEpicApi {
  key: string;
  projectKey: string;
  number: number;
  title: string;
  status: string;
  statusName: string;
  statusColor: string | null;
  startDate: string | null;
  dueDate: string | null;
  childTotal: number;
  childDone: number;
  openCount: number;
}

/** GET .../initiative-summary 응답(서버 DTO 그대로, WP-2512). */
export interface InitiativeSummaryApi {
  epicCount: number;
  hiddenEpicCount: number;
  childTotal: number;
  childDone: number;
  openCount: number;
  startDate: string | null;
  dueDate: string | null;
  epics: InitiativeEpicApi[];
}
