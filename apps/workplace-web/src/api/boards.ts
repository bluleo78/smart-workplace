// 게시판 REST API client(WP-3158). 모든 함수는 AxiosResponse 반환 — 호출처에서 .data unwrap.
import type { MentionCandidate } from '../components/mentions/types'
import type {
  BoardAttachment,
  BoardComment,
  BoardDetail,
  BoardPostDetail,
  BoardPostDraftDetail,
  BoardPostDraftRow,
  BoardPostRow,
  BoardReadStatus,
  BoardSummary,
  SaveBoardPostRequest,
  SaveBoardRequest,
} from '../types/board'
import type { PageResponse } from '../types/common'
import { client } from './client'
import { MULTIPART } from './users'

/** multipart `file` 한 개 올리기 — 기본 JSON 헤더를 덮어쓴다(boundary 는 axios 가 채운다). */
function upload<T>(url: string, file: File) {
  const form = new FormData()
  form.append('file', file)
  return client.post<T>(url, form, MULTIPART)
}

export const boardsApi = {
  /** 내가 읽을 수 있는 게시판(전사 → 부서 → 지정 순). */
  list: () => client.get<BoardSummary[]>('/boards'),
  get: (id: number) => client.get<BoardDetail>(`/boards/${id}`),
  create: (body: SaveBoardRequest) => client.post<BoardDetail>('/boards', body),
  update: (id: number, body: SaveBoardRequest) => client.put<BoardDetail>(`/boards/${id}`, body),
  /** 게시판 삭제 — 게시판 이름을 본문에 실어 확인한다. */
  remove: (id: number, confirmName: string) => client.delete<void>(`/boards/${id}`, { data: { confirmName } }),
  /** 새 글 알림 끄기·켜기. */
  mute: (id: number) => client.put<void>(`/boards/${id}/mute`),
  unmute: (id: number) => client.delete<void>(`/boards/${id}/mute`),

  /** 게시판의 글 — page 는 0부터. */
  posts: (boardId: number, params: { page: number; size: number; q?: string }) =>
    client.get<PageResponse<BoardPostRow>>(`/boards/${boardId}/posts`, { params }),
  recent: (params: { page: number; size: number }) =>
    client.get<PageResponse<BoardPostRow>>('/board-posts/recent', { params }),
  bookmarks: (params: { page: number; size: number }) =>
    client.get<PageResponse<BoardPostRow>>('/board-posts/bookmarks', { params }),

  /** 확인할 필독(WP-3167) — totalElements 가 배지 수다. */
  mustRead: (params: { page: number; size: number }) =>
    client.get<PageResponse<BoardPostRow>>('/board-posts/must-read', { params }),
  /** 필독 글 「확인」(204, 멱등). */
  confirm: (postId: number) => client.post<void>(`/board-posts/${postId}/confirm`),
  readStatus: (postId: number) => client.get<BoardReadStatus>(`/board-posts/${postId}/read-status`),
  /** 안 읽은 사람에게 다시 알림 — 글마다 하루 한 번(409). */
  remind: (postId: number) => client.post<{ recipientCount: number }>(`/board-posts/${postId}/remind`),

  /** 내가 확인할 AI 초안(WP-3169) — totalElements 가 배지 수다. */
  drafts: (params: { page: number; size: number }) =>
    client.get<PageResponse<BoardPostDraftRow>>('/board-post-drafts', { params }),
  draft: (draftId: number) => client.get<BoardPostDraftDetail>(`/board-post-drafts/${draftId}`),
  /** 초안 버리기(204). */
  discardDraft: (draftId: number) => client.delete<void>(`/board-post-drafts/${draftId}`),

  post: (postId: number) => client.get<BoardPostDetail>(`/board-posts/${postId}`),
  createPost: (boardId: number, body: SaveBoardPostRequest) =>
    client.post<BoardPostDetail>(`/boards/${boardId}/posts`, body),
  updatePost: (postId: number, body: SaveBoardPostRequest) => client.put<BoardPostDetail>(`/board-posts/${postId}`, body),
  deletePost: (postId: number) => client.delete<void>(`/board-posts/${postId}`),
  /** 조회수 1 올리기 — 상세를 열 때 한 번. */
  view: (postId: number) => client.post<void>(`/board-posts/${postId}/view`),
  bookmark: (postId: number) => client.put<void>(`/board-posts/${postId}/bookmark`),
  unbookmark: (postId: number) => client.delete<void>(`/board-posts/${postId}/bookmark`),

  /** 첨부 한 개를 임시로 올린다 — 글을 저장해야 글에 묶인다. */
  uploadAttachment: (boardId: number, file: File) => upload<BoardAttachment>(`/boards/${boardId}/attachments`, file),
  /** 본문 그림 — 응답의 url 을 본문 마크다운에 그대로 넣는다. */
  uploadImage: (boardId: number, file: File) =>
    upload<{ fileId: number; url: string; name: string }>(`/boards/${boardId}/images`, file),
  /** 본문 멘션 후보 — 글을 쓸 수 있는 사람만 부른다. */
  mentionCandidates: (boardId: number) => client.get<MentionCandidate[]>(`/boards/${boardId}/mention-candidates`),

  comments: (postId: number) => client.get<BoardComment[]>(`/board-posts/${postId}/comments`),
  addComment: (postId: number, body: string) => client.post<BoardComment>(`/board-posts/${postId}/comments`, { body }),
  updateComment: (commentId: number, body: string) => client.put<BoardComment>(`/board-comments/${commentId}`, { body }),
  deleteComment: (commentId: number) => client.delete<void>(`/board-comments/${commentId}`),
}
