import { queryOptions, useQuery } from '@tanstack/react-query'

import { wikiApi } from '../../api/wiki'
import { wikiKeys } from './wikiKeys'

/** 공간의 페이지 목록 조회 정의 — 화면 조회와 /wiki 진입의 미리 받기(WP-3208)가 같은 키·staleTime 을 써야 요청이 한 번으로 합쳐진다. */
export function wikiTreeQuery(spaceId: number) {
  return queryOptions({
    queryKey: wikiKeys.tree(spaceId),
    queryFn: () => wikiApi.listPages(spaceId).then((r) => r.data),
    staleTime: 10_000,
  })
}

/** 공간의 페이지 목록. 공간이 정해지지 않았으면(null) 조회하지 않는다. */
export function useWikiTree(spaceId: number | null) {
  return useQuery({ ...wikiTreeQuery(spaceId ?? 0), enabled: spaceId != null })
}
