// 게시판 글·댓글의 AI 작성자 표식(WP-3169) — 작성자가 에이전트일 때만 이름 옆에 「AI」를 붙인다.
// 「AI 초안」(사람이 AI 초안을 게시한 글)과는 다른 표식이다. 줄임 줄에서 이름만 줄고 표식은 남게 줄어들지 않는다.
import { AiLabel } from '@/components/ai/AiLabel'
import type { PersonRef } from '@/types/board'

export function BoardAiMark({ kind }: { kind: PersonRef['kind'] }) {
  if (kind !== 'AGENT') return null
  return <AiLabel className="shrink-0">AI</AiLabel>
}
