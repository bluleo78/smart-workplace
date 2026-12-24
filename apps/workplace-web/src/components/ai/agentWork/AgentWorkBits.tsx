// AI 작업 진행 표시 부품(WP-377) — 상태 배지·도구 칩·진행률·마지막 보고. 계산은 lib/agentWork.ts 에 있다.
import { AlertTriangle, Clock } from 'lucide-react'
import { Link } from 'react-router-dom'

import { AiSignalBadge } from '@/components/ai/AiSignalBadge'
import { relTime } from '@/components/ai/relTime'
import { Badge } from '@/components/ui/badge'
import { ACTION_REQUIRED_LABEL, AGENT_STATE_LABEL, type AgentDisplayState, agentStateTone, agentToolLabel, lastReportKind, nextRunLabel, OVERDUE_TOOLTIP, progressView, STALE_TOOLTIP, unreportedTooltip, workerOfflineTooltip } from '@/lib/agentWork'
import { cn } from '@/lib/utils'
import { RUN_STATUS_TONE } from '@/lib/workflow'
import type { AgentWorkView } from '@/types/issue'

/** 경고 아이콘 하나짜리 표시 — label 이 접근 가능한 이름이자 툴팁이다(무소식·예정 지남 공용). */
function WarningMark({ label, 'data-testid': testId }: { label: string; 'data-testid'?: string }) {
  return (
    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning-text" role="img" aria-label={label} data-testid={testId}>
      <title>{label}</title>
    </AlertTriangle>
  )
}

/** 예정 지남 표시(WP-3422) — 데스크톱 표의 최근 보고 앞에 아이콘만 둔다. 보일지는 호출부가 isNextRunOverdue 로 정한다. */
export function AgentOverdueMark({ 'data-testid': testId }: { 'data-testid'?: string }) {
  return <WarningMark label={OVERDUE_TOOLTIP} data-testid={testId} />
}

/** AI 진행 배지 — 톤은 agentStateTone: 사람이 할 일은 AI 판단신호 action(채움), 작업 중 info, 차단됨 경고, 완료 성공·실패 위험(WP-396), 그 외(일시 중지·작업 예정·시작 전·취소·반려)는 흐린 윤곽. */
export function AgentStateBadge({
  state,
  stale,
  to,
  onClick,
  hint,
  suffix,
  hideIcon,
  'data-testid': testId,
}: {
  state: AgentDisplayState
  /** 대표 작업 기록이 보고가 끊긴(stale) 것인지(WP-2689) — 작업 기록에서 온 상태일 때만 준다(조치 필요·사람 차례·시작 전은 넘기지 않는다). */
  stale?: boolean
  /** 주면 칩이 그 경로로 가는 링크가 된다 — 어느 상태에 줄지는 호출부가 정한다(예: 「답변 필요」만 이슈 챗 딥링크). */
  to?: string
  /** 주면 칩이 버튼이 된다 — 같은 화면 안에서 여는 동작(이슈 상세 AI 진행 칸의 「답변 필요」 → 채팅 드로워, WP-1079). AI 신호 톤(action·info)만. */
  onClick?: () => void
  /** 마우스 올리면 보이는 설명(title) — 누르는 배지는 누르면 하는 일, 그 밖은 상태 설명(WP-3422). */
  hint?: string
  /** 상태 라벨 뒤에 붙일 짧은 글자 — 좁은 표에서 진행률 칸을 숨길 때 「작업 중 64%」처럼 진행률을 배지에 합친다(WP-917). */
  suffix?: string
  /** WP-2636: AI 신호 톤(답변·검토·작업 중)의 ✨ 아이콘을 뺀다 — 이미 AI 표식이 있는 상자 안에서 반복하지 않는다. */
  hideIcon?: boolean
  'data-testid'?: string
}) {
  const badge = renderBadge()
  if (!stale) return badge
  return (
    <span className="inline-flex items-center gap-1">
      {badge}
      {/* 무소식 표시(WP-2689) — 대표 작업이 2시간 넘게 보고가 없을 때. 상태 글자는 그대로 둔다. */}
      <WarningMark label={STALE_TOOLTIP} data-testid={testId ? `${testId}-stale` : 'agent-stale-mark'} />
    </span>
  )

  // 상태별 배지 본체 — 무소식 아이콘과 분리해 그린다.
  function renderBadge() {
    // 조치 필요(WP-2362) — AI 작업 상태가 아니라 멈춘 워크플로우 실행이라 AGENT_STATE_LABEL·톤 표에 없고, 실행 상태 SUSPENDED 와 같은 빨간 톤으로 직접 그린다.
    if (state === 'ACTION_REQUIRED') {
      const text = suffix ? `${ACTION_REQUIRED_LABEL} ${suffix}` : ACTION_REQUIRED_LABEL
      const cls = cn('hover:opacity-90', RUN_STATUS_TONE.SUSPENDED)
      return (
        // asChild — 링크가 있을 때만 Badge 가 Link 로 그려진다(title·testid 는 Slot 이 Link 에 넘긴다).
        <Badge variant="outline" className={cls} title={hint} data-testid={testId} asChild={!!to}>
          {to ? <Link to={to}>{text}</Link> : text}
        </Badge>
      )
    }
    const label = suffix ? `${AGENT_STATE_LABEL[state]} ${suffix}` : AGENT_STATE_LABEL[state]
    const tone = agentStateTone(state)
    if (tone === 'action' || tone === 'info') return <AiSignalBadge variant={tone} to={to} onClick={onClick} reason={hint} hideIcon={hideIcon} data-testid={testId}>{label}</AiSignalBadge>
    if (tone === 'muted') return <Badge variant="outline" className="text-muted-foreground" title={hint} data-testid={testId}>{label}</Badge>
    // 실패 — Badge 에 옅은 위험 variant 가 없어 success·warning 과 같은 결(/10 바탕·/20 테두리)의 tint 를 디자인 토큰으로 입힌다(진한 destructive 채움은 과하다).
    if (tone === 'destructive')
      return (
        <Badge variant="outline" className="border-destructive/20 bg-destructive/10 text-destructive" title={hint} data-testid={testId}>
          {label}
        </Badge>
      )
    return <Badge variant={tone} title={hint} data-testid={testId}>{label}</Badge>
  }
}

