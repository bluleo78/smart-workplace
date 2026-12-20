// WP-3037 설정 › 휴무일 — 공휴일 자동 반영 안내와 회사 휴무일 등록·삭제.
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { SettingsPage } from '@/components/layout/SettingsPage'
import { SettingsSection } from '@/components/layout/SettingsSection'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useAddCompanyHoliday, useDeleteCompanyHoliday, useHolidaySettings } from '@/hooks/queries/useHolidaySettings'
import { apiErrorStatus, extractApiError } from '@/lib/api-error'
import { formatDateTimeMinute, parseDateKey, WEEKDAY_KO } from '@/lib/formatters'

/** 매년 반복 행은 월·일만 — 'YYYY-MM-DD' → 'M월 D일'(처음 등록한 해·요일은 의미가 없다). */
function monthDay(date: string): string {
  const d = parseDateKey(date)
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}

/** 'YYYY-MM-DD' → 'YYYY-MM-DD (요일)'. 날짜 키를 로컬 날짜로 읽어 요일을 구한다. */
function withWeekday(date: string): string {
  return `${date} (${WEEKDAY_KO[parseDateKey(date).getDay()]})`
}

export default function HolidaySettingsPage() {
  const query = useHolidaySettings()
  const { data } = query
  const add = useAddCompanyHoliday()
  const remove = useDeleteCompanyHoliday()
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [yearly, setYearly] = useState(false)
  // 추가 실패 메시지(중복 409 등) — 서버 문구를 폼 아래에 그대로 보인다. 다시 시도하면 뮤테이션이 초기화돼 사라진다.
  const error = add.isError ? extractApiError(add.error, '휴무일을 추가하지 못했습니다.') : null
  // 입력을 고치면 앞 실패 안내는 고친 값의 안내가 아니므로 지운다.
  const clearError = () => {
    if (add.isError) add.reset()
  }

  const canAdd = date !== '' && name.trim() !== '' && !add.isPending

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canAdd) return
    add.mutate(
      { date, name: name.trim(), yearly },
      {
        onSuccess: () => {
          setDate('')
          setName('')
          setYearly(false)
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
        {data && (
          <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              aria-label="날짜"
              value={date}
              onChange={(e) => {
                setDate(e.target.value)
                clearError()
              }}
              className="w-auto"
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
              className="min-w-40 flex-1"
            />
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={yearly}
                onCheckedChange={(v) => {
                  setYearly(v === true)
                  clearError()
                }}
              />
              매년 반복
            </label>
            <Button type="submit" disabled={!canAdd}>추가</Button>
          </form>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        {holidays.length > 0 && (
          <ul className="divide-y rounded-md border">
            {holidays.map((h) => (
              <li key={h.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="shrink-0 tabular-nums">{h.yearly ? monthDay(h.date) : withWeekday(h.date)}</span>
                <span className="min-w-0 flex-1 break-words">{h.name}</span>
                {h.yearly && <Badge variant="secondary">매년</Badge>}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`${h.name} 삭제`}
                  disabled={remove.isPending}
                  onClick={() =>
                    remove.mutate(h.id, {
                      onError: (err) => {
                        // 404 는 다른 관리자가 먼저 지운 것 — 목록을 다시 읽어 행이 사라지니 실패로 알리지 않는다.
                        if (apiErrorStatus(err) === 404) return
                        toast.error(extractApiError(err, '휴무일을 삭제하지 못했습니다.'))
                      },
                    })
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </SettingsPage>
  )
}
