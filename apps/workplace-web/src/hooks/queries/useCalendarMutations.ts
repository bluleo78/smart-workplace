// 캘린더 일정 생성/수정/삭제 mutation. 성공 시 calendarKeys.all 무효화(목록 갱신).
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { calendarApi, type ScopeParams } from '../../api/calendar'
import { extractApiError, handleApiError } from '../../lib/api-error'
import { withSameLength } from '../../lib/calendarMove'
import { isEventConflict } from '../../lib/eventConflict'
import { isSameRRule } from '../../lib/recurrence'
import type { CalendarEvent, CalendarEventRequest, EditScope, RsvpStatus } from '../../types/calendar'
import { calendarKeys } from './calendarKeys'

/**
 * 캘린더 쓰기 뮤테이션 공통 키(WP-2791 리뷰 후속) — 「이번 열림에서 내가 만른 변경이 있었는가」를
 * `changeCount` 로 세기 위한 것이다. 편집 창은 이 표식으로 저장·참석자·RSVP 뒤에 온 403 을
 * 다시 열 때의 404·403 안내와 가른다.
 */
export const CALENDAR_MUTATION_KEY = ['calendar', 'change'] as const

/**
 * 지금까지 이 QueryClient 에서 **성공한** 캘린더 쓰기 뮤테이션 수.
 * 성공한 것만 센다 — 실패한 저장·RSVP 는 결과가 바뀐 게 아니라서 이후의 403 을 가릴 이유가 없다.
 * 멈춰 있는(isMutating 이 0 인) 순간에도 캐시에 남아 있어 「열림 이후에 내가 만든 변경이 있었는가」를
 * 뮤테이션이 끝난 뒤에도 셀 수 있고, 무효화 재조회는 성공 이후에 걸리므로 순서도 맞다(WP-2791 리뷰 후속 2).
 * 단, 멀티 쿼리 클라이언트의 기본 gcTime(5분) 뒤엔 캐시에서 빠질 수 있다 — 그때 카운트는 줄기만 하므로
 * 판정은 「안내를 뺀다」 쪽으로만 어긋나지 않는다(오히려 안내가 뜨는 방향, 안전한 쪽).
 */
export function changeCount(qc: QueryClient): number {
  return qc.getMutationCache().findAll({ mutationKey: CALENDAR_MUTATION_KEY, status: 'success' }).length
}

// scope/occurrenceDate 를 쿼리 파라미터로 정리 — 값이 있을 때만 포함(반복 일정에서만 전달).
// occurrenceDate 는 서버가 준 불투명 문자열을 그대로 echo.
// expectedUpdatedAt 은 수정 충돌 감지용(WP-1920) — 있을 때만 싣는다.
function scopeParams(
  scope?: EditScope,
  occurrenceDate?: string | null,
  expectedUpdatedAt?: string,
): ScopeParams | undefined {
  const params: ScopeParams = {}
  if (scope) params.scope = scope
  if (occurrenceDate) params.occurrenceDate = occurrenceDate
  if (expectedUpdatedAt) params.expectedUpdatedAt = expectedUpdatedAt
  return Object.keys(params).length ? params : undefined
}

/** useUpdateEvent 의 변수 */
export interface UpdateEventVars {
  id: number
  body: CalendarEventRequest
  scope?: EditScope
  occurrenceDate?: string | null
  // 연 때 본 일정의 updatedAt — 그 사이 다른 사람이 고쳤으면 서버가 409 로 막는다.
  expectedUpdatedAt: string
  /** 연 일정의 시작 — 저장이 시작을 옮겼는지 가른다. 요청에는 싣지 않는다 */
  openedStartsAt: string
}

// 시각은 표기(초 유무 등)가 달라도 같은 순간이면 같게 본다.
const time = (iso: string) => new Date(iso).getTime()

