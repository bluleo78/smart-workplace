// 이슈 API 클라이언트.

import { resolveClosedRange } from '../lib/closedRange';
import { componentTokens, versionTokens } from '../lib/issueFilters';
import type {
  ChildrenState,
  CreateIssueRequest,
  EpicChildrenResponse,
  IssueAiClassifyResponse,
  IssueAiContext,
  IssueDetailResponse,
  IssueFilters,
  IssueGroupCountsBy,
  IssueGroupCountsResponse,
  IssueResponse,
  IssueSearchResponse,
  IssueStatus,
  UpdateIssueRequest,
} from '../types/issue';
import { client } from './client';
import { type ExportedFile, fetchExportFile, type SavedExport, saveExportToDrive } from './exportFile';

// 검색/목록 조회는 searchIssues 가 단일 진입점이다 (cursor 페이지네이션).
export const issuesApi = {
  create: (key: string, data: CreateIssueRequest) =>
    client.post<IssueResponse>(`/projects/${key}/issues`, data),
  get: (key: string, number: number) =>
    client.get<IssueDetailResponse>(`/projects/${key}/issues/${number}`),
  update: (key: string, number: number, data: UpdateIssueRequest) =>
    client.patch<IssueDetailResponse>(`/projects/${key}/issues/${number}`, data),
  remove: (key: string, number: number) =>
    client.delete<void>(`/projects/${key}/issues/${number}`),
  /** 끊긴(무소식·지난 예정) AI 작업 기록 하나를 취소로 정리한다(WP-2690) — 200 {canceled:true}, 403·404·409. */
  cancelAgentWork: (key: string, number: number, workerId: number) =>
    client.post<{ canceled: boolean }>(`/projects/${key}/issues/${number}/agent-work/${workerId}/cancel`),
  /**
   * 이슈의 활성 하위 목록(WP-1038) — 다른 프로젝트 하위까지 모은다. 조회자가 읽을 수 없는 프로젝트의 하위는 싣지 않고 hiddenCount 로만 센다.
   * 같은 프로젝트 검색(parent 필터)으로는 다른 프로젝트 하위가 보이지 않아 에픽 하위 목록이 쓴다.
   */
  // 하위 목록(WP-1684) — state(기본 open)로 열린/끝난 하위를 나눠, cursor·size 로 한 페이지씩 받는다.
  children: (key: string, number: number, params: { state?: ChildrenState; cursor?: string | null; size?: number } = {}) =>
    client
      .get<EpicChildrenResponse>(`/projects/${key}/issues/${number}/children`, {
        params: { state: params.state, cursor: params.cursor ?? undefined, size: params.size },
      })
      .then((r) => r.data),
  // AI 현황 요약 온디맨드 생성 — 성공 시 최신 IssueAiContext 반환.
  generateAiSummary: (key: string, number: number) =>
    client.post<IssueAiContext>(`/projects/${key}/issues/${number}/ai-summary`),
  /** 이슈 AI 분류 제안 — 제목·본문 → 유형·우선순위·라벨·이유. DB 저장 없음. */
  aiClassify: (key: string, data: { title: string; body: string }) =>
    client.post<IssueAiClassifyResponse>(`/projects/${key}/issues/ai-classify`, data),
};

