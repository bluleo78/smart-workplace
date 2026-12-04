// 「볼 것」 상자(WP-2266) — 사람 노드 카드 위쪽에, 이 일을 넘기며 앞사람이 남긴 의견(handoff)과 대기 중인 질문을 먼저 보인다.
// 왜: 일을 받은 사람이 노드 지시보다 앞사람의 보고를 먼저 읽어야 하는데, 지시가 카드를 채워 보고가 묻혔다.
// 질문(있으면)이 의견보다 위다 — 답이 급한 쪽이 먼저 보인다. 의견·질문이 둘 다 없으면 아무것도 그리지 않는다.
// WP-2344: 의견은 접힌 채 「이름: 첫 줄 요약」 한 줄만 보이고, 「자세히」 로 머리 줄 + 전체 마크다운을 편다(긴 원문이 결정 줄을 묻지 않게).
// 의견이 한 줄뿐이면 펼칠 것이 없어 「자세히」 도 없다 — 다만 좁은 화면에서 그 한 줄이 잘리면 「자세히」 를 둔다(리뷰 후속).
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { MarkdownMessage } from '@/components/ai/MarkdownMessage'
import { IssueMentionChip } from '@/components/mentions/IssueMentionChip'
import type { RenderMention } from '@/components/mentions/parseMessageSegments'
import { Button } from '@/components/ui/button'
import { formatRelativeTime } from '@/lib/formatters'
import type { WorkflowHandoffView } from '@/lib/workflow'
import { handoffSummaryLine, mentionTokensAsNames, questionFirstLine } from '@/lib/workflowRuns'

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

/**
 * 요약 줄이 화면에서 실제로 잘렸는지(WP-2344 리뷰 후속) — 글자 수(80자) 기준만으로는 좁은 화면(360px)에서 line-clamp 로 잘려도
 * 「자세히」가 없어 나머지를 볼 길이 없었다. 요소의 내용 높이·폭이 보이는 칸보다 크면 잘린 것으로 보고, 칸 크기가 바뀌면 다시 잰다.
 */
function useClamped(text: string, enabled: boolean) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [clamped, setClamped] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    // 이미 펼칠 것이 있으면(more) 잴 필요가 없다 — 관찰자·강제 레이아웃 읽기를 건너뛴다.
    if (!el || !enabled) {
      setClamped(false)
      return
    }
    // 반올림 오차(소수 픽셀)로 잘림을 잘못 보지 않게 1px 여유를 둔다.
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text, enabled])
  return { ref, clamped }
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
  const hasHandoff = handoff != null && comment.trim() !== ''
  // 질문 원문은 여러 줄일 수 있어 첫 줄만 보인다(나머지는 챗에서).
  const rawQuestionLine = questionFirstLine(question)
  // 의견 멘션과 질문 멘션을 합친 이름 맵 — 질문 줄과 요약 줄이 함께 쓴다(질문 노드는 handoff 가 null 이라 질문 멘션만 있다).
  const names = new Map([...mentions, ...(questionMentions ?? [])].map((m): [number, string] => [m.id, m.name]))
  // 질문 줄은 평문이라 칩 대신 「@이름」 글자로 바꾼다(WorkflowRunDetail 과 같은 방식).
  const questionLine =
    rawQuestionLine == null
      ? null
      : mentionTokensAsNames(rawQuestionLine, names)
  // 접힌 한 줄 요약 — 「넘긴 사람(없으면 앞 노드 이름): 첫 줄」, 멘션 토큰은 이름으로.
  const summary = hasHandoff ? handoffSummaryLine(comment) : null
  const summaryText = summary && handoff ? `${handoff.by?.name ?? handoff.fromNodeName ?? handoff.fromNodeKey}: ${mentionTokensAsNames(summary.line, names)}` : ''
  // 훅은 아래 이른 반환보다 먼저 부른다.
  const { ref: summaryRef, clamped } = useClamped(summaryText, summary != null && !summary.more)
  // 펼칠 것이 있으면 「자세히」 — 원문에 더 볼 것이 있거나(more) 화면이 요약 줄을 잘랐을 때.
  const canExpand = summary != null && (summary.more || clamped)
  if (!hasHandoff && !questionLine) return null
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
      {hasHandoff && summary && (
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            {/* 요약은 한 줄로 자른다 — 첫 줄이 긴 문단이어도 결정 줄을 밀어내지 않게(전문은 「자세히」·title). */}
            <p ref={summaryRef} className="line-clamp-1 min-w-0 break-all text-sm" title={summaryText} data-testid="workflow-handoff-summary">
              {summaryText}
            </p>
            {/* 넘긴 시각은 접힌 채로도 보인다 — 한 줄 의견은 펼칠 곳이 없어 언제 넘겼는지 알 길이 없었다. 머리 줄 전체는 title 로. */}
            <span className="text-xs text-muted-foreground" title={headLine(handoff)} data-testid="workflow-handoff-time">
              {formatRelativeTime(handoff.at)}
            </span>
            {canExpand && (
              <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
                {open ? '접기' : '자세히'}
              </Button>
            )}
            {commentTo && (
              <Link to={commentTo} className="text-xs text-primary hover:underline">
                댓글에서 보기
              </Link>
            )}
          </div>
          {open && canExpand && (
            <div className="min-w-0 space-y-1">
              <span className="text-xs font-medium text-muted-foreground" data-testid="workflow-handoff-head">
                {headLine(handoff)}
              </span>
              <div data-testid="workflow-handoff-body">
                <MarkdownMessage className="break-words text-sm" mentions={mentions} renderMention={renderMention}>{comment}</MarkdownMessage>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
