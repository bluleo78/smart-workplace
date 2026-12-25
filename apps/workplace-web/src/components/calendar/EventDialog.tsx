// 일정 생성/편집 다이얼로그.
// event prop 이 있으면 편집 모드, 없으면 생성 모드.
// 폼은 이름표 대신 아이콘 줄(배치 B — Google·Outlook·Notion 방식)이고, 상세 보기(EventDetailView)와 같은 아이콘·순서다:
// 제목 → 시간(종일·반복) → 장소 → 참석자 → 알림 → 캘린더(점을 눌러 색) → 태그 → 설명.
import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { AlignLeft, Bell, Calendar as CalendarIcon, CircleDot, Clock, MapPin, NotebookText, Repeat, Users } from 'lucide-react'
import { type ComponentProps, useEffect, useMemo, useRef, useState } from 'react'
import { type Control, Controller, useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'

import { useAiPanelAwareDialog } from '@/components/ai/useAiPanelAwareDialog'
import { AttendeeFreeBusy } from '@/components/calendar/AttendeeFreeBusy'
import { AttendeeSection, type SelectedMember } from '@/components/calendar/AttendeeSection'
import { EventDetailView } from '@/components/calendar/EventDetailView'
import { EventFormRow, FORM_CHIP_LINE_CLASS } from '@/components/calendar/EventFormRow'
import { EventLinkControl } from '@/components/calendar/EventLinkControl'
import { EventNoteRow } from '@/components/calendar/EventNoteRow'
import { EventRangeInputs } from '@/components/calendar/EventRangeInputs'
import { EventTagsField } from '@/components/calendar/EventTagsField'
import { JoinMeetingButton } from '@/components/calendar/JoinMeetingButton'
import { MeetingNoteCreateDialog, type MeetingNoteCreateInput } from '@/components/calendar/MeetingNoteCreateDialog'
import { NoteLinkDialog } from '@/components/calendar/NoteLinkDialog'
import { PaletteSwatches } from '@/components/calendar/PaletteSwatches'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { FormError } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { calendarKeys } from '@/hooks/queries/calendarKeys'
import { useCalendarEvent } from '@/hooks/queries/useCalendarEvent'
import {
  changeCount,
  useInviteAttendees,
  useRemoveAttendee,
} from '@/hooks/queries/useCalendarMutations'
import { useCalendars, useDefaultCalendarId } from '@/hooks/queries/useCalendars'
import { calendarTagsQueryOptions } from '@/hooks/queries/useCalendarTags'
import { useCreateMeetingNote } from '@/hooks/queries/useCreateMeetingNote'
import { useEventNote, useLinkEventNote, useUnlinkEventNote } from '@/hooks/queries/useEventNote'
import { useAuth } from '@/hooks/useAuth'
import { noOtherDialogCovers } from '@/hooks/useDialogFocusRestore'
import { useFieldHint } from '@/hooks/useFieldHint'
import { useMountAfterPaint } from '@/hooks/useMountAfterPaint'
import { apiErrorStatus, isNotFoundOrForbiddenError } from '@/lib/api-error'
import { freeBusyTargets } from '@/lib/attendeeFreeBusy'
import { editOutlookGuard, hasWritableOutlook, INVITED_CALENDAR_LABEL, isOutlookCalendar, recurrenceCalendarSwitch, worksCalendarId } from '@/lib/calendar'
// 폼 스키마·요청 조립·편집 가능 판정은 @/lib/calendarEventForm 의 순수 함수(WP-412)
import {
  allDayFormRange,
  eventEditability,
  eventFormSchema,
  type EventFormValues as FormValues,
  eventShowAsFormValue,
  keepShowAsOnlyIfChanged,
  keepStoredAllDayInstants,
  normalizeAllDayRange,
  recurrenceToFormValues,
  restoreTimedRange,
  shouldShowRsvp,
  toEventRequest,
} from '@/lib/calendarEventForm'
import { attendeeDisplayName, attendeeKey, reminderLabel, SHOW_AS_OPTIONS, sortAttendeesForView } from '@/lib/calendarEventView'
import { EVENT_DIALOG_TESTID } from '@/lib/calendarFocusRestore'
import { resolvePalette } from '@/lib/calendarPalette'
import { changedTagIds, eventTagHint, newEventTagHint, savedTagBase, TAG_HINT_SHARED_OUTLOOK, type TouchedTags, touchTags } from '@/lib/calendarTag'
import { INCOMPLETE_DATE_MESSAGE, isIncompleteDateInput } from '@/lib/dateInput'
import { canShowNoteRow } from '@/lib/eventNote'
import { HIT_AREA_COARSE_TIGHT } from '@/lib/hitArea'
import {
  draftMeetingNoteTitle,
  type MeetingNoteDraft,
  type MeetingNoteTemplate,
  meetingNoteTemplate,
  meetingNoteTitle,
  uniqueAttendeeNames,
} from '@/lib/meetingNote'
import { isFormEditableRRule, parseRRule, recurrenceUnitLabel } from '@/lib/recurrence'
import { cn } from '@/lib/utils'
import { type CalendarEvent, type CalendarEventRequest, DEFAULT_SHOW_AS } from '@/types/calendar'
import type { WikiSearchResult } from '@/types/wiki'

// ────────────────────────────────────────────────────────────
// ISO(UTC) ↔ datetime-local 변환 헬퍼
// ────────────────────────────────────────────────────────────

/** Date → datetime-local 문자열 (YYYY-MM-DDTHH:mm, 로컬 시각) */
function dateToLocalInput(d: Date): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

/** ISO(UTC) → datetime-local 문자열 */
function toLocalInput(iso: string): string {
  return dateToLocalInput(new Date(iso))
}

// ────────────────────────────────────────────────────────────
// Props
// ────────────────────────────────────────────────────────────
interface EventDialogProps {
  open: boolean
  onOpenChange: (o: boolean) => void
  /** 편집 모드: 이벤트 객체 제공 */
  event?: CalendarEvent | null
  /** 생성 모드: 기본 시작 시각 (미제공 시 현재 시각) */
  defaultStart?: Date
  /** 생성 모드: 기본 종료 시각 — 시간 그리드에서 구간을 끌어 열 때(WP-949). 없으면 시작 + 1시간 */
  defaultEnd?: Date
  /** 생성 모드: 처음부터 참석자로 담아 둘 구성원(WP-1767 — 사람 카드의 「일정 잡기」 딥링크). 늦게 도착해도 열린 창에 칩이 붙는다. */
  defaultAttendees?: SelectedMember[]
  /**
   * 저장 — 폼에서 고른 태그가 처음과 달라졌을 때만 body.tagIds 가 실린다(아니면 빠져 서버가 태그를 건드리지 않는다).
   * 기존 일정은 고르기 시작한 태그(body.baseTagIds)도 함께 실려 서버가 그 차이만 반영한다(WP-3527).
   * 태그는 일정 저장과 한 요청이라 반복 범위(「이후 모든 일정」의 새 시리즈 등)를 서버가 맞춘다(WP-801).
   * 새 일정에서 저장 전 노트를 골랐으면 extras.pendingNote 로 넘겨 만든 뒤 호출 쪽이 잇는다(WP-1701) — 안 골랐으면 두 번째 인자가 없다.
   * 저장 전 「회의록 만들기」로 정해 두었으면 extras.pendingCreate(틀은 저장 순간의 폼 값)로 넘겨 만든 뒤 호출 쪽이 노트를 만들어 잇는다(WP-1702).
   */
  onSubmit: (
    body: CalendarEventRequest,
    extras?: { pendingNote?: WikiSearchResult | null; pendingCreate?: MeetingNoteDraft | null },
  ) => void
  /** 편집 모드에서만 제공 — 삭제 버튼 표시 */
  onDelete?: () => void
  /** API 요청 진행 중 여부 — true 이면 저장 버튼 비활성화 + 로딩 텍스트 표시 (이슈 #130) */
  isPending?: boolean
  /**
   * 최종 닫힘 때 초점을 돌려줄 요소를 담은 ref (WP-2604) — 호출부가 「창을 연 요소」를 기억해 두었다가 읽어 준다.
   * 삭제 확인·범위 선택을 거치면 호출부가 이 창을 숨겼다 다시 띄워(open=false→true) 열림 세션이 새로 시작되고,
   * 그 세션의 복원 대상은 다시 열린 순간의 초점(body)이 되어 닫을 때 초점이 칩으로 돌아가지 못한다. 이 대상이 그것을 바로잡는다.
   */
  restoreFocusTo?: React.RefObject<HTMLElement | null>
  /**
   * 최종 닫힘에서 호출부가 초점을 직접 돌려줄 기회 — 돌려줬으면 true (WP-3559).
   * 단일 일정을 반복으로 바꾸거나 날짜를 옮긴 저장은 연 칩이 창보다 먼저 사라지거나 뒤의 재조회로 바뀌어, 어느 칩이 받을지는 호출부만 안다.
   */
  restoreFocus?: () => boolean
  /**
   * 삭제 확인·범위 선택 때문에 잠시 숨긴 상태인가(WP-3493 리뷰 후속) — 숨긴 동안 open 은 false 다.
   * 취소·실패로 다시 보이면 새로 연 것이 아니므로 쓰던 내용을 그대로 둔다. 숨긴 동안 같은 일정을 새로 열었는지는 openingRef 로 가른다.
   */
  suspended?: boolean
  /** 몇 번째로 연 창인가 — 호출부가 일정을 새로 열 때마다 올린다. */
  openingRef?: React.RefObject<number>
  /** 연 뒤 늦게 성공한 앞 저장이 반영된 이 일정(WP-3493 리뷰 후속) — 사용자가 손대지 않은 칸만 이 값으로 바꾼다. */
  savedEvent?: CalendarEvent
}

/** 함께 움직이는 시간 칸 — 하나만 다른 값으로 바꾸면 아무도 정하지 않은 시간이 된다. */
const TIME_FIELDS = ['allDay', 'start', 'end'] as const

/** 기존 일정 → 폼 값(반복 칸 제외). */
function eventFields(event: CalendarEvent) {
  return {
    title: event.title,
    allDay: event.allDay,
    // 종일은 저장 규약(동기화 UTC 자정·로컬 자정)과 무관하게 의도한 날짜로 — 시각으로 풀면 UTC 자정 종일이 09:00 으로 보였다(WP-1072).
    ...(event.allDay ? allDayFormRange(event) : { start: toLocalInput(event.startsAt), end: toLocalInput(event.endsAt) }),
    location: event.location ?? '',
    description: event.description ?? '',
    reminderMinutes: (event.reminderMinutes?.toString() ?? 'none') as FormValues['reminderMinutes'],
    // 표시 형식(WP-2928) — 옛 응답이면 busy
    showAs: eventShowAsFormValue(event),
    // 캘린더·색 복원 — color=null 이면 상속 칩 활성 상태로 복원
    calendarId: event.calendarId,
    color: event.color ?? null,
  }
}

// ────────────────────────────────────────────────────────────
// 컴포넌트
// ────────────────────────────────────────────────────────────
export function EventDialog({
  open,
  onOpenChange,
  event,
  defaultStart,
  defaultEnd,
  defaultAttendees,
  onSubmit,
  onDelete,
  isPending = false,
  restoreFocusTo,
  restoreFocus,
  suspended = false,
  openingRef,
  savedEvent,
}: EventDialogProps) {
  const isEdit = !!event
  /** 서버에 저장된 일정 — 연 뒤 앞 저장이 반영됐으면 그것(WP-3493 리뷰 후속). 폼 초기화·회차 식별은 event 로 한다. */
  const stored = savedEvent ?? event
  // 생성 창(WP-2544)과 수정 창(WP-2799)은 제목과 저장 단추를 먼저 그리고 나머지 칸을 첫 페인트 뒤에 붙인다.
  // 클릭 처리 중 폼 전체를 마운트하면 창이 늦게 보인다. 칸이 붙기 전에 제출하면 열 때 reset 한 폼 값으로 검증·저장한다.
  const showFields = useMountAfterPaint(open)
  const { user } = useAuth()

  // 개인 캘린더 목록 — 드롭다운에 표시. 로드 전은 빈 배열.
  const { data: calendars = [], isSuccess: calendarsLoaded } = useCalendars()

  // 기본 캘린더 id(WP-2169) — 설정 실효값이 쓰기 가능 캘린더 목록에 있으면 그것, 아니면 isDefault=true, 없으면 첫 번째.
  const defaultCalendarId = useDefaultCalendarId(calendars, { writableOnly: true })

  // 생성 모드에서 사용자가 캘린더를 직접 골랐는지 — 설정이 늦게 와도 고른 값을 덮지 않게(열 때마다 false 로)
  const calendarPickedRef = useRef(false)
  // 늦게 온 기본 캘린더를 마지막으로 반영한 값 — 같은 값으로 effect 가 다시 돌 때(캘린더 목록 재조회) 폼을 건드리지 않게(WP-2170)
  const appliedDefaultRef = useRef<number | null>(null)
  // 새 일정에서 반복을 켜 Outlook → Works 로 자동 전환했을 때의 원래 캘린더 id(WP-2170). 반복을 끄면 되돌리고, 직접 고르면 비운다.
  const [recurrenceSwitchedFromId, setRecurrenceSwitchedFromId] = useState<number | null>(null)

  // 생성 모드에서 선택된 참석자 목록 — id+이름+종류 저장으로 칩에 실명 표시 (이슈 #489)
  const [selectedAttendees, setSelectedAttendees] = useState<SelectedMember[]>([])

  // 폼에서 바꾼 태그 — 손대기 전엔 null 이고 화면은 상세 응답의 태그를 그대로 보인다(열 때마다 null 로).
  // 상세가 늦게 오거나 다시 조회돼도 effect 로 옮겨 담지 않아, 사용자가 바꾼 선택을 덮지 않는다.
  // base 는 처음 바꿀 때 딛고 있던 태그 id — 저장은 이것과의 차이만 알려, 그사이 다른 곳에서 붙인 태그를 떼지 않는다(WP-3527).
  const [touchedTags, setTouchedTags] = useState<TouchedTags | null>(null)

  // 새 일정에서 저장 전 고른 회의록 노트 — 저장 성공 뒤 호출 쪽이 잇는다(열 때마다 비움). 기존 일정은 그 자리에서 바로 잇는다(WP-1701)
  const [pendingNote, setPendingNote] = useState<WikiSearchResult | null>(null)
  // 「노트 연결」 창 — 열 때의 일정 제목을 검색어로 한 번만 읽어 둔다(열린 동안 폼 제목이 바뀌어도 창은 그대로). null 이면 닫힘(WP-1701)
  const [noteDialogTitle, setNoteDialogTitle] = useState<string | null>(null)
  // 「회의록 만들기」 창 — 열 때의 제목·틀을 한 번 만들어 둔다(열린 동안 폼을 고쳐도 창은 그대로, 다시 열면 새 값). null 이면 닫힘(WP-1702)
  const [meetingDialog, setMeetingDialog] = useState<{ title: string; template: MeetingNoteTemplate } | null>(null)
  // 새 일정에서 저장 전 만들기로 정해 둔 회의록 — 저장 성공 뒤 호출 쪽이 만들어 잇는다. pendingNote 와 둘 중 하나만(WP-1702)
  const [pendingCreate, setPendingCreate] = useState<MeetingNoteCreateInput | null>(null)

  // 색 팝오버(캘린더 칸의 점) 열림
  const [colorOpen, setColorOpen] = useState(false)

  // 잠긴 반복 규칙(isFormEditableRRule=false)을 사용자가 풀었는지 — 열 때마다 다시 잠긴다(WP-708)
  const [recurrenceUnlocked, setRecurrenceUnlocked] = useState(false)

  // 다이얼로그 요소 — 상세 보기가 열릴 때 닫기 버튼 대신 다이얼로그 자체에 포커스를 둔다(WP-708)
  const contentRef = useRef<HTMLDivElement>(null)

  // 동기적 in-flight 가드 — ref 는 즉시(리렌더 없이) 반영되므로 저장 버튼을 같은
  // 이벤트 루프 틱 내에 두 번 클릭해도(isPending prop 이 아직 갱신되기 전) 두 번째
  // form submit 을 차단한다. isPending(state)만으로는 dblclick 을 막지 못함 (이슈 #584).
  const submittingRef = useRef(false)
  // 「종일」을 체크하기 직전의 시작·종료 — 체크가 시각을 자정으로 덮어쓰므로, 풀 때 되살릴 원래 시각을 여기 둔다(WP-711).
  const timedRangeRef = useRef<{ start: string; end: string } | null>(null)

  // 편집 모드에서 상세 데이터(attendees 포함) 로드 — 목록 이벤트에는 attendees 가 없음 (이슈 #489)
  const detailQuery = useCalendarEvent(isEdit && open ? event?.id : undefined)
  const detailEvent = detailQuery.data
  const queryClient = useQueryClient()
  // WP-2791: 다시 열었을 때 상세 조회가 404·403 이면(삭제·권한 회수) 캐시된 옛 내용으로 편집하지 못하게 —
  // 토스트로 알리고 캘린더 목록(calendarKeys.all)을 무효화해 사라진 일정이 목록에서도 빠지게 한 뒤 창을 닫는다.
  // 404·403 이 아닌 실패(500·네트워크)는 잠그지 않는다 — 지금처럼 열린 채 쓸 수 있게(WP-1748).
  // 한 열림에서 한 번만 처리한다(표식) — 호출부 onOpenChange 가 매 렌더 새 참조라 effect 가 다시 돌아,
  // 무효화→재조회→새 오류로 이어지는 되풀이가 라우터 닫힘 전이(startTransition)를 밀어 창이 닫히지 않았다.
  // 토스트 id 로 같은 안내가 중복해 뜨지 않는다. 대화상자 안에서 직접 삭제한 뒤엔 open 이 false 라 여기 안 걸린다.
  // 리뷰 후속 1 — 같은 키에 남은 지난 열림의 404·403 은 이번 재조회가 끝나기 전 첫 렌더에서부터 isError 여서
  // 재조회가 끝나기 전에 닫혔다. 재조회가 끝난 오류(isFetching 아님)이자 이번 열림 시각 이후에 난 오류만 처리한다.
  // 리뷰 후속 2 — 이번 열림에서 내가 만든 변경(저장·참석자·RSVP) 뒤에 온 403 은 그 변경이 원인이라(예: 내 참석을 지운 뒤)
  // 「찾을 수 없거나 접근 권한이 없습니다」 안내를 띄우지 않고 조용히 닫는다 — 방금 한 일이 잘못된 것처럼 보이지 않게.
  // 목록 무효화는 그대로 둬 내 목록에서 빠지게 한다.
  const notFoundHandledRef = useRef(false)
  /** 이번 열림의 시작 시각 — 지난 열림의 캐시 오류(이보다 오래됨)와 이번 재조회의 오류를 가른다(WP-2791 리뷰 후속 1). */
  const openedAtRef = useRef(0)
  /** 열림 순간까지 쌓인 캘린더 쓰기 뮤테이션 수 — 이보다 많아졌으면 이번 열림에서 내가 만든 변경이 있다(리뷰 후속 2). */
  const changeCountAtOpenRef = useRef(0)
  useEffect(() => {
    if (open) {
      openedAtRef.current = Date.now()
      changeCountAtOpenRef.current = changeCount(queryClient)
      return
    }
    // 닫힌 동안 표식을 비워 다음 열림에서 다시 처리한다.
    openedAtRef.current = 0
    notFoundHandledRef.current = false
  }, [open, queryClient])
  // 리뷰 후속 1 — 재조회가 끝난 오류(isFetching 아님)이자 이번 열림 시각 이후에 난 오류만 처리한다.
  useEffect(() => {
    if (!open) return
    if (!(isEdit && detailQuery.isError && isNotFoundOrForbiddenError(detailQuery.error))) return
    if (detailQuery.isFetching) return // 재조회가 아직 끝나지 않았다
    if (detailQuery.errorUpdatedAt < openedAtRef.current) return // 지난 열림의 캐시 오류다
    if (notFoundHandledRef.current) return
    notFoundHandledRef.current = true
    // 리뷰 후속 2 — 403 이고 이번 열림에서 내가 만든 변경이 있을 때만 안내를 뺀다(방금 한 일이 잘못된 것처럼 보이지 않게 —
    // 예: RSVP 거절로 권한이 사라짐). 404 는 언제나 안내한다 — 내 변경으로 일정을 지울 수 없고(삭제는 확인 대화상자 경로가
    // open 을 먼저 끈다), 남이 지운 404 를 조용히 닫으면 이유를 알 수 없다.
    const suppressToast =
      apiErrorStatus(detailQuery.error) === 403 && changeCount(queryClient) > changeCountAtOpenRef.current
    if (!suppressToast) {
      // 효과 단계에서 바로 띄워도 된다 — sonner 2.0.8 은 Toaster 구독을 한 번만 걸어, 같은 커밋의 다른 토스트 변화(예: 방금 뜬 RSVP 성공 토스트)에
      // 구독이 풀렸다 다시 걸리는 틈이 없다(WP-2895, 앞서 WP-2892 는 setTimeout 으로 미뤄 피했다).
      toast.error('일정을 찾을 수 없거나 접근 권한이 없습니다', { id: 'calendar-event-not-found' })
    }
    void queryClient.invalidateQueries({ queryKey: calendarKeys.all })
    onOpenChange(false)
  }, [open, isEdit, detailQuery.isError, detailQuery.error, detailQuery.isFetching, detailQuery.errorUpdatedAt, queryClient, onOpenChange])
  // detailEvent 가 있으면 그것을, 없으면 prop event 를 사용 (생성 모드 / 로딩 중).
  // 시각은 누른 회차(목록 이벤트)에서 — 반복 일정의 상세는 시리즈 마스터라, 그대로 쓰면 11/6 회차를 눌러도 첫 회차 날짜가 보였다(WP-708).
  const eventWithDetail =
    detailEvent && event
      ? { ...detailEvent, startsAt: event.startsAt, endsAt: event.endsAt, occurrenceDate: event.occurrenceDate }
      : (detailEvent ?? event)

  // 참석자 빈 시간 대상(WP-3171) — 같은 참석자면 같은 배열이라 조회 훅의 메모가 유효하다
  const detailAttendees = eventWithDetail?.attendees ?? undefined
  const myId = user?.id ?? null
  const freeBusyPeople = useMemo(
    () => freeBusyTargets({ selected: selectedAttendees, attendees: detailAttendees, meId: myId }),
    [selectedAttendees, detailAttendees, myId],
  )

  // 읽기전용(외부 읽기전용 캘린더 #501 / 주최자 아님 WP-200)·사유 라벨·참석자 관리 가능 여부.
  // 이벤트 API 응답을 건드리지 않고 내 캘린더 목록에서 derive 한다.
  const { isReadOnly, readOnlyLabel, canManageAttendees, isInvited } = eventEditability({
    isEdit,
    calendars,
    event,
    detailEvent,
  })

  // 기존 일정(회차)의 회의록 노트 — 연결·해제는 일정 저장과 따로 즉시 반영한다(WP-1701).
  // 회차 없이 열린 반복 마스터는 서버가 400 이라 줄을 숨기고 조회도 쉰다.
  const noteRowAvailable = !isEdit || canShowNoteRow(event)
  const noteQuery = useEventNote(isEdit && open && noteRowAvailable ? event?.id : undefined, event?.occurrenceDate)
  const linkNote = useLinkEventNote()
  const unlinkNote = useUnlinkEventNote()
  const meetingNote = useCreateMeetingNote()
  // 편집 모드 참석자 invite/remove 뮤테이션 — eventId 0 은 dummy(생성 모드에서 훅 호출 유지) (이슈 #489)
  const inviteAttendees = useInviteAttendees(event?.id ?? 0)
  const removeAttendee = useRemoveAttendee(event?.id ?? 0)

  const dialogTitle = isEdit ? '일정 수정' : '새 일정'

  // 현재 사용자가 참석자이고 주최자·AGENT·외부 일정이 아닌 경우 RSVP 컨트롤 표시 (이슈 #489, #547)
  const showRsvp = shouldShowRsvp(isEdit, user?.id, eventWithDetail)

  // 읽기 전용이면 편집 폼 대신 상세 보기(WP-708) — 입력칸 없이 아이콘 행으로 보여 주고 본문만 스크롤한다.
  // isReadOnly 는 편집 모드에서만 참이라 eventWithDetail 은 늘 있다 — != null 은 아래 JSX 의 타입 좁히기용.
  const showDetail = isReadOnly && eventWithDetail != null

  // WP-54: AI 사이드 패널과 공존하는 다이얼로그 props(side 모드면 non-modal + 페이지 영역 dim).
  // 폼은 한 단계 넓은 폭(form) — 기본 폭으로 덮이면 사이드 패널을 연 데스크톱에서 시작·종료가 한 줄에 안 들어갔다(WP-801).
  // 닫힘 자동 포커스 보정(WP-2604) — 공용 처리(세션 첫 열림 때 캡처한 요소로 복원)가 포커스를 이미 돌려 막지 않았다면(기본 동작이 안 막힘),
  // 호출부가 기억해 둔 연 요소가 아직 화면에 있을 때 그리로 돌려준다. 안정 참조는 React Compiler 가 맡는다 —
  // useCallback 으로 감싸면 ref.current 접근과 deps 가 달라 컴파일러가 이 컴포넌트 최적화를 건너뛴다(lint: preserve-manual-memoization).
  // 닫히는 순간의 연 요소를 잡아 둔다 — Radix 는 닫힘 초점을 언마운트 뒤 늦게(퇴장 애니메이션 뒤) 부르는데, 그때엔 호출부가
  // 최종 닫힘(주소에서 일정이 빠짐)을 보고 이미 기억을 비웠을 수 있다. 자식 효과가 부모 효과보다 먼저 돌아 비우기 전 값을 읽는다.
  const closingTarget = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!open) closingTarget.current = restoreFocusTo?.current ?? null
  }, [open, restoreFocusTo])
  const onCloseAutoFocus = (e: Event) => {
    const el = closingTarget.current
    // 아직 열린 채 내용만 바뀐 재마운트(AI 패널 모드 전환)는 닫힘이 아니다.
    if (!el || open) return
    // 삭제 확인·범위 선택이 위에 떠 있으면 창을 잠시 숨긴 것이지 최종 닫힘이 아니다 — 초점을 그 대화상자에서 빼지 않는다.
    // (공용 복원이 쓰는 noOtherDialogCovers 와 같은 판정.) 잡아 둔 요소는 최종 닫힘에서 쓰도록 남긴다.
    if (!noOtherDialogCovers(el)) return
    // 최종 닫힘 — 한 번 쓰면 비운다.
    closingTarget.current = null
    // 호출부가 돌려줬으면 여기서 끝낸다(WP-3559). 연 칩이 아직 붙어 있는지보다 먼저 묻는다 — 호출부가 「자기가 준 곳」으로
    // 기억해 둬야 재조회로 칩이 바뀔 때 다시 옮긴다.
    if (e.defaultPrevented) return
    if (restoreFocus?.()) {
      e.preventDefault()
      return
    }
    if (!el.isConnected) return
    // 마우스로 닫아도 스크롤이 튀지 않게 한다(공용 복원 focusNearest 와 같은 이유).
    el.focus({ preventScroll: true })
    // 초점을 받았을 때만 기본 동작을 막는다. 받지 못했으면(숨은·막힌 칩) 막지 않아 이어 도는 공용 복원(useDialogFocusRestore)이
    // 자기가 잡아 둔 대상으로 처리한다 — 이 핸들러는 그보다 먼저 불리고, 공용 복원은 다시 열린 세션에서 대상이 없으면 아무것도 하지 않는다.
    if (document.activeElement === el) e.preventDefault()
  }
  const aiAware = useAiPanelAwareDialog({ open, size: showDetail ? 'default' : 'form', handlers: { onCloseAutoFocus } })
  const form = useForm<FormValues>({
    resolver: zodResolver(eventFormSchema),
    defaultValues: {
      title: '',
      allDay: false,
      start: '',
      end: '',
      location: '',
      description: '',
      reminderMinutes: 'none',
      showAs: DEFAULT_SHOW_AS,
      recurrenceFreq: 'NONE',
      recurrenceInterval: 1,
      recurrenceEnd: 'none',
      recurrenceUntil: '',
      recurrenceCount: 1,
      calendarId: undefined,
      color: null,
    },
  })

  // 오류 문구(FormError)와 그 칸을 잇는다 — 칸이 오류 문구를 aria-describedby 로 가리켜 스크린리더가 이유를 함께 읽는다(WP-2853)
  const formErrors = form.formState.errors
  const titleHint = useFieldHint(!!formErrors.title)
  const startHint = useFieldHint(!!formErrors.start)
  const endHint = useFieldHint(!!formErrors.end)
  const intervalHint = useFieldHint(!!formErrors.recurrenceInterval)
  const untilHint = useFieldHint(!!formErrors.recurrenceUntil)
  const countHint = useFieldHint(!!formErrors.recurrenceCount)
  const locationHint = useFieldHint(!!formErrors.location)
  const descriptionHint = useFieldHint(!!formErrors.description)
  // 화면이 따라 그리는 칸만 구독한다 — form.watch 는 어느 칸이 바뀌어도(제목 한 글자마다) 다이얼로그 전체를 다시 그렸다(WP-801).
  const [watchedCalendarId, color, recurrenceFreq, recurrenceEnd, reminderMinutes, showAs, allDay, watchedStart, watchedEnd] = useWatch({
    control: form.control,
    name: ['calendarId', 'color', 'recurrenceFreq', 'recurrenceEnd', 'reminderMinutes', 'showAs', 'allDay', 'start', 'end'],
  })
  // 색 점의 「상속」 색 — 고른 캘린더의 색(목록 로드 전·내 목록에 없으면 일정의 실제 색)
  const selectedCalendar = calendars.find((c) => c.id === watchedCalendarId)
  const calendarColor = selectedCalendar?.color ?? event?.effectiveColor ?? null
  // 새 일정에서 반복을 켠 상태 — Outlook 은 반복을 저장할 수 없어(서버 422) 항목을 막고 안내를 띄운다(WP-2170)
  const recurringCreate = !isEdit && recurrenceFreq !== 'NONE'

  // 숨기기 전에 열려 있던 일정 — 숨김이 끝나 같은 일정이 다시 보이면 아래 초기화를 건너뛴다. 숨긴 채 닫히면(뒤로 가기 등) 비운다.
  const suspendedRef = useRef<{ event: CalendarEvent; opening: number | undefined } | null>(null)
  // 폼을 채운 일정 — 사용자가 손댄 칸을 가르는 기준(아래 앞 저장 반영).
  const formBaseRef = useRef<CalendarEvent | null>(null)
  // 다이얼로그가 열릴 때마다 폼 초기화 + 참석자 선택 초기화
  useEffect(() => {
    if (!open) {
      if (!suspended || !event) suspendedRef.current = null
      else suspendedRef.current ??= { event, opening: openingRef?.current }
      return
    }
    const hidden = suspendedRef.current
    suspendedRef.current = null
    const resumed = hidden != null && hidden.event === event && hidden.opening === openingRef?.current
    // 다이얼로그가 다시 보일 때마다 in-flight 가드 초기화 — 재오픈 시 이전 제출 잔재 방지.
    submittingRef.current = false
    if (resumed) return
    timedRangeRef.current = null
    // 생성 모드 진입 시 참석자 선택 초기화
    if (!event) setSelectedAttendees([])
    // 태그·색 팝오버도 열 때마다 처음부터 — 「취소」로 닫은 선택이 다음에 남지 않게
    setTouchedTags(null)
    setPendingNote(null)
    setNoteDialogTitle(null)
    setPendingCreate(null)
    setMeetingDialog(null)
    setColorOpen(false)
    calendarPickedRef.current = false
    appliedDefaultRef.current = null
    setRecurrenceSwitchedFromId(null)

    // 반복 규칙(RRULE) → 평탄한 폼 필드로 변환. 생성 모드(이벤트 없음)면 NONE 기본값.
    // 폼이 담을 수 없는 규칙이면 반복 칸이 잠겨 보이지 않으므로 NONE 으로 둔다 — 숨은 칸(종료일 등) 검증에 걸려 저장이 조용히 막히지 않게(WP-708).
    setRecurrenceUnlocked(false)
    const rule = event?.recurrenceRule ?? null
    const recFields = recurrenceToFormValues(parseRRule(isFormEditableRRule(rule) ? rule : null, event?.startsAt))

    if (event) {
      // 편집 모드: 기존 이벤트 데이터로 프리필
      form.reset({ ...eventFields(event), ...recFields })
      formBaseRef.current = event
    } else {
      // 생성 모드: defaultStart(또는 현재 시각) 기준으로 초기화. 종료 = defaultEnd(끈 구간), 없으면 시작 + 1시간
      const startDate = defaultStart ?? new Date()
      const endDate = defaultEnd ?? new Date(startDate.getTime() + 60 * 60 * 1000)
      form.reset({
        title: '',
        allDay: false,
        start: dateToLocalInput(startDate),
        end: dateToLocalInput(endDate),
        location: '',
        description: '',
        reminderMinutes: 'none',
        showAs: DEFAULT_SHOW_AS,
        // 생성 모드: 기본 캘린더 프리필. calendars 로드 전이면 undefined 유지.
        calendarId: defaultCalendarId,
        color: null,
        ...recFields,
      })
    }
  }, [open, suspended, event, defaultStart, defaultEnd, form, openingRef])

  // 다시 연 창에 늦게 성공한 앞 저장을 반영한다 — 손대지 않은 칸을 저장 전 값으로 두면 다음 저장이 앞 저장을 되돌린다(WP-3493 리뷰 후속).
  // 반복 규칙이 바뀐 저장은 호출부가 넘기지 않으므로 반복 칸은 보지 않는다.
  useEffect(() => {
    if (!open || !savedEvent || !formBaseRef.current) return
    const before = eventFields(formBaseRef.current)
    const after = eventFields(savedEvent)
    formBaseRef.current = savedEvent
    const names = Object.keys(after) as (keyof typeof after)[]
    const touched = new Set(names.filter((name) => form.getValues(name) !== before[name]))
    // 시간은 한 묶음이다 — 하나라도 손댔으면 셋 다 사용자의 값을 둔다.
    if (TIME_FIELDS.some((name) => touched.has(name))) TIME_FIELDS.forEach((name) => touched.add(name))
    for (const name of names) {
      if (!touched.has(name)) form.setValue(name, after[name])
    }
  }, [open, savedEvent, form])

  // 기본 참석자(WP-1767) — 생성 모드에서 열려 있는 동안 도착한 것을 칩에 합친다. 폼 초기화 효과와 따로 둔 까닭:
  // 구성원 조회가 창이 뜬 뒤 끝나므로, 같은 효과에 묶으면 도착 때 입력 중인 제목 등 폼이 통째로 비워진다. 이미 담긴 사람은 중복해 넣지 않는다.
  useEffect(() => {
    if (!open || event || !defaultAttendees?.length) return
    setSelectedAttendees((prev) => [...prev, ...defaultAttendees.filter((d) => !prev.some((p) => p.id === d.id))])
  }, [open, event, defaultAttendees])

  // mutation 이 끝나면(성공 또는 실패) in-flight 가드 해제 — 실패 시 다이얼로그가
  // 그대로 유지되므로 재시도가 가능해야 한다.
  useEffect(() => {
    if (!isPending) submittingRef.current = false
  }, [isPending])

  // 생성 모드: 캘린더 목록·기본 캘린더 설정이 늦게 로드되면 기본 캘린더만 채운다(전체 reset 금지 — 사용자 입력 보존).
  // 목록이 먼저 와 Works 캘린더가 담긴 뒤 설정이 오면 기본값이 바뀌므로, 사용자가 아직 고르지 않았을 때만 새 기본값으로 바꾼다(WP-2169).
  useEffect(() => {
    // 같은 기본값을 이미 반영했으면 다시 하지 않는다 — calendars 가 다시 받아질 때마다(창 포커스 등) 폼 상태가 사용자 조작 없이 바뀌지 않게.
    if (appliedDefaultRef.current === defaultCalendarId) return
    if (open && !isEdit && defaultCalendarId != null && !calendarPickedRef.current) {
      appliedDefaultRef.current = defaultCalendarId
      // 반복이 이미 켜졌는데 늦게 온 기본이 Outlook 이면 적용하지 않고 기억만 한다 — 적용하면 비활성인 Outlook 이 선택돼 저장이 서버 422 가 된다.
      // 기억해 두면 반복을 끌 때 recurrenceCalendarSwitch 가 그 Outlook 으로 되돌린다(WP-2170).
      const defaultCalendar = calendars.find((c) => c.id === defaultCalendarId)
      // 쓸 수 있는 Works 캘린더가 없으면 옮길 곳이 없으니 기억하지 않고 아래(그대로 적용)로 간다 — 기억하면 안내만 「Works 에 저장」이라 거짓이 된다.
      const works = worksCalendarId(calendars)
      if (form.getValues('recurrenceFreq') !== 'NONE' && defaultCalendar && isOutlookCalendar(defaultCalendar) && works != null) {
        setRecurrenceSwitchedFromId(defaultCalendarId)
        // 캘린더 칸이 아직 비었으면(목록이 늦게 와 반복을 먼저 켠 경우) Works 로 채운다 — 비워 두면 저장이 기본 캘린더(Outlook)로 폴백해 422 가 된다.
        if (form.getValues('calendarId') == null) form.setValue('calendarId', works)
      } else {
        // Outlook 이 아닌 기본을 적용하면 이전에 기억한 Outlook 은 낡은 값이라 비운다 — 반복을 꺼도 엉뚱한 Outlook 으로 되돌지 않게.
        setRecurrenceSwitchedFromId(null)
        if (form.getValues('calendarId') !== defaultCalendarId) form.setValue('calendarId', defaultCalendarId)
      }
    }
  }, [open, isEdit, defaultCalendarId, calendars, form])

  // 폼이 담을 수 없는 반복 규칙(여러 요일·매년 등, MCP 로 만든 일정) — 반복 칸을 잠그고 저장 때 원래 규칙을 그대로 보낸다(WP-708).
  // 예전엔 BYDAY 가 빠진 채 저장되거나 YEARLY 가 「반복 없음」으로 저장돼 반복이 사라졌다.
  // 「새 규칙으로 바꾸기」를 누르면 잠금을 풀고 폼으로 담을 수 있는 만큼 채워 새 규칙(또는 반복 없음)으로 저장하게 한다.
  // (isFormEditableRRule 은 반복 없음·생성 모드(undefined)에 true 라 잠기지 않는다)
  const lockedRecurrenceRule =
    !recurrenceUnlocked && !isFormEditableRRule(event?.recurrenceRule) ? (event?.recurrenceRule ?? null) : null

  /** 잠긴 반복 규칙을 풀고, 폼이 담을 수 있는 부분(빈도·간격·종료)으로 반복 칸을 채운다 — 여러 요일 등은 빠진다고 안내한 뒤. */
  function unlockRecurrence() {
    const fields = recurrenceToFormValues(parseRRule(event?.recurrenceRule ?? null, event?.startsAt))
    form.setValue('recurrenceFreq', fields.recurrenceFreq)
    form.setValue('recurrenceInterval', fields.recurrenceInterval)
    form.setValue('recurrenceEnd', fields.recurrenceEnd)
    form.setValue('recurrenceUntil', fields.recurrenceUntil)
    form.setValue('recurrenceCount', fields.recurrenceCount)
    setRecurrenceUnlocked(true)
  }

  // 태그 — 폼 상태다(체크해도 바로 저장하지 않고 「수정」·「저장」 때 보낸다). 새 일정도 고를 수 있다(만든 뒤 그 id 로 붙인다).
  // 기존 일정은 상세 응답(마스터 태그·tagsEditable)이 출발점이다. 저장의 비교 기준은 처음 바꿀 때의 태그다(WP-3527).
  const initialTags = isEdit ? (detailEvent?.tags ?? []) : []
  const formTags = touchedTags?.tags ?? initialTags
  // 새 일정은 고른 캘린더가 태그를 받을 수 있어야 한다(공유·위임 Outlook 은 서버가 409 로 거절, WP-2172).
  // formTags 는 지우지 않는다 — 내 캘린더로 되돌리면 고른 태그가 다시 실린다. 목록 로드 전·모르는 캘린더는 true.
  const selectedCalendarTagsWritable = calendars.find((c) => c.id === watchedCalendarId)?.tagsWritable ?? true
  const tagsEditable = isEdit ? (detailEvent?.tagsEditable ?? false) : selectedCalendarTagsWritable
  // 태그 줄 아래 안내 — 편집은 상세 응답 기준(상세 전엔 안내 없음), 새 일정은 공유·위임 Outlook 캘린더일 때만 안내한다
  const tagHintBase = isEdit ? (detailEvent ? eventTagHint(detailEvent) : null) : newEventTagHint(selectedCalendarTagsWritable)
  // 수정 창의 Outlook 제약(WP-2176) — 외부 Outlook 일정의 반복, 반복 일정·태그 일정의 Outlook 이동을 서버 422·409 전에 화면에서 막는다.
  // 새 일정(isEdit=false)은 기존 recurringCreate·tagsWritable 규칙이 맡으므로 쓰지 않는다.
  const guard =
    isEdit && stored
      ? editOutlookGuard({
          event: { calendarId: stored.calendarId, external: eventWithDetail?.external, recurrenceRule: stored.recurrenceRule },
          calendars,
          selectedCalendarId: watchedCalendarId,
          // 서버는 회차 수정·예외가 있는 시리즈도 반복으로 본다 — 폼에서 「반복 안 함」으로 바꿔도 원래 반복이던 일정은 Outlook 으로 못 옮기게 보수적으로 막는다.
          recurring: recurrenceFreq !== 'NONE' || stored.recurrenceRule != null,
          hasTags: formTags.length > 0,
          // 주최자 외 참석자가 있으면 Outlook 으로 옮길 수 없다(서버 422) — 상세 전엔 모르므로 아래 Select 를 잠가 둔다
          hasAttendees: detailEvent?.attendees?.some((a) => a.role !== 'ORGANIZER') ?? false,
        })
      : null
  // 화면의 태그 줄만 잠근다 — 저장의 tagIds 는 원래 tagsEditable 로 계산해, 태그를 모두 뗀 뒤 공유 Outlook 으로 옮기면 [] 가 실린다
  // (tagIds 를 빼면 서버가 현재 앱 태그로 대체해 409 가 난다).
  const tagsRowEditable = tagsEditable && !guard?.tagsLocked
  // 공유·위임 Outlook 으로 옮기려 하면 태그 줄은 잠그고 이유를 보인다
  const tagHint = guard?.tagsLocked ? TAG_HINT_SHARED_OUTLOOK : tagHintBase
  // 편집 모드는 상세가 와야 태그 줄을 그린다(목록 이벤트엔 태그 수정 가능 여부가 없다)
  const showTags = !isEdit || detailEvent != null

  // 참석자 줄 — 기존 일정은 상세(주최자 여부·참석자)가 와야 판정된다. 그 전엔 자리표시(attendeesLoading),
  // 그 뒤엔 관리할 수 있거나(주최자) 참석자가 있을 때만 보인다(showAttendees)
  const attendeesLoading = isEdit && !detailEvent
  // 상세를 읽는 중 — 「회의록 만들기」(참석자)와 캘린더·반복 칸(외부 여부·태그·참석자, WP-2176)을 이때만 잠근다.
  // 상세 조회가 실패하면 영원히 잠기지 않게 풀어 예전처럼 쓸 수 있게 한다(WP-1748).
  const detailLoading = isEdit && !detailEvent && !detailQuery.isError
  const showAttendees = !isEdit || canManageAttendees || (eventWithDetail?.attendees?.length ?? 0) > 0

  /**
   * 회의록 틀의 참석자 이름 — 기존 일정은 저장된 상세 참석자(주최자·나 먼저, AI 포함), 새 일정은 나(주최자가 된다) + 고른 사람.
   * 같은 사람(사용자 id·외부 이메일)만 한 번으로 줄인다 — 이름이 같은 다른 사람은 둘 다 남는다.
   */
  function meetingAttendeeNames(): string[] {
    if (isEdit) {
      return uniqueAttendeeNames(
        sortAttendeesForView(eventWithDetail?.attendees ?? [], user?.id).map((a, i) => ({
          key: attendeeKey(a, i),
          name: attendeeDisplayName(a),
        })),
      )
    }
    return uniqueAttendeeNames([
      ...(user ? [{ key: `u-${user.id}`, name: user.name }] : []),
      ...selectedAttendees.map((m) => ({ key: `u-${m.id}`, name: m.name })),
    ])
  }

  /** 시간·장소 값(폼 값 모양)으로 회의록 틀을 만든다. 종일의 end 는 마지막 날 다음 자정(폼 값과 같은 반열림). */
  function templateFrom(values: Pick<FormValues, 'start' | 'end' | 'allDay' | 'location'>): MeetingNoteTemplate {
    return meetingNoteTemplate({
      start: new Date(values.start),
      end: new Date(values.end),
      allDay: values.allDay,
      location: values.location,
      attendeeNames: meetingAttendeeNames(),
    })
  }

  /**
   * 창에 채울 제목·틀의 근원. 기존 일정은 저장된 일정(누른 회차의 시작·끝)이다 — 노트를 바로 만들어 잇으므로 아직 저장하지 않은
   * 폼 수정이 노트에 들어가면 안 된다. 새 일정은 지금 폼 값(저장 때 다시 만든다).
   */
  function meetingSourceValues(): Pick<FormValues, 'title' | 'start' | 'end' | 'allDay' | 'location'> {
    if (!stored) return form.getValues()
    // 종일은 저장 규약(동기화 UTC 자정·로컬 자정)을 흡수한 폼 값으로 — 그대로 풀면 UTC 자정 종일이 하루 어긋난다(WP-1072)
    const range = stored.allDay ? allDayFormRange(stored) : { start: stored.startsAt, end: stored.endsAt }
    return { title: stored.title, ...range, allDay: stored.allDay, location: stored.location ?? '' }
  }

  /** 「회의록 만들기」 창을 연다 — 노트 연결 창(결과 없음에서 넘어온 경우)은 닫는다. */
  function openMeetingDialog() {
    // 기존 일정은 상세(참석자)가 와야 틀을 만든다 — 그 전에 열면 「참석」 줄이 빠진 틀이 창을 연 때 굳는다(WP-1748).
    // 단추도 잠가 두지만, 잠금이 풀리기 전 눌린 클릭이 들어와도 여기서 한 번 더 막는다.
    if (detailLoading) return
    const values = meetingSourceValues()
    setNoteDialogTitle(null)
    setMeetingDialog({ title: meetingNoteTitle(values.title, new Date(values.start)), template: templateFrom(values) })
  }

  /**
   * 창의 「만들기」 — 기존 일정은 바로 노트를 만들고(실패하면 창 안 오류) 그 회차에 잇는다(잇기 결과는 토스트, 일정 창은 그대로).
   * 새 일정은 서버를 부르지 않고 정해 두기만 한다 — 저장해야 만든다(취소하면 아무것도 생기지 않는다).
   */
  async function createMeetingNote(input: MeetingNoteCreateInput) {
    if (!event) {
      setPendingCreate(input)
      setPendingNote(null)
      return
    }
    // 창이 열려 있을 때만(meetingDialog 가 있을 때만) 불린다 — 틀은 창을 연 때의 것.
    // WP-1748: 만에 하나 틀이 없으면 조용히 돌아가 창이 성공으로 닫히지 않게 오류로 알린다(창이 오류를 보이고 열린 채 남는다).
    if (!meetingDialog) throw new Error('회의록 틀을 찾지 못했습니다. 창을 닫고 다시 열어 주세요')
    const template = meetingDialog.template
    const page = await meetingNote.create({ ...input, markdown: template.markdown })
    await meetingNote.linkAndNotify(input.spaceId, page.id, () =>
      linkNote.mutateAsync({ id: event.id, occurrenceDate: event.occurrenceDate, pageId: page.id }),
    )
  }

  // 폼 제출 핸들러
  function handleSubmit(values: FormValues) {
    // 동기적 중복 제출 가드 — 이미 제출 중이면 no-op (dblclick 등으로 인한 중복 생성 방지, 이슈 #584)
    if (submittingRef.current) return
    submittingRef.current = true

    // 참석자 id 는 생성 모드에서만 담긴다 — 칩 표시용 이름은 제외하고 id 만 (이슈 #489)
    const body = keepStoredAllDayInstants(
      toEventRequest(values, {
        isEdit,
        defaultCalendarId,
        attendeeUserIds: selectedAttendees.map((m) => m.id),
        lockedRecurrenceRule,
      }),
      values,
      event,
    )
    // 태그는 바뀌었을 때만 싣는다(빈 목록 = 모두 떼기도 바뀐 것) — 안 바뀐 저장이 Outlook 범주를 다시 쓰지 않게.
    // 붙일 수 없는 일정(공유받은 읽기 전용 M365 달력)은 싣지 않는다 — 칩이 읽기 전용이라 바뀔 일도 없다
    // 비교 기준은 고르기 시작한 태그다 — 상세가 그사이 다시 조회돼도 사용자가 바꾼 것만 남는다. 만진 태그만 지금 상세와도 견준다(WP-3527).
    let tagBody: Pick<CalendarEventRequest, 'tagIds' | 'baseTagIds'> = {}
    if (tagsEditable && touchedTags) {
      const base = savedTagBase(
        touchedTags,
        initialTags.map((t) => t.id),
        queryClient.getQueryData(calendarTagsQueryOptions().queryKey)?.map((t) => t.id),
      )
      const tagIds = changedTagIds(
        base,
        touchedTags.tags.map((t) => t.id),
      )
      // 기준 태그는 기존 일정에만 싣는다 — 새 일정은 서버가 보지 않는다.
      if (tagIds) tagBody = isEdit ? { tagIds, baseTagIds: base } : { tagIds }
    }
    // 표시 형식도 바꾼 때만 싣는다(WP-2928) — 안 바꾼 저장이 Outlook 표시 형식을 옛 값으로 되쓰지 않게.
    // 앞 저장이 반영됐으면 그 값과 견준다 — 처음 값과 견주면 앞 저장이 바꾼 것을 되돌린 선택이 빠진다(WP-3493 리뷰 후속).
    const showAsBody = keepShowAsOnlyIfChanged(body, stored ? eventShowAsFormValue(stored) : null)
    const finalBody = { ...showAsBody, ...tagBody }
    // 새 일정에서 고른 노트는 호출 쪽이 만든 일정 id 로 잇는다 — 고르지 않았으면 인자를 늘리지 않는다(pendingNote 는 새 일정에서만 생긴다)
    // 만들기로 정해 둔 회의록은 저장 순간의 폼 값(시간·장소·참석자)으로 틀을 다시 만든다 — 창을 연 뒤 시간을 고칠 수 있다(WP-1702).
    // 제목도 사람이 고치지 않았으면 저장 순간의 일정 제목·날짜로 다시 만든다.
    if (pendingCreate) {
      const { spaceId, parentId } = pendingCreate
      const title = draftMeetingNoteTitle(pendingCreate, values.title, values.start)
      onSubmit(finalBody, { pendingCreate: { title, spaceId, parentId, markdown: templateFrom(values).markdown } })
    } else if (pendingNote) onSubmit(finalBody, { pendingNote })
    else onSubmit(finalBody)
  }

  // 편집 모드에서 상세(주최자 여부)·캘린더 목록(초대 여부)이 오기 전엔 읽기 전용인지 아직 모른다 — 이때 폼 칸에 자동 포커스를 주면
  // 휴대폰 키보드가 떴다가 상세 보기로 바뀌며 내려가고, 포커스가 사라진 칸을 따라 body 로 떨어진다(WP-604).
  // 상세 보기·판정 전에는 다이얼로그 자체(폼↔상세가 바뀌어도 그대로 남는 요소)에 포커스를 둔다.
  const focusDialogOnOpen = showDetail || (isEdit && (!detailEvent || !calendarsLoaded))

  return (
    // WP-54: AI 사이드 패널이 열려 있으면 non-modal — 다이얼로그를 연 채 "이 회의…" 를 AI 에 물을 수 있다.
    <Dialog open={open} onOpenChange={onOpenChange} modal={aiAware.modal}>
      {aiAware.overlay}
      <DialogContent
        data-testid={EVENT_DIALOG_TESTID}
        // 상세 보기는 본문 스크롤·응답 줄 고정을 위해 세로 flex — 여백은 EventDetailView 안쪽이 맡는다.
        // 폼은 한 단계 넓게(sm:max-w-xl) — 아이콘 줄에서 시작·종료 datetime-local 두 칸이 한 줄에 들어가게(한국어 표기 「2026. 10. 19. 오전 10:00」 기준).
        // 높이는 화면 안(85vh·위아래 1rem)으로 — 휴대폰 하단 탭바가 보이면 index.css 「하단 탭바 위 대화상자」가 탭바 위 영역 가운데로 옮기고
        // 높이도 그 안으로 줄인다(WP-801→WP-806 공용화). 휴대폰 폼은 여백·줄 간격을 줄인다.
        className={cn(
          'max-h-[min(85vh,calc(100dvh-2rem))]',
          showDetail ? 'flex flex-col gap-0 p-0' : 'overflow-y-auto max-sm:gap-3 max-sm:p-4 sm:max-w-xl',
          aiAware.contentClassName,
        )}
        {...aiAware.contentProps}
        // 상세 보기는 입력칸이 없어 첫 포커스가 닫기(✕)로 가 열자마자 포커스 테두리가 보였다 — 다이얼로그 자체에 포커스를 둔다.
        // AI 패널 모드 전환으로 다시 마운트될 땐(aiAware 가 기본 동작을 막음) 패널 입력창 포커스를 지킨다.
        onOpenAutoFocus={(e) => {
          aiAware.contentProps.onOpenAutoFocus(e)
          if (!focusDialogOnOpen || e.defaultPrevented) return
          e.preventDefault()
          contentRef.current?.focus()
        }}
        ref={contentRef}
      >
        {showDetail ? (
          <EventDetailView
            event={eventWithDetail}
            // 캘린더 칩 — 초대받은 일정이면 「초대받은 일정」, 내 캘린더면 그 이름. 목록 로드 전엔 판정할 수 없어 숨긴다(WP-604)
            calendarLabel={!calendarsLoaded ? null : isInvited ? INVITED_CALENDAR_LABEL : eventWithDetail.calendarName}
            readOnlyLabel={readOnlyLabel}
            showRsvp={showRsvp}
            myUserId={user?.id}
          />
        ) : (
          <>
            {/* 머리 — 다이얼로그 제목은 기본(18px 굵게)으로 다른 창과 위계를 맞춘다(WP-3105). 닫기(✕)·링크가 오른쪽 위 절대 배치라 오른쪽 여백 */}
            <DialogHeader className={cn('text-left', isEdit ? 'pr-[4.25rem]' : 'pr-8')}>
              {/* 머리가 이미 단추 자리를 비워 공용 제목 여백은 끈다(WP-3306) */}
              <DialogTitle className="p-0">{dialogTitle}</DialogTitle>
              <DialogDescription className="sr-only">{dialogTitle}</DialogDescription>
            </DialogHeader>

            {/* 줄 간격 — 터치에선 컨트롤이 44px 로 커져 같은 간격이면 듬성해 보여 줄 사이를 줄인다(누르는 영역은 컨트롤 높이가 지킨다) */}
            {/* 제출 핸들러는 제출 때 만든다 — 렌더 중에 handleSubmit(중복 제출 가드 ref 를 읽음)을 넘겨 묶지 않게 */}
            {/* noValidate — 반복 간격·횟수 칸(min=1)의 브라우저 기본 검증이 제출을 먼저 막아 zod 의 한국어 안내가 그려지지 않는다. 검증은 zod 스키마 한 곳에서 한다(IssueCreateDialog 와 동일, WP-1916). */}
            <form
              noValidate
              onSubmit={(e) => {
                // noValidate 로 브라우저 기본 검증(말풍선)을 끈 자리라, 덜 넣은 날짜(badInput)는 값이 '' 로 올라
                // 「시작을 입력하세요」 같은 엉뚱한 안내로 남는다. 제출 때 칸의 validity 를 직접 읽어 맞는 안내를
                // 칸에 남고 저장을 멈춘다 — 칸을 고치면 EventRangeInputs 가 이 안내를 지운다(WP-1916 리뷰 후속).
                const incomplete = (['start', 'end'] as const).filter((n) =>
                  isIncompleteDateInput(e.currentTarget.elements.namedItem(`ev-${n}`)),
                )
                if (incomplete.length) {
                  e.preventDefault()
                  for (const n of incomplete) form.setError(n, { type: 'validate', message: INCOMPLETE_DATE_MESSAGE })
                  return
                }
                void form.handleSubmit(handleSubmit)(e)
              }}
              className="space-y-3 pointer-coarse:space-y-1.5"
            >
              {/* 제목 — 테두리 없이 아래 줄만 있는 큰 칸. 이름표가 없어 aria-label 로 「제목」을 읽힌다 */}
              <div className="space-y-1.5">
                <Input
                  id="ev-title"
                  data-testid="calendar-form-title"
                  aria-label="제목"
                  {...titleHint.inputProps}
                  placeholder="제목 추가"
                  autoComplete="off"
                  className="h-auto rounded-none border-0 border-b border-border bg-transparent px-0 pt-0.5 pb-2 text-lg font-semibold shadow-none focus-visible:border-ring focus-visible:ring-0 md:text-lg dark:bg-transparent"
                  {...form.register('title')}
                />
                {/* 검증 오류는 공용 FormError(role=alert)로 — 화면을 못 보는 사용자도 저장이 막힌 이유를 듣는다(WP-1901). 빈 값이면 아무것도 그리지 않는다 */}
                <FormError id={titleHint.id}>{form.formState.errors.title?.message}</FormError>
              </div>

              {/* 제목 아래 칸 — 첫 페인트 뒤에 붙는다(WP-2544·WP-2799, 위 showFields 주석) */}
              {showFields && (<>

              {/* 회의 참가 — 주최자는 보기 화면 없이 편집 폼을 열므로 여기에도 둔다. 기존 일정(상세 로드 뒤)에만 — 새 일정엔 회의 정보가 없다(WP-710) */}
              {isEdit && eventWithDetail?.onlineMeeting && (
                <JoinMeetingButton onlineMeeting={eventWithDetail.onlineMeeting} testId="calendar-form-join" />
              )}

              {/* 시간 — 시작·종료 한 줄(휴대폰은 한 줄씩 전체 폭: 반 폭이면 datetime-local 값이 날짜에서 잘려 시각이 안 보였다 WP-635),
                  그 아래 종일·반복. 반복을 시간 옆에 두는 건 상세 보기(시간 아래 반복 문구)와 같은 자리다. */}
              <EventFormRow icon={Clock}>
                <EventRangeInputs
                  form={form}
                  allDay={allDay}
                  errorIds={{ start: startHint.inputProps['aria-describedby'], end: endHint.inputProps['aria-describedby'] }}
                />
                {/* 시작·종료 안내도 칸마다 따로 그린다 — 한 줄에서 `??` 로 하나만 고르면 뒤 칸 오류가 앞 칸에 가려진다(반복 칸과 같은 까닭, WP-1916 리뷰 후속). */}
                {(form.formState.errors.start || form.formState.errors.end) && (
                  <div className="space-y-1">
                    <FormError id={startHint.id}>{form.formState.errors.start?.message}</FormError>
                    <FormError id={endHint.id}>{form.formState.errors.end?.message}</FormError>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  {/* 종일 여부 — Radix Checkbox는 Controller 로 연결. 이름표가 곧 체크박스 글자라 그대로 보인다 */}
                  {/* 체크박스와 글자를 label 로 감싸 둘 다 누를 수 있게 — 터치에선 줄 높이 44px(h-11)까지 눌린다 */}
                  <label className="flex h-8 cursor-pointer items-center gap-2 pr-1 text-sm select-none pointer-coarse:h-11">
                    <Controller
                      control={form.control}
                      name="allDay"
                      render={({ field }) => (
                        <Checkbox
                          id="ev-allday"
                          // 래핑 label 은 Radix 가 숨겨 둔 중복 input 에만 이름을 붙이므로 보이는 버튼에 직접 이름을 단다(WP-2520).
                          aria-label="종일"
                          // 16px 체크박스 — 터치에서는 눌림 영역을 넓힌다(WP-734).
                          className={HIT_AREA_COARSE_TIGHT}
                          data-testid="calendar-form-allday"
                          checked={field.value}
                          onCheckedChange={(checked) => {
                            field.onChange(checked)
                            const current = { start: form.getValues('start'), end: form.getValues('end') }
                            // 체크하면 지금 시각을 기억해 두고 자정 경계로 정규화, 풀면 기억한 시각으로 되돌린다(WP-711).
                            // 처음부터 종일이던 일정은 되살릴 시각이 없어 자정 값을 그대로 둔다.
                            let next: { start: string; end: string } | null = null
                            if (checked) {
                              timedRangeRef.current = current
                              next = normalizeAllDayRange(current.start, current.end)
                            } else if (timedRangeRef.current) {
                              next = restoreTimedRange(current, timedRangeRef.current)
                              timedRangeRef.current = null
                            }
                            if (next) {
                              form.setValue('start', next.start, { shouldValidate: true })
                              form.setValue('end', next.end, { shouldValidate: true })
                            }
                          }}
                        />
                      )}
                    />
                    종일
                  </label>

                  {/* 반복 — 빈도 (이슈 #111). 폼이 담을 수 없는 규칙이면 아래 잠김 안내가 대신한다(WP-708) */}
                  {!lockedRecurrenceRule && (
                    <Select
                      value={recurrenceFreq}
                      // 수정 창은 상세가 와야 외부(Outlook) 일정인지 안다 — 그 전에 반복을 고르면 뒤에 항목만 흐려지고 값이 남아 422 가 난다
                      disabled={detailLoading}
                      onValueChange={(v) => {
                        // 서버는 Outlook 캘린더의 반복 일정 생성을 422 로 막는다(에픽 WP-2168) — 새 일정에서 반복을 켜면 Works 캘린더로 옮기고,
                        // 끄면 원래 캘린더로 되돌린다. 자동 전환도 「고른 값」이라 늦게 온 기본 캘린더 설정이 덮지 않게 표시한다.
                        const next = recurrenceCalendarSwitch({
                          isEdit,
                          prevFreq: recurrenceFreq,
                          nextFreq: v,
                          calendarId: form.getValues('calendarId'),
                          switchedFromId: recurrenceSwitchedFromId,
                          calendars,
                        })
                        if (next.calendarId !== form.getValues('calendarId')) {
                          form.setValue('calendarId', next.calendarId as number)
                          calendarPickedRef.current = true
                        }
                        setRecurrenceSwitchedFromId(next.switchedFromId)
                        form.setValue('recurrenceFreq', v as FormValues['recurrenceFreq'])
                      }}
                    >
                      <SelectTrigger
                        id="ev-recurrence-freq"
                        data-testid="calendar-form-recurrence-freq"
                        aria-label="반복"
                        size="sm"
                        className="pointer-coarse:min-h-11"
                      >
                        <Repeat aria-hidden="true" />
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="NONE" data-testid="calendar-form-recurrence-option-NONE">반복 안 함</SelectItem>
                        <SelectItem value="DAILY" disabled={guard?.recurrenceLocked} data-testid="calendar-form-recurrence-option-DAILY">매일</SelectItem>
                        <SelectItem value="WEEKLY" disabled={guard?.recurrenceLocked} data-testid="calendar-form-recurrence-option-WEEKLY">매주</SelectItem>
                        <SelectItem value="MONTHLY" disabled={guard?.recurrenceLocked} data-testid="calendar-form-recurrence-option-MONTHLY">매월</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                </div>

                {lockedRecurrenceRule && (
                  <div className="space-y-2" data-testid="calendar-form-recurrence-locked">
                    <p className="text-sm text-muted-foreground">
                      이 일정의 반복 규칙은 여기서 그대로 고칠 수 없습니다. 저장해도 원래 규칙이 유지됩니다.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={unlockRecurrence}
                      data-testid="calendar-form-recurrence-unlock"
                    >
                      새 규칙으로 바꾸기
                    </Button>
                  </div>
                )}

                {/* freq ≠ NONE 일 때만 간격/종료 조건 — 「[2] 주마다 · [횟수 ▾] [3] 회」 한 줄(좁으면 다음 줄). 잠긴 규칙은 제외 */}
                {!lockedRecurrenceRule && recurrenceFreq !== 'NONE' && (
                  <>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm">
                      <Input
                        id="ev-recurrence-interval"
                        type="number"
                        min={1}
                        data-testid="calendar-form-recurrence-interval"
                        aria-label={`${recurrenceUnitLabel(recurrenceFreq)}마다`}
                        {...intervalHint.inputProps}
                        className="h-8 w-16 px-2 pointer-coarse:h-11"
                        {...form.register('recurrenceInterval', { valueAsNumber: true })}
                      />
                      <span className="mr-2 text-muted-foreground">
                        {recurrenceUnitLabel(recurrenceFreq)}마다
                      </span>
                      <Select
                        value={recurrenceEnd}
                        onValueChange={(v) => form.setValue('recurrenceEnd', v as FormValues['recurrenceEnd'])}
                      >
                        <SelectTrigger
                          id="ev-recurrence-end"
                          data-testid="calendar-form-recurrence-end"
                          aria-label="반복 종료"
                          size="sm"
                          className="pointer-coarse:min-h-11"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">종료 없음</SelectItem>
                          <SelectItem value="until">날짜까지</SelectItem>
                          <SelectItem value="count">횟수</SelectItem>
                        </SelectContent>
                      </Select>
                      {/* 종료=날짜까지 → 날짜 입력 */}
                      {recurrenceEnd === 'until' && (
                        <Input
                          id="ev-recurrence-until"
                          type="date"
                          data-testid="calendar-form-recurrence-until"
                          aria-label="종료 날짜"
                          {...untilHint.inputProps}
                          className="h-8 w-auto px-2 pointer-coarse:h-11"
                          {...form.register('recurrenceUntil')}
                        />
                      )}
                      {/* 종료=횟수 → 횟수 입력 */}
                      {recurrenceEnd === 'count' && (
                        <span className="inline-flex items-center gap-2">
                          <Input
                            id="ev-recurrence-count"
                            type="number"
                            min={1}
                            data-testid="calendar-form-recurrence-count"
                            aria-label="반복 횟수"
                            {...countHint.inputProps}
                            className="h-8 w-16 px-2 pointer-coarse:h-11"
                            {...form.register('recurrenceCount', { valueAsNumber: true })}
                          />
                          <span className="text-muted-foreground">회</span>
                        </span>
                      )}
                    </div>
                    {/* 간격·종료·횟수 안내는 칸마다 따로 그린다 — 한 줄에서 글자를 고르면(??) 간격과 횟수가 동시에 빈 값일 때
                        앞 칸 문구가 뒤 칸 문구를 가려, 사용자는 빈 칸 두 개 중 하나만 고쳐야 하는 줄 안다(WP-1916 리뷰 후속). */}
                    {(form.formState.errors.recurrenceInterval ||
                      form.formState.errors.recurrenceUntil ||
                      form.formState.errors.recurrenceCount) && (
                      <div className="space-y-1">
                        <FormError id={intervalHint.id}>{form.formState.errors.recurrenceInterval?.message}</FormError>
                        <FormError id={untilHint.id}>{form.formState.errors.recurrenceUntil?.message}</FormError>
                        <FormError id={countHint.id}>{form.formState.errors.recurrenceCount?.message}</FormError>
                      </div>
                    )}
                  </>
                )}

                {/* Outlook 캘린더는 반복 일정을 못 만든다 — 자동 전환했거나 고를 수 있는 Outlook 이 있을 때 이유를 알린다(WP-2170) */}
                {recurringCreate && worksCalendarId(calendars) != null && (recurrenceSwitchedFromId != null || hasWritableOutlook(calendars)) && (
                  <p data-testid="calendar-form-recurrence-works-hint" className="text-xs text-muted-foreground break-keep">
                    반복 일정은 Works 캘린더에 저장
                  </p>
                )}
                {/* 수정 창: Outlook 일정은 반복할 수 없다 — 막힌 까닭(WP-2176) */}
                {guard?.recurrenceHint && (
                  <p data-testid="calendar-form-recurrence-outlook-hint" className="text-xs text-muted-foreground break-keep">
                    {guard.recurrenceHint}
                  </p>
                )}
              </EventFormRow>

              {/* 장소 */}
              <EventFormRow icon={MapPin}>
                <Input
                  id="ev-location"
                  data-testid="calendar-form-location"
                  aria-label="장소"
                  {...locationHint.inputProps}
                  placeholder="장소 추가"
                  className="h-8 px-2.5 pointer-coarse:h-11"
                  {...form.register('location')}
                />
                <FormError id={locationHint.id}>{form.formState.errors.location?.message}</FormError>
              </EventFormRow>

              {/* 참석자 — 생성 모드: 로컬 선택, 편집 모드: 상세 attendees + 즉시 invite/remove (이슈 #489) */}
              {/* onInvite/onRemove 는 내가 ORGANIZER 이고 읽기전용이 아닐 때만 노출 (#547). 그 외 편집 모드는 추가 버튼도 숨김(WP-200) */}
              {/* 참석자를 관리할 수 없고(주최자 아님) 참석자도 없으면 줄째 숨긴다 — 아이콘만 덩그러니 남지 않게 */}
              {/* 기존 일정의 상세(주최자 여부·참석자)가 오기 전엔 같은 높이의 자리표시를 둔다 — 뒤늦게 줄이 끼어들어 아래 칸이 밀리지 않게(WP-801) */}
              {attendeesLoading ? (
                <EventFormRow icon={Users} testId="calendar-form-attendees-loading">
                  <div className={FORM_CHIP_LINE_CLASS} aria-hidden="true">
                    <span className="h-[22px] w-20 animate-pulse rounded-full bg-muted" />
                  </div>
                </EventFormRow>
              ) : showAttendees ? (
                <EventFormRow icon={Users}>
                  <AttendeeSection
                    selectedMembers={selectedAttendees}
                    onChange={setSelectedAttendees}
                    attendees={eventWithDetail?.attendees}
                    onInvite={canManageAttendees ? (userIds) => inviteAttendees.mutate(userIds) : undefined}
                    onRemove={canManageAttendees ? (userId) => removeAttendee.mutate(userId) : undefined}
                    hideAdd={isEdit && !canManageAttendees}
                  />
                  {/* Outlook 캘린더 일정은 초대 메일을 Outlook 이 보내고 AI 참석자는 Works 에만 남는다(WP-2170) */}
                  {/* 초대할 수 없는 사람(편집 중인 피초대자 등)에게는 발송 안내가 맞지 않아 보이지 않는다 */}
                  {(!isEdit || canManageAttendees) && selectedCalendar && isOutlookCalendar(selectedCalendar) && (
                    <p data-testid="calendar-form-attendee-outlook-hint" className="mt-1 text-xs text-muted-foreground break-keep">
                      초대 메일은 Outlook 발송 · AI 참석자는 Works 에만 표시
                    </p>
                  )}
                  {/* 참석자 빈 시간(WP-3171) — 종일 일정은 시각 비교가 의미 없어 줄째 없다. 사람 대상이 없으면 컴포넌트가 null */}
                  {!allDay && (
                    <AttendeeFreeBusy
                      people={freeBusyPeople}
                      start={watchedStart}
                      end={watchedEnd}
                      excludeEventId={event?.id}
                      selfId={user?.id}
                      onPick={(s, e) => {
                        form.setValue('start', s, { shouldValidate: true })
                        form.setValue('end', e, { shouldValidate: true })
                      }}
                    />
                  )}
                </EventFormRow>
              ) : null}

              {/* 알림(리마인더) — 시작 N분 전 알림 */}
              <EventFormRow icon={Bell}>
                <Select
                  value={reminderMinutes}
                  onValueChange={(v) => form.setValue('reminderMinutes', v as FormValues['reminderMinutes'])}
                >
                  <SelectTrigger
                    id="ev-reminder"
                    data-testid="calendar-form-reminder"
                    aria-label="알림(리마인더)"
                    size="sm"
                    className="pointer-coarse:min-h-11"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">알림 없음</SelectItem>
                    <SelectItem value="10">{reminderLabel(10)}</SelectItem>
                    <SelectItem value="60">{reminderLabel(60)}</SelectItem>
                    <SelectItem value="1440">{reminderLabel(1440)}</SelectItem>
                  </SelectContent>
                </Select>
              </EventFormRow>

              {/* 표시 형식(showAs) — 다른 사람에게 이 시간이 어떻게 보일지(WP-2928). 알림 바로 아래 한 줄, 기본 「다른 용무 중」.
                  Outlook 연동 일정이면 저장할 때 Outlook 의 표시 형식에도 반영된다. */}
              <EventFormRow icon={CircleDot}>
                <Select value={showAs} onValueChange={(v) => form.setValue('showAs', v as FormValues['showAs'])}>
                  <SelectTrigger
                    id="ev-show-as"
                    data-testid="calendar-form-show-as"
                    aria-label="표시 형식"
                    size="sm"
                    className="pointer-coarse:min-h-11"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SHOW_AS_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </EventFormRow>

              {/* 캘린더 + 색 — 한 알약 안에 [색 점 | 캘린더 이름 ▾]. 점을 누르면 색 팝오버(상속 + 8색), 이름을 누르면 캘린더 목록.
                  색이 따로 한 줄을 차지하지 않는다. 점 색은 고른 색, 상속이면 고른 캘린더의 색.
                  초대받은 일정(내 목록에 없는 주최자 캘린더)은 읽기 전용이라 상세 보기에서 「초대받은 일정」 칩으로 보인다(WP-604·WP-708). */}
              <EventFormRow icon={CalendarIcon}>
                <div className="inline-flex h-8 max-w-full items-center rounded-md border border-input shadow-xs pointer-coarse:h-11 dark:bg-input/30">
                  <Popover open={colorOpen} onOpenChange={setColorOpen}>
                    <PopoverTrigger asChild>
                      {/* 터치에선 44px 칸이지만 점은 오른쪽 끝(이름 쪽)에 붙여 「● 기본」이 떨어져 보이지 않게 한다 */}
                      <button
                        type="button"
                        aria-label="색"
                        title="일정 색"
                        data-testid="calendar-form-color"
                        className="-my-px flex h-[calc(100%+2px)] shrink-0 items-center justify-center rounded-l-md pr-1 pl-2.5 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring pointer-coarse:min-w-11 pointer-coarse:justify-end pointer-coarse:pr-1.5 pointer-coarse:pl-0"
                      >
                        <span
                          className={cn(
                            'size-3 rounded-full ring-offset-background',
                            resolvePalette(color ?? calendarColor).dotClass,
                          )}
                        />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      aria-label="일정 색 선택"
                      // 휴대폰에서 화면 가장자리에 붙지 않게 16px 띄우고, 좁으면 팔레트가 다음 줄로 꺾인다.
                      // 아래쪽 하단 탭바 높이는 앱 공용 PopoverContent(overlay/popover)가 더해 자리가 없으면 위로 뒤집힌다(WP-806)
                      collisionPadding={16}
                      className="w-auto max-w-[calc(100vw-2rem)] p-3"
                      data-testid="calendar-color-popover"
                    >
                      <p className="mb-2 text-xs text-muted-foreground">일정 색</p>
                      {/* 상속(점선) = color null, 캘린더 색을 따른다. 고르면 팝오버를 닫는다 */}
                      <PaletteSwatches
                        value={color}
                        onChange={(next) => {
                          form.setValue('color', next)
                          setColorOpen(false)
                        }}
                        testIdPrefix="calendar-color-"
                        inherit={{ label: '캘린더 색 따르기' }}
                        withTitle
                      />
                    </PopoverContent>
                  </Popover>
                  <Controller
                    control={form.control}
                    name="calendarId"
                    render={({ field }) => (
                      <Select
                        value={field.value?.toString() ?? ''}
                        // 수정 창은 상세(태그·참석자·외부 여부)가 와야 고를 수 있다 — 모르는 채 옮기면 서버 422·409 가 난다
                        disabled={detailLoading}
                        onValueChange={(v) => {
                          // 사용자가 직접 골랐다 — 늦게 온 기본 캘린더 설정이 덮지 않게 표시한다(WP-2169)
                          calendarPickedRef.current = true
                          setRecurrenceSwitchedFromId(null)
                          field.onChange(Number(v))
                        }}
                      >
                        <SelectTrigger
                          id="ev-calendar"
                          data-testid="calendar-form-calendar"
                          aria-label="캘린더"
                          size="sm"
                          // 바깥 알약이 테두리를 맡는다 — 트리거 자체 테두리·그림자·배경은 끈다
                          // 높이는 알약 테두리까지 덮게(-my-px) — 터치에서 알약 44px 전체가 눌리는 자리가 된다
                          className="-my-px h-[calc(100%+2px)] min-w-0 rounded-l-none border-0 bg-transparent pl-1.5 shadow-none pointer-coarse:pl-1 data-[size=sm]:h-[calc(100%+2px)] dark:bg-transparent dark:hover:bg-accent"
                        >
                          <SelectValue placeholder="캘린더 선택" />
                        </SelectTrigger>
                        <SelectContent>
                          {/* 읽기전용(외부 동기화) 컨테이너는 생성/이동 대상에서 제외 — 백엔드 resolveCalendarId 가드와 일치 */}
                          {calendars
                            .filter((c) => !c.isReadOnly)
                            .map((c) => (
                              // 반복이 켜진 새 일정은 Outlook 을 고를 수 없다 — 서버 422 를 화면에서 먼저 막는다(WP-2170)
                              <SelectItem
                                key={c.id}
                                value={c.id.toString()}
                                disabled={(recurringCreate && isOutlookCalendar(c)) || guard?.disabledCalendarIds.has(c.id)}
                              >
                                {/* 외부(M365) 캘린더는 이름 뒤에 「· Outlook」 — 같은 이름의 Works 캘린더와 구분한다(WP-2169) */}
                                {isOutlookCalendar(c) ? `${c.name} · Outlook` : c.name}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </div>
                {/* 수정 창: 캘린더를 옮길 수 없는 까닭(WP-2176) — 반복 안내처럼 알약 아래 같은 줄 안에 둔다 */}
                {guard?.calendarHint && (
                  <p data-testid="calendar-form-calendar-outlook-hint" className="text-xs text-muted-foreground break-keep">
                    {guard.calendarHint}
                  </p>
                )}
              </EventFormRow>

              {/* 태그 — 폼 상태라 「수정」·「저장」 때 함께 저장되고 「취소」면 버린다. 새 일정에도 보인다(WP-714) */}
              {showTags && (
                <EventTagsField
                  value={formTags}
                  onChange={(tags, from) => setTouchedTags((prev) => touchTags(prev, tags, from))}
                  editable={tagsRowEditable}
                  hint={tagHint}
                />
              )}

              {/* 설명 — 내용에 맞춰 늘어난다. 고정 줄 수면 다이얼로그 스크롤 안에서 설명 칸이 또 스크롤됐다(WP-708) */}
              <EventFormRow icon={AlignLeft}>
                <Textarea
                  id="ev-description"
                  data-testid="calendar-form-description"
                  aria-label="설명"
                  {...descriptionHint.inputProps}
                  placeholder="설명 추가"
                  className="field-sizing-content min-h-16 resize-none px-2.5 py-1.5 pointer-coarse:py-2.5"
                  {...form.register('description')}
                />
                <FormError id={descriptionHint.id}>{form.formState.errors.description?.message}</FormError>
              </EventFormRow>

              {/* 회의록 — 새 일정은 고른 노트를 들고 있다 저장 뒤 잇고, 기존 일정은 연결·해제가 바로 반영된다. 기존 일정은 조회가 끝나야 그린다(「노트 연결」이 번쩍이지 않게).
                  조회가 실패하면 줄은 그리고 카드 자리에 오류·「다시 시도」를 둔다 — 줄째 숨기면 연결이 없다고 오해한다(WP-1737) */}
              {noteRowAvailable && (!isEdit || noteQuery.data || noteQuery.isError) && (
                <LiveEventNoteRow
                  control={form.control}
                  draft={pendingCreate}
                  note={isEdit ? noteQuery.data?.note : null}
                  pending={pendingNote}
                  editable
                  // 다시 읽기만 실패하고 앞서 받은 카드가 있으면 그 카드를 그대로 둔다 — 멀쩡한 연결을 오류로 덮지 않게
                  failedQuery={isEdit && noteQuery.isError && !noteQuery.data ? noteQuery : undefined}
                  onPick={() => setNoteDialogTitle(form.getValues('title'))}
                  onCreate={openMeetingDialog}
                  // 상세(참석자)를 읽는 중엔 잠근다 — 틀에 「참석」 줄이 빠지지 않게(WP-1748)
                  createDisabled={detailLoading}
                  onUnlink={() => {
                    if (event) {
                      unlinkNote.mutate({ id: event.id, occurrenceDate: event.occurrenceDate })
                    } else {
                      setPendingNote(null)
                      setPendingCreate(null)
                    }
                  }}
                />
              )}

              </>)}

              {/* 휴대폰에서도 한 줄 — 삭제는 왼쪽, 취소·저장은 오른쪽(공용 DialogFooter 의 세로 쌓기·전체 폭 삭제 대신, 이 폼에만) */}
              <DialogFooter className="flex-row items-center pt-2">
                {/* 편집 모드에서 onDelete 제공 시 삭제 버튼 표시 — 읽기전용은 상세 보기라 여기 오지 않는다 (이슈 #501) */}
                {isEdit && onDelete && (
                  <Button
                    type="button"
                    variant="destructive"
                    data-testid="calendar-form-delete"
                    // 상세(주최자 여부) 로드 전엔 저장처럼 비활성 — 초대받은 일정이 판정 전 잠깐 폼으로 보일 때 지우지 못하게(WP-200)
                    disabled={!detailEvent}
                    onClick={onDelete}
                  >
                    삭제
                  </Button>
                )}
                <div className="ml-auto flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onOpenChange(false)}
                  >
                    취소
                  </Button>
                  {/* 편집 모드는 상세(주최자 여부) 로드 전 비활성 — 판정 전 저장으로 403 방지(WP-200) */}
                  <Button
                    type="submit"
                    data-testid="calendar-form-submit"
                    disabled={isPending || (isEdit && !detailEvent)}
                  >
                    {isPending ? '저장 중…' : isEdit ? '수정' : '저장'}
                  </Button>
                </div>
              </DialogFooter>
            </form>
            {/* 「노트 연결」 창 — form 밖에 둔다(포털의 Enter·제출이 일정 폼 React 트리로 번지지 않게) */}
            <NoteLinkDialog
              open={noteDialogTitle !== null}
              onOpenChange={(o) => {
                if (!o) setNoteDialogTitle(null)
              }}
              initialQuery={noteDialogTitle ?? ''}
              onLink={async (page) => {
                if (event) {
                  await linkNote.mutateAsync({ id: event.id, occurrenceDate: event.occurrenceDate, pageId: page.id })
                } else {
                  setPendingNote(page)
                  setPendingCreate(null)
                }
              }}
              // 결과가 없으면 그 자리에서 회의록을 만들 수 있게 — 누르면 이 창을 닫고 만들기 창을 연다(WP-1702)
              emptyAction={
                // 상세(참석자)를 읽는 중엔 잠근다 — 일정 창의 「회의록 만들기」와 같은 이유(WP-1748)
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={detailLoading}
                  onClick={openMeetingDialog}
                  data-testid="note-link-create"
                >
                  <NotebookText aria-hidden="true" />
                  회의록 만들기
                </Button>
              }
            />
            {/* 「회의록 만들기」 창 — 노트 연결 창처럼 form 밖에 둔다 */}
            <MeetingNoteCreateDialog
              open={meetingDialog !== null}
              onOpenChange={(o) => {
                if (!o) setMeetingDialog(null)
              }}
              defaultTitle={meetingDialog?.title ?? ''}
              templateLines={meetingDialog?.template.lines ?? []}
              onCreate={createMeetingNote}
            />
            {/* WP-1234 기존 일정을 고치는 폼에도 일정 링크(🔗/⬆︎) — 내 일정은 대개 상세 보기 대신 폼으로 열린다.
                절대 배치라 보이는 자리는 ✕ 옆이지만 DOM 은 폼 뒤에 둔다 — 앞에 두면 자동 포커스(모달 복귀 등)가 🔗 로 가
                툴팁이 열리고, 그 툴팁이 다음 Esc 를 먼저 먹어 다이얼로그가 닫히지 않았다. 탭 순서도 ✕ 바로 앞이 된다. */}
            {isEdit && eventWithDetail && <EventLinkControl eventId={eventWithDetail.id} title={eventWithDetail.title} />}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/**
 * 회의록 줄 — 새 일정의 「저장하면 만듦」 카드 제목을 폼의 제목·시작에 맞춰 다시 그린다(WP-1702).
 * 이 줄만 제목 칸을 구독해 다이얼로그 전체가 제목 한 글자마다 다시 그려지지 않게 한다(WP-801 과 같은 이유).
 */
function LiveEventNoteRow({
  control,
  draft,
  ...rowProps
}: Omit<ComponentProps<typeof EventNoteRow>, 'pendingCreate'> & {
  control: Control<FormValues>
  draft: MeetingNoteCreateInput | null
}) {
  const [title, start] = useWatch({ control, name: ['title', 'start'] })
  const pendingCreate = draft
    ? { title: draftMeetingNoteTitle(draft, title, start), locationLabel: draft.locationLabel }
    : null
  return <EventNoteRow {...rowProps} pendingCreate={pendingCreate} />
}

