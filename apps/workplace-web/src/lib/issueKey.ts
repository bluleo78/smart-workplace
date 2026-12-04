// 이슈 키 표기(예: PLAN-3) 한 곳 — 프로젝트를 넘나드는 화면(다른 프로젝트 에픽·하위, WP-1039)이 키를 제각각 이어 붙이지 않게 모은다.

/** 프로젝트 키와 번호로 이슈 키를 만든다(PLAN, 3 → PLAN-3). */
export function formatIssueKey(projectKey: string, number: number): string {
  return `${projectKey}-${number}`;
}

/**
 * 이슈 주소의 번호 자리(/projects/:key/issues/:number)를 번호로 읽는다 — 숫자만(`12`)이거나 「프로젝트 키-번호」(`WP-12`)면 그 번호,
 * 그 밖(문자 섞임·다른 프로젝트 키 접두·0·음수·소수·빈 값)은 NaN.
 * 왜: GitLab 의 외부 이슈 트래커 「이슈 URL」(…/issues/:id)이 :id 에 이슈 키를 채워 와도 상세가 열리게 한다.
 * 키 접두는 주소의 :key 와 같을 때만 받는다(대소문자 무시) — 다른 프로젝트 키로 이 프로젝트의 번호를 여는 일이 없게. NaN 은 호출부가 「찾을 수 없음」으로 처리한다.
 */
export function parseIssueNumberParam(projectKey: string, param: string): number {
  const prefix = `${projectKey}-`.toLowerCase();
  const digits = param.toLowerCase().startsWith(prefix) ? param.slice(prefix.length) : param;
  // 숫자 외 글자(부호·소수점·공백 포함)가 하나라도 있으면 번호가 아니다 — Number() 의 관대한 해석(공백·지수 표기 등)을 쓰지 않는다.
  if (!/^\d+$/.test(digits)) return NaN;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n > 0 ? n : NaN;
}
