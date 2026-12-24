// AI 위임 작업 「AI별」 보기(WP-1201) — AI 한 명이 한 줄(모바일은 카드)인 명단과 상태별 칩.
// Buildkite 에이전트 목록·콜센터 현황판처럼 「상태 + 그 상태로 있은 시간 · 지금 하는 일 · 맡은 일 자리」를 한눈에 둔다.
// 대표 상태·정렬·건수 판정은 lib/aiRoster.ts(RosterRow), 여기서는 그리기만 한다.
import { Link } from 'react-router-dom'

import type { AiAgentWork } from '@/api/aiAgents'
import { AgentLastReport } from '@/components/ai/agentWork/AgentWorkBits'
import { aiSignalBadgeClass } from '@/components/ai/aiMarker'
import { AiSignalBadge, AiSignalMark } from '@/components/ai/AiSignalBadge'
import { Badge, badgeVariants } from '@/components/ui/badge'
import { AssigneeAvatar } from '@/components/users/UserAvatar'
import { agentStateTone, issueChatPath } from '@/lib/agentWork'
import { ROSTER_LABEL, ROSTER_STATES, type RosterRow, type RosterState, sinceLine } from '@/lib/aiRoster'
import { formatIssueKey } from '@/lib/issueKey'
import { LIST_HEAD_CELL_CLASS } from '@/lib/listStyles'
import { cn } from '@/lib/utils'
import { RETURN_FOCUS_RING_CLASS } from '@/pages/projects/hooks/useIssueReturnFocus'

import { ToggleChips } from '../aiTasks/ToggleChips'

const DASH = <span className="text-muted-foreground">—</span>

const issuePath = (w: AiAgentWork) => `/projects/${w.projectKey}/issues/${w.number}`

/** 대표 상태 배지 — 작업 행 배지(AgentStateBadge)와 같은 톤: 답변 필요는 AI 신호 채움, 작업 중은 AI 신호 옅게, 차단됨 경고,
 *  끊김은 옅은 위험, 기다림은 흐린 윤곽, 쉬는 중은 성공(일손이 남음). */
export function RosterStateBadge({ state, 'data-testid': testId }: { state: RosterState; 'data-testid'?: string }) {
  const label = ROSTER_LABEL[state]
  if (state === 'needs' || state === 'working')
    return <AiSignalBadge variant={state === 'needs' ? 'action' : 'info'} data-testid={testId}>{label}</AiSignalBadge>
  if (state === 'blocked') return <Badge variant="warning" data-testid={testId}>{label}</Badge>
  if (state === 'offline')
    return (
      <Badge variant="outline" className="border-destructive/20 bg-destructive/10 text-destructive" data-testid={testId}>
        {label}
      </Badge>
    )
  if (state === 'idle') return <Badge variant="success" data-testid={testId}>{label}</Badge>
  return <Badge variant="outline" className="text-muted-foreground" data-testid={testId}>{label}</Badge>
}

/** 맡은 일 칩 — 이슈 키를 작업 상태 톤(작업 행 배지와 같다)으로. 누르면 그 이슈(답변 필요는 이슈 챗). 제목·보고는 툴팁.
 *  data-row-title 을 단다 — 상세를 닫고 돌아오면 이 링크에 초점을 돌린다(WP-3344).
 *  상태가 무엇이든 같은 Link 하나를 그리고 모양(클래스·AI 표식)만 바꾼다 — AiSignalBadge·Badge 로 나눠 그리면
 *  30초 갱신으로 상태가 바뀔 때 링크가 새로 만들어져 거기 있던 초점이 body 로 떨어진다(WP-3423). */
function WorkChip({ w, testId }: { w: AiAgentWork; testId: string }) {
  const tone = agentStateTone(w.state)
  const signal = tone === 'action' || tone === 'info'
  return (
    <Link
      to={w.state === 'INPUT_REQUIRED' ? issueChatPath(w.projectKey, w.number) : issuePath(w)}
      title={`${w.title}${w.note ? ` — ${w.note}` : ''}`}
      data-testid={testId}
      data-row-title
      className={
        signal
          ? cn(aiSignalBadgeClass(tone), 'font-mono hover:opacity-90')
          : cn(
              badgeVariants({ variant: tone === 'warning' ? 'warning' : 'outline' }),
              'font-mono',
              tone !== 'warning' && 'text-muted-foreground',
            )
      }
    >
      {signal && <AiSignalMark />}
      {formatIssueKey(w.projectKey, w.number)}
    </Link>
  )
}

