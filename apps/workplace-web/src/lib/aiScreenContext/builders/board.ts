// 게시판 목록 화면 컨텍스트 builder(WP-3158). 게시판 MCP 도구가 아직 없어 refs 는 싣지 않는다.
import type { AiScreenContext } from '@/types/aiScreenContext'

import { buildFacts, withListState } from '../common'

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
