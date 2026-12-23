// 게시글 상세·저장·삭제·북마크·멘션 후보 훅(WP-3158).
import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { boardsApi } from '../../api/boards'
import { handleApiError } from '../../lib/api-error'
import type { BoardPostDetail, SaveBoardPostRequest } from '../../types/board'
import { boardKeys } from './boardKeys'
import { invalidateDrafts } from './useBoardDrafts'

/** 글 상세 조회 옵션 — 화면과 사이드바가 같은 캐시를 본다. */
const postQuery = (postId: number | null) =>
  queryOptions({
    queryKey: boardKeys.post(postId ?? 0),
    queryFn: () => boardsApi.post(postId as number).then((r) => r.data),
  })

/**
 * 글 상세 — id 가 null(숫자가 아닌 주소)이면 요청하지 않는다.
 * fresh 는 고치기 화면용 — 캐시가 있어도 다시 받아, 옛 version 으로 폼을 열지 않게 한다.
 */
export function useBoardPost(postId: number | null, { fresh = false }: { fresh?: boolean } = {}) {
  return useQuery({
    ...postQuery(postId),
    enabled: postId != null,
    refetchOnMount: fresh ? 'always' : true,
  })
}

/** 사이드바가 글 화면에서 「지금 게시판」을 아는 길 — 화면이 받아 둔 캐시만 읽고 스스로 요청하지 않는다. */
export function useCachedPostBoardId(postId: number | null): number | undefined {
  return useQuery({
    ...postQuery(postId),
    enabled: false,
    select: (post) => post.boardId,
  }).data
}

/** 글이 바뀌면 그 게시판 목록·최근 글·북마크·확인할 필독을 다시 받는다(제목·댓글 수·북마크·필독 배지). */
export function invalidatePostLists(queryClient: QueryClient, boardId: number) {
  return Promise.all(
    [boardKeys.postsAll(boardId), boardKeys.recentAll(), boardKeys.bookmarksAll(), boardKeys.mustReadAll()].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey }),
    ),
  )
}

/** 새 글(postId null)·고치기 저장 — 응답을 상세 캐시에 심어 곧바로 열 수 있게 한다. */
export function useSaveBoardPost(boardId: number, postId: number | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: SaveBoardPostRequest) =>
      (postId == null ? boardsApi.createPost(boardId, body) : boardsApi.updatePost(postId, body)).then((r) => r.data),
    onSuccess: (saved, { draftId }) => {
      if (draftId != null) void invalidateDrafts(queryClient)
      queryClient.setQueryData(boardKeys.post(saved.id), saved)
      // 필독 날짜가 바뀌면 글쓴이 확인·대상도 달라진다(WP-3167).
      void queryClient.invalidateQueries({ queryKey: boardKeys.readStatus(saved.id) })
      void invalidatePostLists(queryClient, boardId)
    },
    // 초안이 그사이 게시·버려졌으면(409) 목록·배지에도 남아 있지 않게 다시 받는다.
    onError: (_, { draftId }) => {
      if (draftId != null) void invalidateDrafts(queryClient)
    },
  })
}

/** 글 삭제. 지운 글의 상세·댓글 캐시는 화면을 옮긴 뒤 useDropBoardPost 로 버린다 — 먼저 버리면 떠나는 화면이 다시 부른다. */
export function useDeleteBoardPost(boardId: number, postId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => boardsApi.deletePost(postId),
    onSuccess: () => void invalidatePostLists(queryClient, boardId),
    onError: (error) => handleApiError(error, '글을 삭제하지 못했습니다'),
  })
}

export function useDropBoardPost() {
  const queryClient = useQueryClient()
  return (postId: number) => {
    queryClient.removeQueries({ queryKey: boardKeys.post(postId) })
    queryClient.removeQueries({ queryKey: boardKeys.comments(postId) })
    queryClient.removeQueries({ queryKey: boardKeys.readStatus(postId) })
  }
}

/**
 * 받아 둔 상세의 일부만 바꾼다. 갱신 시각은 그대로 둔다 — 새 값으로 바뀌면 고치기 화면이 이 옛 본문·version 을 「방금 받은 글」로 알고 폼을 연다.
 */
function patchCachedPost(queryClient: QueryClient, postId: number, patch: (post: BoardPostDetail) => Partial<BoardPostDetail>) {
  const queryKey = boardKeys.post(postId)
  queryClient.setQueryData<BoardPostDetail>(queryKey, (post) => (post ? { ...post, ...patch(post) } : post), {
    updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt,
  })
}

/**
 * 조회수 기록 — 서버는 부를 때마다 1 을 올리고 본문 없이 204 를 주므로, 성공하면 받아 둔 상세에도 1 을 더하고 목록을 새로 받게 한다.
 * 그사이 상세를 받고 있었거나 새로 받았으면 그 값이 이 조회를 셌는지 알 수 없어, 더하지 않고 다시 받는다(받는 중인 요청은 버린다).
 * 실패는 알리지 않는다.
 */
export function useRecordBoardView(boardId: number, postId: number) {
  const queryClient = useQueryClient()
  return async () => {
    const queryKey = boardKeys.post(postId)
    const before = queryClient.getQueryState(queryKey)
    try {
      await boardsApi.view(postId)
    } catch {
      return
    }
    const after = queryClient.getQueryState(queryKey)
    const untouched =
      before?.fetchStatus === 'idle' && after?.fetchStatus === 'idle' && after.dataUpdatedAt === before.dataUpdatedAt
    if (untouched) patchCachedPost(queryClient, postId, (post) => ({ viewCount: post.viewCount + 1 }))
    else void queryClient.invalidateQueries({ queryKey, exact: true })
    void invalidatePostLists(queryClient, boardId)
  }
}

/** 북마크 담기·빼기 — 인자는 지금 담겨 있는가. */
export function useToggleBookmark(boardId: number, postId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (bookmarked: boolean) => (bookmarked ? boardsApi.unbookmark(postId) : boardsApi.bookmark(postId)),
    onSuccess: (_, bookmarked) => {
      patchCachedPost(queryClient, postId, () => ({ bookmarked: !bookmarked }))
      void invalidatePostLists(queryClient, boardId)
    },
    onError: (error) => handleApiError(error, '북마크를 바꾸지 못했습니다'),
  })
}

/** 본문 멘션 후보 — 게시판에 쓸 수 있을 때만 요청한다(enabled). */
export function useBoardMentionCandidates(boardId: number, { enabled }: { enabled: boolean }) {
  return useQuery({
    enabled,
    queryKey: boardKeys.mentionCandidates(boardId),
    queryFn: () => boardsApi.mentionCandidates(boardId).then((r) => r.data),
  })
}