// IssueFilters 를 백엔드가 받는 검색 쿼리 파라미터 표현으로 직렬화한다 — 목록 검색과 그룹 총계(WP-472)가 같은 필터를 보내게 공용.
export function issueFilterParams(filters: IssueFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.statuses.length) params.set('status', filters.statuses.join(','));
  // 개별 상태(WP-808) — 서버가 범주(status)와 AND 로 묶는다.
  if (filters.statusIds.length) params.set('statusId', filters.statusIds.join(','));
  if (filters.priorities.length) params.set('priority', filters.priorities.join(','));
  const assigneeTokens: string[] = [
    ...filters.assigneeIds.map(String),
    ...(filters.includeUnassigned ? ['null'] : []),
  ];
  if (assigneeTokens.length) params.set('assignee', assigneeTokens.join(','));
  // 보고자(WP-2320) — 서버가 reporter 를 사용자 id CSV 로 받는다.
  if (filters.reporterIds?.length) params.set('reporter', filters.reporterIds.join(','));
  // MR 상태(WP-2342) — 서버가 mrState 를 NONE|OPENED|MERGED|CLOSED CSV(OR)로 받는다. 이슈의 대표 MR 상태 기준.
  if (filters.mrStates?.length) params.set('mrState', filters.mrStates.join(','));
  if (filters.dueFrom) params.set('dueFrom', filters.dueFrom);
  if (filters.dueTo) params.set('dueTo', filters.dueTo);
  // 완료일 기간(WP-873) — 프리셋 토큰은 지금 시점의 KST 날짜 범위로 풀어 보낸다(저장 뷰·링크에 담긴 「지난 주」가 열 때마다 새로 풀린다).
  const closed = filters.closedIn ? resolveClosedRange(filters.closedIn) : null;
  if (closed) {
    params.set('closedFrom', closed.from);
    params.set('closedTo', closed.to);
  }
  if (filters.labelIds.length) params.set('label', filters.labelIds.join(','));
  // cycle — 사이클 id 목록 + 백로그('null' 토큰 = 진행 중·예정 사이클 밖, assignee 의 미지정 토큰과 같은 패턴 · #878).
  const cycleTokens: string[] = [
    ...filters.cycleIds.map(String),
    ...(filters.cycleUnassigned ? ['null'] : []),
  ];
  if (cycleTokens.length) params.set('cycle', cycleTokens.join(','));
  // 구성요소(WP-933) — id + 「구성요소 없음」 none 토큰, OR.
  const component = componentTokens(filters);
  if (component) params.set('component', component);
  // 수정 버전·영향 버전(WP-888) — id + none 토큰, 각각 OR 이고 두 필터는 서버가 AND 로 묶는다.
  const fixVersion = versionTokens(filters.fixVersionIds, filters.fixVersionNone);
  if (fixVersion) params.set('fixVersion', fixVersion);
  const affectsVersion = versionTokens(filters.affectsVersionIds, filters.affectsVersionNone);
  if (affectsVersion) params.set('affectsVersion', affectsVersion);
  if (filters.milestoneIds.length) params.set('milestone', filters.milestoneIds.join(','));
  if (filters.typeIds.length) params.set('type', filters.typeIds.join(','));
  // Phase 4a — parent / topLevel 직렬화. parent 가 지정되면 topLevel·excludeEpics 는 서버가 무시하므로 송신하지 않는다
  // (서버 우선순위와 정합). false 는 미송신(백엔드 기본=전체). (#168)
  // WP-1692: 에픽 필터(parent)는 descendants=true 로 그 에픽 스토리의 하위 태스크(손자)까지 거르고, 하위 태스크 노출은
  // 기본 범위(excludeSubtasks)를 그대로 따른다 — 켜져 있으면 함께 보내 서버가 손자 하위 태스크를 가린다. URL(filtersToParams)에는 싣지 않는 API 전용 값.
  if (filters.parentNumber != null && filters.parentNumber > 0) {
    params.set('parent', String(filters.parentNumber));
    params.set('descendants', 'true');
    if (filters.excludeSubtasks) params.set('excludeSubtasks', 'true');
  } else {
    if (filters.topLevel) params.set('topLevel', 'true');
    // SUBTASK 제외(에픽 자식은 유지) / EPIC 제외 — 보드·목록 기본 범위(withDefaultIssueScope)가 주입.
    if (filters.excludeSubtasks) params.set('excludeSubtasks', 'true');
    if (filters.excludeEpics) params.set('excludeEpics', 'true');
  }
  // 활성 사이클 밖 종료 이슈 숨김(#876) — 보드·목록 기본 범위(withDefaultIssueScope)가 주입.
  if (filters.hideInactiveClosed) params.set('hideInactiveClosed', 'true');
  // Phase 4b — blocked 검색 송신. UI 노출은 deferred.
  if (filters.blocked) params.set('blocked', 'true');
  // 개요 「살펴볼 이슈」 조건(WP-1478) — 서버가 개요와 같은 조건 함수로 거른다.
  if (filters.stale) params.set('stale', 'true');
  if (filters.aiDelegation) params.set('aiDelegation', filters.aiDelegation);
  if (filters.waiting) params.set('waiting', 'true');
  return params;
}

