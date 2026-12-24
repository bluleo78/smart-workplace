// URL SearchParams 와 IssueFilters / IssueView 사이의 양방향 직렬화.
// 모든 필터 동작은 이 두 함수만 통과한다 — 화면/상태/URL 의 단일 진입점.

import {
  ISSUE_PRIORITIES,
  ISSUE_SORT_KEYS,
  type IssueClientGroupBy,
  type IssueFilters,
  type IssueGroupBy,
  type IssueGroupParam,
  type IssueSortDirection,
  type IssueSortKey,
  type IssueView,
} from '../types/issue';
import type { ProjectStatus } from '../types/projectStatus';
import { BOARD_TAB_PARAM } from './boardTabs';
import { parseClosedIn } from './closedRange';
import { parseValidDateKey } from './formatters';
import { COLS_PARAM } from './issueListColumns';
import { isMrFilterState } from './mrState';

const STATUSES = ['TODO', 'IN_PROGRESS', 'DONE', 'CANCELED'] as const;
const GROUP_BYS = ['status', 'assignee', 'reporter', 'priority', 'cycle', 'epic'] as const;

// id 토큰 하나 — 십진 양의 정수(안전 정수 범위)만 받는다. 1.5·2.0·1e3·1e20 처럼 Number 로는 유한한 양수지만
// 서버가 id 로 받지 않는 값은 버린다 — 그대로 보내면 400 이 나 「검색 결과 없음」처럼 보였다(WP-858).
function positiveId(tok: string, max = Number.MAX_SAFE_INTEGER): number | null {
  if (!/^[1-9]\d*$/.test(tok)) return null;
  const n = Number(tok);
  return Number.isSafeInteger(n) && n <= max ? n : null;
}

// 이슈 번호(parent)의 상한 — 서버가 int 로 읽어, 넘치면 필터를 조용히 버리고 전체 목록을 돌려준다.
const MAX_ISSUE_NUMBER = 2_147_483_647;

// 날짜 토큰(dueFrom·dueTo) — 실제로 있는 날짜의 yyyy-MM-dd 만 받는다. 그 외(2026-13-99·tomorrow)는 서버가 400 으로
// 거절해 불러오기 실패로 보이므로 버린다(WP-858).
function isoDate(raw: string | null): string | null {
  return parseValidDateKey(raw) ? raw : null;
}

// 쉼표 구분 id 목록 — 양의 정수 토큰만 남긴다(positiveId).
function positiveIds(raw: string | null): number[] {
  return csv(raw)
    .map((tok) => positiveId(tok))
    .filter((n): n is number => n != null);
}

/**
 * 정렬(WP-1238) — URL sort·direction → { sort, direction }. 정렬이 없거나 모르는 기준이면 빈 객체(서버 기본 정렬).
 * - 서버는 sort 를 CSV(여러 기준)로 받지만 화면은 한 기준만 쓴다 — 첫 토큰만 본다(손으로 쓴 다중 정렬 링크는 첫 기준으로 연다).
 * - direction 은 첫 토큰의 asc/desc 만(대소문자 무시 — 서버와 같다), 없거나 모르는 값이면 서버 기본과 같은 desc. sort 없이 온 direction 은 버린다.
 * - 수정일 내림차순(updatedAt·desc)은 서버 기본과 같아 정렬 없음으로 본다 — 같은 순서가 두 주소(정렬 있음/없음)로 갈라지면
 *   칩이 켜지고 저장 뷰 비교·조건 기억이 달라진다. 메뉴·열 머리도 같은 규칙(issueSort 의 normalizeSort)을 쓴다.
 * 빈 객체를 펼치면 필드가 아예 없다 — 정렬 없는 필터가 예전 객체와 같은 모양이라(toEqual·쿼리 키) 기존 동작이 그대로다.
 */
