// 「모든 이슈」 저장 뷰의 쿼리 정규화·주소 (WP-2318).
// 프로젝트 저장 뷰의 필터 정규화(savedViewQuery)는 프로젝트 화면 필터 키만 알아, 모든 이슈 화면의 키(project·statusName·label 등)를
// 버린다 — 그러면 서로 다른 뷰가 같게 판정된다. 여기서는 키를 가리지 않고 값을 그대로 비교한다.

import { csv } from './issueFilters';

/** 저장 뷰가 무시하는 키 — view(선택 뷰 표시)·cols(열 구성, 저장 뷰에 담지 않고 각자 고른 대로). 한 곳에서 정의한다. */
const VIEW_ONLY_KEYS = ['view', 'cols']

/**
 * 값이 순서와 무관한 집합인 CSV 키(WP-2318 리뷰 후속) — 같은 조건을 다른 순서(project=B,A)로 골라도 같은 뷰로 판정하게 값 안의 토큰을 정렬한다.
 * sort·direction 은 순서가 뜻이라 넣지 않는다. 화면이 get(첫 값)으로 읽는 키라 여러 번 온 파라미터의 순서는 지킨다.
 */
const SET_KEYS = new Set(['project', 'priority', 'assignee', 'status'])

/** 화면이 getAll 로 모든 값을 합쳐 읽는 키 — label=a,b 와 label=a&label=b 가 같은 조건이라 모든 파라미터의 토큰을 한 집합으로 합친다. */
const MERGED_KEYS = new Set(['label', 'type', 'statusName'])

/** CSV 값들을 정규 토큰 집합으로 — trim·빈 값·중복 제거·정렬(project 는 서버처럼 대문자로)해 쉼표로 잇는다. */
function normalizeTokens(key: string, values: string[]): string {
  const tokens = values.flatMap((v) => csv(v)).map((t) => (key === 'project' ? t.toUpperCase() : t))
  return [...new Set(tokens)].sort().join(',')
}

/** 검색 문자열(맨 앞 ? 있어도 무방)에서 저장 뷰가 무시하는 키(view·cols)를 뺀 쿼리 문자열 — 뷰로 저장할 현재 조건. */
export function stripViewOnlyParams(search: string): string {
  const p = new URLSearchParams(search);
  for (const k of VIEW_ONLY_KEYS) p.delete(k);
  return p.toString();
}

/**
 * 모든 이슈 쿼리의 정규 문자열 — view·cols·빈 값을 빼고, 집합 CSV 값(project·label·statusName 등)은 토큰을 정렬하고, 키를 사전순으로 정렬하며,
 * group 이 없으면 화면 기본값(project)으로 채운다. 같은 필터면 파라미터 순서·view 유무와 무관하게 같은 문자열이 된다.
 */
export function allIssuesQueryKey(query: string): string {
  const params = new URLSearchParams(query);
  const entries: [string, string][] = [];
  const merged = new Map<string, string[]>();
  params.forEach((value, key) => {
    // view·cols 는 저장 뷰에 담기지 않으므로 비교에서도 뺀다 — cols 가 붙은 주소도 같은 뷰로 판정.
    if (VIEW_ONLY_KEYS.includes(key) || value === '') return;
    if (MERGED_KEYS.has(key)) {
      merged.set(key, [...(merged.get(key) ?? []), value]);
      return;
    }
    const v = SET_KEYS.has(key) ? normalizeTokens(key, [value]) : value;
    if (v !== '') entries.push([key, v]);
  });
  merged.forEach((values, key) => {
    const v = normalizeTokens(key, values);
    if (v !== '') entries.push([key, v]);
  });
  if (!entries.some(([key]) => key === 'group')) entries.push(['group', 'project']);
  // 안정 정렬(Array.prototype.sort 는 안정) — 키만 비교해 같은 키 값 순서를 지킨다.
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
}

/** 결과 집합(건수)에 영향이 없는 정렬·묶기 키(closed=all 은 완료 이슈를 포함시켜 결과가 달라지므로 넣지 않는다) — 바뀌어도 같은 결과를 다시 늘어놓을 뿐이라 결과 안내를 다시 하지 않는다(WP-2486). */
const ORDER_ONLY_KEYS = ['sort', 'direction', 'group', 'closedLast'];

/**
 * 결과 안내용 조건 키 — 정렬·묶기 키(sort·direction·group·closedLast)를 뺀 뒤 allIssuesQueryKey 로 정규화한다.
 * 검색·필터가 같으면 순서·view 유무와 무관하게 같은 문자열이라, 이 키가 바뀔 때만 「N건」을 새로 알린다.
 */
export function allIssuesResultKey(search: string): string {
  const p = new URLSearchParams(search);
  for (const k of ORDER_ONLY_KEYS) p.delete(k);
  return allIssuesQueryKey(p.toString());
}

/** 저장 뷰 쿼리가 현재 주소 검색 문자열과 같은 화면인가(고정 뷰 활성 판정·뷰 칩 일치 판정). */
export function allIssuesViewMatches(viewQuery: string, currentSearch: string): boolean {
  return allIssuesQueryKey(viewQuery) === allIssuesQueryKey(currentSearch);
}

/** 저장 뷰를 여는 주소 — 쿼리를 그대로 붙인다(group=none 을 덧붙이지 않음: 모든 이슈 화면의 group 기본값은 project). */
export function allIssuesViewPath(query: string): string {
  return query ? `/issues?${query}` : '/issues';
}
