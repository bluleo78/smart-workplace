// 주·작업주·일 보기 종일 줄의 여러 날 일정 막대 배치 계산(WP-3024).
import { dayKey, eventDayKeyRange } from '@/lib/calendar'
import type { CalendarEvent } from '@/types/calendar'

import { ALL_DAY_MAX_ROWS } from './allDayCap'
import { eventKey } from './eventKey'

/** 막대로 그리는 줄(lane)의 최대 수 — 종일 칸 전체 상한(ALL_DAY_MAX_ROWS)에서 「+N」·칩 한 줄을 남긴다(두 상한이 어긋나지 않게 거기서 뺀다). */
export const ALL_DAY_MAX_BAR_LANES = ALL_DAY_MAX_ROWS - 1

/** 보이는 날 범위 안에서 잘라 낸 막대 한 조각. start 는 days 안 인덱스(0부터), span ≥ 1. */
export interface AllDayBar {
  event: CalendarEvent
  start: number
  span: number
  lane: number
  /** 보이는 첫날 전에 시작한다 — 왼쪽 이어짐 표시 */
  continuesBefore: boolean
  /** 보이는 마지막 날 뒤에 끝난다 — 오른쪽 이어짐 표시 */
  continuesAfter: boolean
}

/** 보이는 날 범위로 잘라 낸 한 조각 — 줄(lane)·일정은 빠진 순수 범위. */
export interface AllDayClip {
  start: number
  span: number
  continuesBefore: boolean
  continuesAfter: boolean
}

/**
 * 일정의 날 키 범위(first..last)를 보이는 날 키(keys, 오름차순)로 자른다 — 실제 막대 배치와 끌기 미리보기가 같은 계산을 쓴다.
 * 보이는 날과 겹치지 않으면 null.
 */
export function clipToDays(first: number, last: number, keys: number[]): AllDayClip | null {
  const start = keys.findIndex((k) => k >= first && k <= last)
  if (start < 0) return null
  let end = start
  for (let i = start; i < keys.length && keys[i] <= last; i++) end = i
  return {
    start,
    span: end - start + 1,
    continuesBefore: first < keys[0],
    continuesAfter: last > keys[keys.length - 1],
  }
}

/** 일정 하나(끌어 옮긴 사본 등)를 보이는 날로 자른다 — 막대가 될 수 없는(종일 아님·하루짜리·범위 밖) 일정은 null. */
export function clipEventToDays(event: CalendarEvent, days: Date[]): AllDayClip | null {
  if (!event.allDay) return null
  const range = eventDayKeyRange(event)
  if (!range || range[1] <= range[0]) return null
  return clipToDays(range[0], range[1], days.map(dayKey))
}

/** 막대(또는 미리보기)가 그날(days 인덱스)을 덮는가 — 칸의 줄 자리표 판정이 한 곳에서 같게 한다. */
export function barCoversDay(bar: Pick<AllDayBar, 'start' | 'span'>, dayIndex: number): boolean {
  return dayIndex >= bar.start && dayIndex < bar.start + bar.span
}

/**
 * 2일 이상 종일 일정을 보이는 날 범위(days)의 막대로 배치한다.
 * 시작 키 오름차순(같으면 긴 것 먼저)으로 정렬해 가장 낮은 빈 줄에 탐욕 배치하고,
 * maxLanes 줄에 못 들어간 일정은 overflow 로 돌려 호출부가 날마다 칩으로 그리게 한다(일정이 사라지지 않게).
 * 하루짜리·시간 일정은 막대가 아니며, days 와 겹치지 않는 일정은 버린다.
 */
export function layoutAllDayBars(
  events: CalendarEvent[],
  days: Date[],
  maxLanes: number = ALL_DAY_MAX_BAR_LANES,
): { bars: AllDayBar[]; overflow: CalendarEvent[] } {
  const keys = days.map(dayKey)
  const candidates: { event: CalendarEvent; first: number; last: number }[] = []
  for (const event of events) {
    if (!event.allDay) continue
    const range = eventDayKeyRange(event)
    if (!range || range[1] <= range[0]) continue // 하루짜리는 막대가 아니다
    candidates.push({ event, first: range[0], last: range[1] })
  }
  // 시작이 이르면 먼저, 같으면 긴 것 먼저 — 긴 막대가 위 줄에 모여 보기 좋다(Array.sort 는 안정 정렬).
  candidates.sort((a, b) => a.first - b.first || b.last - a.last)

  const bars: AllDayBar[] = []
  const overflow: CalendarEvent[] = []
  // lane 마다 마지막으로 차지한 days 인덱스(끝) — 다음 막대의 시작이 이보다 커야 같은 줄에 놓인다.
  const laneEnds: number[] = []
  for (const { event, first, last } of candidates) {
    const clip = clipToDays(first, last, keys)
    if (!clip) continue
    const { start, span } = clip
    const end = start + span - 1
    let lane = laneEnds.findIndex((e) => e < start)
    if (lane < 0) lane = laneEnds.length
    if (lane >= maxLanes) {
      overflow.push(event)
      continue
    }
    laneEnds[lane] = end
    bars.push({ event, ...clip, lane })
  }
  return { bars, overflow }
}

/**
 * 끌어 옮기는 막대의 미리보기 배치 — 보이는 날의 모든 종일 일정에서 끄는 일정(movedEvent 와 같은 eventKey)을 옮긴 사본(movedEvent)으로 바꿔
 * layoutAllDayBars 를 다시 돌린 결과 전체를 돌려준다. 놓은 뒤 실제 배치와 같은 규칙이라, 다른 막대도 놓은 뒤 줄로 미리 비켜난다.
 * 사본이 막대가 못 되면(줄 넘침·하루짜리·범위 밖) null — 호출부가 원래 배치를 두고 칸 칩 미리보기로 돌린다.
 */
export function previewLayoutFor(
  events: CalendarEvent[],
  days: Date[],
  movedEvent: CalendarEvent,
  maxLanes: number = ALL_DAY_MAX_BAR_LANES,
): { bars: AllDayBar[]; overflow: CalendarEvent[] } | null {
  const movedKey = eventKey(movedEvent)
  const others = events.filter((e) => eventKey(e) !== movedKey)
  const layout = layoutAllDayBars([...others, movedEvent], days, maxLanes)
  return layout.bars.some((bar) => eventKey(bar.event) === movedKey) ? layout : null
}

/** 막대(실제·미리보기 공통)의 모양 클래스 — 가운데 정렬 flex, 이어지는 쪽은 각진 모서리·여백 없음, 아닌 쪽은 둥근 모서리·작은 여백. */
export function allDayBarShapeClass(bar: Pick<AllDayBar, 'continuesBefore' | 'continuesAfter'>): string {
  return `flex min-w-0 items-center justify-center gap-0.5 px-1 text-xs ${bar.continuesBefore ? 'rounded-l-none' : 'ml-0.5 rounded-l'} ${bar.continuesAfter ? 'rounded-r-none' : 'mr-0.5 rounded-r'}`
}

/** 그날(days 인덱스)을 덮는 막대의 줄 번호 목록(오름차순·중복 없음) — 칸이 그 줄만 자리표로 비운다. 없으면 []. */
export function barLanesOnDay(bars: AllDayBar[], dayIndex: number): number[] {
  const lanes = new Set<number>()
  for (const b of bars) {
    if (barCoversDay(b, dayIndex)) lanes.add(b.lane)
  }
  return [...lanes].sort((a, b) => a - b)
}
