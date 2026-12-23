// 게시판 화면 컨텍스트 builder(WP-3158). 목록은 식별자 없이, 글 화면은 게시판 도구 인자(postId·boardId)를 싣는다(WP-3169).
import type { AiScreenContext } from '@/types/aiScreenContext'

import { buildFacts, buildRefs, clip, LIMITS, withListState } from '../common'

export interface BoardContextInput {
  /** 게시판 이름 또는 「최근 글」·「북마크」. */
  label: string
  q: string
  /** 조회 전이면 undefined — 미로드 값은 보내지 않는다. */
  count?: number
  hasMore?: boolean
}

/** 게시판 글 목록 화면 — 목록 이름·검색어·건수 scope. */
export function buildBoardContext(input: BoardContextInput): AiScreenContext {
  return {
    view: '게시판',
    scope: withListState({ label: input.label, facts: buildFacts([['검색어', input.q]]) }, input),
  }
}

/** 글 화면 — 「이 글 요약해 줘」가 되게 글·게시판 id 를 싣는다. 글을 불러온 뒤에만 부른다(WP-3169). */
export function buildBoardPostContext(post: {
  boardId: number
  boardName: string
  postId: number
  title: string
}): AiScreenContext {
  return {
    view: '게시글',
    focus: {
      type: '게시글',
      label: clip(post.title, LIMITS.label),
      refs: buildRefs({ postId: post.postId, boardId: post.boardId }),
    },
    scope: { label: clip(post.boardName, LIMITS.label) },
  }
}
