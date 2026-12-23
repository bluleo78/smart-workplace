// AI 초안(WP-3169) 훅 — 확인할 초안 목록(사이드바 배지·목록 화면), 상세(글쓰기 화면), 버리기.
import { keepPreviousData, type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { boardsApi } from '../../api/boards'
import { handleApiError } from '../../lib/api-error'
import { boardKeys } from './boardKeys'
import { notificationKeys } from './notificationKeys'

const PAGE_SIZE = 20

/** 홈 AI 가 내 이름으로 만든 초안은 알림 이벤트가 오지 않아, 배지는 주기적으로도 다시 받는다. */
const DRAFTS_REFETCH_MS = 5 * 60_000

/** 내가 확인할 초안 — totalElements 가 배지 수다. page 는 0부터. */
export function useBoardDrafts(page = 0) {
  return useQuery({
    queryKey: boardKeys.drafts(page),
    queryFn: () => boardsApi.drafts({ page, size: PAGE_SIZE }).then((r) => r.data),
    placeholderData: keepPreviousData,
    refetchInterval: DRAFTS_REFETCH_MS,
    refetchOnWindowFocus: true,
  })
}

/** 초안 상세 — id 가 null 이면 요청하지 않는다. 캐시가 있어도 다시 받아, 이미 사라진 초안을 열지 않게 한다. */
export function useBoardDraft(draftId: number | null) {
  return useQuery({
    queryKey: boardKeys.draft(draftId ?? 0),
    queryFn: () => boardsApi.draft(draftId as number).then((r) => r.data),
    enabled: draftId != null,
    refetchOnMount: 'always',
  })
}

/** 게시·버리기 뒤 — 초안(목록·배지·상세)과, 서버가 초안과 함께 지운 알림(목록·안 읽은 수)을 다시 받는다. */
export function invalidateDrafts(queryClient: QueryClient) {
  return Promise.all(
    [boardKeys.draftsAll(), notificationKeys.all].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  )
}

/** 초안 버리기 — 실패(이미 게시·버림)해도 다시 받아 사라진 줄을 없앤다. */
export function useDiscardBoardDraft() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (draftId: number) => boardsApi.discardDraft(draftId),
    onError: (error) => handleApiError(error, '초안을 버리지 못했습니다'),
    onSettled: () => invalidateDrafts(queryClient),
  })
}
