// 일정 폼의 시작·종료 칸(WP-1072) — 시각 일정은 날짜·시각(datetime-local), 종일 일정은 날짜만(종료는 마지막 날 포함) 보인다.
// 폼 값은 둘 다 같은 형식(종일은 자정 경계 half-open [start, end))이고, 종일 날짜 칸은 보일 때·고칠 때만 바꿔 쓴다.
// 시작·종료를 여기서만 구독한다 — 대화상자(EventDialog)에서 구독하면 시각 한 자리를 칠 때마다 대화상자 전체가 다시 그려진다(WP-801).
import { useRef } from 'react'
import { Controller, type UseFormReturn, useWatch } from 'react-hook-form'

import { Input } from '@/components/ui/input'
import {
  allDayDisplayDates,
  allDayRangeFromDates,
  type EventFormValues,
  isReadableFormValue,
  rangeLengthMs,
  shiftByLength,
} from '@/lib/calendarEventForm'
import { INCOMPLETE_DATE_MESSAGE, isIncompleteDateInput } from '@/lib/dateInput'
import { parseValidDateKey } from '@/lib/formatters'

/** YYYY-MM-DD 이고 실제 달력 날짜인가. */
const isValidDateKey = (v: string) => parseValidDateKey(v) !== undefined

const INPUT_CLASS = 'h-8 w-full px-2 sm:w-auto pointer-coarse:h-11'

interface Props {
  form: UseFormReturn<EventFormValues>
  allDay: boolean
  /** 칸이 가리킬 오류 문구 요소 id — 있으면 해당 칸 input 의 aria-describedby 로 달아 스크린리더가 이유를 함께 읽게 한다(WP-2853). */
  errorIds?: { start?: string; end?: string }
}

