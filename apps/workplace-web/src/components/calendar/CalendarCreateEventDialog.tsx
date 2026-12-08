// 캘린더 「새 일정」 창 — 열림·기본값·저장 요청·노트 잇기를 이 컴포넌트가 갖는다(WP-2544).
// 열림 상태를 CalendarPage 가 들고 있으면 「새 일정」을 열 때마다 페이지 전체(보기·사이드바)가 다시 그려져 INP 가 424ms 였다.
// 상태·요청·JSX 를 여기로 옮기고 페이지는 ref 핸들(open·addAttendee·close)만 부른다 — 창 상태가 바뀌어도 페이지는 다시 그려지지 않는다.
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { toast } from 'sonner'

import { calendarApi } from '@/api/calendar'
import type { SelectedMember } from '@/components/calendar/AttendeeSection'
import { EventDialog } from '@/components/calendar/EventDialog'
import { useCreateEvent } from '@/hooks/queries/useCalendarMutations'
import { useCreateMeetingNote } from '@/hooks/queries/useCreateMeetingNote'
import { useLinkEventNote } from '@/hooks/queries/useEventNote'
import { useLatest } from '@/hooks/useLatest'
import { firstOccurrenceDate } from '@/lib/eventNote'
import type { MeetingNoteDraft } from '@/lib/meetingNote'
import type { CalendarEvent, CalendarEventRequest } from '@/types/calendar'
import type { WikiSearchResult } from '@/types/wiki'

// 반복 일정의 첫 회차를 찾으려고 DTSTART 부터 펼쳐 보는 구간(366일) — 연 1회 반복도 첫 회차가 들어온다(WP-1701)
const FIRST_OCCURRENCE_WINDOW_MS = 366 * 24 * 60 * 60 * 1000

/** 페이지가 새 일정 창을 다루는 핸들. */
export interface CalendarCreateEventDialogHandle {
  /** 새 일정 창을 연다 — start·end 없으면 EventDialog 기본(지금 시각·+1시간). 열 때마다 창 차례 번호를 올리고 참석자를 비운다.
   *  창 차례 번호는 참석자 찾기(addAttendee)와 저장 성공 닫기(WP-2558)가 함께 본다 — 참석자 전용이 아니므로 번호 올리기를 빼지 않는다.
   *  돌려준 차례 번호는 addAttendee 에 넘긴다. */
  open(start?: Date, end?: Date): number
  /** token 이 지금 창 차례 번호와 같을 때만(그사이 닫거나 다시 열지 않았을 때) 기본 참석자로 넣는다. */
  addAttendee(token: number, member: SelectedMember): void
  /** 열려 있으면 닫는다(창 차례 번호도 올린다). */
  close(): void
}

