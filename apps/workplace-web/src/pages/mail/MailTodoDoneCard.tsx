// 메일 할 일 「완료」 카드 한 장(WP-2394) — 답장이 와서 자동 완료된 회신 대기 건.
// 제목·자동 완료 배지, 근거 답장 인용·완료 시각·이슈 키 줄, 되돌릴 수 있을 때만 「되돌리기」.
import { Check, Undo2 } from 'lucide-react'

import { AiSignalBadge } from '@/components/ai/AiSignalBadge'
import { Button } from '@/components/ui/button'
import type { MailTodoSuggestion } from '@/types/mailTodo'

import { MailTodoMetaLine } from './MailTodoMetaLine'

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
      <MailTodoMetaLine
        quoteLabel="받은 답장:"
        excerpt={item.replyExcerpt}
        mailUrl={item.replyMailUrl}
        mailLinkTestId={`mail-todo-reply-link-${item.id}`}
        at={item.autoCompletedAt}
        issueKey={item.issueKey}
      />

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
