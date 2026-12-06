// 「모든 이슈」(/issues) 화면 컨텍스트 builder(WP-2316) — 프로젝트 범위(refs.projectKeys, MCP list_issues 인자명과 같다) + 필터 facts + 목록 상태.
import type { AllIssueNameFilters } from '@/lib/allIssuesParams';
import { closedRangeLabel } from '@/lib/closedRange';
import { ISSUE_PRIORITY_LABEL, ISSUE_STATUS_LABEL } from '@/lib/issueGrouping';
import type { AiScreenContext } from '@/types/aiScreenContext';

import { buildFacts, buildRefs, withListState } from '../common';
import { csv, joinMapped } from './issue';

/**
 * @param projectKeys 고른 프로젝트 키(없으면 전체 범위)
 * @param facets meFacetParams() 결과(status/priority CSV 등) — 내 작업과 같은 모양
 * @param names 이름 필터(라벨·유형·상태 이름, WP-2317) — 상태 이름은 「상태」 사실에 범주와 함께 싣는다
 * @param closedIn 완료일 기간(프리셋 또는 from~to) — 없으면 생략
 * @param count 불러온 건수(미로드면 생략) · hasMore 더 불러올 수 있는지
 */
export function buildAllIssuesContext(input: {
  projectKeys: string[];
  /** 주소에 있지만 내가 볼 수 없는 프로젝트 키 — 범위가 아니므로 안내용으로만 싣는다 */
  hiddenProjectKeys?: string[];
  /** 주소의 프로젝트 키가 모두 볼 수 없는 것 — 「전체 범위」로 오해하지 않게 별도 표기 */
  allHidden?: boolean;
  facets: Record<string, string>;
  names?: AllIssueNameFilters;
  closedIn?: string | null;
  count?: number;
  hasMore?: boolean;
  /** 목록을 불러오지 못한 상태(WP-2489) — 이전 건수가 남아 AI 가 틀린 건수를 말하지 않게 건수·hasMore 를 빼고 「불러오지 못함」을 싣는다 */
  loadFailed?: boolean;
}): AiScreenContext {
  const facts = buildFacts([
    ['프로젝트', input.allHidden ? '(볼 수 있는 프로젝트 없음)' : input.projectKeys.join(', ')],
    ['볼 수 없는 프로젝트', input.hiddenProjectKeys?.join(', ')],
    ['상태', [joinMapped(csv(input.facets.status), ISSUE_STATUS_LABEL), input.names?.statuses.join(', ')].filter(Boolean).join(', ')],
    ['우선순위', joinMapped(csv(input.facets.priority), ISSUE_PRIORITY_LABEL)],
    ['라벨', input.names?.labels.join(', ')],
    ['유형', input.names?.types.join(', ')],
    ['완료일', input.closedIn ? closedRangeLabel(input.closedIn) : null],
    ['목록', input.loadFailed ? '불러오지 못함' : null],
  ]);
  const scope = withListState(
    { label: '모든 이슈', facts, refs: buildRefs({ projectKeys: input.projectKeys.join(',') }) },
    input.loadFailed ? {} : input,
  );
  return { view: '모든 이슈', app: 'ISSUE', scope };
}
