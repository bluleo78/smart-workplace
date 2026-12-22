// 글쓰기의 「필독」「상단 고정」 칸(WP-3167) — 게시판이 켠 것만. 체크하면 끝 날짜(그날까지 포함) 칸이 열린다.
import type { RefObject } from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import { FormError } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { defaultUntil, NOTICE_FIELDS, type NoticeKey } from '@/lib/boardNotice'
import type { BoardPostNotice } from '@/types/board'

export function BoardNoticeFields({
  enabled,
  value,
  base,
  today,
  errors,
  inputRefs,
  onChange,
}: {
  enabled: Record<NoticeKey, boolean>
  value: BoardPostNotice
  /** 저장한 값 — 다시 켜면 아직 지나지 않은 저장 날짜로 돌아간다. */
  base: BoardPostNotice
  today: string
  errors: Partial<Record<NoticeKey, string>>
  /** 덜 넣은 날짜를 읽을 입력 요소. */
  inputRefs: Record<NoticeKey, RefObject<HTMLInputElement | null>>
  onChange: (key: NoticeKey, next: string | null) => void
}) {
  const fields = NOTICE_FIELDS.filter((f) => enabled[f.key])
  if (fields.length === 0) return null
  return (
    <div className="space-y-2">
      {fields.map(({ key, label }) => {
        const until = value[key]
        const id = `board-notice-${key}`
        const saved = base[key]
        return (
          <div key={key} className="space-y-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex w-24 items-center gap-2 pointer-coarse:min-h-11">
                <Checkbox
                  id={id}
                  checked={until !== null}
                  onCheckedChange={(checked) =>
                    onChange(key, checked === true ? (saved && saved >= today ? saved : defaultUntil(today)) : null)
                  }
                />
                <Label htmlFor={id}>{label}</Label>
              </div>
              {until !== null && (
                <div className="flex items-center gap-2">
                  <Input
                    ref={inputRefs[key]}
                    type="date"
                    aria-label={`${label} 끝 날짜`}
                    aria-invalid={errors[key] ? true : undefined}
                    aria-describedby={errors[key] ? `${id}-error` : undefined}
                    className="w-auto pointer-coarse:h-11"
                    min={today}
                    max="9999-12-31"
                    value={until}
                    onChange={(e) => onChange(key, e.target.value)}
                  />
                  <span className="text-xs text-muted-foreground">까지</span>
                </div>
              )}
            </div>
            <FormError id={`${id}-error`}>{errors[key]}</FormError>
          </div>
        )
      })}
    </div>
  )
}
