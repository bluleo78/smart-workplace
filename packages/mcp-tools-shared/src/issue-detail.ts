// src/issue-detail.ts — get_issue_detail 응답을 LLM 노출용 flat 뷰로 정규화.
// 백엔드 IssueDetailResponse = { summary: IssueResponse, body, comments[], history[], attachments[], reporter, ... }.
// WP-307: 예전엔 zod 파싱이 스키마 밖 필드를 조용히 지워 날짜·라벨·마일스톤 등이 빠졌다. 이제 필드를 명시적으로 골라 만들고,
// AI 가 판단에 쓰는 정보(날짜·분류·계층·작성자·커스텀 필드·첨부·변경 이력)를 모두 싣는다.
import { toAgentWorkView, type AgentWorkOut } from './agent-work-view.js';
import { dropEmpty, reactionSummary } from './compact.js';
import { formatIssueKey } from './parse.js';
import type { InitiativeSummaryApi } from './tool-client.js';
import {
  componentNames,
  versionNames,
  labelNames,
  toAuthorView,
  toChildrenView,
  statusNameOf,
  toParentView,
  toPeopleView,
  toPersonView,
  toSeoulIso,
  typeName,
  type PersonView,
} from './issue-view.js';

type Raw = Record<string, unknown>;

/** 변경 이력은 최근 것만 싣는다 — 오래된 이슈의 이력이 응답을 키우지 않게. */
export const ISSUE_DETAIL_HISTORY_LIMIT = 30;

/**
 * 코멘트도 최근 것만 싣는다(WP-353). 상한은 이력과 같은 30 — 한 곳의 규칙으로 기억하게 하고, 코멘트는 본문이 길어 이력(짧은 이벤트)보다 상한을 키우면
 * 토큰이 빠르게 불어난다. 이슈 논의는 대개 이보다 짧고, 길어져도 판단에 쓰는 것은 최근 흐름이다. 더 읽으려면 allComments 로 호출한다.
 */
export const ISSUE_DETAIL_COMMENT_LIMIT = 30;

/**
 * allComments:true 의 하드 상한(WP-353). 상한을 아주 풀어도 무제한은 아니다 — 코멘트가 수백 건인 이슈에서 토큰 폭주가 되살아나지 않게
 * 최근 200건까지만 싣고, 더 오래된 것은 commentsOmitted 로 알린다.
 */
export const ISSUE_DETAIL_COMMENT_HARD_LIMIT = 200;

/** get_issue_detail 의 initiative.epics 에 싣는 에픽 수 상한(WP-2512 리뷰) — 넘으면 앞에서부터 이만큼만 싣고 epicsOmitted 로 나머지 수를 알린다. */
export const INITIATIVE_EPIC_LIMIT = 50;

/**
 * 의존성 링크 요약 — 백엔드 IssueLinkSummary(number,title,status,type,projectKey,hidden) 중 LLM 필요분만. 이슈는 어디서나 issueKey 로 가리킨다(WP-353).
 * WP-2508: 다른 프로젝트 이슈와도 걸 수 있고, 읽을 수 없는 상대는 키·제목 없이 상태만 담긴 {hidden:true, status} 로 온다.
 */
type IssueLinkView =
  | {
      issueKey: string;
      title: string;
      status: string;
      /** 프로젝트 상태 이름(WP-869) — 구 API 면 키가 없다. */
      statusName?: string;
    }
  | { hidden: true; status: string };

/** 이슈 사이 관계 한 줄(WP-887, 차단 제외) — 「이 이슈는 {label} · {issueKey}」. relationId 는 remove_issue_relation 이 쓴다. */
export interface IssueRelationOut {
  relationId: number;
  /** 유형 코드(기본 유형) — 사용자 정의 유형이면 유형 이름(이름을 못 얻으면 label 로 대신해 표시용일 뿐 add_issue_relation 의 type 으로는 못 쓴다). */
  type: string;
  /** 이 이슈 쪽 말(서술어) — 방향 있는 유형은 이 이슈가 A 쪽이면 A 쪽 말, B 쪽이면 B 쪽 말. */
  label: string;
  issueKey: string;
  title: string;
  status: string;
}

