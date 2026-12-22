// 게시글 댓글 조회·쓰기·고치기·지우기 훅(WP-3158).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { boardsApi } from '../../api/boards'
import { extractApiErrorCode, handleApiError } from '../../lib/api-error'
import { boardKeys } from './boardKeys'
import { invalidatePostLists } from './useBoardPost'

/** 댓글 전체(오래된 순). */
export function useBoardComments(postId: number) {
  return useQuery({
    queryKey: boardKeys.comments(postId),
    queryFn: () => boardsApi.comments(postId).then((r) => r.data),
  })
}

/**
 * 댓글이 바뀌면 댓글 목록을 먼저 다시 받고(입력을 비우기 전에 새 댓글이 보이게) 댓글 수가 실린 목록도 새로 받는다.
 * 열린 글 화면은 상세의 댓글 수를 쓰지 않아 상세는 낡음 표시만 한다(다음에 열 때 받는다).
 */
function useRefreshComments(boardId: number, postId: number) {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: boardKeys.post(postId), refetchType: 'none' })
    void invalidatePostLists(queryClient, boardId)
    return queryClient.invalidateQueries({ queryKey: boardKeys.comments(postId) })
  }
}

/**
 * 그사이 댓글이 꺼졌으면(409) 글을 다시 받는다 — 그대로 두면 입력칸이 남아 계속 실패한다. 입력칸이 사라지며 그 안의 오류도 함께 사라지므로 토스트로도 알린다.
 */
function useOnCommentError(postId: number) {
  const queryClient = useQueryClient()
  return (error: unknown) => {
    if (extractApiErrorCode(error) !== 'BOARD_COMMENTS_DISABLED') return
    handleApiError(error, '댓글을 쓸 수 없는 게시판입니다')
    void queryClient.invalidateQueries({ queryKey: boardKeys.post(postId) })
  }
}

export function useAddBoardComment(boardId: number, postId: number) {
  const refresh = useRefreshComments(boardId, postId)
  const onError = useOnCommentError(postId)
  return useMutation({ mutationFn: (body: string) => boardsApi.addComment(postId, body), onSuccess: refresh, onError })
}

export function useUpdateBoardComment(boardId: number, postId: number) {
  const refresh = useRefreshComments(boardId, postId)
  const onError = useOnCommentError(postId)
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: string }) => boardsApi.updateComment(id, body),
    onSuccess: refresh,
    onError,
  })
}

export function useDeleteBoardComment(boardId: number, postId: number) {
  const refresh = useRefreshComments(boardId, postId)
  return useMutation({ mutationFn: (id: number) => boardsApi.deleteComment(id), onSuccess: refresh })
}
