// 채팅 일정 생성 확인 카드(편집 가능). AI 가 대화에서 추출한 일정 제안.
// 위임자(currentUserId === proposedByUserId) + PENDING 일 때만 제목·시간·장소 편집 + 승인/거부.
// 충돌이 있으면 AiSignalBadge(action)로 "충돌 N건" 경고. 초대 참석자는 세 상태 모두 읽기 전용으로 보인다(#852) —
// 승인하면 그대로 초대되므로 위임자가 누구를 부르는지 확인할 수 있어야 한다. 참석자 편집은 범위 밖.

import { CalendarPlus, CircleCheck, Users } from 'lucide-react'
import { useState } from 'react'

import { AiContent } from '@/components/ai/AiContent'
import { AiSignalBadge } from '@/components/ai/AiSignalBadge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { isLocalRangeReversed, isoToLocalInput, proposalTimeRange } from '@/lib/calendar'
import { allDayDisplayDates, allDayFormRange, allDayRangeFromDates } from '@/lib/calendarEventForm'
import { showAsLabel } from '@/lib/calendarEventView'
import type { MessageProposal } from '@/types/messaging'

interface EventProposalCardProps {
  proposal: MessageProposal
  currentUserId: number
  /** 편집된 override(미수정 필드는 생략) 를 받아 승인. */
  onConfirm: (overrides: {
    title?: string
    startsAt?: string
    endsAt?: string
    location?: string
  }) => void
  onReject: () => void
  busy?: boolean
}

// 표시(ISO → datetime-local)는 공용 isoToLocalInput 사용 — 브라우저 로컬 변환(오프셋 무시 slice 금지, 06시 버그).

// ⚠️ datetime-local 값(오프셋 없음)을 서버 OffsetDateTime 으로 보내려면 오프셋이 있는 ISO 로 변환해야 한다.
// 오프셋 없는 'YYYY-MM-DDTHH:mm' 를 그대로 보내면 백엔드 OffsetDateTime.parse 가 실패한다(라이브에서만 터지는 버그).
// new Date(local) 은 datetime-local 을 브라우저 로컬 시각으로 해석 → toISOString() 은 UTC 오프셋(Z) 포함 ISO 반환.
function toOffsetIso(local: string): string | undefined {
  if (!local) return undefined
  return new Date(local).toISOString()
}

/**
 * 종일 제안의 날짜 칸 초기값(종료는 마지막 날 포함, WP-1120) — 캘린더 일정 폼과 같은 변환(allDayFormRange → allDayDisplayDates)이라
 * UTC 자정·현지 자정 저장 모두 같은 날짜로 보인다. 종료가 없으면 하루 일정으로 연다.
 */
function initialAllDayDates(proposal: MessageProposal): { startDate: string; endDate: string } {
  if (!proposal.allDay || !proposal.startsAt) return { startDate: '', endDate: '' }
  const range = allDayFormRange({ startsAt: proposal.startsAt, endsAt: proposal.endsAt ?? proposal.startsAt })
  return allDayDisplayDates(range.start, range.end)
}

/**
 * 표시 형식 한 줄(WP-2928). 승인하면 이 값으로 일정이 만들어지므로 위임자가 확인할 수 있어야 한다.
 * 기본값 busy(또는 값 없음)는 showAsLabel 이 null 을 돌려 줄을 숨긴다.
 */
function ShowAsLine({ proposal }: { proposal: MessageProposal }) {
  const label = showAsLabel(proposal.showAs)
  if (!label) return null
  return (
    <div className="text-xs text-muted-foreground" data-testid={`event-proposal-show-as-${proposal.id}`}>
      표시 형식: {label}
    </div>
  )
}

/** 초대 참석자 한 줄(#852). 없으면 렌더하지 않는다. 이름이 길거나 많아도 줄바꿈으로 카드 폭 안에 머문다. */
function AttendeeLine({ proposal }: { proposal: MessageProposal }) {
  if (!proposal.attendees?.length) return null
  return (
    <div
      className="flex items-start gap-1 text-xs text-muted-foreground"
      data-testid={`event-proposal-attendees-${proposal.id}`}
    >
      <Users className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        <span className="sr-only">참석자: </span>
        {proposal.attendees.map((a) => a.name).join(', ')}
      </span>
    </div>
  )
}

