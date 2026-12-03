// 부모 상세 「하위 포함」 시간 합계(timeRollup, WP-2307) 무효화 — 자식의 예상·남은·작업 기록·상태(끝난 하위는 남은 0)·만들기·지우기는
// 부모 상세의 합계를 바꾼다. 상세 하나만 무효화하는 수정·기록·삭제 훅이 이 함수로 부모 상세도 함께 무효화한다.
import type { QueryClient } from '@tanstack/react-query';

import { isHiddenParent, parentProjectKey } from '../../lib/parentRef';
import type { IssueDetailResponse, ParentRef } from '../../types/issue';
import { findIssueInSearchCache } from './issueSearchCache';
import { issueKeys } from './useIssues';

type ParentLike = Pick<ParentRef, 'number' | 'projectKey' | 'hidden'> | null | undefined;

/** 부모 참조 → 그 부모의 상세 키. 없거나 볼 수 없는 부모(가려짐·번호 0)면 null — 에픽 부모는 다른 프로젝트일 수 있다. */
function parentRefDetailKey(parent: ParentLike, childProjectKey: string) {
  if (!parent || isHiddenParent(parent) || !parent.number) return null;
  return issueKeys.detail(parentProjectKey(parent, childProjectKey), parent.number);
}

/**
 * 이 이슈의 부모 상세 키들 — 부모를 캐시된 이 이슈 상세 → 검색 캐시(목록·보드 행) 순으로 찾고, 호출부가 아는 부모(수정·만들기 응답의
 * parent)를 더한다. 상세를 연 적 없이 목록·보드에서 바꾼 경우와, 부모가 바뀌어 옛 부모·새 부모가 다른 경우를 모두 잡는다. 같은 부모는 한 번만.
 */
export function parentDetailKeys(qc: QueryClient, projectKey: string, number: number, known: ParentLike[] = []) {
  const cached = qc.getQueryData<IssueDetailResponse>(issueKeys.detail(projectKey, number))?.summary?.parent;
  const row = findIssueInSearchCache(qc, projectKey, number)?.parent;
  const keys = [cached, row, ...known]
    .map((p) => parentRefDetailKey(p, projectKey))
    .filter((k): k is NonNullable<typeof k> => k != null);
  return [...new Map(keys.map((k) => [JSON.stringify(k), k])).values()];
}

/** 이 이슈의 부모 상세를 모두 무효화한다 — 지우는 훅은 캐시에서 이 이슈를 빼기 전에 부른다(부모를 캐시에서 찾으므로). */
export function invalidateParentDetail(qc: QueryClient, projectKey: string, number: number, known: ParentLike[] = []) {
  for (const queryKey of parentDetailKeys(qc, projectKey, number, known)) qc.invalidateQueries({ queryKey });
}