/** 자리 막대를 칸으로 그리는 최대 상한 — 이보다 크면 비율 막대로 그린다(WP-2239). */
const SEAT_CELL_MAX = 5

/**
 * 자리 막대 — 상한(AI 마다 agents[].slotLimit, WP-1754) 중 쓰는 자리를 칸으로. 빈 칸이 보이면 더 맡길 수 있다는 뜻.
 * 상한이 5 를 넘으면(WP-2239: 최대 20) 칸이 w-24 열을 넘쳐 다음 열을 덮으므로, 두 자리 「n/상한」 숫자까지
 * w-24 안에 들도록 5 칸보다 좁은 고정 폭(w-12)의 비율 막대 하나로 그린다(채움 = used/limit, used 는 limit 으로 캡).
 */
function SlotMeter({ used, limit, testId }: { used: number; limit: number; testId: string }) {
  const full = used >= limit
  return (
    <span className="inline-flex items-center gap-1.5" title={`동시 진행 ${used}/${limit}`} data-testid={testId}>
      {limit <= SEAT_CELL_MAX ? (
        <span className="inline-flex gap-0.5" aria-hidden>
          {Array.from({ length: limit }, (_, i) => (
            <span key={i} className={cn('h-1.5 w-3 rounded-full', i < used ? (full ? 'bg-warning' : 'bg-primary') : 'bg-muted')} />
          ))}
        </span>
      ) : (
        <span className="inline-flex h-1.5 w-12 overflow-hidden rounded-full bg-muted" aria-hidden data-testid={`${testId}-bar`}>
          <span
            className={cn('h-full', full ? 'bg-warning' : 'bg-primary')}
            style={{ width: `${(Math.min(used, limit) / limit) * 100}%` }}
          />
        </span>
      )}
      <span className={cn('text-xs tabular-nums', full ? 'text-warning-text' : 'text-muted-foreground')}>
        {used}/{limit}
      </span>
    </span>
  )
}

/** 맡은 일 — 진행 중 칩들 + 못 보는 프로젝트 건수 + 검토 대기 건수. */
function WorkChips({ row, tid }: { row: RosterRow; tid: string }) {
  const hidden = row.agent.hiddenWorks
  if (row.active.length === 0 && hidden === 0 && row.reviews === 0) return DASH
  return (
    // 묶음 키(data-row-group) — 같은 이슈가 「지금 하는 일」·다른 AI 에도 보여, 돌아온 초점이 연 자리를 찾게 한다(WP-3344).
    <div className="flex flex-wrap items-center gap-1" data-row-group={`${tid}-work`}>
      {row.active.map((w) => {
        const issueKey = formatIssueKey(w.projectKey, w.number)
        return (
          // 초점 복귀 훅은 표식 요소의 자손에서 링크를 찾아 칩을 감싼다. contents 라 배치는 그대로다(WP-3344).
          <span key={issueKey} className="contents" data-menu-origin={issueKey}>
            <WorkChip w={w} testId={`${tid}-work-${issueKey}`} />
          </span>
        )
      })}
      {hidden > 0 && (
        <span className="text-xs text-muted-foreground" title="볼 수 없는 프로젝트의 작업" data-testid={`${tid}-hidden`}>
          +다른 프로젝트 {hidden}
        </span>
      )}
      {row.reviews > 0 && (
        <span className="text-xs text-muted-foreground" data-testid={`${tid}-reviews`}>검토 대기 {row.reviews}</span>
      )}
    </div>
  )
}

