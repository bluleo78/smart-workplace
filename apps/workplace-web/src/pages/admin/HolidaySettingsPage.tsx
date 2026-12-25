// WP-3037 설정 › 휴무일 — 공휴일 자동 반영 안내와 회사 휴무일 등록·삭제.
import { Trash2 } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'

import { SettingsPage } from '@/components/layout/SettingsPage'
import { SettingsSection } from '@/components/layout/SettingsSection'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useAddCompanyHoliday, useDeleteCompanyHoliday, useHolidaySettings } from '@/hooks/queries/useHolidaySettings'
import { useListFocusRescue } from '@/hooks/useListFocusRescue'
import { apiErrorStatus, extractApiError } from '@/lib/api-error'
import { BUSY_GHOST_ICON_CLASS, busyPrimaryProps, LOCKED_LABEL_CLASS, lockedCheckboxProps, lockedFieldProps, preventHeldEnter } from '@/lib/busyControl'
import { formatDateTimeMinute, parseDateKey, WEEKDAY_KO } from '@/lib/formatters'
import { cn } from '@/lib/utils'

/** 매년 반복 행은 월·일만 — 'YYYY-MM-DD' → 'M월 D일'(처음 등록한 해·요일은 의미가 없다). */
function monthDay(date: string): string {
  const d = parseDateKey(date)
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}

/** 'YYYY-MM-DD' → 'YYYY-MM-DD (요일)'. 날짜 키를 로컬 날짜로 읽어 요일을 구한다. */
function withWeekday(date: string): string {
  return `${date} (${WEEKDAY_KO[parseDateKey(date).getDay()]})`
}

// 휴무일 행 표식 — 삭제로 빠진 행의 포커스를 이어 주는 useListFocusRescue 가 찾는다(WP-3570).
const HOLIDAY_ROW_SELECTOR = '[data-holiday-row]'

/** 이어 갈 대상은 행이 아니라 행의 삭제 단추다 — 연달아 지울 수 있게. */
const holidayRowDelete = (row: HTMLElement) => row.querySelector<HTMLElement>('button')

