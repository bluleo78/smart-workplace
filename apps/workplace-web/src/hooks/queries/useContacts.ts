// 통합 연락처 목록 cursor 페이징.
import { infiniteQueryOptions, type keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { contactsApi } from '../../api/contacts'
import { parseContactTypeFilter } from '../../lib/contactTypeFilter'
import type { ContactPage, ContactSort, ContactTypeFilter } from '../../types/contact'
import { contactKeys } from './contactKeys'

/** 목록 요청의 선택 옵션(WP-3320) — 연락처 화면만 준다. 위젯·타일·메일 자동완성은 생략해 요청이 그대로다. */
export interface ContactsListOptions {
  sort?: ContactSort
  matchProfile?: boolean
}

/** 화면 필터 → 연락처 목록 API 파라미터. FAVORITE 모드는 type 대신 favorite=true 로 변환(서버 필터 재사용). */
function listParams(search: string, type: ContactTypeFilter, organizations: string[], title?: string, opts: ContactsListOptions = {}) {
  return {
    search: search.trim() || undefined,
    type: type === 'FAVORITE' ? undefined : type,
    favorite: type === 'FAVORITE' ? true : undefined,
    organization: organizations.length > 0 ? organizations : undefined,
    title: title || undefined,
    sort: opts.sort === 'organization' ? ('organization' as const) : undefined,
    matchProfile: opts.matchProfile || undefined,
  }
}

/**
 * 연락처 화면 주소의 목록 필터(q·type·organization·title)를 읽는다(WP-3217) — 페이지와 첫 진입 미리 요청이 같은 규칙으로 읽어야
 * 쿼리 키가 같아 미리 받은 데이터를 페이지가 그대로 쓴다. type 이 없거나 알려진 값이 아니면 ALL.
 * organization 은 반복 파라미터라 여럿이다(WP-3320).
 */
export function readContactsListFilters(params: URLSearchParams) {
  return {
    search: params.get('q') ?? '',
    // WP-3240: 알 수 없는 type(빈 값·오타·소문자)은 알려진 값으로 맞추거나 'ALL' — 서버 400 대신 전체 목록
    type: parseContactTypeFilter(params.get('type')),
    organizations: params.getAll('organization').filter((o) => o !== ''),
    title: params.get('title') ?? '',
  }
}

/**
 * 통합 연락처 목록 조회 정의(WP-3217) — 페이지(useContacts)와 첫 진입 미리 요청(initialContactsPrefetch)이 같은 키·옵션을 쓰게 한 곳에 둔다.
 * 둘이 어긋나면 미리 요청한 데이터를 페이지가 못 쓰고 다시 요청한다.
 */
export function contactsListQuery(
  search: string,
  type: ContactTypeFilter,
  organizations: string[] = [],
  title?: string,
  opts: ContactsListOptions = {},
) {
  return infiniteQueryOptions({
    queryKey: contactKeys.list(search, type, organizations, title, opts.sort, opts.matchProfile),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      contactsApi
        .list({ ...listParams(search, type, organizations, title, opts), cursor: pageParam as string | undefined })
        .then((r): ContactPage => r.data),
    getNextPageParam: (last: ContactPage) => last.nextCursor ?? undefined,
    staleTime: 10_000,
    refetchOnWindowFocus: false,
  })
}

export function useContacts(
  search: string,
  type: ContactTypeFilter,
  organizations?: string[],
  title?: string,
  options?: ContactsListOptions & { enabled?: boolean },
) {
  return useInfiniteQuery({
    ...contactsListQuery(search, type, organizations, title, options),
    enabled: options?.enabled ?? true,
  })
}

/**
 * 연락처 첫 페이지의 앞 limit 명만(WP-160) — 모바일 홈 연락처 타일 요약(이름 몇 개 나열)처럼 무한 스크롤이 필요 없는 곳용.
 */
export function useContactsHead(
  search: string,
  type: ContactTypeFilter,
  organization: string | undefined,
  title: string | undefined,
  limit: number,
  options?: { enabled?: boolean; placeholderData?: typeof keepPreviousData },
) {
  return useQuery<ContactPage>({
    queryKey: contactKeys.head(search, type, organization, title, limit),
    queryFn: () =>
      contactsApi.list({ ...listParams(search, type, organization ? [organization] : [], title), limit }).then((r) => r.data),
    staleTime: 10_000,
    refetchOnWindowFocus: false,
    enabled: options?.enabled ?? true,
    placeholderData: options?.placeholderData,
  })
}
