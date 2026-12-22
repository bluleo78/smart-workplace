// 게시글 본문 읽기 화면(WP-3158) — 상세와 쓰기 화면의 「미리보기」가 같이 써 저장 전 모습이 저장 뒤와 같다.
import { useCallback } from 'react'

import { MarkdownMessage } from '@/components/ai/MarkdownMessage'
import { IssueMentionChip } from '@/components/mentions/IssueMentionChip'
import type { RenderMention } from '@/components/mentions/parseMessageSegments'
import type { MentionUser } from '@/components/mentions/types'

import { BoardPostImage } from './BoardPostImage'

/** mentions 는 참조가 안정된 목록을 넘긴다 — 바뀌면 본문 그림이 다시 마운트된다. */
export function BoardPostBody({ boardId, body, mentions }: { boardId: number; body: string; mentions: MentionUser[] }) {
  const renderImage = useCallback(
    (p: { src?: string; alt?: string }) => <BoardPostImage boardId={boardId} {...p} />,
    [boardId],
  )
  const renderMention = useCallback<RenderMention>(
    (seg, key) => <IssueMentionChip key={key} seg={seg} testId={`board-mention-chip-${seg.id}`} />,
    [],
  )
  return (
    <MarkdownMessage bodyText renderImage={renderImage} mentions={mentions} renderMention={renderMention}>
      {body}
    </MarkdownMessage>
  )
}
