// 메일 할 일 「완료된 듯」 확인 카드 한 장(WP-2395) — AI 가 스레드의 새 메일을 보고 완료·취소·동료 처리로 짐작한 건.
// 제목·판정 배지, 근거 인용·시각·이슈 키 줄, 사람이 정하는 「아직 남음」·「완료 확정」(취소된 듯이면 「취소로 닫기」).
import { Check } from 'lucide-react'

import { AiSignalBadge } from '@/components/ai/AiSignalBadge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { likelyDoneConfirmLabel, likelyDoneEvidenceHead, likelyDoneLabel } from '@/lib/mailTodo'
import type { MailTodoLikelyDoneKind, MailTodoSuggestion } from '@/types/mailTodo'

import { MailTodoMetaLine } from './MailTodoMetaLine'

export function MailTodoLikelyDoneCard({
  item,
  kind,
  busy = false,
  onConfirm,
  onKeep,
}: {
  item: MailTodoSuggestion
  /** 판정 종류(호출부가 null 을 걸러 넘긴다). */
  kind: MailTodoLikelyDoneKind
  /** 확정·아직 남음 요청 중 — 두 버튼을 잠근다. */
  busy?: boolean
  onConfirm: () => void
  onKeep: () => void
}) {
  return (
    <div data-testid={`mail-todo-likely-card-${item.id}`} className="rounded-lg border border-border bg-card p-3 text-card-foreground">
      <div className="flex items-start gap-2">
        <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium break-words">{item.title}</span>
          {/* 완료(내가 회신)는 사실에 가까워 일반 배지, 취소·동료 처리는 AI 짐작이라 AI 판단 신호 배지(WP-1529) */}
          {kind === 'DONE' ? (
            <Badge variant="secondary" data-testid={`mail-todo-likely-badge-${item.id}`}>
              {likelyDoneLabel(kind)}
            </Badge>
          ) : (
            <AiSignalBadge variant="info" reason="AI 가 스레드의 새 메일을 보고 판단했습니다" data-testid={`mail-todo-likely-badge-${item.id}`}>
              {likelyDoneLabel(kind)}
            </AiSignalBadge>
          )}
        </div>
      </div>
      <MailTodoMetaLine
        quoteLabel={likelyDoneEvidenceHead(kind)}
        excerpt={item.likelyDoneExcerpt}
        mailUrl={item.likelyDoneMailUrl}
        mailLinkTestId={`mail-todo-likely-link-${item.id}`}
        at={item.likelyDoneAt}
        issueKey={item.issueKey}
      />
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" size="sm" data-testid={`mail-todo-keep-${item.id}`} disabled={busy} onClick={onKeep}>
          아직 남음
        </Button>
        {/* 확정 단추 이름은 닫는 범주를 따른다 — 취소된 듯은 취소 상태로 닫는다 */}
        <Button size="sm" data-testid={`mail-todo-confirm-${item.id}`} disabled={busy} onClick={onConfirm}>
          {likelyDoneConfirmLabel(kind)}
        </Button>
      </div>
    </div>
  )
}