/** 이름 칸 — 아바타(연결 점) + 이름 + 설명 첫 줄. 연결 점은 외부 AI 만(서버 안 AI 는 판단하지 않는다). */
function AgentName({ row, tid }: { row: RosterRow; tid: string }) {
  const a = row.agent
  const role = a.description?.split('\n')[0]?.trim()
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="relative shrink-0">
        <AssigneeAvatar user={a.agent} size="sm" />
        {a.connected !== null && (
          <span
            className={cn(
              'absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-card',
              a.connected ? 'bg-success' : 'bg-destructive',
            )}
            title={a.connected ? '연결됨' : '연결 끊김'}
            data-testid={`${tid}-live`}
            data-connected={a.connected}
          />
        )}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-medium" title={a.agent.name}>{a.agent.name}</span>
        {role && <span className="truncate text-xs text-muted-foreground" title={role}>{role}</span>}
      </span>
    </div>
  )
}

/** 지금 하는 일 — 대표 작업의 키·제목과 한 줄 보고. 쉬는 중이면 「맡은 일 없음」. */
function LeadWork({ row, tid }: { row: RosterRow; tid: string }) {
  const w = row.lead
  if (!w) return <span className="text-muted-foreground" data-testid={`${tid}-lead`}>맡은 일 없음</span>
  const issueKey = formatIssueKey(w.projectKey, w.number)
  return (
    // 초점 복귀 표식(WP-3344) — 상세를 닫고 돌아오면 이 이슈·이 묶음의 제목 링크를 다시 찾는다.
    // 이슈로 key 를 주지 않는다 — 재조회로 대표 작업이 바뀔 때 링크가 새로 만들어지면 거기 있던 초점이 body 로 떨어진다.
    <div
      className="flex min-w-0 flex-col gap-0.5"
      data-testid={`${tid}-lead`}
      data-menu-origin={issueKey}
      data-row-group={`${tid}-lead`}
    >
      <Link to={issuePath(w)} className="flex min-w-0 items-baseline gap-2 hover:underline" title={w.title} data-row-title>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">{issueKey}</span>
        <span className="truncate font-medium">{w.title}</span>
      </Link>
      {w.note && <span className="truncate text-xs text-muted-foreground" title={w.note}>{w.note}</span>}
    </div>
  )
}

/** 상태 칸 — 대표 상태 배지 + 「n분째」 + (대표가 차단됨이 아닐 때) 「차단 n」. 모바일 카드는 오른쪽 정렬(align=end). */
function StateCell({ row, tid, now, align = 'start' }: { row: RosterRow; tid: string; now: number; align?: 'start' | 'end' }) {
  const line = sinceLine(row, now)
  return (
    <div className={cn('flex flex-col gap-1', align === 'end' ? 'shrink-0 items-end' : 'items-start')}>
      <RosterStateBadge state={row.state} data-testid={`${tid}-state`} />
      {line && <span className="text-xs text-muted-foreground" data-testid={`${tid}-since`}>{line}</span>}
      {/* 대표 상태가 차단됨이 아닌데 막힌 행이 있으면 건수를 따로 보인다 — 작업 중인 AI 를 「차단됨」으로 덮지 않으면서
          막힌 일이 있다는 사실은 숨기지 않는다. 대표 상태가 차단됨이면 배지가 이미 말하므로 세지 않는다. */}
      {row.state !== 'blocked' && row.blocked > 0 && (
        <span className="text-xs text-warning-text" data-testid={`${tid}-blocked`}>차단 {row.blocked}</span>
      )}
    </div>
  )
}

/** 마지막 보고 — 가장 최근에 보고한 작업 행 그대로(무소식이면 경고색). */
function LastReport({ row, tid }: { row: RosterRow; tid: string }) {
  return row.latest ? <AgentLastReport w={row.latest} data-testid={`${tid}-last`} /> : DASH
}

const rowTid = (row: RosterRow) => `ai-agent-${row.agent.agent.id}`