/** 에이전트 유형 칩 — Claude Code·Cursor 등 실제로 일하는 AI 도구. 도구를 아직 모르면(작업 예정) 아무것도 그리지 않는다.
 *  좁은 줄에서 먼저 줄어들 수 있게 className(min-w-0 shrink 등)을 받고, 글자는 안쪽 span 이 말줄임한다
 *  (flex 컨테이너 자신의 글자에는 말줄임이 걸리지 않는다). */
export function AgentToolChip({
  tool,
  className,
  'data-testid': testId,
}: {
  tool: string | null
  className?: string
  'data-testid'?: string
}) {
  if (!tool) return null
  const label = agentToolLabel(tool)
  return (
    <Badge variant="secondary" className={cn('font-normal', className)} title={label} data-testid={testId}>
      <span className="truncate">{label}</span>
    </Badge>
  )
}

/** 진행률 막대 + 글자 — 진행 정보가 없으면 hideEmpty 일 때 숨기고 아니면 —. variant 'text' 면 막대 없이 글자만(좁은 모바일 메타 줄). */
export function AgentProgress({
  w,
  className,
  variant = 'bar',
  hideEmpty,
  'data-testid': testId,
}: {
  w: Pick<AgentWorkView, 'progress' | 'stepsDone' | 'stepsTotal'>
  className?: string
  variant?: 'bar' | 'text'
  hideEmpty?: boolean
  'data-testid'?: string
}) {
  const v = progressView(w)
  if (!v) return hideEmpty ? null : <span className="text-muted-foreground" data-testid={testId}>—</span>
  return (
    <span className={cn('inline-flex items-center gap-2', className)} data-testid={testId}>
      {variant === 'bar' && (
        <span className="h-1.5 w-8 overflow-hidden rounded-full bg-muted" aria-hidden>
          <span className="block h-full rounded-full bg-primary" style={{ width: `${v.pct}%` }} />
        </span>
      )}
      <span className="text-xs tabular-nums text-muted-foreground">{v.text}</span>
    </span>
  )
}

/**
 * 마지막 보고 칸 — 갈래는 lastReportKind(lib/agentWork)가 정한다(우선순위: 오프라인 > 미시작·무소식 > 보통).
 * - 담당 AI 오프라인(WP-3006): 빨강 ⚠ + 「AI 오프라인」, 툴팁에 끊긴 시각(모르면 「하루 넘게 연결 없음」).
 * - 작업 예정(SUBMITTED)인데 넘겨받고 2시간 넘게 시작 보고가 없음(unreported, WP-3006): 무소식과 같은 노란 ⚠ + 넘겨받은 시각(updatedAt).
 *   아니면 그리지 않는다 — updatedAt 은 행 생성 시각일 뿐 「마지막 보고」가 아니다(표는 hasLastReport 로 미리 묻고 「—」를 그린다).
 * - 작업 중인데 2시간 넘게 소식 없음(stale): 노란 ⚠ + 시각.
 * 종료 작업(endedAt 있음, 완료 보기 WP-396)은 마지막 보고 대신 종료 시각을 보인다 — 목록이 종료 시각순이라 칸과 정렬이 맞도록. 판정은 행마다이고
 * 툴팁에 「종료」/「마지막 보고」를 밝히며,
 * 칸 제목이 없는 곳(모바일 메타 줄)은 endedLabel 로 글자에도 「종료」를 붙인다.
 */