function parseSort(params: URLSearchParams): { sort?: IssueSortKey; direction?: IssueSortDirection } {
  const key = csv(params.get('sort'))[0];
  if (!key || !(ISSUE_SORT_KEYS as readonly string[]).includes(key)) return {};
  const direction: IssueSortDirection = csv(params.get('direction'))[0]?.toLowerCase() === 'asc' ? 'asc' : 'desc';
  const s = normalizeSort({ key: key as IssueSortKey, direction });
  return s ? { sort: s.key, direction: s.direction } : {};
}

/** 고른 정렬 — 없으면 null(서버 기본 = 수정일 내림차순). 메뉴·열 머리·URL 이 같은 모양을 쓴다. */
export interface IssueSortValue {
  key: IssueSortKey;
  direction: IssueSortDirection;
}

/** 서버 기본 정렬 — 이 정렬은 「정렬 없음」과 같다(normalizeSort). 메뉴·시트의 기본 상태 체크 표시도 이 값이다. */
export const DEFAULT_SORT: IssueSortValue = { key: 'updatedAt', direction: 'desc' };

/**
 * 기본과 같은 정렬을 null 로 — 「수정일 내림차순 = 정렬 없음」 판정은 여기 한 곳뿐이다(파싱·메뉴·열 머리가 모두 부른다).
 * 같은 순서가 두 주소(정렬 있음/없음)로 갈라지면 칩이 켜지고 저장 뷰 비교·조건 기억이 달라진다.
 */
export function normalizeSort(s: IssueSortValue | null): IssueSortValue | null {
  return s && s.key === DEFAULT_SORT.key && s.direction === DEFAULT_SORT.direction ? null : s;
}

/** 정렬을 뺀 필터 — 정렬은 그룹·열처럼 표시 옵션이라 필터로 세지 않는다. 「전체」 칩·필터 지우기·filterOnlyKey 의 바탕이다(목록 빈 상태 판정은 hasFilterConditions — WP-2457). */
export function withoutSort(f: IssueFilters): IssueFilters {
  if (f.sort === undefined && f.direction === undefined) return f;
  const rest = { ...f };
  delete rest.sort;
  delete rest.direction;
  return rest;
}

/**
 * 보기 설정(정렬 + 「끝난 이슈 아래로」 끔·주입값 + 「하위 태스크 숨김」(WP-2346))을 뺀 필터 — filterOnlyKey 용.
 * withoutSort 는 일부러 바꾸지 않는다: applySort 가 정렬만 갈아끼울 때 끔 설정을 지켜야 한다.
 */
export function withoutViewOrder(f: IssueFilters): IssueFilters {
  const base = withoutSort(f);
  if (base.closedLastOff === undefined && base.closedLast === undefined && base.subtasksOff === undefined) return base;
  // withoutSort 와 같게 복사한 뒤 지운다.
  const rest = { ...base };
  delete rest.closedLastOff;
  delete rest.closedLast;
  // 하위 태스크 숨김은 필터가 아니라 표시 옵션 — 안 지우면 이것만 켜도 「필터 있음」으로 보인다.
  delete rest.subtasksOff;
  return rest;
}

/**
 * 목록 요청용 필터 — 그룹이 없고(평면 목록) 「끝난 이슈 아래로」가 켜져 있을 때만 closedLast 를 주입한다.
 * 그룹 목록은 구간 안 순서가 그룹 기준이라 적용하지 않고, 끔 설정이면 서버 기본 순서 그대로 보낸다. URL 에는 싣지 않는다(API 전용).
 */
export function withListOrder(f: IssueFilters, groupBy: string | null): IssueFilters {
  if (groupBy == null && !f.closedLastOff) return { ...f, closedLast: true };
  if (f.closedLast === undefined) return f;
  const rest = { ...f };
  delete rest.closedLast;
  return rest;
}

/**
 * 정렬을 뺀 필터만의 정규형 문자열(빈 문자열 = 없음) — 일괄 선택 초기화·저장 뷰·「전체」 판정 기준.
 * 정렬·보기·그룹은 필터가 아니라 보지 않는다. 다만 showAllClosed 는 다른 목록이라 여기서는 필터로 센다 —
 * 목록 빈 상태 문구만 hasFilterConditions 로 이 옵션을 뺀다(WP-2457).
 */
