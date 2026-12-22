// 게시판 글 목록·최근 글·북마크 조회 훅(WP-3158). page 는 0부터.
import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { boardsApi } from '../../api/boards'
import { boardKeys } from './boardKeys'

/** 한 쪽의 글 수. */
const PAGE_SIZE = 20

/** 게시판의 글 — 쪽·검색어를 바꾸는 동안 같은 게시판의 앞 결과만 이어 보인다. */
export function useBoardPosts(boardId: number, page: number, q: string) {
  return useQuery({
    queryKey: boardKeys.posts(boardId, page, q),
    queryFn: () => boardsApi.posts(boardId, { page, size: PAGE_SIZE, q: q || undefined }).then((r) => r.data),
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === boardId ? previous : undefined),
  })
}

export function useRecentPosts(page: number) {
  return useQuery({
    queryKey: boardKeys.recent(page),
    queryFn: () => boardsApi.recent({ page, size: PAGE_SIZE }).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
}

export function useBookmarkPosts(page: number) {
  return useQuery({
    queryKey: boardKeys.bookmarks(page),
    queryFn: () => boardsApi.bookmarks({ page, size: PAGE_SIZE }).then((r) => r.data),
    placeholderData: keepPreviousData,
  })
}
