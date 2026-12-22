// 일정 창 참석자 빈 시간(WP-3171) — 참석자 줄 아래에 접힘 요약·펼침 9–18 막대·추천 칩을 그린다.
// 계산은 lib/attendeeFreeBusy(순수), 조회는 useAttendeeFreeBusy 가 맡고 여기는 그리기와 고르기만 한다.
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { MAX_WINDOW_DAYS, useAttendeeFreeBusy } from '@/hooks/queries/useAttendeeFreeBusy'
import {
  type BusyKind,
  type BusySlot,
  canStartAt,
  DAY_END_HOUR,
  DAY_START_HOUR,
  dayCells,
  type FreeBusyPerson,
  type PersonBusy,
  suggestStarts,
  summarizeAvailability,
} from '@/lib/attendeeFreeBusy'
import { toLocalInputValue } from '@/lib/calendarEventForm'
import { clock24, formatLocalClockRange24, formatLocalDateWithWeekday } from '@/lib/formatters'
import { cn } from '@/lib/utils'

interface Props {
  /** 빈 시간을 볼 사람들(나·중복 제외 후) — 비면 아무것도 그리지 않는다 */
  people: FreeBusyPerson[]
  /** 지금 고른 시작·끝 — 폼의 `YYYY-MM-DDTHH:mm` 로컬 문자열 */
  start: string
  end: string
  /** 편집 중인 일정 id — 자기 자신이 바쁨으로 잡히지 않게 조회에서 뺀다 */
  excludeEventId?: number
  /** 내 userId — 나도 함께 조회해 내가 바쁜 시각은 추천·「모두 가능」 칸에서 뺀다(요약·행에는 넣지 않는다) */
  selfId?: number
  /** 칸·칩을 누르면 새 시작·끝(같은 길이)을 폼 형식으로 알린다 */
  onPick: (start: string, end: string) => void
}

/** 칸 색 — 바쁨은 진하게, 미정은 옅게, 비면 바탕색(시맨틱 토큰만) */
function kindClass(kind: BusyKind | null): string {
  if (kind === 'BUSY') return 'bg-primary'
  if (kind === 'TENTATIVE') return 'bg-primary/35'
  return 'bg-muted'
}

/**
 * 사람 한 명의 9–18 시 바쁨·미정 구간을 스크린리더용 문장으로 만든다(색으로만 전해지지 않게).
 * 예: 「이서연: 10:00 – 11:00 바쁨」, 없으면 「이서연: 일정 없음」. 막대 범위 밖은 잘라 보인다.
 */
function busyText(p: PersonBusy, day: Date): string {
  const winStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), DAY_START_HOUR)
  const winEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate(), DAY_END_HOUR)
  const parts = p.busy
    .map((b) => ({
      s: new Date(Math.max(new Date(b.start).getTime(), winStart.getTime())),
      e: new Date(Math.min(new Date(b.end).getTime(), winEnd.getTime())),
      kind: b.kind,
    }))
    .filter((r) => r.s.getTime() < r.e.getTime())
    .sort((a, b) => a.s.getTime() - b.s.getTime())
    .map((r) => `${formatLocalClockRange24(r.s, r.e)} ${r.kind === 'BUSY' ? '바쁨' : '미정'}`)
  return `${p.name}: ${parts.length > 0 ? parts.join(', ') : '일정 없음'}`
}

const HOURS = Array.from({ length: DAY_END_HOUR - DAY_START_HOUR + 1 }, (_, i) => DAY_START_HOUR + i)
const SPAN_HOURS = DAY_END_HOUR - DAY_START_HOUR

/**
 * 펼친 막대의 칸·추천 칩·사람별 읽기 문장을 메모해 만든다 — 다른 입력 칸을 칠 때 다시 계산하지 않게 한다.
 * 칸의 selected 는 [시작, 끝) 과 겹치는지를 칸마다 한 번만 계산한 값이다. 접혀 있거나 시작이 잘못이면 모두 비운다.
 * nowMinute 는 분 단위로 내린 현재 시각이라 렌더마다 메모가 깨지지 않는다.
 */
function useFreeBusyView(
  busy: PersonBusy[] | undefined,
  self: BusySlot[],
  expanded: boolean,
  startMs: number,
  endMs: number,
  durationMinutes: number,
  /** 쉬는 날 — 아직 조회 중이면 null 이고, 그동안은 추천 칩을 만들지 않는다(쉬는 날을 추천하지 않게) */
  restDays: Set<string> | null,
  nowMinute: number,
) {
  return useMemo(() => {
    if (!expanded || !busy || Number.isNaN(startMs) || Number.isNaN(endMs)) return { cells: [], suggestions: [], busyTexts: [] as string[] }
    const day = new Date(startMs)
    return {
      cells: dayCells(busy, day, self).map((c) => ({ ...c, selected: c.start.getTime() < endMs && c.end.getTime() > startMs })),
      suggestions: restDays ? suggestStarts(busy, { day, durationMinutes, restDays, now: new Date(nowMinute * 60_000), currentStart: day, self }) : [],
      busyTexts: busy.map((p) => busyText(p, day)),
    }
  }, [busy, self, expanded, startMs, endMs, durationMinutes, restDays, nowMinute])
}