/** 외부 링크 한 줄(WP-887) — 다른 시스템(Jira 등)의 이슈. externalLinkId 는 remove_issue_relation 이 쓴다. */
export interface IssueExternalLinkOut {
  externalLinkId: number;
  type: string;
  label: string;
  key: string | null;
  title: string;
  url: string;
}

export interface IssueDetail {
  issueKey: string;
  /** 화면 주소(WP-1523) — 서버가 공개 웹 주소로 만든 실제 주소. 본문에 링크를 쓸 때 이 값만 쓴다(직접 만들지 않는다). 서버가 안 주면 키가 없다. */
  url?: string;
  /** 가져올 때 받은 원본 시스템 키(WP-1239, 예: Jira INFRA-123) — 가져온 이슈에만 있고, 없으면 키가 없다. */
  sourceKey?: string;
  title: string;
  body: string | null;
  /** bodyMaxChars 로 본문이 잘렸을 때만 true(WP-1494) — 전체는 bodyMaxChars 없이 다시 읽는다. */
  bodyTruncated?: true;
  /** 본문이 잘렸을 때만: 전체 본문 길이(코드 포인트 수 — bodyMaxChars 와 같은 단위). */
  bodyLength?: number;
  /** 상태 범주(TODO·IN_PROGRESS·DONE·CANCELED). */
  status: string;
  /** 프로젝트 상태 이름(WP-807) — 범주 안의 개별 상태. 서버가 안 주면 null. */
  statusName: string | null;
  priority: string;
  /** 낙관적 동시성 토큰(#611) — 제목·본문을 바꿀 때 읽은 이 값 그대로 update_issue(version) 로 넘긴다(WP-2113). 서버가 안 주면 null. */
  version: number | null;
  type: string | null;
  assignees: PersonView[];
  reporter: PersonView | null;
  /** 마감일·시작일(yyyy-MM-dd). */
  dueDate: string | null;
  startDate: string | null;
  /** 예상·쓴·남은 시간(분, WP-2306) — 서버가 안 주면 null. remainingMinutes 는 표시값(저장값 없으면 max(예상 − 쓴, 0)). */
  estimateMinutes: number | null;
  spentMinutes: number | null;
  remainingMinutes: number | null;
  /** 시각은 Asia/Seoul 오프셋 ISO. closedAt 은 DONE·CANCELED 진입 시각(재오픈 시 null) — 완료/취소 구분은 status. */
  createdAt: string | null;
  updatedAt: string | null;
  closedAt: string | null;
  labels: string[];
  /** 구성요소 이름(WP-933) — 보관된 것도 포함. */
  components: string[];
  /** 수정 버전·영향 버전 이름(WP-888). */
  fixVersions: string[];
  affectsVersions: string[];
  milestone: string | null;
  // WP-1038 읽을 수 없는 프로젝트의 부모는 { hidden: true } 로 존재만 알린다.
  parent: { issueKey: string; title: string; status: string | null; statusName?: string } | { hidden: true } | null;
  /** 하위 이슈 진행률(없으면 null). 목록은 list_issues(projectKey, q 등)로. */
  children: { total: number; done: number } | null;
  blockedBy: IssueLinkView[];
  blocks: IssueLinkView[];
  blocked: boolean;
  /** 차단이 아닌 관계(관련·중복·복제·원인 등) — 서버가 읽을 수 없는 상대를 이미 걸러 보낸다(WP-887). 차단은 blockedBy/blocks 에 그대로. */
  relations: IssueRelationOut[];
  /** 다른 시스템 이슈 링크(WP-887). */
  externalLinks: IssueExternalLinkOut[];
  customFields: { name: string; type: string; value: unknown }[];
  attachments: { attachmentId: number; name: string; mimeType: string | null; sizeBytes: number | null; attachedBy: PersonView; attachedAt: string | null }[];
  comments: { id: number; body: string; author: PersonView; createdAt: string | null; updatedAt: string | null; reactions?: Record<string, number> }[];
  /** 코멘트가 상한에 걸려 잘렸을 때만: 빠진 오래된 코멘트 수. 없으면 전부 담긴 것(allComments 로도 200건이 넘으면, comments:N 이면 N건을 넘으면 생긴다). */
  commentsOmitted?: number;
  /** AI 가 이 이슈에서 하는 작업(WP-377) — 없으면 키가 없다. */
  agentWork?: AgentWorkOut[];
  /** 최근 변경 이력(오래된→최신). from/to 는 상태값 같은 문자열이거나, 집합 변경이면 객체(숫자 id·색 토큰 제외). */
  /** history:false 로 부르면 키가 없다(WP-1494) — 그때는 historyTotal 이 전체 이력 수다. */
  history?: { at: string | null; actor: PersonView; event: string; from: unknown; to: unknown }[];
  /** 이력이 상한에 걸려 잘렸을 때만: 빠진 오래된 이력 수. */
  historyOmitted?: number;
  /** history:false 로 이력을 뺐을 때만(WP-1494): 전체 이력 수(0 포함). 「잘림」인 historyOmitted 와 뜻을 섞지 않으려고 따로 둔다. */
  historyTotal?: number;
}