/** 캐시 항목 하나에 저장 결과를 합친다 — 합칠 수 없으면 받은 객체를 그대로 돌려준다. */
function mergeSaved(e: CalendarEvent, updated: CalendarEvent, sent: UpdateEventVars): CalendarEvent {
  // 그사이 재조회가 같거나 더 새 내용을 넣었으면 옛 응답으로 덮지 않는다.
  if (time(e.updatedAt) >= time(updated.updatedAt)) return e
  // 「이 일정만」의 응답은 떼어 낸 일정(다른 id)이다 — 재조회 결과처럼 그 회차 자리를 바꾼다.
  if (sent.scope === 'THIS' && updated.id !== sent.id && e.id === sent.id) {
    if (e.occurrenceDate != null && sent.occurrenceDate != null && time(e.occurrenceDate) === time(sent.occurrenceDate))
      return updated
    // 이때 태그는 서버가 시리즈 마스터에 붙이고 마스터 버전은 올리지 않는다 — 다른 회차·마스터에는 태그만 옮긴다.
    return sent.body.tagIds !== undefined && updated.tags ? { ...e, tags: updated.tags } : e
  }
  if (e.id !== updated.id) return e
  if (e.occurrenceDate == null) return { ...e, ...updated }
  // 회차가 이 저장이 딛고 선 버전이 아니면 앞 저장이 건너뛴(시각이 낡은) 회차일 수 있다 — 새 버전을 주지 않는다.
  if (time(e.updatedAt) !== time(sent.expectedUpdatedAt)) return e
  // 회차: 규칙을 바꾸거나 시작을 옮긴 저장은 이 회차의 시각을 알 수 없다 — 버전도 두어 다음 저장이 409 로 막히게 한다.
  if (time(sent.body.startsAt) !== time(sent.occurrenceDate ?? sent.openedStartsAt)) return e
  // 폼은 저장마다 규칙을 다시 쓰므로 글자가 아니라 뜻으로 비교한다.
  if (!isSameRRule(e.recurrenceRule, updated.recurrenceRule, e.startsAt)) return e
  // 응답의 시각은 시리즈 첫 회차의 것이라 시작은 회차 것을 두고 길이만 옮긴다.
  return {
    ...e,
    ...updated,
    startsAt: e.startsAt,
    endsAt: withSameLength(updated, new Date(e.startsAt)).endsAt,
    occurrenceDate: e.occurrenceDate,
    masterEventId: e.masterEventId,
    note: e.note,
    attendees: e.attendees,
  }
}

/**
 * 반복으로 바뀐 단일 일정을 목록이 주는 첫 회차 모양으로 만든다 — 회차 날짜가 없으면 삭제·끌기가 범위를 묻지 않고 시리즈 전체를 바꾼다.
 * 목록에는 마스터가 없고 회차만 온다. 회차 날짜는 서버 표기(0초는 생략한 UTC)에 맞춘다 — 재조회 뒤에도 같은 회차로 이어지게.
 */
function asListed(e: CalendarEvent): CalendarEvent {
  if (!e.recurrenceRule || e.occurrenceDate != null) return e
  const occurrenceDate = new Date(e.startsAt).toISOString().replace(/(:00)?\.000Z$/, 'Z')
  return { ...e, masterEventId: e.id, occurrenceDate }
}

/** 목록의 항목마다 저장 결과를 합치고 서버의 차례로 다시 세운다 — 시작 순, 같은 시각이면 반복 회차가 뒤다. */
function mergeList(data: unknown[], updated: CalendarEvent, sent: UpdateEventVars): unknown[] {
  const next = data.map((e) => {
    if (!e || typeof e !== 'object' || !('id' in e)) return e
    const merged = mergeSaved(e as CalendarEvent, updated, sent)
    return merged === e ? e : asListed(merged)
  })
  if (next.every((e, i) => e === data[i])) return data
  const order = (a: CalendarEvent, b: CalendarEvent) =>
    time(a.startsAt) - time(b.startsAt) || Number(a.occurrenceDate != null) - Number(b.occurrenceDate != null)
  return (next as CalendarEvent[]).sort(order)
}

/**
 * 수정 응답의 저장된 내용과 새 updatedAt 을 캐시된 일정(범위 목록·상세)에 합친다.
 * 버전은 그 버전의 내용과 함께만 올린다 — 버전만 올리면 재조회 전에 다시 연 창이 옛 내용으로 저장해 앞 저장을 되돌린다(WP-3511).
 * 가상 회차도 id 가 마스터 id 와 같아서 마스터를 고친 응답(scope 없음·ALL)은 회차까지 닿는다.
 * 여기서 합치지 않은 항목은 이어지는 재조회에 맡긴다.
 */
export function applySavedEvent(qc: QueryClient, updated: CalendarEvent | undefined, sent: UpdateEventVars) {
  if (!updated?.id || !updated.updatedAt) return
  // 바뀐 항목이 없으면 원래 data 를 그대로 돌려준다 — 새 참조를 만들면 구독 중인 화면이 쓸데없이 다시 그려진다.
  const patchData = (data: unknown) => {
    if (Array.isArray(data)) return mergeList(data, updated, sent)
    if (data && typeof data === 'object' && 'id' in data && 'updatedAt' in data)
      return mergeSaved(data as CalendarEvent, updated, sent)
    return data
  }
  // calendarKeys.all 한 번으로 묶지 않는다 — 그 아래에는 캘린더 목록·태그처럼 id 가 겹칠 수 있는 다른 데이터도 있어
  // 엉뚱한 항목을 덮을 수 있다. 일정 목록·상세 두 접두만 고친다.
  qc.setQueriesData({ queryKey: calendarKeys.events }, patchData)
  qc.setQueriesData({ queryKey: calendarKeys.eventDetails }, patchData)
}

