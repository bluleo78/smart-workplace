// 연락처 TanStack Query 키 팩토리.
import type { ContactSort, ContactTypeFilter } from '../../types/contact'

export const contactKeys = {
  all: ['contacts'] as const,
  // 생략한 인자는 기본값으로 채운다 — 페이지와 미리 요청이 어떻게 부르든 같은 조건이면 같은 키다(WP-3320).
  list: (
    search: string,
    type: ContactTypeFilter,
    organizations: string[] = [],
    title = '',
    sort: ContactSort = 'name',
    matchProfile = false,
  ) => ['contacts', 'list', { search, type, organizations, title, sort, matchProfile }] as const,
  // 첫 페이지 앞 limit 명(WP-160) — all·['contacts','list'] 접두어 무효화가 닿는다(list 키와 객체 모양은 다르다).
  head: (search: string, type: ContactTypeFilter, organization: string | undefined, title: string | undefined, limit: number) =>
    ['contacts', 'list', { search, type, organization, title, limit }] as const,
  facets: () => ['contacts', 'facets'] as const,
  member: (id: number) => ['contacts', 'member', id] as const,
  external: (id: number) => ['contacts', 'external', id] as const,
}