/** 이력 payload 에서 뺄 키 — 숫자 id 는 쓰기 도구로 흘려보내지 않고(#833), 색·아이콘은 LLM 에 쓸모없는 토큰이다. */
const HISTORY_DROP_KEYS = new Set(['id', 'defId', 'fileId', 'typeId', 'componentId', 'colorToken', 'icon']);

/** payload 를 JSON 으로 저장하는 이력 이벤트(IssueHistoryRecorder). 그 밖(제목·상태 등)의 값은 '{'·'[' 로 시작해도 평문이다. */
const JSON_PAYLOAD_EVENTS = new Set([
  'LABELS_CHANGED',
  'COMPONENTS_CHANGED',
  'FIX_VERSIONS_CHANGED',
  'AFFECTS_VERSIONS_CHANGED',
  'ASSIGNEES_CHANGED',
  'ATTACHMENTS_CHANGED',
  'TYPE_CHANGED',
  'PARENT_CHANGED',
  'DEPENDENCY_ADDED',
  'DEPENDENCY_REMOVED',
  // WP-887: 관계·외부 링크 이력도 JSON — 서버가 읽을 수 없는 상대는 이미 {hidden:true} 로 가려 보낸다.
  'RELATION_ADDED',
  'RELATION_REMOVED',
  'EXTERNAL_LINK_ADDED',
  'EXTERNAL_LINK_UPDATED',
  'EXTERNAL_LINK_REMOVED',
  'CUSTOM_FIELD_CHANGED',
  // WP-2340: GitLab MR 이력 — 요약 JSON {iid,title,url,source,target}.
  'MR_OPENED',
  'MR_MERGED',
  'MR_CLOSED',
  // WP-2690: 작업 기록 정리 이력 — 요약 JSON {workerUsername,workerName,fromState}.
  'AGENT_WORK_CANCELED',
]);

function stripHistoryKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripHistoryKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Raw)
        .filter(([k]) => !HISTORY_DROP_KEYS.has(k))
        .map(([k, x]) => [k, stripHistoryKeys(x)]),
    );
  }
  return v;
}

/** 이력 값 — JSON payload 이벤트만 객체로 풀어 이중 이스케이프를 없애고 id 류를 뺀다. 평문 이벤트 값은 그대로 둔다. */
function historyValue(event: unknown, v: unknown): unknown {
  if (typeof v !== 'string') return v ?? null;
  if (!JSON_PAYLOAD_EVENTS.has(String(event))) return v;
  try {
    return stripHistoryKeys(JSON.parse(v));
  } catch {
    return v;
  }
}