export function filterOnlyKey(f: IssueFilters): string {
  return filtersToParams(withoutViewOrder(f), 'list', null).toString();
}

/**
 * 「조건이 걸려 있나」 — filterOnlyKey 와 같되 showAllClosed(끝난 이슈 모두 보기)만 필터에서 뺀다.
 * 까닭: showAllClosed 는 기본 숨김을 푸는 보기 옵션이라, 이것만 켠 상태를 「필터 있음」으로 보면 안 된다(WP-2457).
 * filterOnlyKey 자체는 바꾸지 않는다 — 「전체」·저장 뷰 판정은 이 옵션도 다른 목록으로 보기 때문이다.
 */
export function hasFilterConditions(f: IssueFilters): boolean {
  return filterOnlyKey({ ...f, showAllClosed: false }) !== '';
}

/**
 * 상태 필터에 취소가 걸렸는지 — 범주 필터의 CANCELED 이거나, 고른 상태 id 중 취소 범주 상태가 있으면 true.
 * 취소를 골라 찾는 중이면 개인 화면은 「취소」 묶음·컬럼을, 타임라인은 취소 이슈를 보인다(WP-3383).
 */
export function filterIncludesCanceled(
  filters: Pick<IssueFilters, 'statuses' | 'statusIds'>,
  statuses: readonly ProjectStatus[],
): boolean {
  return (
    filters.statuses.includes('CANCELED') ||
    statuses.some((s) => s.category === 'CANCELED' && filters.statusIds.includes(s.id))
  );
}

/**
 * 필터 지우기(필터 줄·빈 상태 공통)가 새로 쓰는 쿼리에 지금 정렬을 이어 붙인다 — 정렬은 그룹·보기처럼 필터가 아니라 남긴다.
 * carryViewOptions 에 넣지 않는 까닭: 그 함수는 정렬을 바꾸는 쓰기(「기본으로」)도 거치므로, 거기서 옛 정렬을 되살리면 정렬을 지울 수 없다.
 */
export function carrySort(next: URLSearchParams, prev: URLSearchParams): URLSearchParams {
  const { sort, direction } = parseSort(prev);
  if (sort && direction) {
    next.set('sort', sort);
    next.set('direction', direction);
  }
  // 「끝난 이슈 아래로」 끔(WP-2103)도 필터가 아니라 보기 옵션이라 같이 남긴다.
  if (prev.get('closedLast') === 'off') next.set('closedLast', 'off');
  // 「하위 태스크 숨김」(WP-2346)도 필터가 아니라 보기 옵션이라 필터를 지워도 남긴다.
  if (prev.get('subtasks') === 'off') next.set('subtasks', 'off');
  return next;
}