/**
 * 목록 정렬 파라미터(sort·direction·closedLast)를 싣는다 — 검색(searchIssues)과 내보내기(issueExportParams)가 같은 규칙을 쓰게 공용(WP-2313).
 * 정렬(WP-1238) — 목록·보드 컬럼·사이클 구간이 모두 이 규칙으로 받는다(그룹 총계엔 순서가 없어 issueFilterParams 에 두지 않는다).
 * checklist 정렬(order=checklist, 개인 체크리스트)과는 함께 보내지 않는다 — 서버 계약상 둘은 배타라, 주소·조건 기억에 남은 정렬이 체크리스트로 새도 막는다(hasChecklistOrder).
 * 커서는 정렬별로 만들어지므로 다음 페이지도 같은 sort·direction 을 실어야 한다(쿼리 키가 필터를 담아 늘 같은 값이 간다).
 * 끝난 이슈 아래로(WP-2103) — 서버가 sort 와 함께 쓸 수 있지만 checklist 정렬과는 배타라 order 가 있으면 보내지 않는다.
 */
export function applyListOrderParams(params: URLSearchParams, filters: IssueFilters, hasChecklistOrder: boolean): void {
  if (hasChecklistOrder) return;
  if (filters.sort && filters.direction) {
    params.set('sort', filters.sort);
    params.set('direction', filters.direction);
  }
  if (filters.closedLast) params.set('closedLast', 'true');
}

/**
 * 이슈 목록 내보내기(WP-2313) — 파일 본문을 blob 으로 받는다. 파일명은 Content-Disposition(없으면 대체 이름),
 * 상한(5,000건)에 걸려 잘렸는지는 X-Export-Truncated 헤더로 읽는다.
 */
export function exportIssues(projectKey: string, params: URLSearchParams): Promise<ExportedFile> {
  return fetchExportFile(`/projects/${projectKey}/issues/export`, params, `${projectKey}-issues`);
}

/** 프로젝트 이슈 내보내기를 내 드라이브 「내보낸 파일」에 저장한다(WP-2315) — 쿼리는 내려받기(exportIssues)와 같다. */
export async function saveIssueExportToDrive(projectKey: string, params: URLSearchParams): Promise<SavedExport> {
  return saveExportToDrive(`/projects/${projectKey}/issues/export`, params);
}

// 이슈 검색 — cursor 페이지네이션 + 필터 단일 엔드포인트.
export async function searchIssues(
  projectKey: string,
  filters: IssueFilters,
  cursor: string | null,
  size = 30,
  // 필터 밖 추가 쿼리 파라미터 — 개인 목록의 checklist 정렬(order·mode·today·weekEnd, WP-918). 없으면 기존 요청 그대로.
  extra?: Record<string, string>,
): Promise<IssueSearchResponse> {
  const params = issueFilterParams(filters);
  if (extra) for (const [k, v] of Object.entries(extra)) params.set(k, v);
  applyListOrderParams(params, filters, !!extra?.order);
  if (cursor) params.set('cursor', cursor);
  params.set('size', String(size));
  const { data } = await client.get<IssueSearchResponse>(
    `/projects/${projectKey}/issues?${params.toString()}`,
  );
  return data;
}

// 목록 그룹별 총계(WP-472) — 검색과 같은 필터로 센 정확한 수. 목록은 30개씩 불러오므로 화면이 센 수는 불러온 행 수일 뿐이다.
export async function getIssueGroupCounts(
  projectKey: string,
  filters: IssueFilters,
  groupBy: IssueGroupCountsBy,
): Promise<IssueGroupCountsResponse> {
  const params = issueFilterParams(filters);
  params.set('groupBy', groupBy);
  const { data } = await client.get<IssueGroupCountsResponse>(
    `/projects/${projectKey}/issues/group-counts?${params.toString()}`,
  );
  return data;
}

/** 상태 변경 본문(WP-808) — 프로젝트 상태 id, 또는 범주(그 범주의 기본 상태로 간다. 이미 그 범주면 유지). */
export type IssueStatusUpdateBody = { statusId: number } | { status: IssueStatus };

// DnD·행 메뉴·일괄 변경 — 상태만 변경. 응답은 갱신된 IssueDetailResponse.
export async function updateIssueStatus(
  projectKey: string,
  number: number,
  body: IssueStatusUpdateBody,
): Promise<IssueDetailResponse> {
  const { data } = await client.patch<IssueDetailResponse>(
    `/projects/${projectKey}/issues/${number}/status`,
    body,
  );
  return data;
}

// 타임라인 간트의 의존 화살표용 프로젝트 전체 이슈 의존 엣지 (#620).
export interface DependencyEdge {
  fromIssueNumber: number;
  toIssueNumber: number;
}

export async function getProjectDependencyEdges(projectKey: string): Promise<DependencyEdge[]> {
  const { data } = await client.get<DependencyEdge[]>(
    `/projects/${projectKey}/issue-dependencies`,
  );
  return data;
}