/**
 * 링크 한 줄을 만든다(WP-2508). 숨김 상대는 상태만, 그 밖은 상대 프로젝트 키(l.projectKey)로 issueKey 를 만든다.
 * projectKey 가 없는 옛 응답은 이 이슈의 프로젝트 키를 빌린다. 키를 못 만들면 번호만 둔다.
 */
const links = (arr: unknown, projectKey: unknown): IssueLinkView[] =>
  ((arr ?? []) as Raw[]).map((l): IssueLinkView => {
    if (l.hidden === true) return { hidden: true, status: l.status as string };
    return {
      issueKey: formatIssueKey((l.projectKey as string | null | undefined) ?? (projectKey as string | undefined), l.number as number | undefined) ?? String(l.number ?? ''),
      title: l.title as string,
      status: l.status as string,
      ...statusNameOf(l),
    };
  });

/**
 * 관계·외부 링크의 type — 기본 유형은 코드, 사용자 정의 유형은 이름(typeNames 에서 typeId 로 찾는다, 못 찾으면 이 이슈 쪽 말로 대신한다).
 * 서버 view 에는 유형 이름이 없어 typeId 로 이름을 풀어야 하는데, 그 id 자체는 출력하지 않는다.
 */
const relationTypeOf = (v: Raw, typeNames: ReadonlyMap<number, string> | undefined): string =>
  (v.typeCode as string | null) ?? typeNames?.get(v.typeId as number) ?? String(v.label ?? '');

/** 뒤에서 limit 개만(최근 것) 남기고 빠진 개수를 함께 돌려준다. */
function keepRecent<T>(list: T[], limit: number): { kept: T[]; omitted: number } {
  if (list.length <= limit) return { kept: list, omitted: 0 };
  // slice(-0) 은 전체를 돌려주므로 limit 0(comments:0, WP-1494)은 따로 빈 목록으로 둔다.
  return { kept: limit === 0 ? [] : list.slice(-limit), omitted: list.length - limit };
}

/**
 * 정규화 옵션 — allComments 는 코멘트 상한을 30 에서 하드 상한 200 으로 늘린다(get_issue_detail 의 allComments).
 * WP-1494 크기 옵션: comments(최근 N건, allComments 보다 우선, 200 으로 자른다)·history(false 면 이력 빼기)·bodyMaxChars(본문 앞 N 코드 포인트).
 * 모두 생략하면 결과가 예전과 같다 — 키도 순서도 늘지 않는다.
 */
export interface NormalizeIssueDetailOptions {
  allComments?: boolean;
  comments?: number;
  history?: boolean;
  bodyMaxChars?: number;
  /** 관계 유형 id → 이름(WP-887) — 사용자 정의 유형(코드 없음)의 type 을 이름으로 채운다. 없으면 이 이슈 쪽 말로 대신한다. */
  relationTypeNames?: ReadonlyMap<number, string>;
}

/**
 * 코멘트 상한 — comments 를 주면 그것이 allComments 보다 우선한다(가장 구체적인 요청이 이긴다). 그래도 하드 상한(200)은 넘지 않는다.
 * 주지 않으면 예전 규칙 그대로(allComments 면 200, 아니면 30).
 */
function commentLimitOf(options: NormalizeIssueDetailOptions): number {
  if (options.comments !== undefined) return Math.min(options.comments, ISSUE_DETAIL_COMMENT_HARD_LIMIT);
  return options.allComments ? ISSUE_DETAIL_COMMENT_HARD_LIMIT : ISSUE_DETAIL_COMMENT_LIMIT;
}

/**
 * 본문 자르기(WP-1494) — 앞 max 코드 포인트만 남긴다. UTF-16 단위로 자르면 이모지 같은 서로게이트 쌍이 반쪽으로 깨지므로 Array.from 으로 코드 포인트를 센다.
 * 잘렸을 때만 bodyTruncated·bodyLength(전체 코드 포인트 수)를 붙여 AI 가 전체를 다시 읽어야 함을 안다. 잘리지 않으면 표지 키를 싣지 않는다.
 */