// 알려진 토큰만 통과시켜 잘못된 URL 입력에 대해 안전하게 동작.
export function parseFilters(params: URLSearchParams): IssueFilters {
  const assigneeRaw = csv(params.get('assignee'));
  const assigneeIds: number[] = [];
  let includeUnassigned = false;
  for (const tok of assigneeRaw) {
    if (tok.toLowerCase() === 'null') {
      includeUnassigned = true;
    } else {
      const n = positiveId(tok);
      if (n != null) assigneeIds.push(n);
    }
  }
  // 라벨·사이클·마일스톤·유형 — 양의 정수 토큰만(positiveIds).
  const labelIds = positiveIds(params.get('label'));
  const cycleIds = positiveIds(params.get('cycle'));
  const reporterIds = positiveIds(params.get('reporter'));
  const mrStates = csv(params.get('mrState')).filter(isMrFilterState);
  const milestoneIds = positiveIds(params.get('milestone'));
  // 구성요소(WP-933) — id 토큰 + 「구성요소 없음」 none 토큰(사이클 none 과 같은 규약). 이름 토큰은 화면이 만들지 않아 버린다.
  const componentRaw = params.get('component');
  const componentIds = positiveIds(componentRaw);
  const componentNone = hasNoneToken(componentRaw);
  // 수정 버전·영향 버전(WP-888) — 구성요소와 같은 규약(id 토큰 + none 토큰, 이름 토큰은 화면이 만들지 않아 버린다).
  const fixVersionRaw = params.get('fixVersion');
  const affectsVersionRaw = params.get('affectsVersion');
  // statusId(「상태」 — 프로젝트 상태 id, WP-808) 토큰도 동일 규칙 — 양의 정수만 통과.
  // 기존 status 키는 「상태 범주」로 그대로 남아 예전 링크·저장 뷰가 범주 필터로 열린다.
  const statusIds = positiveIds(params.get('statusId'));
  const typeIds = positiveIds(params.get('type'));
  // parent 는 단일 양의 정수만 허용.
  const parentRaw = params.get('parent');
  const parentNumber = parentRaw == null ? null : positiveId(parentRaw, MAX_ISSUE_NUMBER);
  // 최상위 이슈만 — 'true' 로 명시될 때만 켠다(에픽 패널 「에픽 미할당」). 기본 범위는 withDefaultIssueScope 가 결정.
  // (구 URL 의 topLevel=false 는 기본값과 같아져 자연히 흡수된다.)
  const topLevel = params.get('topLevel') === 'true';
  // Phase 4b — blocked 도 'true' 만 통과. UI 노출은 deferred.
  const blocked = params.get('blocked') === 'true';
  // 목록 뷰 전용 — SUBTASK 제외. 'true' 만 통과(기본 false). 목록 진입 시 뷰가 기본값을 주입.
  const excludeSubtasks = params.get('excludeSubtasks') === 'true';
  // 「완료 모두 보기」 — 'all' 만 통과(기본 false = 활성 사이클 밖 종료 이슈 숨김).
  const showAllClosed = params.get('closed') === 'all';
  return {
    q: params.get('q') ?? '',
    statuses: csv(params.get('status')).filter((s) =>
      (STATUSES as readonly string[]).includes(s),
    ),
    statusIds,
    // 우선순위는 공용 5단계 목록(WP-886)만 통과 — 모르는 토큰은 버린다(잘못된 URL 입력 방어).
    priorities: csv(params.get('priority')).filter((p) =>
      (ISSUE_PRIORITIES as readonly string[]).includes(p),
    ),
    assigneeIds,
    includeUnassigned,
    dueFrom: isoDate(params.get('dueFrom')),
    dueTo: isoDate(params.get('dueTo')),
    labelIds,
    cycleIds,
    componentIds,
    componentNone,
    fixVersionIds: positiveIds(fixVersionRaw),
    fixVersionNone: hasNoneToken(fixVersionRaw),
    affectsVersionIds: positiveIds(affectsVersionRaw),
    affectsVersionNone: hasNoneToken(affectsVersionRaw),
    milestoneIds,
    typeIds,
    parentNumber,
    topLevel,
    blocked,
    excludeSubtasks,
    closedIn: parseClosedIn(params.get('closedIn')),
    showAllClosed,
    // 보고자(WP-2320) — 양의 정수 id 만, 비면 필드를 두지 않아 예전 필터 객체와 같은 모양이다(toEqual·쿼리 키).
    ...(reporterIds.length ? { reporterIds } : {}),
    // MR 상태(WP-2342) — 알려진 토큰(NONE·OPENED·MERGED·CLOSED)만, 비면 필드를 두지 않는다.
    ...(mrStates.length ? { mrStates } : {}),
    // 개요 「살펴볼 이슈」 조건(WP-1478) — 'true' 만 통과. 꺼진 값은 필드를 두지 않아 예전 필터 객체와 같은 모양이다(toEqual·쿼리 키).
    ...(params.get('stale') === 'true' ? { stale: true } : {}),
    ...(params.get('waiting') === 'true' ? { waiting: true } : {}),
    ...parseSort(params),
    // 「끝난 이슈 아래로」 끔(WP-2103) — 'off' 만 통과. 기본(켜짐)은 필드를 두지 않는다.
    ...(params.get('closedLast') === 'off' ? { closedLastOff: true as const } : {}),
    // 「하위 태스크 숨김」(WP-2346) — 'off' 만 통과. 기본(보임)은 필드를 두지 않는다.
    ...(params.get('subtasks') === 'off' ? { subtasksOff: true as const } : {}),
  };
}

