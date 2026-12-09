import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'

import { contactsApi } from '../../api/contacts'
import { handleApiError } from '../../lib/api-error'
import { getContactFavoriteOriginId } from '../../lib/contactFavoriteEvents'
import type { ContactType } from '../../types/contact'
import { contactKeys } from './contactKeys'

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

/** 작성 탭은 성공 응답 후 한 번 조회하고, 다른 탭은 연락처 SSE 이벤트로 갱신한다. */
export function useToggleFavorite() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: CONTACT_FAVORITE_MUTATION_KEY,
    mutationFn: ({ targetType, targetId, isFavorite }: ToggleArgs) =>
      isFavorite
        ? contactsApi.removeFavorite({ targetType, targetId, originId: getContactFavoriteOriginId() }).then((r) => r.data)
        : contactsApi.addFavorite({ targetType, targetId, originId: getContactFavoriteOriginId() }).then((r) => r.data),
    onSuccess: async () => {
      // SSE 의 자기 이벤트는 작성 탭에서 건너뛰므로 이 성공 경로가 active 연락처 조회를 한 번 맡는다.
      await qc.cancelQueries({ queryKey: contactKeys.all })
      await qc.invalidateQueries({ queryKey: contactKeys.all, refetchType: 'active' })
    },
    onError: (e) => {
      // 실패 응답이 모호할 수 있어 연결 상태와 무관하게 서버 상태를 확인한다.
      void qc.cancelQueries({ queryKey: contactKeys.all }).then(() =>
        qc.invalidateQueries({ queryKey: contactKeys.all, refetchType: 'active' }),
      )
      handleApiError(e, '즐겨찾기 변경에 실패했습니다')
    },
  })
}