function truncateBody(body: string | null, max: number | undefined): { body: string | null; bodyTruncated?: true; bodyLength?: number } {
  if (body == null || max === undefined || body.length <= max) return { body };
  const points = Array.from(body);
  if (points.length <= max) return { body };
  return { body: points.slice(0, max).join(''), bodyTruncated: true, bodyLength: points.length };
}

/** summary 중첩을 풀고, 사람은 사람 뷰로, 시각은 KST 로 바꾼다. 코멘트·이력은 최근 것만(잘리면 …Omitted 로 알린다). */
export function normalizeIssueDetail(raw: unknown, options: NormalizeIssueDetailOptions = {}): IssueDetail {
  const r = (raw ?? {}) as Raw;
  const s = (r.summary ?? {}) as Raw;
  const { kept: history, omitted: historyOmitted } = keepRecent((r.history ?? []) as Raw[], ISSUE_DETAIL_HISTORY_LIMIT);
  const { kept: comments, omitted: commentsOmitted } = keepRecent((r.comments ?? []) as Raw[], commentLimitOf(options));
  // WP-1494: history:false 면 이력을 싣지 않고 전체 수를 historyTotal 로 알린다 — historyOmitted 는 「오래된 것이 잘림」만 뜻하게 둔다.
  const withHistory = options.history !== false;
  const issueKey = String(r.issueKey ?? r.key ?? (s.projectKey && `${s.projectKey}-${s.number}`) ?? '');
  // 의존성 링크는 같은 프로젝트라 이 이슈의 프로젝트 키로 링크의 issueKey 를 만든다.
  const projectKey = s.projectKey ?? issueKey.replace(/-\d+$/, '');
  return {
    issueKey,
    // WP-1523: 서버가 준 화면 주소 — 필드를 골라 만드는 뷰라 명시적으로 옮긴다(안 옮기면 조용히 빠진다).
    ...(typeof r.url === 'string' && r.url ? { url: r.url } : {}),
    // WP-1239: 원본 키는 가져온 이슈에만 있다 — 없으면 키를 싣지 않는다(대부분 이슈의 출력이 늘지 않게).
    ...(typeof s.sourceKey === 'string' && s.sourceKey ? { sourceKey: s.sourceKey } : {}),
    title: String(s.title ?? r.title ?? ''),
    // WP-1494: bodyMaxChars 면 본문 앞부분만 — 잘렸을 때만 bodyTruncated·bodyLength 가 body 바로 뒤에 붙는다.
    ...truncateBody((r.body ?? s.body ?? null) as string | null, options.bodyMaxChars),
    status: String(s.status ?? r.status ?? ''),
    statusName: (s.statusName ?? r.statusName ?? null) as string | null,
    priority: String(s.priority ?? r.priority ?? ''),
    // WP-2113(반려 ④): 서버가 준 version 을 그대로 싣는다 — 없을 때 0 으로 채우면 실제 값처럼 보여, 그 값을 넘긴 호출자가
    // 알 수 없이 409 를 맞는다(없는 값은 null 로 밝힌다).
    version: s.version === undefined || s.version === null ? null : Number(s.version),
    type: typeName(s.type),
    assignees: toPeopleView(s.assignees ?? r.assignees),
    reporter: r.reporter ? toPersonView(r.reporter as Raw) : null,
    dueDate: (s.dueDate as string | null) ?? null,
    startDate: (s.startDate as string | null) ?? null,
    estimateMinutes: (s.estimateMinutes as number | null) ?? null,
    spentMinutes: (s.spentMinutes as number | null) ?? null,
    remainingMinutes: (s.remainingMinutes as number | null) ?? null,
    createdAt: toSeoulIso(s.createdAt),
    updatedAt: toSeoulIso(s.updatedAt),
    closedAt: toSeoulIso(s.closedAt),
    labels: labelNames(s.labels),
    components: componentNames(s.components),
    fixVersions: versionNames(s.fixVersions),
    affectsVersions: versionNames(s.affectsVersions),
    milestone: (s.milestoneName as string | null) ?? null,
    parent: toParentView(s.parent, s.projectKey),
    children: toChildrenView(s.childCount, s.childDoneCount),
    blockedBy: links(s.blockedBy, projectKey),
    blocks: links(s.blocks, projectKey),
    blocked: Boolean(s.blocked),
    // WP-887: 서버가 caller 의 읽기 권한으로 이미 거르고 이력도 가린 top-level relations·externalLinks 만 옮긴다 — 다른 곳(이력·요약)에서 상대를 되짚지 않는다.
    relations: ((r.relations ?? []) as Raw[]).map((v) => {
      const other = (v.issue ?? {}) as Raw;
      return {
        relationId: v.id as number,
        type: relationTypeOf(v, options.relationTypeNames),
        label: String(v.label ?? ''),
        issueKey: formatIssueKey(other.projectKey as string | undefined, other.number as number | undefined) ?? String(other.number ?? ''),
        title: String(other.title ?? ''),
        status: String(other.status ?? ''),
      };
    }),
    externalLinks: ((r.externalLinks ?? []) as Raw[]).map((v) => ({
      externalLinkId: v.id as number,
      type: relationTypeOf(v, options.relationTypeNames),
      label: String(v.label ?? ''),
      key: (v.key as string | null) ?? null,
      title: String(v.title ?? ''),
      url: String(v.url ?? ''),
    })),
    customFields: ((s.customFields ?? []) as Raw[]).map((f) => ({
      name: String(f.name ?? ''),
      type: String(f.type ?? ''),
      value: f.value ?? null,
    })),
    attachments: ((r.attachments ?? []) as Raw[]).map((a) => ({
      // 이슈 첨부의 core file id — read_file 의 attachmentId 입력으로 넘긴다. 드라이브 driveFileId 와 이름이 겹치지 않게 첨부 id 로 부른다(WP-353).
      attachmentId: a.fileId as number,
      name: String(a.originalName ?? ''),
      mimeType: (a.mimeType as string | null) ?? null,
      sizeBytes: (a.sizeBytes as number | null) ?? null,
      attachedBy: toAuthorView(a.attachedByUsername, a.attachedByName, undefined),
      attachedAt: toSeoulIso(a.attachedAt),
    })),
    comments: comments.map((c) => {
      const reactions = reactionSummary(c.reactions);
      return {
        id: c.id as number,
        body: String(c.body ?? ''),
        author: toAuthorView(c.authorUsername, c.authorName, c.authorKind),
        createdAt: toSeoulIso(c.createdAt),
        updatedAt: toSeoulIso(c.updatedAt),
        // WP-812: 반응은 {이모지: 개수} 로만 — 채팅 읽기(list_channel_messages)와 같은 꼴, 없으면 키를 뺀다.
        ...(reactions && { reactions }),
      };
    }),
    ...(commentsOmitted > 0 && { commentsOmitted }),
    ...(Array.isArray(s.agentWork) && s.agentWork.length > 0 && { agentWork: (s.agentWork as Raw[]).map(toAgentWorkView) }),
    ...(withHistory && {
      history: history.map((h) => ({
        at: toSeoulIso(h.createdAt),
        actor: toAuthorView(h.actorUsername, h.actorName, h.actorKind),
        event: String(h.eventType ?? ''),
        from: historyValue(h.eventType, h.fromValue),
        to: historyValue(h.eventType, h.toValue),
      })),
    }),
    ...(withHistory && historyOmitted > 0 && { historyOmitted }),
    ...(!withHistory && { historyTotal: ((r.history ?? []) as Raw[]).length }),
  };
}

