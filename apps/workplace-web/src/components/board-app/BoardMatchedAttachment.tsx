// 첨부로만 맞은 글의 「어느 첨부의 어디」 한 줄(WP-3451) — 표·카드·모바일 목록이 함께 쓴다.
import { Paperclip } from 'lucide-react'

import { LabeledSnippet } from '@/components/search/LabeledSnippet'
import { cn } from '@/lib/utils'
import type { MatchedAttachment } from '@/types/board'

/** 내용이 맞으면 「이름: 발췌」, 이름이 맞으면(excerpt null) 이름만. 맞은 쪽에만 강조를 건다. */
export function BoardMatchedAttachment({ match, q, className }: { match: MatchedAttachment; q: string; className?: string }) {
  const { fileName, excerpt } = match
  return (
    <span data-testid="board-matched-attachment" className={cn('flex min-w-0 items-center text-xs text-muted-foreground', className)}>
      <Paperclip className="mr-1 h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="sr-only">첨부에서 찾음 </span>
      {excerpt == null ? (
        <LabeledSnippet text={fileName} q={q} textTitle={fileName} />
      ) : (
        <LabeledSnippet label={fileName} text={excerpt} q={q} />
      )}
    </span>
  )
}