// 보드·목록 공통 기본 범위(Jira 관례) — 에픽은 작업 카드가 아닌 묶음이라 카드/행으로 보여주지 않고
// (에픽 패널·타임라인·이슈 상세가 담당), 에픽 하위 이슈는 노출한다. SUBTASK(하위 태스크)는 기본으로 부모와 같이 보이고(WP-2346),
// subtasksOff(URL subtasks=off)일 때만 서버 excludeSubtasks 로 숨긴다.
// - 유형 필터를 명시하면 그 선택이 우선한다(EPIC·SUBTASK 유형을 직접 고르면 해당 이슈도 조회 가능).
// - topLevel=true(에픽 미할당)는 "부모 없는 비에픽" 의미라 유형 필터와 무관하게 에픽을 제외하고,
//   루트만 보므로 SUBTASK 제외는 URL 값 그대로 둔다. 하위 태스크 숨김 토글(subtasksOff)과도 무관하다.
// - named(「모든 이슈」 이름 필터, WP-2317)는 id 필터(typeIds·statusIds)만 「명시」로 보는 이 판정에 이름 선택을 더한다:
//   유형 이름을 고르면 유형을 명시한 것과 같다 — 에픽·하위 태스크 기본 제외를 풀어 「에픽」을 골라도 0건이 되지 않게.
//   상태 이름을 고르면 개별 상태 선택과 같다 — 종료 이슈 숨김(hideInactiveClosed)을 풀어 「완료」를 고르면 지난 완료분도 보이게.
//   프로젝트 화면은 named 를 넘기지 않는다.
// 타임라인은 에픽이 그룹 행이라 이 헬퍼를 쓰지 않는다.
export function withDefaultIssueScope(f: IssueFilters, named?: { types?: boolean; statuses?: boolean }): IssueFilters {
  const explicitTypes = f.typeIds.length > 0 || !!named?.types;
  return {
    ...f,
    excludeSubtasks: f.topLevel || explicitTypes ? f.excludeSubtasks : !!f.subtasksOff,
    excludeEpics: f.topLevel || !explicitTypes,
    // 종료(완료·취소) 이슈는 활성 사이클 소속만 남긴다(#876). 「완료 모두 보기」를 켜거나 묶음 필터를 명시하면 해제.
    hideInactiveClosed: !f.showAllClosed && !overridesClosedHiding(f) && !named?.statuses,
  };
}