/** 개발 정보 목록(MR·브랜치·커밋)마다 싣는 최대 개수(WP-2340) — 서버가 최신순으로 주므로 앞 10개가 최근 것이다. */
export const ISSUE_DEVELOPMENT_LIST_LIMIT = 10;

/**
 * GET .../development 응답 → get_issue_detail 의 `development` 뷰(WP-2340).
 * - 연결 안 됨(connected 아님)·응답 없음(null)·세 목록이 모두 비고 동기화 오류도 없으면 빈 객체 — 키를 싣지 않아 출력이 늘지 않는다.
 * - 목록은 최근 10개로 자르고 전체 개수는 totals 로 알린다. 필요한 필드(MR iid·제목·상태·브랜치·파이프라인·url, 브랜치 이름·url,
 *   커밋 sha·제목·작성자)만 고르고 시각 등은 뺀다 — 시각이 필요해지면 toSeoulIso 로 바꿔 싣는다.
 * 스프레드로 쓰도록 `{ development }` 또는 `{}` 를 돌려준다.
 */
export function toDevelopmentView(dev: Raw | null | undefined): { development?: Raw } {
  if (!dev || dev.connected !== true) return {};
  const list = (v: unknown): Raw[] => (Array.isArray(v) ? (v as Raw[]) : []);
  const mrs = list(dev.mergeRequests);
  const branches = list(dev.branches);
  const commits = list(dev.commits);
  const lastError = typeof dev.lastError === 'string' && dev.lastError ? dev.lastError : undefined;
  if (mrs.length === 0 && branches.length === 0 && commits.length === 0 && !lastError) return {};
  const top = (rows: Raw[]) => rows.slice(0, ISSUE_DEVELOPMENT_LIST_LIMIT);
  return {
    development: {
      connected: true,
      mergeRequests: top(mrs).map((m) =>
        dropEmpty({ iid: m.iid, title: m.title, state: m.state, source: m.sourceBranch, target: m.targetBranch, pipeline: m.pipelineStatus, url: m.url }),
      ),
      branches: top(branches).map((b) => dropEmpty({ name: b.name, url: b.url })),
      commits: top(commits).map((c) => dropEmpty({ sha: c.sha, title: c.title, author: c.author })),
      totals: { mergeRequests: mrs.length, branches: branches.length, commits: commits.length },
      ...(lastError && { lastError }),
    },
  };
}

