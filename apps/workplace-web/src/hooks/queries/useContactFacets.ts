// 외부 연락처의 소속·직책 후보와 소속별 인원 수 — 소속 칩 옵션과 입력 대화상자의 추천. 쓸 때만 fetch(WP-3320).
import { useQuery } from '@tanstack/react-query'

import { contactsApi } from '../../api/contacts'
import type { ContactFacets } from '../../types/contact'
import { contactKeys } from './contactKeys'

export function useContactFacets(enabled: boolean) {
  return useQuery<ContactFacets>({
    queryKey: contactKeys.facets(),
    queryFn: () => contactsApi.getFacets().then((r) => r.data),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })
}