export function EventProposalCard({
  proposal,
  currentUserId,
  onConfirm,
  onReject,
  busy,
}: EventProposalCardProps) {
  const isDelegator = currentUserId === proposal.proposedByUserId
  const isPending = proposal.status === 'PENDING'

  const [title, setTitle] = useState(proposal.title ?? '')
  const [startsAt, setStartsAt] = useState(isoToLocalInput(proposal.startsAt))
  const [endsAt, setEndsAt] = useState(isoToLocalInput(proposal.endsAt))
  const [location, setLocation] = useState(proposal.location ?? '')
  // 종일 제안은 시각 칸 대신 날짜 칸으로 고친다(WP-1120) — 시각 칸이면 UTC 자정이 「09:00」으로 보여 시각 일정처럼 읽혔다.
  const allDay = !!proposal.allDay
  const [initialDates] = useState(() => initialAllDayDates(proposal))
  const [startDate, setStartDate] = useState(initialDates.startDate)
  const [endDate, setEndDate] = useState(initialDates.endDate)

  const conflictCount = proposal.conflicts?.length ?? 0
  // 종료가 시작과 같거나 앞서면 승인 전에 막는다 — 예전엔 그대로 보내 서버 원문 오류가 토스트에 떴다(WP-727).
  // 종일은 종료가 마지막 날을 포함하므로 같은 날은 하루 일정이고, 앞설 때만 막는다.
  const rangeReversed = allDay
    ? !!startDate && !!endDate && endDate < startDate
    : isLocalRangeReversed(startsAt, endsAt)

  // 승인 때 보낼 시작·종료 override. 종일 날짜를 고치지 않았으면 보내지 않아 제안 저장값(저장 규약 그대로)을 쓰고,
  // 고쳤으면 캘린더 폼처럼 현지 자정 경계 [시작일, 마지막 날 + 1) 로 보낸다(서버는 종일 여부를 제안 저장값으로 유지한다).
  function rangeOverrides(): { startsAt?: string; endsAt?: string } {
    if (!allDay) return { startsAt: toOffsetIso(startsAt), endsAt: toOffsetIso(endsAt) }
    if (startDate === initialDates.startDate && endDate === initialDates.endDate) return {}
    const range = allDayRangeFromDates(startDate, endDate)
    return { startsAt: toOffsetIso(range.start), endsAt: toOffsetIso(range.end) }
  }

  return (
    <div
      data-testid={`event-proposal-card-${proposal.id}`}
      // 위임자가 고칠 수 있는 동안은 채팅 목록이 이 행을 접지 않는다(WP-3282) — 접으면 고친 값이 AI 원래 값으로 돌아간다.
      data-keep-mounted={isPending && isDelegator ? '' : undefined}
      className="@container rounded-md border bg-card p-3 text-sm"
    >
      <AiContent label="AI 제안">
        <div className="flex items-center gap-1 font-medium text-foreground">
          <CalendarPlus className="h-4 w-4 text-ai-accent" aria-hidden />
          AI가 일정 생성을 제안했습니다
        </div>
      </AiContent>

      {/* 충돌 경고 — 결정적 계산 결과(서버) 노출. */}
      {conflictCount > 0 && (
        <div className="mt-2" data-testid={`event-proposal-conflicts-${proposal.id}`}>
          <AiSignalBadge variant="action">충돌 {conflictCount}건</AiSignalBadge>
          <ul className="mt-1 text-xs text-muted-foreground">
            {proposal.conflicts!.map((c, i) => (
              <li key={c.id ?? `conflict-${i}`}>· {c.title}</li>
            ))}
          </ul>
        </div>
      )}

      {/* 3-way: PENDING+위임자=편집 폼 / PENDING+비위임자=읽기+대기표시 / 확정or거부=읽기 */}
      {isPending && isDelegator ? (
        // 위임자만 제목·시간·장소 편집 + 승인/거부 버튼
        <div className="mt-2 space-y-2">
          <Input
            data-testid={`event-proposal-title-${proposal.id}`}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200} // 서버 상한(CalendarEventRequest.title) — 넘긴 채 승인하면 400 이었다(WP-687)
            placeholder="제목"
          />
          {/* 시작·종료 — 카드 폭이 좁으면(모바일 채팅 등) 세로로 쌓아 칸마다 날짜·시각이 다 보이게 한다. 한 줄에 반씩 두면 시각이 잘려
              몇 시 일정인지 모른 채 승인하게 된다(WP-593). 뷰포트가 아니라 카드 폭(@container)으로 정해 좁은 패널 안에서도 맞는다. */}
          <div className="grid grid-cols-1 gap-2 @md:grid-cols-2">
            <Input
              type={allDay ? 'date' : 'datetime-local'}
              aria-label={allDay ? '시작일' : '시작'}
              data-testid={`event-proposal-starts-${proposal.id}`}
              value={allDay ? startDate : startsAt}
              onChange={(e) => (allDay ? setStartDate : setStartsAt)(e.target.value)}
            />
            <Input
              type={allDay ? 'date' : 'datetime-local'}
              aria-label={allDay ? '종료일' : '종료'}
              data-testid={`event-proposal-ends-${proposal.id}`}
              value={allDay ? endDate : endsAt}
              onChange={(e) => (allDay ? setEndDate : setEndsAt)(e.target.value)}
              aria-invalid={rangeReversed || undefined}
              aria-describedby={rangeReversed ? `event-proposal-range-error-${proposal.id}` : undefined}
            />
          </div>
          {rangeReversed && (
            <p
              id={`event-proposal-range-error-${proposal.id}`}
              data-testid={`event-proposal-range-error-${proposal.id}`}
              role="alert"
              className="text-xs text-destructive"
            >
              {allDay ? '종료일은 시작일보다 앞설 수 없습니다' : '종료는 시작보다 뒤여야 합니다'}
            </p>
          )}
          <Input
            data-testid={`event-proposal-location-${proposal.id}`}
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            maxLength={200} // 서버 상한(CalendarEventRequest.location)
            placeholder="장소(선택)"
          />
          <ShowAsLine proposal={proposal} />
          <AttendeeLine proposal={proposal} />
          <div className="flex gap-2">
            <Button
              size="sm"
              data-testid={`event-proposal-confirm-${proposal.id}`}
              disabled={busy || rangeReversed}
              onClick={() =>
                onConfirm({
                  title,
                  // datetime-local → 오프셋 포함 ISO 로 변환해 전달(서버 OffsetDateTime 파싱 가능).
                  ...rangeOverrides(),
                  location: location || undefined,
                })
              }
            >
              승인
            </Button>
            <Button
              size="sm"
              variant="ghost"
              data-testid={`event-proposal-reject-${proposal.id}`}
              disabled={busy}
              onClick={onReject}
            >
              거부
            </Button>
          </div>
        </div>
      ) : isPending ? (
        // 비위임자: 제안 내용(읽기) + "확인 대기 중" 한 블록으로 통합
        <div
          className="mt-2 text-xs text-muted-foreground"
          data-testid={`event-proposal-pending-${proposal.id}`}
        >
          <div>{proposal.title}</div>
          {proposal.startsAt && (
            <div>{proposalTimeRange(proposal.startsAt, proposal.endsAt, proposal.allDay)}</div>
          )}
          {proposal.location && <div>장소: {proposal.location}</div>}
          <ShowAsLine proposal={proposal} />
          <AttendeeLine proposal={proposal} />
          <div className="mt-1 font-medium">확인 대기 중</div>
        </div>
      ) : (
        // CONFIRMED / REJECTED: 읽기 전용 요약
        <div className="mt-2 text-xs text-muted-foreground">
          <div>{proposal.title}</div>
          {proposal.startsAt && (
            <div>{proposalTimeRange(proposal.startsAt, proposal.endsAt, proposal.allDay)}</div>
          )}
          {proposal.location && <div>장소: {proposal.location}</div>}
          <ShowAsLine proposal={proposal} />
          <AttendeeLine proposal={proposal} />
        </div>
      )}

      {/* CONFIRMED: 일정 보기 링크(result_issue_key="event:{id}"). */}
      {proposal.status === 'CONFIRMED' && proposal.resultIssueKey?.startsWith('event:') && (
        <div
          className="mt-2 flex items-center gap-1 text-xs text-muted-foreground"
          data-testid={`event-proposal-confirmed-${proposal.id}`}
        >
          <CircleCheck className="h-3.5 w-3.5 text-ai-accent" />
          <a
            className="underline"
            href={`/calendar?event=${proposal.resultIssueKey.slice('event:'.length)}`}
          >
            일정 보기
          </a>
        </div>
      )}

      {proposal.status === 'REJECTED' && (
        <div
          className="mt-2 text-xs text-muted-foreground"
          data-testid={`event-proposal-rejected-${proposal.id}`}
        >
          거부됨
        </div>
      )}
    </div>
  )
}