/**
 * GET .../initiative-summary 응답 → get_issue_detail 의 `initiative` 뷰(WP-2512).
 * 진행은 {total, done}(done 은 완료·취소 — 서버 childDone 과 같다), status 는 사람이 읽는 statusName(없으면 상태 코드). null 날짜·0 인 hiddenEpicCount 는 키를 뺀다.
 * 볼 수 없는 에픽은 epics 에 없고 hiddenEpicCount 로만 알린다 — 전체 progress·openCount·기간은 볼 수 없는 에픽까지 넣은 값이다.
 */
export function toInitiativeView(s: InitiativeSummaryApi): Raw {
  // 에픽이 아주 많아도 응답이 커지지 않게 앞 INITIATIVE_EPIC_LIMIT 개만 싣고, 나머지 수는 epicsOmitted 로 알린다(WP-2512 리뷰).
  const epicsOmitted = s.epics.length - INITIATIVE_EPIC_LIMIT;
  return {
    epicCount: s.epicCount,
    ...(s.hiddenEpicCount > 0 && { hiddenEpicCount: s.hiddenEpicCount }),
    progress: { total: s.childTotal, done: s.childDone },
    openCount: s.openCount,
    ...(s.startDate && { startDate: s.startDate }),
    ...(s.dueDate && { dueDate: s.dueDate }),
    epics: s.epics.slice(0, INITIATIVE_EPIC_LIMIT).map((e) => ({
      key: e.key,
      title: e.title,
      status: e.statusName ?? e.status,
      ...(e.startDate && { startDate: e.startDate }),
      ...(e.dueDate && { dueDate: e.dueDate }),
      progress: { total: e.childTotal, done: e.childDone },
      openCount: e.openCount,
    })),
    ...(epicsOmitted > 0 && { epicsOmitted }),
  };
}