export default function HolidaySettingsPage() {
  const query = useHolidaySettings()
  const { data } = query
  const add = useAddCompanyHoliday()
  const remove = useDeleteCompanyHoliday()
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [yearly, setYearly] = useState(false)
  const dateRef = useRef<HTMLInputElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  // 추가 요청 중 표시 — add.isPending 은 다시 그린 뒤에야 바뀌어, 그 전의 두 번째 제출을 놓친다. 끝난 직후(비운 폼을 그리기 전)는 add.isPending 이 막는다.
  const addingRef = useRef(false)
  // 남은 행이 없으면 날짜 칸으로 — 훅의 효과 의존성이라 안정된 참조여야 한다.
  const focusDate = useCallback(() => dateRef.current, [])
  // 마지막 인자(forgetOnLeave): 확인창 없이 바로 지우는 목록이라, 빈 곳을 눌러 떠난 사람을 다른 행의 삭제 단추로 끌어오지 않는다.
  const listRef = useListFocusRescue(data?.companyHolidays, focusDate, HOLIDAY_ROW_SELECTOR, holidayRowDelete, true)
  // 추가 실패 메시지(중복 409 등) — 서버 문구를 폼 아래에 그대로 보인다. 입력을 고치거나 다시 시도하면 지운다.
  // add.error 와 add.reset() 을 쓰지 않는다 — 다시 시도한 직후의 reset 은 요청을 놓쳐 onSettled 가 불리지 않고, 추가가 막힌 채 남는다.
  const [error, setError] = useState<string | null>(null)
  const clearError = () => setError(null)

  // 요청 중(add.isPending)은 여기 넣지 않는다 — disabled 로 잠그면 브라우저가 누른 단추의 포커스를 body 로 뺀다(WP-3570).
  const canAdd = date !== '' && name.trim() !== ''

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canAdd || add.isPending || addingRef.current) return
    addingRef.current = true
    clearError()
    // Safari 는 마우스로 누른 단추에 초점을 주지 않아 처음부터 폼 밖(main·body)일 수 있다 — 기다리는 동안 떠난 것과 가른다.
    const startedAt = document.activeElement
    add.mutate(
      { date, name: name.trim(), yearly },
      {
        onSuccess: () => {
          setDate('')
          setName('')
          setYearly(false)
          // 비운 폼은 추가 단추가 잠기므로 다음 입력을 이어 쓸 날짜 칸으로 옮긴다. 기다리는 동안 폼을 떠났으면(빈 곳을 누른 것 포함) 끌어오지 않는다.
          const active = document.activeElement
          if (formRef.current?.contains(active) || active === startedAt) dateRef.current?.focus({ preventScroll: true })
        },
        onError: (err) => setError(extractApiError(err, '휴무일을 추가하지 못했습니다.')),
        onSettled: () => {
          addingRef.current = false
        },
      },
    )
  }

  const holidays = data?.companyHolidays ?? []

  return (
    <SettingsPage
      title="휴무일"
      width="form"
      help={{ id: 'holidays', name: '휴무일' }}
      aiContext={data ? { facts: [['회사 휴무일', `${holidays.length}개`]] } : null}
    >
      <SettingsSection
        data-help="holidays.public"
        title="공휴일"
        description="공휴일·대체공휴일은 자동으로 반영됩니다. 따로 등록하지 않아도 됩니다."
      >
        {/* 첫 조회 중·실패 때 이 절이 빈 채로 남지 않게 상태를 보인다(다시 시도는 아래 회사 휴무일 절의 오류 안내). */}
        {query.isPending && (
          <p className="text-sm text-muted-foreground" data-testid="public-holiday-loading">
            불러오는 중…
          </p>
        )}
        {query.isError && !data && (
          <p className="text-sm text-destructive" data-testid="public-holiday-error">
            공휴일 정보를 불러오지 못했습니다
          </p>
        )}
        {data && (
          <p className="text-sm">
            올해 공휴일 {data.publicHolidayCount}일 · 마지막 갱신{' '}
            {data.publicHolidayRefreshedAt ? formatDateTimeMinute(data.publicHolidayRefreshedAt) : '기본 표'}
          </p>
        )}
      </SettingsSection>

      <SettingsSection
        data-help="holidays.company"
        title="회사 휴무일"
        description="등록한 날에는 『공휴일·휴무일 건너뛰기』를 켠 실행 일정이 돌지 않습니다."
      >
        {query.isPending && <p className="text-sm text-muted-foreground">불러오는 중…</p>}
        {/* 첫 조회 실패 — 빈 목록처럼 보이거나 추가 폼이 떠서 중복 등록을 부추기지 않게 폼을 숨기고 오류와 다시 시도만 보인다. */}
        {query.isError && !data && (
          <LoadErrorState variant="inline" title="휴무일을 불러오지 못했습니다" queries={[query]} testId="holiday-settings-error" />
        )}
        {/* 폼·오류·목록을 함께 감싼다 — 훅의 ref 는 마지막 행을 지워 목록이 사라져도 남는 요소에 달려야 날짜 칸으로 이어 준다(WP-3570). */}
        {data && (
          <div ref={listRef} className="space-y-4">
            {/* 날짜·이름 칸에서 누르고 있는 Enter 도 반복 제출된다 — 겹치는 날이면 실패할 때마다 다시 요청하므로 폼 전체에서 막는다. */}
            <form ref={formRef} onSubmit={submit} onKeyDown={preventHeldEnter} className="flex flex-wrap items-center gap-2">
              <Input
                ref={dateRef}
                type="date"
                aria-label="날짜"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value)
                  clearError()
                }}
                // 추가가 끝나면 칸을 비우므로 그동안 친 글이 사라지지 않게 잠근다.
                {...lockedFieldProps(add.isPending, 'w-auto')}
              />
              <Input
                aria-label="이름"
                placeholder="이름 (예: 창립기념일)"
                maxLength={50}
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  clearError()
                }}
                {...lockedFieldProps(add.isPending, 'min-w-40 flex-1')}
              />
              <label className={cn('flex items-center gap-2 text-sm', add.isPending && LOCKED_LABEL_CLASS)}>
                <Checkbox
                  checked={yearly}
                  {...lockedCheckboxProps(add.isPending, (v) => {
                    setYearly(v)
                    clearError()
                  })}
                />
                매년 반복
              </label>
              <Button type="submit" disabled={!canAdd} {...busyPrimaryProps(add.isPending)}>
                추가
              </Button>
            </form>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

            {holidays.length > 0 && (
              <ul className="divide-y rounded-md border">
                {holidays.map((h) => (
                  <li key={h.id} data-holiday-row className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="shrink-0 tabular-nums">{h.yearly ? monthDay(h.date) : withWeekday(h.date)}</span>
                    <span className="min-w-0 flex-1 break-words">{h.name}</span>
                    {h.yearly && <Badge variant="secondary">매년</Badge>}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${h.name} 삭제`}
                      // 요청 중에도 disabled 를 쓰지 않는다 — 누른 단추의 포커스가 body 로 빠진다. 대신 처리를 막는다(WP-3570).
                      aria-disabled={remove.isPending || undefined}
                      aria-busy={(remove.isPending && remove.variables === h.id) || undefined}
                      className={remove.isPending ? `cursor-progress ${BUSY_GHOST_ICON_CLASS}` : undefined}
                      // 포커스가 다음 행으로 이어지므로, 누르고 있는 Enter 의 반복 입력이 연달아 지우지 않게 막는다.
                      onKeyDown={preventHeldEnter}
                      onClick={() => {
                        if (remove.isPending) return
                        remove.mutate(h.id, {
                          onError: (err) => {
                            // 404 는 다른 관리자가 먼저 지운 것 — 목록을 다시 읽어 행이 사라지니 실패로 알리지 않는다.
                            if (apiErrorStatus(err) === 404) return
                            toast.error(extractApiError(err, '휴무일을 삭제하지 못했습니다.'))
                          },
                        })
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </SettingsSection>
    </SettingsPage>
  )
}
