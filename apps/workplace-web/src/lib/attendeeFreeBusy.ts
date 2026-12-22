/**
 * 일정 창 참석자 빈 시간 순수 계산(WP-3171).
 * 서버가 준 바쁨 구간(ISO)과 브라우저 로컬 시각의 선택 구간을 견줘 요약·막대·추천 시각을 만든다.
 * 화면과 분리해 두어 vitest 로 값 그대로 지킨다. 모든 날짜 산술은 로컬 시각 기준이다.
 */
import { addDays, isValid } from 'date-fns'

import { formatDateKey } from '@/lib/formatters'
import type { RsvpStatus } from '@/types/calendar'
import type { UserKind } from '@/types/user'

export type BusyKind = 'BUSY' | 'TENTATIVE'
/** 서버 free-busy 한 구간(ISO 문자열) */
export interface BusySlot {
  start: string
  end: string
  kind: BusyKind
}
/** 참석자 한 명과 그의 바쁨 구간 */
export interface PersonBusy {
  userId: number
  name: string
  busy: BusySlot[]
}
export interface FreeBusyPerson {
  userId: number
  name: string
}

/** 막대 시작 시(9시) */
export const DAY_START_HOUR = 9
/** 막대 끝 시(18시) */
export const DAY_END_HOUR = 18
/** 막대 한 칸 길이(분) */
export const CELL_MINUTES = 30
/** 추천 대상 달력 일수(고른 날 포함) */
export const SUGGEST_DAYS = 5
/** 추천 칩 최대 개수 */
export const SUGGEST_MAX = 4

const MINUTE_MS = 60_000
/** 하루의 밀리초 */
const DAY_MS = 86_400_000

/**
 * 빈 시간 조회 창의 끝을 정한다.
 * 끝 = max(from + minDays 달력일, end(유효하고 더 늦을 때)) 를 from + maxDays 밀리초에서 자른다.
 * 왜: 달력일 addDays 는 서머타임이 끼면 23·25시간이 되어, 서버의 31일(밀리초) 검사에 걸릴 수 있어 상한은 밀리초로 자른다.
 */
export function freeBusyWindowEnd(from: Date, end: Date | undefined, minDays: number, maxDays: number): Date {
  const minTo = addDays(from, minDays)
  const wantTo = end && isValid(end) && end.getTime() > minTo.getTime() ? end : minTo
  const maxTo = new Date(from.getTime() + maxDays * DAY_MS)
  return wantTo.getTime() > maxTo.getTime() ? maxTo : wantTo
}

/**
 * 빈 시간을 볼 대상 사람을 고른다.
 * 왜: 에이전트·외부인·미가입자·나 자신은 일정을 조회할 수 없거나 볼 필요가 없고, 같은 사람이 두 번 들어올 수 있다.
 * 생성 모드의 SelectedMember 는 kind 가 없으면 사람으로 보고, AI(AGENT)로 고른 사람은 뺀다.
 * 이미 거절(DECLINED)한 참석자는 시간이 안 맞아도 일정이 막히지 않으니 뺀다. 처음 나온 userId 를 유지한다.
 */
export function freeBusyTargets(input: {
  selected: { id: number; name: string; kind?: UserKind }[]
  attendees?: { userId: number | null; name: string; kind: 'HUMAN' | 'AGENT' | 'EXTERNAL'; rsvpStatus?: RsvpStatus }[]
  meId: number | null
}): FreeBusyPerson[] {
  const candidates: { userId: number | null; name: string }[] = [
    ...input.selected.filter((m) => m.kind !== 'AGENT').map((m) => ({ userId: m.id, name: m.name })),
    ...(input.attendees ?? [])
      .filter((a) => a.kind === 'HUMAN' && a.rsvpStatus !== 'DECLINED')
      .map((a) => ({ userId: a.userId, name: a.name })),
  ]
  const seen = new Set<number>()
  const out: FreeBusyPerson[] = []
  for (const c of candidates) {
    if (c.userId == null || c.userId === input.meId || seen.has(c.userId)) continue
    seen.add(c.userId)
    out.push({ userId: c.userId, name: c.name })
  }
  return out
}

/** [start,end) 에 나(self)와 모든 사람이 비어 있는지 */
function isEveryoneFree(people: PersonBusy[], self: BusySlot[], start: Date, end: Date): boolean {
  return overlapKind(self, start, end) === null && people.every((p) => overlapKind(p.busy, start, end) === null)
}

/** [start,end) 와 겹치는 가장 강한 kind(BUSY > TENTATIVE), 없으면 null. 끝에 닿기만 하는 구간은 겹침이 아니다. */
export function overlapKind(busy: BusySlot[], start: Date, end: Date): BusyKind | null {
  let found: BusyKind | null = null
  for (const b of busy) {
    const bs = new Date(b.start).getTime()
    const be = new Date(b.end).getTime()
    if (bs < end.getTime() && be > start.getTime()) {
      if (b.kind === 'BUSY') return 'BUSY'
      found = 'TENTATIVE'
    }
  }
  return found
}