export function useCreateEvent() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: CALENDAR_MUTATION_KEY,
    mutationFn: (body: CalendarEventRequest) =>
      calendarApi.create(body).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: calendarKeys.all })
      toast.success('일정을 추가했습니다')
    },
    onError: (e) => handleApiError(e, '일정 추가에 실패했습니다'),
  })
}

export function useUpdateEvent() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: CALENDAR_MUTATION_KEY,
    // scope/occurrenceDate 미지정 시 단일 일정 수정(서버 기본 scope=ALL).
    mutationFn: ({ id, body, scope, occurrenceDate, expectedUpdatedAt }: UpdateEventVars) =>
      calendarApi.update(id, body, scopeParams(scope, occurrenceDate, expectedUpdatedAt)).then((r) => r.data),
    onSuccess: (updated, vars) => {
      // 재조회가 끝나기 전에 같은 일정을 또 저장하면 낡은 updatedAt 을 보내 자기 변경과 충돌(409)한다(WP-1920) —
      // 응답의 내용과 새 updatedAt 을 캐시에 먼저 합쳐 둔다(WP-3511). 무효화는 그대로 두어 나머지는 재조회로 맞춘다.
      applySavedEvent(qc, updated, vars)
      qc.invalidateQueries({ queryKey: calendarKeys.all })
      toast.success('일정을 수정했습니다')
    },
    onError: (e) => {
      // 다른 사람이 먼저 고친 충돌 — 서버 안내를 보이고 목록을 다시 받아 최신 내용을 보게 한다(WP-1920).
      if (isEventConflict(e)) {
        toast.error(extractApiError(e, '다른 사람이 먼저 이 일정을 수정했습니다'))
        qc.invalidateQueries({ queryKey: calendarKeys.all })
        return
      }
      handleApiError(e, '일정 수정에 실패했습니다')
    },
  })
}

export function useDeleteEvent() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: CALENDAR_MUTATION_KEY,
    // scope 를 빼면 서버 기본 ALL 이라 시리즈 전체가 지워진다. 단일 일정은 회차 날짜 없이 scope=THIS 로 보낸다 —
    // 그래야 그사이 반복이 켜졌을 때 서버가 막는다(WP-3558).
    mutationFn: ({
      id,
      scope,
      occurrenceDate,
    }: {
      id: number
      scope?: EditScope
      occurrenceDate?: string | null
    }) => calendarApi.remove(id, scopeParams(scope, occurrenceDate)).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: calendarKeys.all })
      toast.success('일정을 삭제했습니다')
    },
    onError: (e) => {
      // 화면이 본 것과 반복 여부가 어긋나 서버가 막은 삭제(WP-3558) — 알리고 다시 받아 최신 모양을 보게 한다.
      if (isEventConflict(e)) {
        toast.error(extractApiError(e, '일정의 반복 설정이 바뀌어 삭제하지 않았습니다'))
        qc.invalidateQueries({ queryKey: calendarKeys.all })
        return
      }
      handleApiError(e, '일정 삭제에 실패했습니다')
    },
  })
}

// ────────────────────────────────────────────────────────────
// 참석자 관련 mutation 훅 (이슈 #489)
// ────────────────────────────────────────────────────────────

/** 참석자 초대 — 성공 시 캘린더 캐시 무효화 */
export function useInviteAttendees(eventId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: CALENDAR_MUTATION_KEY,
    mutationFn: (userIds: number[]) =>
      calendarApi.invite(eventId, userIds).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: calendarKeys.all })
      qc.invalidateQueries({ queryKey: ['calendar', 'event', eventId] })
    },
    onError: (e) => handleApiError(e, '참석자 초대에 실패했습니다'),
  })
}

/** 참석자 제거 — 성공 시 캘린더 캐시 무효화 */
export function useRemoveAttendee(eventId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: CALENDAR_MUTATION_KEY,
    mutationFn: (userId: number) =>
      calendarApi.removeAttendee(eventId, userId).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: calendarKeys.all })
      qc.invalidateQueries({ queryKey: ['calendar', 'event', eventId] })
    },
    onError: (e) => handleApiError(e, '참석자 제거에 실패했습니다'),
  })
}

/** 내 RSVP 응답 — 성공 시 캘린더 캐시 무효화 */
export function useRsvp(eventId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: CALENDAR_MUTATION_KEY,
    mutationFn: (status: RsvpStatus) =>
      calendarApi.rsvp(eventId, status).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: calendarKeys.all })
      qc.invalidateQueries({ queryKey: ['calendar', 'event', eventId] })
      toast.success('참석 여부를 업데이트했습니다')
    },
    onError: (e) => handleApiError(e, 'RSVP 업데이트에 실패했습니다'),
  })
}
