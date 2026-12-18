// 메일 할 일 「직접 완료」 카드 한 장(WP-2973) — 사용자가 「이미 완료」로 옮기거나 「완료로 담기」로 담은 제안.
// 제목·「이미 완료」 배지, 「보낸 사람 · 메일 제목 · 처리 시각 · 이슈 키」 줄, 「되돌리기」. 이슈 키는 완료로 담은 건에만 있다.
import { CheckCheck, Undo2 } from 'lucide-react'
import { Link } from 'react-router-dom'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatTodayOrMonthDayClock } from '@/lib/formatters'
import type { MailTodoSuggestion } from '@/types/mailTodo'

import { MailTodoMetaLine } from './MailTodoMetaLine'

export function MailTodoCompletedCard({
  item,
  reopening = false,
  onReopen,
}: {
  item: MailTodoSuggestion
  /** 되돌리기 요청 중 — 연타 방지. */
  reopening?: boolean
  onReopen: () => void
}) {
  const sender = item.fromName || item.fromAddress || ''
  return (
    <div data-testid={`mail-todo-completed-${item.id}`} className="rounded-lg border border-border bg-card p-3 text-card-foreground">
      <div className="flex items-start gap-2">
        <CheckCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium break-words">{item.title}</span>
          {/* 사용자가 직접 내린 결정이라 AI 판단 배지가 아닌 중립 배지 */}
          <Badge variant="secondary" data-testid={`mail-todo-completed-badge-${item.id}`}>이미 완료</Badge>
        </div>
      </div>
      {/* 보낸 사람 · 메일 제목은 원본 메일 링크, 이어서 처리 시각·이슈 키(없으면 생략) */}
      <MailTodoMetaLine
        lead={
          <Link to={item.mailUrl} className="rounded hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            {sender && <>{sender} · </>}
            {item.subject || '(제목 없음)'}
          </Link>
        }
        at={item.decidedAt}
        formatAt={(at) => `처리 ${formatTodayOrMonthDayClock(at)}`}
        issueKey={item.issueKey}
      />
      <div className="mt-2 flex justify-end">
        <Button variant="ghost" size="sm" data-testid={`mail-todo-reopen-${item.id}`} disabled={reopening} onClick={onReopen}>
          <Undo2 className="size-4" aria-hidden />
          되돌리기
        </Button>
      </div>
    </div>
  )
}
