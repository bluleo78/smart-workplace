// 「모든 이슈」(/issues) 화면 컨텍스트 builder(WP-2316) — 프로젝트 범위(refs.projectKeys, MCP list_issues 인자명과 같다) + 필터 facts + 목록 상태.
import { ISSUE_PRIORITY_LABEL, ISSUE_STATUS_LABEL } from '@/lib/issueGrouping';
import type { AiScreenContext } from '@/types/aiScreenContext';

import { buildFacts, buildRefs, withListState } from '../common';
import { csv, joinMapped } from './issue';

/**
 * @param projectKeys 고른 프로젝트 키(없으면 전체 범위)
 * @param facets meFacetParams() 결과(status/priority CSV 등) — 내 작업과 같은 모양
 * @param count 불러온 건수(미로드면 생략) · hasMore 더 불러올 수 있는지
 */
export function buildAllIssuesContext(input: {
  projectKeys: string[];
  facets: Record<string, string>;
  count?: number;
  hasMore?: boolean;
}): AiScreenContext {
  const facts = buildFacts([
    ['프로젝트', input.projectKeys.join(', ')],
    ['상태', joinMapped(csv(input.facets.status), ISSUE_STATUS_LABEL)],
    ['우선순위', joinMapped(csv(input.facets.priority), ISSUE_PRIORITY_LABEL)],
  ]);
  const scope = withListState(
    { label: '모든 이슈', facts, refs: buildRefs({ projectKeys: input.projectKeys.join(',') }) },
    input,
  );
  return { view: '모든 이슈', app: 'ISSUE', scope };
}