// 종료 이슈 숨김(#876)을 무력화하는 명시 필터 — 상태 범주·개별 상태(WP-808) 선택, MR 상태(WP-2342), 지난 사이클·마일스톤 선택, 수정·영향 버전(WP-888), 완료일 기간(WP-873)은
// 그 묶음 전체가 대상이라 숨기지 않는다. 묶음을 고르는 필터 필드를 새로 추가하면 여기 포함 여부를 결정할 것.
// (검색어 q 는 의도적으로 제외 — 검색도 기본 범위 안에서 동작하고, 지난 이슈는 「완료 모두 보기」로 찾는다.)
// (에픽 선택 parent 도 제외 — 진행 중 에픽의 백로그에 지난 사이클 완료분이 쌓이지 않게 사용자 토글을 따른다.
//  종료된 에픽을 고를 때만 useEpicFilter 가 토글을 실제로 켠다(WP-390).)
export function overridesClosedHiding(f: IssueFilters): boolean {
  return (
    f.statuses.length > 0 ||
    f.statusIds.length > 0 ||
    f.cycleIds.length > 0 ||
    !!f.cycleUnassigned ||
    f.milestoneIds.length > 0 ||
    // 버전 필터(WP-888) — 「이슈 목록에서 열기」가 버전 상세처럼 종료 이슈까지 보이도록 숨기지 않는다.
    // 단 기본 범위의 에픽 제외는 유형 필터를 명시할 때만 풀리므로(withDefaultIssueScope), 목록은 버전 상세와
    // 달리 에픽을 보이지 않는다(하위 작업은 WP-2346 부터 기본으로 보인다) — 건수가 다를 수 있다.
    // 구성요소(component)는 여전히 숨김을 해제하지 않는다 — 버전은 출시 단위라 끝난 이슈가 정답의 대부분이다.
    f.fixVersionIds.length > 0 ||
    f.fixVersionNone ||
    f.affectsVersionIds.length > 0 ||
    f.affectsVersionNone ||
    // MR 상태(WP-2342) — 머지·닫힘 MR 이 있는 이슈는 대개 끝난 이슈라 숨기면 「머지됨」 필터가 비어 보인다.
    // 단 「MR 없음」(NONE)만 고르면 MR 이 한 번도 없던 종료 이슈(이력 대부분)가 전부 쏟아지므로 숨김을 유지한다 —
    // NONE 이 아닌 값이 하나라도 있을 때만 해제로 센다.
    !!f.mrStates?.some((s) => s !== 'NONE') ||
    f.closedIn != null
  );
}

// view 파라미터가 'board' 일 때만 board, 그 외에는 기본 list.
export function parseView(params: URLSearchParams): IssueView {
  return params.get('view') === 'board' ? 'board' : 'list';
}

// group 파라미터 원값 — 알려진 그룹 또는 'none'(그룹 없음 명시, #878). 부재·미지값은 null(= 화면 기본값).
// 필터를 다시 쓸 때는 이 원값을 그대로 보존해야 한다 — 파싱값(null)으로 쓰면 명시한 'none' 이 사라져 기본값으로 되돌아간다.
export function parseGroupParam(params: URLSearchParams): IssueGroupParam | null {
  const g = params.get('group');
  if (g === 'none') return 'none';
  return (GROUP_BYS as readonly string[]).includes(g ?? '')
    ? (g as IssueGroupBy)
    : null;
}

// group 파라미터가 알려진 값일 때만 통과, 그 외(부재·'none' 포함)는 null(그룹 없음). (#58)
// 기본값이 있는 팀 목록(#878)은 parseGroupParam + resolveListGroupBy 를 쓴다.
export function parseGroupBy(params: URLSearchParams): IssueGroupBy | null {
  const g = parseGroupParam(params);
  return g === 'none' ? null : g;
}

// 클라이언트 그룹핑용 기준 — 'cycle' 은 팀 목록 전용(구간별 서버 쿼리)이라 보드·개인 화면에선 그룹 없음으로 본다.
export function toClientGroupBy(g: IssueGroupBy | null): IssueClientGroupBy | null {
  return g === 'cycle' ? null : g;
}

// 팀 목록의 유효 그룹 기준(#878) — URL 에 group 이 없으면 진행 중·예정 사이클이 있을 때 사이클 그룹이 기본.
// openCycleCount 가 undefined(사이클 목록 로딩 중)면 판정을 보류해 undefined 를 돌려준다 —
// 호출처는 그동안 스켈레톤을 보여 평면 목록이 잠깐 떴다 바뀌는 깜빡임을 막는다.
export function resolveListGroupBy(
  raw: IssueGroupParam | null,
  openCycleCount: number | undefined,
): IssueGroupBy | null | undefined {
  if (raw === 'none') return null;
  if (raw) return raw;
  if (openCycleCount === undefined) return undefined;
  return openCycleCount > 0 ? 'cycle' : null;
}