export function AgentLastReport({
  w,
  className,
  endedLabel,
  'data-testid': testId,
}: {
  w: Pick<AgentWorkView, 'updatedAt' | 'stale' | 'state' | 'endedAt' | 'unreported' | 'workerOffline' | 'workerOfflineSince'>
  className?: string
  endedLabel?: boolean
  'data-testid'?: string
}) {
  const kind = lastReportKind(w)
  if (kind === 'none') return null
  if (kind !== 'normal') {
    // 경고 갈래(오프라인·미시작·무소식) — 색·툴팁·글만 다르고 모양은 같다. 오프라인이 빨강으로 가장 급하다(WP-3006).
    const warn =
      kind === 'offline'
        ? {
            tone: 'text-destructive',
            title: workerOfflineTooltip(w.workerOfflineSince ? relTime(w.workerOfflineSince) : null),
            text: 'AI 오프라인',
          }
        : {
            tone: 'text-warning-text',
            title: kind === 'unreported' ? unreportedTooltip(relTime(w.updatedAt)) : STALE_TOOLTIP,
            text: relTime(w.updatedAt),
          }
    return (
      <span className={cn('inline-flex min-w-0 items-center gap-1 text-xs', warn.tone, className)} title={warn.title} data-testid={testId}>
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
        {/* 글만 truncate — inline-flex 상자는 말줄임을 못 그리므로, 좁은 칸(호출부가 min-w-0 로 줄임)에서는 안쪽 글이 「…」로 준다. */}
        <span className="truncate">{warn.text}</span>
      </span>
    )
  }
  // 종료 여부는 행마다 endedAt 으로 정한다 — 완료 보기(칸 제목 「종료」)에서도 조회 사이 다시 시작된 행은 마지막 보고 시각이라 툴팁으로 구분한다.
  const rel = relTime(w.endedAt ?? w.updatedAt)
  const label = w.endedAt ? '종료' : '마지막 보고'
  return (
    // min-w-0 truncate — 좁은 칸(flex 줄 안)에서 줄어들면 말줄임으로 준다. 무소식 갈래와 같이 이 컴포넌트가 자르기를 맡아 호출부는 크기만 정한다.
    <span className={cn('min-w-0 truncate text-xs text-muted-foreground', className)} title={`${label} ${rel}`} data-testid={testId}>
      {w.endedAt && endedLabel ? `종료 ${rel}` : rel}
    </span>
  )
}

/**
 * 다음 회차 시작 예정(WP-450) — 다음 회차 대기(SCHEDULED) 작업에서만 시계 아이콘 + 「내일 09:00 이후」 같은 한 줄을 그린다.
 * 정확한 시각은 마우스 올리면(title) 절대시간으로. suffix 가 있으면 라벨 뒤에 붙인다(레일: 「… 이후」 뒤 「시작」).
 * 한 줄을 지키도록 whitespace-nowrap, 글은 truncate — 좁은 곳은 호출부가 shrink 를 정한다(shrink-0 를 주면 줄지 않고, 안 주면 말줄임).
 */
export function AgentNextRun({
  w,
  suffix,
  className,
  'data-testid': testId,
}: {
  w: Pick<AgentWorkView, 'state' | 'nextRunAt' | 'overdue'>
  suffix?: string
  className?: string
  'data-testid'?: string
}) {
  if (w.state !== 'SCHEDULED') return null
  const label = nextRunLabel(w.nextRunAt)
  // 툴팁: 예정 시각이 2시간 넘게 지났는데 시작 안 했으면(overdue) 경고 문구, 아니면 정확한 시각.
  let tip: string | undefined
  if (w.overdue) tip = OVERDUE_TOOLTIP
  else if (label.absolute) tip = `예정 ${label.absolute}`
  const text = suffix && label.kind === 'at' ? `${label.text} ${suffix}` : label.text
  return (
    <span
      className={cn('inline-flex min-w-0 items-center gap-1 text-xs', w.overdue ? 'text-warning-text' : 'text-muted-foreground', className)}
      title={tip}
      data-testid={testId}
    >
      {w.overdue ? <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden /> : <Clock className="h-3 w-3 shrink-0" aria-hidden />}
      {/* 글만 truncate — 호출부가 shrink 를 허용하면(shrink-0 를 안 주면) 말줄임되고, 아이콘은 그대로 남는다.
          잘린 라벨도 읽히게 글 위 title 에 라벨 전체를 둔다(겉 title 의 경고·정확한 시각은 괄호로 함께 — 글 위에서는 안쪽 title 이 뜬다). */}
      <span className="truncate" title={tip ? `${text} (${tip})` : text}>{text}</span>
    </span>
  )
}