export function CalendarCreateEventDialog({
  ref,
  onOpenChange,
}: {
  ref: Ref<CalendarCreateEventDialogHandle>
  /** 열림이 바뀔 때 알린다 — 페이지는 이걸로 AI 컨텍스트용 creatingStore.set 만 부른다(페이지 상태는 바꾸지 않는다). */
  onOpenChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  // 열 때 함께 정하는 기본값 — 한 번의 setState 로 바꾼다(클릭 처리 안의 상태 갱신을 줄인다).
  const [defaults, setDefaults] = useState<{ start?: Date; end?: Date; attendees?: SelectedMember[] }>({})
  // 창 차례표 — 열거나 닫을 때마다 올린다. 늦게 도착한 참석자 찾기 결과가 다른 창에 붙지 않게 하고(WP-2544),
  // 저장이 늦는 사이 닫고 다시 연 창을 앞 저장의 성공이 닫지 않게 한다(WP-2558). 둘 다 이 번호로 창을 가리므로 올리는 곳(open·close)을 줄이지 않는다.
  const sessionRef = useRef(0)

  const create = useCreateEvent()
  const linkNote = useLinkEventNote()
  const meetingNote = useCreateMeetingNote()

  // 열림이 바뀌면 페이지에 알린다 — 첫 마운트(닫힘)는 알리지 않는다.
  const onOpenChangeRef = useLatest(onOpenChange)
  const mountedRef = useRef(false)
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true
      return
    }
    onOpenChangeRef.current?.(open)
  }, [open, onOpenChangeRef])

  // 닫기 — 창 차례 번호를 올려 진행 중인 참석자 찾기 결과와 앞 저장의 성공 닫기를 버린다. 핸들·EventDialog·저장 성공(그 저장을 낸 창일 때만)이 함께 쓴다.
  function close() {
    sessionRef.current += 1
    setOpen(false)
  }

  // 핸들은 한 번만 만든다(deps []) — setState 와 ref 만 쓰므로 낡을 값이 없다. 매 렌더 다시 만들면 페이지의 콜백 ref 가 매번 불린다.
  useImperativeHandle(ref, () => ({
    open: (start, end) => {
      setDefaults({ start, end })
      sessionRef.current += 1
      setOpen(true)
      return sessionRef.current
    },
    addAttendee: (token, member) => {
      if (token !== sessionRef.current) return
      setDefaults((d) => ({ ...d, attendees: [member] }))
    },
    close,
  }), [])

  // 새로 만든 일정에 노트를 잇는다(WP-1701) — 고른 노트·만든 회의록(WP-1702)이 함께 쓴다. 반복이면 DTSTART 가 규칙에 안 맞을 수 있어
  // startsAt 이 아니라 목록 조회로 펼친 실제 첫 회차를 쓴다(서버 전개는 안 맞는 DTSTART 를 회차로 내지 않는다). 실패는 던진다.
  async function linkCreatedEvent(created: CalendarEvent, pageId: number) {
    let occurrenceDate: string | null = null
    if (created.recurrenceRule) {
      const to = new Date(new Date(created.startsAt).getTime() + FIRST_OCCURRENCE_WINDOW_MS).toISOString()
      const r = await calendarApi.list(created.startsAt, to)
      occurrenceDate = firstOccurrenceDate(created.id, r.data)
      if (!occurrenceDate) throw new Error('첫 회차를 찾지 못했습니다')
    }
    await linkNote.mutateAsync({ id: created.id, occurrenceDate, pageId })
  }

  // 저장 전 고른 노트를 잇는다 — 실패는 토스트로만 알린다(일정은 그대로).
  async function linkPendingNote(created: CalendarEvent, page: WikiSearchResult) {
    try {
      await linkCreatedEvent(created, page.id)
    } catch {
      toast.error('일정은 저장했지만 노트를 연결하지 못했습니다')
    }
  }

  // 저장 전 「회의록 만들기」로 정해 둔 회의록을 만들어 잇는다(WP-1702) — 잇기 대상(첫 회차)은 고른 노트와 같은 규칙.
  // 만들기 실패는 일정만 남았다고, 잇기만 실패는 노트가 남았다고(「열기」) 토스트로 알린다.
  // 회의록 위치는 노트가 만들어진 이때 기억한다(meetingNote.create) — 창에서 정해 두기만 했을 땐 기억하지 않는다.
  async function createPendingMeetingNote(created: CalendarEvent, draft: MeetingNoteDraft) {
    let pageId: number
    try {
      pageId = (await meetingNote.create(draft)).id
    } catch {
      toast.error('일정은 저장했지만 회의록을 만들지 못했습니다')
      return
    }
    await meetingNote.linkAndNotify(draft.spaceId, pageId, () => linkCreatedEvent(created, pageId))
  }

  // 새 일정 저장 — 성공하면 그 저장을 낸 창만 닫고, 저장 전 고른 노트·회의록을 만든 일정 id 로 잇는다(이것만 실패해도 일정은 그대로).
  const submit = (
    body: CalendarEventRequest,
    extras?: { pendingNote?: WikiSearchResult | null; pendingCreate?: MeetingNoteDraft | null },
  ) => {
    // 저장을 낸 창의 차례 번호 — 저장이 늦는 사이 닫고 다시 열면 번호가 올라가 있다(WP-2558).
    const token = sessionRef.current
    create.mutate(body, {
      onSuccess: (created) => {
        // 그사이 닫고 다시 연 창(입력 중)을 앞 저장의 성공이 닫지 않게 한다 — 번호가 같을 때만 닫는다.
        if (token === sessionRef.current) close()
        if (extras?.pendingNote) void linkPendingNote(created, extras.pendingNote)
        if (extras?.pendingCreate) void createPendingMeetingNote(created, extras.pendingCreate)
      },
    })
  }

  // 닫혀 있어도 늘 그린다 — 닫힘 애니메이션을 지키고(예전 페이지와 같다), 클릭 때 EventDialog 훅 초기화(마운트) 비용을 더하지 않는다(WP-2544).
  return (
    <EventDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) close()
      }}
      event={undefined}
      defaultStart={defaults.start}
      defaultEnd={defaults.end}
      defaultAttendees={defaults.attendees}
      onSubmit={submit}
      isPending={create.isPending}
    />
  )
}
