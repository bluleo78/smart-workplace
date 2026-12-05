// 「모든 이슈」 저장 뷰의 쿼리 정규화·주소 (WP-2318).
// 프로젝트 저장 뷰의 필터 정규화(savedViewQuery)는 프로젝트 화면 필터 키만 알아, 모든 이슈 화면의 키(project·statusName·label 등)를
// 버린다 — 그러면 서로 다른 뷰가 같게 판정된다. 여기서는 키를 가리지 않고 값을 그대로 비교한다.

/** 저장 뷰가 무시하는 키 — view(선택 뷰 표시)·cols(열 구성, 저장 뷰에 담지 않고 각자 고른 대로). 한 곳에서 정의한다. */
const VIEW_ONLY_KEYS = ['view', 'cols']

/** 검색 문자열(맨 앞 ? 있어도 무방)에서 저장 뷰가 무시하는 키(view·cols)를 뺀 쿼리 문자열 — 뷰로 저장할 현재 조건. */
export function stripViewOnlyParams(search: string): string {
  const p = new URLSearchParams(search);
  for (const k of VIEW_ONLY_KEYS) p.delete(k);
  return p.toString();
}

/**
 * 모든 이슈 쿼리의 정규 문자열 — view·cols·빈 값을 빼고, 키를 사전순으로 정렬(같은 키의 값 순서는 유지)하며,
 * group 이 없으면 화면 기본값(project)으로 채운다. 같은 필터면 파라미터 순서·view 유무와 무관하게 같은 문자열이 된다.
 */
export function allIssuesQueryKey(query: string): string {
  const params = new URLSearchParams(query);
  const entries: [string, string][] = [];
  params.forEach((value, key) => {
    // view·cols 는 저장 뷰에 담기지 않으므로 비교에서도 뺀다 — cols 가 붙은 주소도 같은 뷰로 판정.
    if (VIEW_ONLY_KEYS.includes(key) || value === '') return;
    entries.push([key, value]);
  });
  if (!entries.some(([key]) => key === 'group')) entries.push(['group', 'project']);
  // 안정 정렬(Array.prototype.sort 는 안정) — 키만 비교해 같은 키 값 순서를 지킨다.
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
}

/** 저장 뷰 쿼리가 현재 주소 검색 문자열과 같은 화면인가(고정 뷰 활성 판정·뷰 칩 일치 판정). */
export function allIssuesViewMatches(viewQuery: string, currentSearch: string): boolean {
  return allIssuesQueryKey(viewQuery) === allIssuesQueryKey(currentSearch);
}

/** 저장 뷰를 여는 주소 — 쿼리를 그대로 붙인다(group=none 을 덧붙이지 않음: 모든 이슈 화면의 group 기본값은 project). */
export function allIssuesViewPath(query: string): string {
  return query ? `/issues?${query}` : '/issues';
}
