// 기안 양식의 칸 입력(WP-3193·WP-3399) — 라벨이 위에 있는 칸. 부르는 쪽의 @container 가 480px 이상이면 두 열이다. 값은 lib/approval/compose 의 FieldInput 모양으로 올린다.
import { X } from 'lucide-react'
import { useId, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { type FieldInput, type FieldInputs, formatMoneyInput, moneyCaret } from '@/lib/approval/compose'
import { unknownUserLabel } from '@/lib/approval/display'
import { INCOMPLETE_DATE_MESSAGE, isIncompleteDateInput } from '@/lib/dateInput'
import { cn } from '@/lib/utils'
import { MemberSearchPopover } from '@/pages/projects/components/MemberSearchPopover'
import { nativeSelectClass } from '@/pages/settings/apps/approvalEditorParts'
import type { FormField } from '@/types/approval'

interface Props {
  fields: FormField[]
  inputs: FieldInputs
  /** 칸 key 별 오류 문구. */
  errors: Record<string, string>
  onChange: (key: string, value: FieldInput) => void
  /** 사람 칸의 id → 이름. 모르면 undefined. */
  userName: (id: number) => string | undefined
}

export function ApprovalFieldInputs({ fields, inputs, errors, onChange, userName }: Props) {
  if (fields.length === 0) return null
  return (
    <div className="grid gap-4 @min-[480px]:grid-cols-2">
      {fields.map((f) => (
        <FieldRow key={f.key} field={f} value={inputs[f.key]} error={errors[f.key]} onChange={(v) => onChange(f.key, v)} userName={userName} />
      ))}
    </div>
  )
}

interface RowProps {
  field: FormField
  value: FieldInput | undefined
  error: string | undefined
  onChange: (value: FieldInput) => void
  userName: Props['userName']
}

/** 칸 하나 — 라벨 + 입력 + 도움말·오류. 긴 글 칸은 두 열을 다 쓴다. */
function FieldRow({ field, value, error, onChange, userName }: RowProps) {
  const id = useId()
  // 덜 넣은 날짜는 값이 '' 로 올라와 빈 칸과 구분되지 않으므로 칸을 벗어날 때 입력 요소를 읽어 알린다(WP-1625).
  const [incomplete, setIncomplete] = useState(false)
  const message = error ?? (incomplete ? INCOMPLETE_DATE_MESSAGE : undefined)
  const helpId = field.help ? `${id}-help` : undefined
  const errorId = message ? `${id}-error` : undefined
  /** 모든 입력에 공통인 접근성 속성. */
  const a11y = {
    'aria-required': field.required || undefined,
    'aria-invalid': message ? true : undefined,
    'aria-describedby': [helpId, errorId].filter(Boolean).join(' ') || undefined,
  }
  // 기간은 입력이 둘이라 라벨을 하나에 잇지 않는다(각 입력이 이름을 가진다). 사람 칸의 단추도 고른 이름이 가려지지 않게 잇지 않는다.
  const linked = field.type !== 'DATE_RANGE' && field.type !== 'USER'
  const Label = linked ? 'label' : 'span'
  const wide = field.type === 'TEXT' || field.type === 'TEXTAREA'

  return (
    // data-error-area — 작성 화면이 저장을 막을 때 이 칸으로 초점을 옮기고 날짜 입력을 읽는다.
    <div
      data-error-area={`field:${field.key}`}
      className={cn('flex min-w-0 flex-col gap-2', wide && '@min-[480px]:col-span-2')}
    >
      <Label htmlFor={linked ? id : undefined} className="text-sm leading-none font-medium break-words">
        {field.label}
        {field.required && (
          <span aria-hidden="true" className="ml-0.5 text-destructive">
            *
          </span>
        )}
      </Label>
      <div className="min-w-0 space-y-1">
        <FieldControl
          id={id}
          field={field}
          value={value}
          a11y={a11y}
          onChange={(v) => {
            setIncomplete(false)
            onChange(v)
          }}
          // 기간은 두 입력 중 하나라도 덜 넣었으면 알린다.
          onDateBlur={(el) =>
            setIncomplete(Array.from(el.parentElement?.querySelectorAll('input[type="date"]') ?? []).some(isIncompleteDateInput))
          }
          userName={userName}
        />
        {helpId && (
          <p id={helpId} className="text-xs text-muted-foreground">
            {field.help}
          </p>
        )}
        {errorId && (
          <p id={errorId} role="alert" className="text-xs text-destructive">
            {message}
          </p>
        )}
      </div>
    </div>
  )
}

interface ControlProps {
  id: string
  field: FormField
  value: FieldInput | undefined
  a11y: { 'aria-required'?: boolean; 'aria-invalid'?: boolean; 'aria-describedby'?: string }
  onChange: (value: FieldInput) => void
  onDateBlur: (input: HTMLInputElement) => void
  userName: Props['userName']
}

/** 종류별 입력 하나. */
function FieldControl({ id, field, value, a11y, onChange, onDateBlur, userName }: ControlProps) {
  const text = typeof value === 'string' ? value : ''
  switch (field.type) {
    case 'TEXTAREA':
      return <Textarea id={id} value={text} onChange={(e) => onChange(e.target.value)} {...a11y} />
    case 'NUMBER':
      return <Input id={id} inputMode="decimal" value={text} onChange={(e) => onChange(e.target.value)} {...a11y} />
    case 'MONEY':
      return (
        <div className="flex items-center gap-2">
          <Input
            id={id}
            inputMode="numeric"
            className="text-right"
            value={text}
            onChange={(e) => {
              const input = e.target
              const formatted = formatMoneyInput(input.value)
              const forward = (e.nativeEvent as InputEvent).inputType === 'deleteContentForward'
              const caret = moneyCaret(input.value, input.selectionStart ?? input.value.length, formatted, forward)
              // 꾸민 값을 먼저 넣고 커서를 둔다 — React 가 같은 값을 다시 쓰지 않아 커서가 끝으로 가지 않는다.
              input.value = formatted
              input.setSelectionRange(caret, caret)
              onChange(formatted)
            }}
            {...a11y}
          />
          <span className="shrink-0 text-sm text-muted-foreground">원</span>
        </div>
      )
    case 'DATE':
      return <Input id={id} type="date" value={text} onChange={(e) => onChange(e.target.value)} onBlur={(e) => onDateBlur(e.target)} {...a11y} />
    case 'DATE_RANGE': {
      const range = typeof value === 'object' && value !== null ? value : { start: '', end: '' }
      return (
        // 두 날짜는 한 칸 안에서 나란히 줄어든다. 좁은 열(2열의 가장 좁은 폭)에서도 연도가 잘리지 않게 안쪽 여백을 줄인다.
        <div className="grid grid-cols-2 gap-1.5">
          {(['start', 'end'] as const).map((side) => (
            <Input
              key={side}
              type="date"
              aria-label={`${field.label} ${side === 'start' ? '시작일' : '종료일'}`}
              className="min-w-0 px-1.5 [&::-webkit-calendar-picker-indicator]:m-0 [&::-webkit-calendar-picker-indicator]:p-0"
              value={range[side]}
              onChange={(e) => onChange({ ...range, [side]: e.target.value })}
              onBlur={(e) => onDateBlur(e.target)}
              {...a11y}
            />
          ))}
        </div>
      )
    }
    case 'SELECT':
      return (
        <select
          id={id}
          className={cn(nativeSelectClass, 'w-full max-w-full aria-invalid:border-destructive')}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          {...a11y}
        >
          <option value="">선택</option>
          {/* 양식에서 빠진 선택지 — 보이지 않으면 빈 칸처럼 보이는데 저장은 막히고 「선택」으로 비울 수도 없다. */}
          {text !== '' && !field.options.includes(text) && <option value={text}>{text} (목록에 없음)</option>}
          {field.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      )
    case 'USER':
      return <UserControl field={field} value={typeof value === 'number' ? value : null} a11y={a11y} onChange={onChange} userName={userName} />
    default:
      return <Input id={id} value={text} onChange={(e) => onChange(e.target.value)} {...a11y} />
  }
}

/** 사람 칸 — 활성 구성원(사람)만 고른다. 방금 고른 이름은 디렉터리가 오기 전에도 보이게 기억한다. */
function UserControl({
  field,
  value,
  a11y,
  onChange,
  userName,
}: Pick<ControlProps, 'field' | 'a11y' | 'onChange' | 'userName'> & { value: number | null }) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<{ id: number; name: string } | null>(null)
  const name =
    value == null ? null : ((picked?.id === value ? picked.name : userName(value)) ?? unknownUserLabel(value))
  return (
    <div className="flex min-w-0 items-center gap-1">
      <MemberSearchPopover
        open={open}
        onOpenChange={setOpen}
        existingMemberIds={new Set()}
        onSelect={(u) => {
          setPicked({ id: u.id, name: u.name })
          onChange(u.id)
          setOpen(false)
        }}
        trigger={
          // 단추에는 aria-required 를 쓸 수 없어 필수는 이름에 싣는다.
          <Button
            type="button"
            variant="outline"
            className="max-w-full min-w-0 aria-invalid:border-destructive"
            aria-label={`${field.label}${field.required ? '(필수)' : ''}: ${name ?? '사람 고르기'}`}
            aria-invalid={a11y['aria-invalid']}
            aria-describedby={a11y['aria-describedby']}
          >
            <span className="truncate">{name ?? '사람 고르기'}</span>
          </Button>
        }
      />
      {value != null && (
        <Button type="button" variant="ghost" size="icon" aria-label={`${field.label} 지우기`} onClick={() => onChange(null)}>
          <X aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
