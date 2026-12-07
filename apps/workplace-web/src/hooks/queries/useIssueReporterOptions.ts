// 이슈 필터 「보고자」 후보 조회(WP-2493) — 서버가 프로젝트 이슈의 보고자를 검색어로 좁혀 준다.
// 검색어는 300ms 디바운스하고, 새 결과가 올 때까지 이전 결과를 둬(keepPreviousData) 입력 중 목록이 깜박이지 않게 한다.
import { keepPreviousData, type Query, useQuery } from '@tanstack/react-query';

import { issueReportersApi } from '../../api/issueReporters';
import { useDebounceValue } from '../useDebounceValue';
import { projectKeys } from './useProjects';

/** 한 번에 받는 후보 수(서버 상한) — 이만큼 오면 더 있을 수 있어 화면이 검색을 안내한다. */
export const REPORTER_OPTION_SIZE = 50;

export const issueReporterKeys = {
  // projects 아래라 프로젝트 변경 실시간 무효화(['projects'])에 함께 다시 받는다.
  // 이 프로젝트의 보고자 조회 전부(검색·ids) — 이슈를 만들거나 지운 뒤 한 번에 무효화하는 접두사.
  all: (projectKey: string) => [...projectKeys.detail(projectKey), 'issue-reporters'] as const,
  search: (projectKey: string, search: string) => [...projectKeys.detail(projectKey), 'issue-reporters', search] as const,
  // 선택된 보고자 id 로 이름을 받는 조회(후보 밖 선택값의 이름용).
  byIds: (projectKey: string, ids: readonly number[]) => [...projectKeys.detail(projectKey), 'issue-reporters', 'ids', ...ids] as const,
};

/** 이전 결과를 남기되 같은 프로젝트일 때만 — 프로젝트를 옮겼는데 이전 프로젝트의 보고자가 새 목록처럼 보이지 않게 한다. */
function keepSameProject(projectKey: string) {
  return <T,>(prev: T | undefined, prevQuery: Query<T> | undefined) => (prevQuery?.meta?.projectKey === projectKey ? keepPreviousData(prev) : undefined);
}

/**
 * @param search 입력 중인 검색어(디바운스 전)
 * @param enabled false 면 조회하지 않는다(보고자 facet 을 안 쓰는 화면)
 * @returns data 후보, pending 결과가 입력을 따라잡는 중(디바운스 대기, 또는 새 검색어 결과를 기다리며 이전 결과를 보이는 중 — 같은 검색어의 배경 재조회는 아니다)
 */
export function useIssueReporterOptions(projectKey: string, search: string, enabled = true) {
  const debounced = useDebounceValue(search.trim(), 300);
  const q = useQuery({
    queryKey: issueReporterKeys.search(projectKey, debounced),
    queryFn: () => issueReportersApi.list(projectKey, { search: debounced || undefined, size: REPORTER_OPTION_SIZE }).then((r) => r.data),
    enabled: !!projectKey && enabled,
    placeholderData: keepSameProject(projectKey),
    meta: { projectKey },
    // 이슈 목록을 열 때마다 다시 받지 않게 60초는 신선하게 둔다.
    staleTime: 60_000,
  });
  // 첫 조회(아직 데이터 없음)도 따라잡는 중이다 — 이때 로딩을 안 보이면 「결과 없음」이 깜박인다.
  return { data: q.data, pending: enabled && (search.trim() !== debounced || q.isPlaceholderData || q.isPending) };
}

/**
 * 선택된 보고자(id)의 이름 조회 — 검색으로 목록이 좁아지거나 주소로 후보 밖 값이 들어와도 칩·선택 행의 이름을 얻는다.
 * 선택값이 없으면 조회하지 않는다. id 는 정렬해 키를 안정시키고 서버 상한(50)까지만 보낸다.
 */
export function useIssueReporterNames(projectKey: string, ids: readonly number[], enabled = true) {
  const sorted = [...new Set(ids)].sort((a, b) => a - b).slice(0, 50);
  return useQuery({
    queryKey: issueReporterKeys.byIds(projectKey, sorted),
    queryFn: () => issueReportersApi.list(projectKey, { ids: sorted.join(','), size: sorted.length }).then((r) => r.data),
    enabled: !!projectKey && enabled && sorted.length > 0,
    placeholderData: keepSameProject(projectKey),
    meta: { projectKey },
    staleTime: 60_000,
  });
}