/**
 * 참석자 빈 시간 줄. 접힌 채 요약 한 줄만 보이고, 펼치면 사람별 막대와 추천 칩이 나온다.
 * 창을 열 때마다 접힘으로 시작한다(상태를 저장하지 않는다).
 */
export function AttendeeFreeBusy({ people, start, end, excludeEventId, selfId, onPick }: Props) {
  const [expanded, setExpanded] = useState(false)
  const startDate = new Date(start)
  const endDate = new Date(end)
  // 시작·끝이 날짜로 읽히고 끝이 시작보다 뒤일 때만 그린다 — 끝이 같거나 앞서면 폼 검증 오류가 이미 안내하므로
  // 「모두 가능」 같은 오해 소지 요약과 고르기를 숨긴다
  const valid = !Number.isNaN(startDate.getTime()) && !Number.isNaN(endDate.getTime()) && endDate.getTime() > startDate.getTime()
  const { people: busy, self, windowEnd, truncated, isLoading, isPlaceholderData, isError, refetch, restDays } = useAttendeeFreeBusy({
    targets: people,
    selfId,
    day: startDate,
    end: valid ? endDate : undefined,
    excludeEventId,
    enabled: valid && people.length > 0,
    expanded,
  })

  // 길이는 분 단위로 한 번만 구해 ms 는 거기서 만든다. 판정·고르기는 실제 길이(valid 가 끝>시작을 보장)로 하고,
  // 30분 칸(CELL_MINUTES)은 그리기에만 쓴다 — 짧은 일정을 30분으로 늘려 판정하면 끝이 +30분이 되기 때문.
  const durationMinutes = (endDate.getTime() - startDate.getTime()) / 60_000
  const durationMs = durationMinutes * 60_000
  // now 는 분 단위로 내려 의존성에 둔다 — 렌더마다 새 Date 를 만들어 메모가 깨지지 않게.
  // 펼친 동안은 1분마다 갱신해 렌더 계기가 없어도 지난 칸·칩이 비활성/제외되게 한다(접히거나 닫히면 타이머를 걷는다).
  const [nowMinute, setNowMinute] = useState(() => Math.floor(Date.now() / 60_000))
  useEffect(() => {
    if (!expanded) return
    const id = setInterval(() => setNowMinute(Math.floor(Date.now() / 60_000)), 60_000)
    return () => clearInterval(id)
  }, [expanded])
  const startMs = startDate.getTime()
  const endMs = endDate.getTime()
  const { cells, suggestions, busyTexts } = useFreeBusyView(busy, self, expanded, startMs, endMs, durationMinutes, restDays, nowMinute)

  if (people.length === 0 || !valid) return null

  // 오류 줄은 보일 데이터가 없을 때만 — 실시간 무효화로 다시 받다 실패해도 이미 보이던 바쁨은 그대로 둔다(WP-3171 리뷰 후속).
  // 새 날의 조회가 실패하면 placeholder 가 걷혀 busy 가 비므로 이 줄이 보인다(TanStack Query 는 대기 중에만 placeholder 를 쓴다)
  if (isError && !busy) {
    return (
      <div data-testid="calendar-freebusy-error" className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        <span>빈 시간을 불러오지 못했습니다</span>
        <button type="button" className="rounded px-1 text-foreground underline underline-offset-2" onClick={() => void refetch()}>
          다시 시도
        </button>
      </div>
    )
  }
  if (isLoading || !busy) {
    return (
      <div data-testid="calendar-freebusy-loading" className="mt-2 text-xs text-muted-foreground">
        참석자 빈 시간 · 불러오는 중…
      </div>
    )
  }

  const now = new Date(nowMinute * 60_000)
  // 다른 날 응답을 기다리는 중 — 앞 응답으로 막대를 흐리게 두고 요약만 불러오는 중으로 바꾼다(펼침 상태 유지)
  // 조회 창(최대 31일)을 넘는 일정은 창 안만 비교하고 그 사실을 끝에 붙인다 — 창 밖 바쁨을 못 봤는데 「모두 가능」만 보이면 오해이므로
  const summary = isPlaceholderData
    ? '불러오는 중…'
    : summarizeAvailability(busy, startDate, truncated ? windowEnd : endDate) + (truncated ? ` · 앞 ${MAX_WINDOW_DAYS}일만 확인` : '')

  /**
   * 시작 시각을 고르면 지금 길이를 지켜 끝을 옮긴다.
   * 펼친 채 시간이 흘러 칸·칩이 지난 시각이 됐을 수 있어 누를 때 지금 시각으로 다시 확인하고, 안 되면 무시한다.
   */
  function pick(from: Date) {
    // 다른 조회의 응답을 기다리는 중엔 옛 데이터로 고르지 않는다 — 흐림·pointer-events 는 마우스만 막고 Tab·Enter 는 여기로 온다.
    // inert 로 막으면 포커스가 body 로 떨어져 키보드 사용자가 자리를 잃으므로 쓰지 않는다
    if (isPlaceholderData) return
    if (!canStartAt(busy ?? [], from, durationMinutes, new Date(), self)) return
    onPick(toLocalInputValue(from), toLocalInputValue(new Date(from.getTime() + durationMs)))
  }

  return (
    <div className="mt-2 min-w-0 text-xs">
      <button
        type="button"
        data-testid="calendar-freebusy-toggle"
        aria-expanded={expanded}
        onClick={() => {
          // 펼칠 때 접혀 있던 동안 낡은 now 를 바로 새로 한다
          if (!expanded) setNowMinute(Math.floor(Date.now() / 60_000))
          setExpanded((v) => !v)
        }}
        className="flex w-full min-w-0 items-center justify-between gap-2 rounded text-left text-muted-foreground hover:text-foreground"
      >
        <span className="min-w-0 truncate">참석자 빈 시간 · {summary}</span>
        <span className="flex shrink-0 items-center gap-0.5">
          {expanded ? '접기' : '펼치기'}
          {expanded ? <ChevronUp className="size-3" aria-hidden="true" /> : <ChevronDown className="size-3" aria-hidden="true" />}
        </span>
      </button>
      {expanded && (
        <div
          data-testid="calendar-freebusy-panel"
          aria-busy={isPlaceholderData}
          className={cn('mt-2 min-w-0 space-y-1', isPlaceholderData && 'pointer-events-none opacity-50')}
        >
          {/* 시간 눈금 — 좁은 화면에선 3시간마다, 넓으면 매 시 */}
          <div className="flex min-w-0">
            <span className="w-16 shrink-0" />
            <div className="relative h-4 min-w-0 flex-1">
              {HOURS.map((h, i) => (
                <span
                  key={h}
                  className={cn(
                    'absolute text-[10px] text-muted-foreground',
                    i === 0 ? '' : i === SPAN_HOURS ? '-translate-x-full' : '-translate-x-1/2',
                    i % 3 === 0 ? '' : 'hidden sm:block',
                  )}
                  style={{ left: `${(i / SPAN_HOURS) * 100}%` }}
                >
                  {h}
                </span>
              ))}
            </div>
          </div>
          {busy.map((p, pi) => (
            <div key={p.userId} className="flex min-w-0 items-center">
              <span className="w-16 shrink-0 truncate pr-1" aria-hidden="true">{p.name}</span>
              <span className="sr-only" data-testid={`calendar-freebusy-person-${p.userId}`}>{busyTexts[pi]}</span>
              <div className="flex min-w-0 flex-1 gap-px">
                {cells.map((c) => (
                  <span
                    key={c.start.getTime()}
                    data-selected={c.selected ? 'true' : undefined}
                    className={cn(
                      'h-4 min-w-0 flex-1',
                      kindClass(c.perPerson[pi]),
                      c.selected && 'ring-2 ring-inset ring-ring',
                    )}
                  />
                ))}
              </div>
            </div>
          ))}
          <div className="flex min-w-0 items-center">
            <span className="w-16 shrink-0 truncate pr-1 font-medium">모두 가능</span>
            <div className="flex min-w-0 flex-1 gap-px">
              {cells.map((c) => {
                // 선택 칸은 안쪽 테두리(ring-inset) — 마지막 칸의 테두리가 막대 밖으로 나가지 않게
                const ring = c.selected ? 'ring-2 ring-inset ring-ring' : ''
                const mark = c.selected ? 'true' : undefined
                // 칸이 비어도 지금 길이로 시작하면 겹치거나 지난·18시 넘김이면 누를 수 없다
                const startable = canStartAt(busy, c.start, durationMinutes, now, self)
                return c.allFree ? (
                  <button
                    key={c.start.getTime()}
                    type="button"
                    data-selected={mark}
                    disabled={!startable}
                    aria-label={`${clock24(c.start)} 시작으로`}
                    onClick={() => pick(c.start)}
                    className={cn('h-4 min-w-0 flex-1 bg-muted enabled:hover:bg-accent disabled:cursor-not-allowed', ring)}
                  />
                ) : (
                  <span key={c.start.getTime()} data-selected={mark} aria-hidden="true" className={cn('h-4 min-w-0 flex-1 bg-muted-foreground/30', ring)} />
                )
              })}
            </div>
          </div>
          <div className="flex items-center gap-3 pl-16 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1"><span className="size-2 bg-primary" aria-hidden="true" />바쁨</span>
            <span className="flex items-center gap-1"><span className="size-2 bg-primary/35" aria-hidden="true" />미정</span>
          </div>
          {suggestions.length > 0 && (
            <div data-testid="calendar-freebusy-suggestions" className="flex flex-wrap gap-1 pt-1">
              {suggestions.map((d) => (
                <button
                  key={d.getTime()}
                  type="button"
                  onClick={() => pick(d)}
                  className="rounded-full border border-border px-2 py-0.5 hover:bg-accent"
                >
                  {formatLocalDateWithWeekday(d, now)} {clock24(d)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
