// 게시판 TanStack Query 키 팩토리(WP-3158).
import type { QueryKey } from '@tanstack/react-query'

export const boardKeys = {
  all: ['boards'] as const,
  list: () => ['boards', 'list'] as const,
  detail: (id: number) => ['boards', 'detail', id] as const,
  // *All 은 쪽·검색어와 무관하게 무효화할 때 쓰는 앞부분이다.
  postsAll: (id: number) => ['boards', 'posts', id] as const,
  posts: (id: number, page: number, q: string) => [...boardKeys.postsAll(id), page, q] as const,
  recentAll: () => ['boards', 'recent'] as const,
  recent: (page: number) => [...boardKeys.recentAll(), page] as const,
  bookmarksAll: () => ['boards', 'bookmarks'] as const,
  bookmarks: (page: number) => [...boardKeys.bookmarksAll(), page] as const,
  mustReadAll: () => ['boards', 'must-read'] as const,
  mustRead: (page: number) => [...boardKeys.mustReadAll(), page] as const,
  /** 글이 바뀌면 다시 받을 목록 — 그 게시판 목록(번호를 알 때)·최근 글·북마크·필독. 내 변경과 남의 변경 신호가 같은 묶음을 쓴다. */
  postLists: (boardId?: number) => [
    ...(boardId != null ? [boardKeys.postsAll(boardId)] : []),
    boardKeys.recentAll(),
    boardKeys.bookmarksAll(),
    boardKeys.mustReadAll(),
  ],
  /** 필독을 확인하면 목록 말고 다시 받을 것 — 글 상세(「확인」 단추)와 읽음 현황. 확인한 탭과 신호를 받은 다른 탭이 같은 묶음을 쓴다(WP-3633). */
  confirmTargets: (postId: number): { queryKey: QueryKey; exact?: boolean }[] => [
    { queryKey: boardKeys.post(postId), exact: true },
    { queryKey: boardKeys.readStatus(postId) },
  ],
  // 확인할 AI 초안(WP-3169) — 목록·배지·상세를 한 앞부분으로 무효화한다.
  draftsAll: () => ['boards', 'drafts'] as const,
  draftLists: () => [...boardKeys.draftsAll(), 'list'] as const,
  drafts: (page: number) => [...boardKeys.draftLists(), page] as const,
  draft: (id: number) => [...boardKeys.draftsAll(), 'detail', id] as const,
  readStatus: (postId: number) => ['boards', 'read-status', postId] as const,
  post: (id: number) => ['boards', 'post', id] as const,
  comments: (postId: number) => ['boards', 'comments', postId] as const,
  mentionCandidates: (boardId: number) => ['boards', 'mentions', boardId] as const,
}
