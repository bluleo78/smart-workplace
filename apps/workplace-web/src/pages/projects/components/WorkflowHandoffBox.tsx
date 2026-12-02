// 「볼 것」 상자(WP-2266) — 사람 노드 카드 위쪽에, 이 일을 넘기며 앞사람이 남긴 의견(handoff)과 대기 중인 질문을 먼저 보인다.
// 왜: 일을 받은 사람이 노드 지시보다 앞사람의 보고를 먼저 읽어야 하는데, 지시가 카드를 채워 보고가 묻혔다.
// 질문(있으면)이 의견보다 위다 — 답이 급한 쪽이 먼저 보인다. 의견·질문이 둘 다 없으면 아무것도 그리지 않는다.
import { useCallback, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import { MarkdownMessage } from '@/components/ai/MarkdownMessage'
import { IssueMentionChip } from '@/components/mentions/IssueMentionChip'
import type { RenderMention } from '@/components/mentions/parseMessageSegments'
import { Button } from '@/components/ui/button'
import { formatRelativeTime } from '@/lib/formatters'
import type { WorkflowHandoffView } from '@/lib/workflow'
import { mentionTokensAsNames, questionFirstLine } from '@/lib/workflowRuns'

/** 접을 기준 — 빈 줄을 뺀 줄 수·글자 수(렌더 높이가 아니라 글로 판정해 jsdom 에서도 같게 동작한다). */
const HANDOFF_COLLAPSE_LINES = 10
const HANDOFF_COLLAPSE_CHARS = 800

interface Props {
  /** 넘겨받은 의견 — 없으면 의견 부분이 없다 */
  handoff: WorkflowHandoffView | null | undefined
  /** 대기 중인 질문 첫 줄 — 없으면 질문 줄이 없다 */
  question: string | null
  /** 지금 노드의 대기 질문 속 멘션(WP-2266) — 질문 노드는 handoff 가 없어 질문 줄의 <@id> 를 이 목록으로 푼다 */
  questionMentions?: { id: number; name: string }[] | null
  /** 「댓글에서 보기」 이동 주소 — 모르면 링크를 그리지 않는다 */
  commentTo?: string
  /** 「챗에서 보기」 이동 주소 — 모르면 링크를 그리지 않는다 */
  chatTo?: string
}

/** 의견이 긴가 — 접을지 가른다(빈 줄은 세지 않는다). */
function isLong(text: string): boolean {
  return text.split('\n').filter((l) => l.trim() !== '').length > HANDOFF_COLLAPSE_LINES || text.length > HANDOFF_COLLAPSE_CHARS
}

/**
 * 머리 줄 — '볼 것 · 앞 노드 이름 · 넘긴 사람 · 상대 시각'.
 * 왜: 누가 언제 넘긴 의견인지 한눈에 알려야 하고, 노드 이름에 '보고' 를 덧붙이면 실제 이름('검토 대기 보고')과 겹쳐 어색하다.
 * 이름이 없으면(옛 서버·질문 노드) 노드 키로 대신한다.
 */
function headLine(h: WorkflowHandoffView): string {
  const parts = ['볼 것', h.fromNodeName ?? h.fromNodeKey]
  if (h.by) parts.push(h.by.name)
  parts.push(formatRelativeTime(h.at))
  return parts.join(' · ')
}

export function WorkflowHandoffBox({ handoff, question, questionMentions, commentTo, chatTo }: Props) {
  const [open, setOpen] = useState(false)
  // 서버가 풀어 준 멘션 — 의견 칩(MarkdownMessage)과 질문 줄(평문 이름)이 같은 이름표를 쓴다.
  const mentions = useMemo(() => handoff?.mentions ?? [], [handoff?.mentions])
  // <@id> 토큰 → 이슈 댓글과 같은 이름 칩(코드 안의 토큰은 MarkdownMessage 가 글자 그대로 둔다).
  const renderMention = useCallback<RenderMention>(
    (seg, key) => <IssueMentionChip key={key} seg={seg} testId={`comment-mention-chip-${seg.id}`} />,
    [],
  )
  const comment = handoff?.comment ?? ''
  const long = isLong(comment)
  const hasHandoff = handoff != null && comment.trim() !== ''
  // 질문 원문은 여러 줄일 수 있어 첫 줄만 보인다(나머지는 챗에서).
  const rawQuestionLine = questionFirstLine(question)
  // 질문 줄은 평문이라 칩 대신 「@이름」 글자로 바꾼다(WorkflowRunDetail 과 같은 방식).
  // 의견 멘션과 질문 멘션을 합친 이름 맵을 쓴다(질문 노드는 handoff 가 null 이라 질문 멘션만 있다).
  const questionLine =
    rawQuestionLine == null
      ? null
      : mentionTokensAsNames(rawQuestionLine, new Map([...mentions, ...(questionMentions ?? [])].map((m) => [m.id, m.name])))
  if (!hasHandoff && !questionLine) return null
  const collapsed = long && !open
  return (
    <div className="min-w-0 space-y-2 rounded-md border bg-background/60 p-2" data-testid="workflow-handoff-box">
      {questionLine && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1" data-testid="workflow-handoff-question">
          <p className="min-w-0 break-words">{`「${questionLine}」`}</p>
          {chatTo && (
            <Link to={chatTo} className="text-xs text-primary hover:underline">
              챗에서 보기
            </Link>
          )}
        </div>
      )}
      {hasHandoff && (
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs font-medium text-muted-foreground">
            <span data-testid="workflow-handoff-head">
              {headLine(handoff)}
            </span>
            {commentTo && (
              <Link to={commentTo} className="font-normal text-primary hover:underline">
                댓글에서 보기
              </Link>
            )}
          </div>
          <div className={collapsed ? 'max-h-40 overflow-hidden' : undefined} data-testid="workflow-handoff-body">
            <MarkdownMessage className="break-words text-sm" mentions={mentions} renderMention={renderMention}>{comment}</MarkdownMessage>
          </div>
          {long && (
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? '접기' : '전체 보기'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
