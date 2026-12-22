// 필독(WP-3167) 훅 — 확인할 필독 목록(사이드바 배지·필독 화면·홈 위젯이 함께 쓴다), 확인, 읽음 현황, 다시 알림.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { boardsApi } from '../../api/boards'
import { handleApiError } from '../../lib/api-error'
import { boardKeys } from './boardKeys'
import { invalidatePostLists } from './useBoardPost'

/** 한 쪽의 글 수 — 배지와 홈 위젯은 첫 쪽(20)을 함께 쓴다. */
const PAGE_SIZE = 20

/** 확인할 필독을 다시 묻는 간격 — 새 글 알림을 끈 사람이나 고쳐서 필독이 된 글은 알림 이벤트가 오지 않는다. */
const MUST_READ_REFETCH_MS = 5 * 60_000

/** 내가 확인할 필독 — totalElements 가 배지 수다. page 는 0부터. 보이는 화면에서는 주기적으로, 창에 돌아올 때도 다시 받는다. */
export function useMustReadPosts(page = 0, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: boardKeys.mustRead(page),
    queryFn: () => boardsApi.mustRead({ page, size: PAGE_SIZE }).then((r) => r.data),
    placeholderData: keepPreviousData,
    refetchInterval: MUST_READ_REFETCH_MS,
    refetchOnWindowFocus: true,
    enabled,
  })
}

/** 「확인」 — 성공·실패 모두 글·목록·현황을 다시 받는다(실패는 그사이 필독이 끝났거나 대상에서 빠진 것). */
export function useConfirmBoardPost(boardId: number, postId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => boardsApi.confirm(postId),
    onError: (error) => handleApiError(error, '확인하지 못했습니다'),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: boardKeys.post(postId), exact: true }),
        queryClient.invalidateQueries({ queryKey: boardKeys.readStatus(postId) }),
        invalidatePostLists(queryClient, boardId),
      ]),
  })
}

/** 글의 읽음 현황(읽은·안 읽은 사람) — 볼 수 있는 사람의 화면에서만 부른다. */
export function useBoardReadStatus(postId: number) {
  return useQuery({
    queryKey: boardKeys.readStatus(postId),
    queryFn: () => boardsApi.readStatus(postId).then((r) => r.data),
  })
}

/** 안 읽은 사람에게 다시 알림 — 결과와 무관하게 현황을 다시 받는다(오늘 보냄·받을 사람 변화). */
export function useRemindBoardPost(postId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => boardsApi.remind(postId).then((r) => r.data),
    onSuccess: ({ recipientCount }) => toast.success(`${recipientCount}명에게 다시 알렸습니다`),
    onError: (error) => handleApiError(error, '다시 알리지 못했습니다'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: boardKeys.readStatus(postId) }),
  })
}
