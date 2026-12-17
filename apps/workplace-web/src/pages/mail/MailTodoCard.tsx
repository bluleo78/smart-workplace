// 메일 할 일 제안 카드 한 장(WP-2392) — 제목·마감 배지·같은 메일 건수·근거·원본 메일 줄.
// 제안 탭은 「할 일 아님」·「이미 완료」·「담기」 버튼, 담은 탭은 만든 이슈 키 링크를 보인다(onAccept·onDismiss·onComplete 를 넘겼을 때만 버튼).
import { CalendarDays, Check, CheckCheck, ChevronRight, Clock, ListTodo, Mail } from 'lucide-react'
import { Link } from 'react-router-dom'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatListTime } from '@/lib/formatters'
import { issueKeyPath, mailTodoDue } from '@/lib/mailTodo'
import { cn } from '@/lib/utils'
import type { MailTodoSuggestion } from '@/types/mailTodo'

/** 마감 배지 색 — 지남은 destructive, 임박은 warning, 그 밖은 muted(시맨틱 토큰만). */
const DUE_TONE_CLASS = {
  overdue: 'border-destructive/30 bg-destructive/10 text-destructive',
  soon: 'border-warning/20 bg-warning/10 text-warning-text',
  normal: 'border-border text-muted-foreground',
} as const

export function MailTodoCard({
  item,
  sameMailCount = 1,
  onAccept,
  onDismiss,
  onComplete,
  dismissing = false,
  completing = false,
}: {
  item: MailTodoSuggestion
  /** 같은 메일에서 나온 제안 수(전체 SUGGESTED 기준) — 2 이상일 때만 표시. 담은 탭은 넘기지 않는다. */
  sameMailCount?: number
  onAccept?: () => void
  onDismiss?: () => void
  /** 「이미 완료」 — 이슈 없이 제안만 완료로 옮긴다(WP-2973). */
  onComplete?: () => void
  /** 「할 일 아님」 요청 중 — 연타 방지(모든 버튼 비활성). */
  dismissing?: boolean
  /** 「이미 완료」 요청 중 — 연타 방지(모든 버튼 비활성). */
  completing?: boolean
}) {
  // 어느 요청이든 진행 중이면 이 카드의 단추를 모두 막는다 — 같은 제안에 처리가 겹치지 않게.
  const busy = dismissing || completing
  const due = mailTodoDue(item.dueDate)
  const Icon = item.kind === 'AWAITING_REPLY' ? Clock : ListTodo
  const sender = item.fromName || item.fromAddress || ''
  const issueHref = item.issueKey ? issueKeyPath(item.issueKey) : null
  return (
    <div data-testid={`mail-todo-card-${item.id}`} className="rounded-lg border border-border bg-card p-3 text-card-foreground">
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium break-words">{item.title}</span>
          {item.delayed && (
            <Badge variant="outline" data-testid={`mail-todo-delayed-${item.id}`} className="border-destructive/30 bg-destructive/10 text-destructive">
              지연
            </Badge>
          )}
          {sameMailCount >= 2 && <span className="text-xs text-muted-foreground">같은 메일에서 {sameMailCount}건</span>}
          {due && (
            <span
              data-testid={`mail-todo-due-${item.id}`}
              data-tone={due.tone}
              className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs max-sm:basis-full max-sm:w-fit', DUE_TONE_CLASS[due.tone])}
            >
              <CalendarDays className="size-3" aria-hidden />
              {due.label}
            </span>
          )}
        </div>
      </div>
      {item.evidence && (
        <p className="mt-1.5 pl-6 text-xs text-muted-foreground break-words">
          {item.kind === 'AWAITING_REPLY' ? '보낸 메일: ' : ''}「{item.evidence}」
        </p>
      )}
      <Link
        to={item.mailUrl}
        className="mt-2 ml-6 flex items-center gap-1.5 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Mail className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">
          {sender && <>{sender} · </>}
          {item.subject || '(제목 없음)'}
          {item.receivedAt && <> · {formatListTime(item.receivedAt)}</>}
        </span>
        <ChevronRight className="size-3.5 shrink-0" aria-hidden />
      </Link>
      {item.issueKey && (
        <div className="mt-2 flex justify-end">
          {issueHref ? (
            <Link to={issueHref} className="text-xs font-medium text-primary hover:underline">
              {item.issueKey}
            </Link>
          ) : (
            <span className="text-xs font-medium">{item.issueKey}</span>
          )}
        </div>
      )}
      {(onDismiss || onComplete || onAccept) && (
        <div className="mt-2 flex flex-nowrap justify-end gap-2">
          {onDismiss && (
            <Button variant="ghost" size="sm" data-testid={`mail-todo-dismiss-${item.id}`} disabled={busy} onClick={onDismiss}>
              할 일 아님
            </Button>
          )}
          {onComplete && (
            <Button variant="ghost" size="sm" data-testid={`mail-todo-complete-${item.id}`} disabled={busy} onClick={onComplete}>
              <CheckCheck className="size-4" aria-hidden />
              이미 완료
            </Button>
          )}
          {onAccept && (
            <Button variant="outline" size="sm" data-testid={`mail-todo-accept-${item.id}`} disabled={busy} onClick={onAccept}>
              <Check className="size-4" aria-hidden />
              담기
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