// IssueFilters + view + groupBy → URLSearchParams. 기본값(list, 빈 필터, group 미지정)은 키 생략.
// groupBy 는 필수 인자 — 컴파일러가 모든 호출처에서 group 영속을 강제(저장 뷰 라운드트립 누락 방지).
// 'none'(그룹 없음 명시)은 그대로 직렬화한다 — null(부재)과 달리 화면 기본 그룹을 끈다는 의미(#878).
export function filtersToParams(
  f: IssueFilters,
  view: IssueView,
  groupBy: IssueGroupParam | null,
): URLSearchParams {
  const p = new URLSearchParams();
  if (view !== 'list') p.set('view', view);
  if (groupBy) p.set('group', groupBy);
  if (f.q) p.set('q', f.q);
  if (f.statuses.length) p.set('status', f.statuses.join(','));
  if (f.statusIds.length) p.set('statusId', f.statusIds.join(','));
  if (f.priorities.length) p.set('priority', f.priorities.join(','));
  const assigneeTokens: string[] = [...f.assigneeIds.map(String)];
  if (f.includeUnassigned) assigneeTokens.push('null');
  if (assigneeTokens.length) p.set('assignee', assigneeTokens.join(','));
  // 보고자(WP-2320) — 고른 때만 명시.
  if (f.reporterIds?.length) p.set('reporter', f.reporterIds.join(','));
  // MR 상태(WP-2342) — 고른 때만 명시.
  if (f.mrStates?.length) p.set('mrState', f.mrStates.join(','));
  if (f.dueFrom) p.set('dueFrom', f.dueFrom);
  if (f.dueTo) p.set('dueTo', f.dueTo);
  // 완료일 기간(WP-873) — 프리셋·직접 지정 토큰 그대로. 「완료 모두 보기」(closed=all)와 별개 키.
  if (f.closedIn) p.set('closedIn', f.closedIn);
  if (f.labelIds.length) p.set('label', f.labelIds.join(','));
  if (f.cycleIds.length) p.set('cycle', f.cycleIds.join(','));
  const componentParam = componentTokens(f);
  if (componentParam) p.set('component', componentParam);
  const fixVersionParam = versionTokens(f.fixVersionIds, f.fixVersionNone);
  if (fixVersionParam) p.set('fixVersion', fixVersionParam);
  const affectsVersionParam = versionTokens(f.affectsVersionIds, f.affectsVersionNone);
  if (affectsVersionParam) p.set('affectsVersion', affectsVersionParam);
  if (f.milestoneIds.length) p.set('milestone', f.milestoneIds.join(','));
  if (f.typeIds.length) p.set('type', f.typeIds.join(','));
  // Phase 4a — parent / topLevel 직렬화. UI 노출은 deferred.
  if (f.parentNumber != null && f.parentNumber > 0) p.set('parent', String(f.parentNumber));
  // 기본(false)은 빈 정규형 유지 — 최상위만 보기(true)일 때만 URL 에 명시. 다른 필터 변경에도 보존된다.
  if (f.topLevel) p.set('topLevel', 'true');
  // Phase 4b — blocked 직렬화. UI 노출은 deferred.
  if (f.blocked) p.set('blocked', 'true');
  // 목록 뷰 SUBTASK 제외 직렬화 — true 일 때만 명시(기본 false 는 빈 정규형).
  if (f.excludeSubtasks) p.set('excludeSubtasks', 'true');
  // 「완료 모두 보기」 직렬화 — 켰을 때만 명시(기본 숨김은 빈 정규형).
  if (f.showAllClosed) p.set('closed', 'all');
  // 「오래 멈춤」·「기다리는 중」(WP-1478) — 켰을 때만 명시.
  if (f.stale) p.set('stale', 'true');
  if (f.waiting) p.set('waiting', 'true');
  // 정렬(WP-1238) — 고른 때만. 방향은 늘 같이 적어 주소·조건 기억·저장 뷰가 한 가지 모양이 되게 한다(desc 생략 형태와 섞이지 않게).
  if (f.sort && f.direction) {
    p.set('sort', f.sort);
    p.set('direction', f.direction);
  }
  // 「끝난 이슈 아래로」 끔(WP-2103) — 꺼진 때만 명시(기본 켜짐은 빈 정규형). closedLast(API 주입값)는 URL 에 싣지 않는다.
  if (f.closedLastOff) p.set('closedLast', 'off');
  // 「하위 태스크 숨김」(WP-2346) — 숨긴 때만 명시(기본 보임은 빈 정규형).
  if (f.subtasksOff) p.set('subtasks', 'off');
  return p;
}