/** 데스크톱 표 — 열: AI · 상태 · 지금 하는 일 · 맡은 일 · 자리 · 마지막 보고. */
export function AiRosterTable({ rows, now }: { rows: RosterRow[]; now: number }) {
  return (
    <div className="overflow-x-auto" data-testid="ai-roster-table">
      {/* 최소 폭 60rem = 고정 칸 합 50rem(AI 13 + 상태 9 + 맡은 일 15 + 자리 7 + 마지막 보고 6) + 지금 하는 일 최소 10rem(이슈 키 + 제목 말줄임이 보이는 폭).
          1280 화면의 명단 칸(약 60.5rem)에 들어가 가로 스크롤이 생기지 않는 값이다 — 더 올리면 1280 에서도 스크롤한다.
          자리는 5칸 막대 + 「5/5」가 약 94px 라 w-24(96px)에서는 오른쪽 padding 을 넘쳐 마지막 보고에 2px 로 붙었다 — w-28 + pr-3 으로 띄운다.
          이보다 좁으면 감싸개(overflow-x-auto)가 가로로 스크롤한다 — 좁은 화면에서 지금 하는 일 칸이 쪼그라들어
          이슈 키가 잘리거나 옆 칸에 닿는 것을 막는다(WP-2997). */}
      <table className="w-full min-w-[60rem] table-fixed text-sm">
        <thead>
          <tr className="border-b">
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-52')}>AI</th>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-36')}>상태</th>
            <th className={LIST_HEAD_CELL_CLASS}>지금 하는 일</th>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-60')}>맡은 일</th>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-28')}>자리</th>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-24')}>마지막 보고</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const tid = rowTid(row)
            return (
              // data-roster-row — 링크가 사라질 때 초점을 이어 받는 행 표식(WP-3423). 행이 초점을 받으면 링을 보인다.
              <tr
                key={row.agent.agent.id}
                className={cn('row-divider align-top hover:bg-accent', RETURN_FOCUS_RING_CLASS)}
                data-testid={tid}
                data-roster-row
              >
                <td className="py-3 pr-3"><AgentName row={row} tid={tid} /></td>
                <td className="py-3 pr-3"><StateCell row={row} tid={tid} now={now} /></td>
                <td className="py-3 pr-4"><LeadWork row={row} tid={tid} /></td>
                <td className="py-3 pr-3"><WorkChips row={row} tid={tid} /></td>
                <td className="py-3 pr-3"><SlotMeter used={row.agent.slotsUsed} limit={row.agent.slotLimit} testId={`${tid}-slots`} /></td>
                <td className="py-3"><LastReport row={row} tid={tid} /></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** 모바일 카드 — 머리(이름·상태) · 지금 하는 일 · 맡은 일 + 자리 · 마지막 보고. */
export function AiRosterMobileList({ rows, now }: { rows: RosterRow[]; now: number }) {
  return (
    <ul className="divide-y rounded-lg border bg-card" data-testid="ai-roster-mobile">
      {rows.map((row) => {
        const tid = rowTid(row)
        return (
          // data-roster-row — 데스크톱 표의 행과 같은 초점 표식(WP-3423).
          <li key={row.agent.agent.id} className={cn('space-y-2 p-3', RETURN_FOCUS_RING_CLASS)} data-testid={tid} data-roster-row>
            <div className="flex items-start justify-between gap-2">
              <AgentName row={row} tid={tid} />
              <StateCell row={row} tid={tid} now={now} align="end" />
            </div>
            <LeadWork row={row} tid={tid} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <WorkChips row={row} tid={tid} />
              <span className="flex items-center gap-3">
                <SlotMeter used={row.agent.slotsUsed} limit={row.agent.slotLimit} testId={`${tid}-slots`} />
                <LastReport row={row} tid={tid} />
              </span>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** 상태별 칩 — 이슈별 보기의 빠른 필터 칩과 같은 칩 줄(ToggleChips). 켜진 칩을 다시 누르면 해제(전체). */
export function AiRosterChips({
  state,
  counts,
  onChange,
}: {
  state: RosterState | null
  counts?: Record<RosterState | 'all', number>
  onChange: (s: RosterState | null) => void
}) {
  const chips = [
    { key: 'all' as const, label: '전체', on: state === null, count: counts?.all, onClick: () => onChange(null) },
    ...ROSTER_STATES.map((s) => ({
      key: s,
      label: ROSTER_LABEL[s],
      on: state === s,
      count: counts?.[s],
      onClick: () => onChange(state === s ? null : s),
    })),
  ]
  return <ToggleChips chips={chips} label="AI 상태" testIds={{ row: 'ai-roster-chips', chip: 'ai-roster-chip', count: 'ai-roster-count' }} />
}
