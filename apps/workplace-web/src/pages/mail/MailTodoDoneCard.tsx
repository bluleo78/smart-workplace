// 메일 할 일 「완료」 카드 한 장(WP-2394) — 답장이 와서 자동 완료된 회신 대기 건.
// 제목·자동 완료 배지, 근거 답장 인용·완료 시각·이슈 키 줄, 되돌릴 수 있을 때만 「되돌리기」.
import { Check, Undo2 } from 'lucide-react'
import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { AiSignalBadge } from '@/components/ai/AiSignalBadge'
import { Button } from '@/components/ui/button'
import { formatListTime } from '@/lib/formatters'
import { issueKeyPath } from '@/lib/mailTodo'
import type { MailTodoSuggestion } from '@/types/mailTodo'

export function MailTodoDoneCard({
  item,
  undoing = false,
  onUndo,
}: {
  item: MailTodoSuggestion
  /** 되돌리기 요청 중 — 연타 방지. */
  undoing?: boolean
  onUndo: () => void
}) {
  const issueHref = item.issueKey ? issueKeyPath(item.issueKey) : null
  // 한 줄의 조각 — 받은 답장 인용(없으면 생략)·완료 시각·이슈 키를 「 · 」로 잇는다. 인용은 답장 메일 경로가 있으면 그 메일 링크로 만든다.
  const parts: ReactNode[] = []
  if (item.replyExcerpt) {
    const quote = `「${item.replyExcerpt}」`
    parts.push(
      <>
        받은 답장:{' '}
        {item.replyMailUrl ? (
          <Link to={item.replyMailUrl} data-testid={`mail-todo-reply-link-${item.id}`} className="rounded hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            {quote}
          </Link>
        ) : (
          quote
        )}
      </>,
    )
  }
  if (item.autoCompletedAt) parts.push(formatListTime(item.autoCompletedAt))
  if (item.issueKey) {
    parts.push(
      issueHref ? (
        <Link to={issueHref} className="font-medium text-primary hover:underline">
          {item.issueKey}
        </Link>
      ) : (
        item.issueKey
      ),
    )
  }
  return (
    <div data-testid={`mail-todo-done-card-${item.id}`} className="rounded-lg border border-border bg-card p-3 text-card-foreground">
      <div className="flex items-start gap-2">
        <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium break-words">{item.title}</span>
          {/* 자동 완료는 AI 가 답장을 판정해 내린 결론 — AI 판단 신호 배지로 표시한다(WP-1529) */}
          <AiSignalBadge variant="info" reason="AI 가 받은 답장을 보고 완료로 판정했습니다" data-testid={`mail-todo-auto-badge-${item.id}`}>
            자동 완료
          </AiSignalBadge>
        </div>
      </div>
      <p className="mt-1.5 pl-6 text-xs text-muted-foreground break-words">
        {parts.map((part, i) => (
          <Fragment key={i}>
            {i > 0 && ' · '}
            {part}
          </Fragment>
        ))}
      </p>

      {item.undoable && (
        <div className="mt-2 flex justify-end">
          <Button variant="ghost" size="sm" data-testid={`mail-todo-undo-${item.id}`} disabled={undoing} onClick={onUndo}>
            <Undo2 className="size-4" aria-hidden />
            되돌리기
          </Button>
        </div>
      )}
    </div>
  )
}
