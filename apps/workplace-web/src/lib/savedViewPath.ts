// 저장 뷰를 여는 주소(WP-2319) — 홈 위젯·/saved-views/:id 가 같은 규칙을 쓴다.
import type { AccessibleSavedView } from '../types/savedView';
import { allIssuesViewPath } from './allIssuesViewQuery';
import { parseId } from './historyParam';
import { projectIssuesPath } from './projectTabPaths';
import { savedViewQueryToParams } from './savedViewQuery';

/**
 * 뷰가 열리는 실제 주소 — 프로젝트 뷰는 프로젝트 이슈 목록(사이드바 고정 뷰 링크와 같은 결과, group 기본 none 명시),
 * 「모든 이슈」 뷰(projectKey 없음)는 /issues 에 쿼리를 그대로 붙인다.
 */
export function savedViewOpenPath(view: Pick<AccessibleSavedView, 'projectKey' | 'query'>): string {
  if (view.projectKey) {
    return projectIssuesPath(view.projectKey, savedViewQueryToParams(view.query).toString());
  }
  return allIssuesViewPath(view.query);
}

/**
 * 위젯 params 의 savedViewId 를 양의 정수로 읽는다 — 아니면(없음·0·음수·소수·숫자 아님) undefined = 저장한 뷰 모드가 아님.
 * 홈 위젯 본문·모바일 요약·딥링크가 같은 판정을 쓰도록 한 곳에 둔다(WP-2319).
 */
export function savedViewIdOf(params?: Record<string, unknown> | null): number | undefined {
  return parseId(String(params?.savedViewId)) ?? undefined;
}
