// 연락처 즐겨찾기는 같은 대상의 중복 쓰기를 막고, 성공·실패 뒤 서버 목록을 다시 확인한다.
import { type QueryClient, useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'

import { contactsApi } from '../../api/contacts'
import { handleApiError } from '../../lib/api-error'
import { getContactFavoriteOriginId } from '../../lib/contactFavoriteEvents'
import type { ContactType } from '../../types/contact'
import { contactKeys } from './contactKeys'

// 행과 상세 패널이 이 공유 키로 같은 연락처의 진행 중 mutation 을 함께 찾는다.
export const CONTACT_FAVORITE_MUTATION_KEY = ['contacts', 'favorite'] as const

interface ToggleArgs {
  targetType: ContactType
  targetId: number
  isFavorite: boolean // 현재 상태 — true 면 해제, false 면 추가
}

/** 같은 연락처의 별 버튼만 요청 중 비활성화해 역순 쓰기 경합을 막는다. */
export function useFavoritePending(targetType: ContactType, targetId: number): boolean {
  return useIsMutating({
    mutationKey: CONTACT_FAVORITE_MUTATION_KEY,
    predicate: (mutation) => {
      const variables = mutation.state.variables as ToggleArgs | undefined
      return variables?.targetType === targetType && variables.targetId === targetId
    },
  }) > 0
}

/** 즐겨찾기는 소속·직책 후보와 인원 수(facets)를 바꾸지 않아 그 조회는 다시 부르지 않는다(WP-3320). */
const invalidateContactsForFavorite = (qc: QueryClient) =>
  qc.invalidateQueries({ queryKey: contactKeys.all, refetchType: 'active', predicate: (q) => q.queryKey[1] !== 'facets' })

/** 작성 탭은 성공 응답 후 한 번 조회하고, 다른 탭은 연락처 SSE 이벤트로 갱신한다. */
export function useToggleFavorite() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: CONTACT_FAVORITE_MUTATION_KEY,
    mutationFn: ({ targetType, targetId, isFavorite }: ToggleArgs) =>
      isFavorite
        ? contactsApi.removeFavorite({ targetType, targetId, originId: getContactFavoriteOriginId() }).then((r) => r.data)
        : contactsApi.addFavorite({ targetType, targetId, originId: getContactFavoriteOriginId() }).then((r) => r.data),
    onSuccess: () => {
      // SSE 의 자기 이벤트는 작성 탭에서 건너뛰므로 이 성공 경로가 active 연락처 조회를 한 번 맡는다.
      void invalidateContactsForFavorite(qc)
    },
    onError: (e) => {
      // 실패 응답이 모호할 수 있어 연결 상태와 무관하게 서버 상태를 확인한다.
      void invalidateContactsForFavorite(qc)
      handleApiError(e, '즐겨찾기 변경에 실패했습니다')
    },
  })
}
