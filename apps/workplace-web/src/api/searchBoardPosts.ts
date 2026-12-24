// WP-3444 통합 검색 — 내가 읽을 수 있는 모든 게시판의 글 검색 API(GET /api/v1/search/board-posts). 작성일 최신순, (createdAt, id) 커서로 이어 받는다.
import type { MatchedAttachment } from '@/types/board'

import { client } from './client'

/** 게시글 검색 결과 1건 — excerpt 는 본문에서 맞은 곳 주변 한 줄, 본문이 맞지 않았거나(제목·작성자) 글자로 보일 수 없으면 null. */
export interface BoardPostSearchItem {
  id: number
  boardId: number
  boardName: string
  title: string
  authorName: string
  excerpt: string | null
  /** 서버가 준 문자열 그대로 커서에 쓴다 — Date 로 바꾸면 마이크로초가 잘려 경계 행이 빠지거나 겹친다. */
  createdAt: string
  /** 첨부로만 맞은 글의 맞은 첨부(WP-3451). */
  matchedAttachment?: MatchedAttachment | null
}

export interface BoardPostSearchPage {
  items: BoardPostSearchItem[]
  hasMore: boolean
}

/** 다음 쪽 커서 — 이전 쪽 마지막 행의 시각(받은 문자열 그대로)과 id. */
export interface BoardPostSearchCursor {
  beforeAt: string
  beforeId: number
}

/** 제목·본문·작성자 이름·첨부에 q 가 들어간 글을 최신순으로 찾는다. before 가 있으면 그 행 다음(더 오래된) 쪽. */
export async function searchBoardPosts(
  q: string,
  before: BoardPostSearchCursor | null,
  size: number,
  signal?: AbortSignal,
): Promise<BoardPostSearchPage> {
  const { data } = await client.get<BoardPostSearchPage>('/search/board-posts', {
    params: { q, size, ...(before ? { beforeAt: before.beforeAt, beforeId: before.beforeId } : {}) },
    signal,
  })
  return data
}