export function EventRangeInputs({ form, allDay, errorIds }: Props) {
  const [start, end] = useWatch({ control: form.control, name: ['start', 'end'] })
  const dates = allDay ? allDayDisplayDates(start, end) : null
  // 칸 요소를 잡아 제출 전·검사 뒤 validity.badInput 을 직접 읽는다(값은 '' 로 올라 폼 상태로는 가를 수 없다 — lib/dateInput).
  const startRef = useRef<HTMLInputElement | null>(null)
  const endRef = useRef<HTMLInputElement | null>(null)
  const inputRef = (name: 'start' | 'end') => (name === 'start' ? startRef : endRef)

  // 시작을 고치는 동안 지킬 길이(WP-3688) — 고치기 시작할 때 한 번 재고, 글자마다 다시 재지 않는다. 치는 중간 값(「15」의 「1」, 0002년)도
  // 읽을 수 있는 날짜라, 다시 재면 우연한 간격이 길이가 되어 종료가 엉뚱하게 멀리 간다. 지킬 길이가 없으면 null.
  // 잴 때의 종료·종일 여부가 그대로일 때만 쓴다: 종료를 고쳤거나 폼 밖에서 바뀌었으면(종일 전환·참석자 빈 시간) 다시 잰다.
  const editing = useRef<{ end: string; allDay: boolean; lengthMs: number | null } | null>(null)

  /** 이번에 지킬 길이 — 잰 뒤 종료·종일 여부가 그대로면 그 길이를, 아니면 지금 값으로 다시 잰다. */
  function lengthToKeep() {
    const [start, end] = form.getValues(['start', 'end'])
    const last = editing.current
    if (last?.end === end && last.allDay === allDay) return last
    return (editing.current = { end, allDay, lengthMs: rangeLengthMs(start, end) })
  }

  /**
   * 시작 칸에 들어오면 길이를 새로 재게 한다 — 앞서 고칠 때가 아니라 지금 보이는 기간을 지키게.
   * 시작을 지우고 다른 칸에 다녀온 때에는 새로 잴 수 없으니 앞서 잰 길이를 남긴다.
   */
  function startEditing() {
    if (isReadableFormValue(form.getValues('start'))) editing.current = null
  }

  /**
   * 시작이 nextStart 로 바뀔 때 종료를 같은 길이만큼 옮긴다(WP-3688). 길이를 바꾸기 전 시작으로 재므로 시작을 쓰기 전에 부른다.
   * 지킬 길이가 있었으면 true — 새 시작을 못 읽거나 옮긴 종료가 9999년을 넘어 종료를 그대로 둔 경우도 포함한다.
   */
  function keepLength(nextStart: string): boolean {
    const current = lengthToKeep()
    if (current.lengthMs === null) return false
    const nextEnd = shiftByLength(nextStart, current.lengthMs)
    if (nextEnd !== null) {
      form.setValue('end', nextEnd)
      current.end = nextEnd
    }
    return true
  }

  /**
   * 두 칸을 함께 검사한다 — 순서 오류는 종료 칸에 달려, 시작 칸만 다시 검사하면 종료 칸의 오류가 남는다.
   * trigger 는 resolver 가 모르는 「덜 넣은 날짜」 수동 안내까지 지운다 — 검사를 마친 뒤 지금 validity 로 다시 얹어야
   * 다른 칸을 고치는 순간 완성하지 않은 칸의 안내·aria-invalid 가 사라지지 않는다(WP-1916 리뷰 후속).
   */
  function revalidateRange() {
    void form.trigger(['start', 'end']).then(syncIncompleteDate)
  }

  /**
   * 종일 날짜 칸 하나를 고치면 그 칸의 폼 값(자정 경계)만 바꾼다 — 다른 칸을 화면 값에서 되돌려 다시 쓰면, 화면 값과 폼 값이 정확히 왕복하지 않는
   * 순간(칸이 비었거나 날짜가 아님)에 다른 칸이 하루 밀리거나 잘렸다(WP-1103).
   * 시작을 고칠 때 종료가 따라가는 것은 화면 값이 아닌 폼 값의 길이로 따로 옮긴다(keepLength, WP-3688).
   */
  function setAllDayDate(name: 'start' | 'end', date: string) {
    const next = allDayRangeFromDates(name === 'start' ? date : '', name === 'end' ? date : '')
    form.setValue(name, next[name])
    revalidateRange()
  }

  /** 지금 각 칸의 validity 에 맞춰 「덜 넣은 날짜」 안내를 얹거나 지운다 — 완성된 칸의 안내는 남지 않고, 완성하지 않은 칸은 검사 뒤에도 남는다. */
  function syncIncompleteDate() {
    for (const n of ['start', 'end'] as const) {
      if (isIncompleteDateInput(inputRef(n).current)) {
        form.setError(n, { type: 'validate', message: INCOMPLETE_DATE_MESSAGE })
      } else {
        clearIncompleteDate(n)
      }
    }
  }

  /**
   * 덜 넣은 날짜 안내(제출 때 읽은 validity 로 EventDialog 가 setError 한 것)는 칸이 완성돼 값이 바뀌는 순간 지운다 —
   * 이 폼은 mode=onSubmit 이라 값만 고치면 재검증이 돌아오지 않아 안내가 남아 있었다. 다음 저장 때 다시 검사한다(WP-1916 리뷰 후속).
   */
  function clearIncompleteDate(name: 'start' | 'end') {
    if (form.formState.errors[name]?.message === INCOMPLETE_DATE_MESSAGE) form.clearErrors(name)
  }

  /** 한 칸 — 종일이면 날짜 칸(제어 값은 dates), 아니면 날짜·시각 칸(Controller). 둘 다 제어 칸이라 종일을 켜고 끌 때 값이 남지 않는다. */
  function slot(name: 'start' | 'end') {
    const common = {
      id: `ev-${name}`,
      'data-testid': `calendar-form-${name}`,
      'aria-invalid': !!form.formState.errors[name],
      'aria-describedby': errorIds?.[name],
      className: INPUT_CLASS,
      onFocus: name === 'start' ? startEditing : undefined,
    }
    if (dates) {
      return (
        <Input
          {...common}
          ref={inputRef(name)}
          type="date"
          aria-label={name === 'start' ? '시작일' : '종료일'}
          value={name === 'start' ? dates.startDate : dates.endDate}
          onChange={(e) => {
            const v = e.target.value
            // 종료를 먼저 옮겨야 setAllDayDate 의 검사가 새 시작·새 종료를 함께 본다(옛 종료로 순서 오류가 번쩍이지 않게).
            const moved = name === 'start' && keepLength(allDayRangeFromDates(v, '').start)
            setAllDayDate(name, v)
            clearIncompleteDate(name)
            if (name !== 'start' || moved) return
            // 지킬 길이가 없을 때(종료가 시작보다 앞 등) 시작이 종료를 넘으면 종료를 시작일로 끌어온다.
            // 둘 다 올바른 날짜일 때만 비교한다 — 빈 종료·연도 5자리를 글자로 비교해 사람이 고르지 않은 종료로 덮어쓰지 않게(WP-1103).
            if (isValidDateKey(v) && isValidDateKey(dates.endDate) && v > dates.endDate) setAllDayDate('end', v)
          }}
        />
      )
    }
    return (
      <Controller
        control={form.control}
        name={name}
        render={({ field }) => (
          <Input
            {...common}
            {...field}
            ref={(el) => {
              field.ref(el)
              inputRef(name).current = el
            }}
            type="datetime-local"
            aria-label={name === 'start' ? '시작' : '종료'}
            onChange={(e) => {
              const v = e.target.value
              if (name === 'start') keepLength(v)
              field.onChange(e)
              clearIncompleteDate(name)
              // 종료에 이미 뜬 오류는 시작을 고쳐도 저절로 풀리지 않는다 — 그때만 다시 검사한다(치는 중에 새 오류를 띄우지 않게).
              // 시작을 지운·덜 친 동안에는 검사하지 않는다 — 「시작을 입력하세요」가 새로 뜬다.
              if (name === 'start' && form.formState.errors.end && isReadableFormValue(v)) revalidateRange()
            }}
          />
        )}
      />
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      {slot('start')}
      {/* 줄표는 종료 칸과 한 덩어리 — 좁아 꺾이면 줄표가 앞 줄 끝에 홀로 남지 않고 종료 칸과 함께 다음 줄로 간다 */}
      <span className="flex w-full items-center gap-2 sm:w-auto">
        <span className="hidden text-muted-foreground sm:inline" aria-hidden="true">
          –
        </span>
        {slot('end')}
      </span>
    </div>
  )
}