/**
 * 요약 문구 꼬리. 바쁜(BUSY) 사람이 있으면 그들로만 이름을 만들고, 없을 때만 미정(TENTATIVE) 사람으로 만든다.
 * 사람 순서는 people 순서를 따른다.
 */
export function summarizeAvailability(people: PersonBusy[], start: Date, end: Date): string {
  const kinds = people.map((p) => overlapKind(p.busy, start, end))
  const free = kinds.filter((k) => k === null).length
  const busyNames = people.filter((_, i) => kinds[i] === 'BUSY').map((p) => p.name)
  const tentNames = people.filter((_, i) => kinds[i] === 'TENTATIVE').map((p) => p.name)
  if (busyNames.length === 0 && tentNames.length === 0) return '모두 가능'
  const names = busyNames.length > 0 ? busyNames : tentNames
  const label = busyNames.length > 0 ? '바쁨' : '미정'
  const head = names.length === 1 ? `${names[0]} ${label}` : `${names[0]} 외 ${names.length - 1}명 ${label}`
  return `${head} · ${free}/${people.length}명 가능`
}

/** 막대 한 칸 — 사람별 kind 와 모두 가능 여부 */
export interface DayCell {
  start: Date
  end: Date
  perPerson: (BusyKind | null)[]
  allFree: boolean
}

/**
 * 그날(로컬) 9–18 시를 30분씩 18칸으로 나눠 사람별 바쁨을 채운다.
 * self(내 바쁨)는 행·인원에는 들지 않고 allFree 판정에만 들어간다 — 내가 바쁜 칸은 「모두 가능」이 아니다.
 */
export function dayCells(people: PersonBusy[], day: Date, self: BusySlot[] = []): DayCell[] {
  const cells: DayCell[] = []
  const total = ((DAY_END_HOUR - DAY_START_HOUR) * 60) / CELL_MINUTES
  for (let i = 0; i < total; i++) {
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), DAY_START_HOUR, i * CELL_MINUTES)
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), DAY_START_HOUR, (i + 1) * CELL_MINUTES)
    const perPerson = people.map((p) => overlapKind(p.busy, start, end))
    cells.push({ start, end, perPerson, allFree: isEveryoneFree(people, self, start, end) })
  }
  return cells
}

/**
 * 이 시작 시각에 지금 길이로 일정을 잡아도 모두가 비는지 판정한다(막대 「모두 가능」 칸의 클릭 가능 여부).
 * 왜: 칸은 30분 단위로만 비어 보여도 길이를 지켜 옮기면 뒤쪽 바쁜 시간과 겹칠 수 있다.
 * 조건: 지금 이전이 아니고, 끝이 그날 18시를 넘지 않고, [start, start+길이) 가 어느 사람과도 겹치지 않는다.
 */
export function canStartAt(people: PersonBusy[], start: Date, durationMinutes: number, now: Date, self: BusySlot[] = []): boolean {
  if (durationMinutes <= 0 || start.getTime() < now.getTime()) return false
  const end = new Date(start.getTime() + durationMinutes * MINUTE_MS)
  const dayEnd = new Date(start.getFullYear(), start.getMonth(), start.getDate(), DAY_END_HOUR)
  if (end.getTime() > dayEnd.getTime()) return false
  return isEveryoneFree(people, self, start, end)
}

/**
 * 추천 시작 시각(이른 순 최대 SUGGEST_MAX 개).
 * 고른 날 포함 달력 SUGGEST_DAYS 일 중 주말·restDays 를 건너뛰고, 30분 간격 시작 가운데
 * 끝이 18시를 넘지 않고, 지금 이전이 아니며, 현재 시작과 다르고, 모두 가능한 것만 낸다.
 * 길이가 9시간을 넘으면 어느 시작도 들어가지 않으므로 빈 배열이다.
 */
export function suggestStarts(
  people: PersonBusy[],
  args: { day: Date; durationMinutes: number; restDays: Set<string>; now: Date; currentStart: Date; self?: BusySlot[] },
): Date[] {
  const { day, durationMinutes, restDays, now, currentStart, self = [] } = args
  const span = (DAY_END_HOUR - DAY_START_HOUR) * 60
  if (durationMinutes > span || durationMinutes <= 0) return []
  const out: Date[] = []
  for (let i = 0; i < SUGGEST_DAYS; i++) {
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate() + i)
    const dow = d.getDay()
    if (dow === 0 || dow === 6 || restDays.has(formatDateKey(d))) continue
    for (let m = 0; m + durationMinutes <= span; m += CELL_MINUTES) {
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), DAY_START_HOUR, m)
      if (start.getTime() < now.getTime() || start.getTime() === currentStart.getTime()) continue
      const end = new Date(start.getTime() + durationMinutes * MINUTE_MS)
      if (!isEveryoneFree(people, self, start, end)) continue
      out.push(start)
      if (out.length >= SUGGEST_MAX) return out
    }
  }
  return out
}