/**
 * 구성요소 필터의 component 파라미터 값 — id 들 뒤에 「구성요소 없음」 none 토큰. 비면 null(키 생략).
 * URL(filtersToParams)과 서버 검색(issueFilterParams)이 같은 표현을 쓴다.
 */
export function componentTokens(f: Pick<IssueFilters, 'componentIds' | 'componentNone'>): string | null {
  const tokens = [...f.componentIds.map(String), ...(f.componentNone ? ['none'] : [])];
  return tokens.length ? tokens.join(',') : null;
}

/**
 * 버전 필터(fixVersion·affectsVersion)의 파라미터 값 — id 들 뒤에 「버전 없음」 none 토큰. 비면 null(키 생략).
 * URL(filtersToParams)과 서버 검색(issueFilterParams)이 같은 표현을 쓴다.
 */
export function versionTokens(ids: number[], none: boolean): string | null {
  const tokens = [...ids.map(String), ...(none ? ['none'] : [])];
  return tokens.length ? tokens.join(',') : null;
}

// CSV 안에 none 토큰이 있는가(대소문자 무시) — 구성요소·버전의 「없음」 규약.
function hasNoneToken(raw: string | null): boolean {
  return csv(raw).some((t) => t.toLowerCase() === 'none');
}

/** 쉼표 목록 값을 나눈다 — 공백을 다듬고 빈 토큰은 버린다(parseFilters 와 같은 규칙). */
export function csv(v: string | null): string[] {
  if (!v) return [];
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 필터를 URL 로 다시 쓸 때 표시 옵션 — 모바일 보드 선택 탭(boardTab, WP-195)·목록 열(cols) — 을 이어 붙인다.
 * filtersToParams 는 필터·view·group 만으로 새 쿼리를 만들어 boardTab 을 버린다 → 필터를 바꿀 때마다 탭이 기본값으로 튄다.
 * 보드 뷰가 유지될 때만 보존하고, 목록으로 바뀌면 버린다(쓸모없는 키를 남기지 않게).
 * 값(statusId 또는 예전 범주 코드)은 해석하지 않고 그대로 옮긴다 — 해석은 resolveBoardTab 이 맡는다.
 * 목록 열 구성(cols, WP-270)도 필터가 아닌 표시 옵션이라 같이 이어 붙인다 — 필터·그룹·보기를 바꿔도 고른 열이 남게.
 * cols 는 view 와 무관하게(보드로 갔다 돌아와도) 보존하고, 빈 값(`cols=` = 선택 열 모두 끔)도 값 그대로 옮긴다(부재와 뜻이 다름).
 * 필터 URL 을 새로 쓰는 곳은 이 함수를 거쳐야 탭·열이 유지된다.
 */
export function carryViewOptions(next: URLSearchParams, prev: URLSearchParams): URLSearchParams {
  const tab = prev.get(BOARD_TAB_PARAM);
  if (tab && next.get('view') === 'board') next.set(BOARD_TAB_PARAM, tab);
  const cols = prev.get(COLS_PARAM);
  if (cols !== null && !next.has(COLS_PARAM)) next.set(COLS_PARAM, cols);
  return next;
}

/** 현재 쿼리를 복사해 모바일 보드 선택 탭(boardTab = 프로젝트 statusId, WP-808)만 바꾼 새 쿼리 — 탭 선택·기본 탭 고정이 같이 쓴다(WP-195). */
export function withBoardTab(prev: URLSearchParams, statusId: number): URLSearchParams {
  const next = new URLSearchParams(prev);
  next.set(BOARD_TAB_PARAM, String(statusId));
  return next;
}
