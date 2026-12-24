// 결재 양식 카드 목록(WP-3399) — 「최근 쓴 양식」과 「모든 양식」, 이름 필터.
// 고르기 화면(링크)과 「양식 바꾸기」 다이얼로그(단추)가 함께 쓴다. 다이얼로그 폭에도 맞도록 열 수는 화면이 아니라 자기 폭(@container)으로 정한다.
import { Calendar, FileText, type LucideIcon, Plane, Receipt, ShoppingCart } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { EmptyState } from '@/components/layout/EmptyState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FilterInput } from '@/components/ui/filter-input'
import type { ComposeFormChoice } from '@/lib/approval/compose'
import { cn } from '@/lib/utils'

/** 내장 양식 코드별 아이콘 — 이름은 관리자가 바꿀 수 있어 코드로 고른다. 그 밖(직접 만든 양식 포함)은 문서 아이콘. */
const BUILT_IN_ICONS: Record<string, LucideIcon> = {
  DRAFT: FileText,
  LEAVE: Calendar,
  EXPENSE: Receipt,
  PURCHASE: ShoppingCart,
  TRIP: Plane,
}

/** 카드를 고르는 방법 — 주소가 있는 화면은 링크, 다이얼로그는 단추. */
type PickAction = { hrefOf: (id: number) => string } | { onPick: (form: ComposeFormChoice) => void }

/** 카드 하나가 쓰는 것 — 목록에서 묶음·카드로 그대로 내려간다. */
type CardProps = {
  /** 지금 양식 — aria-current 와 강조 테두리. */
  currentId?: number
} & PickAction

type FormPickerProps = {
  choices: ComposeFormChoice[]
  /** 최근 쓴 양식 id(최신 먼저) — 목록에 없거나 꺼진 것은 빠진다. */
  recentIds: number[]
} & CardProps

export function FormPicker({ choices, recentIds, ...card }: FormPickerProps) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const needle = query.trim().toLowerCase()
  const matched = choices.filter((c) => c.name.toLowerCase().includes(needle))
  // 이름으로 좁히는 중에는 같은 카드가 두 번 보이지 않게 최근 묶음을 숨긴다.
  const recent = needle
    ? []
    : recentIds.flatMap((id) => choices.filter((c) => c.id === id && c.enabled))

  return (
    <div className="@container space-y-6">
      <FilterInput
        value={query}
        onChange={setQuery}
        placeholder="양식 이름"
        className="w-full max-w-none @min-[560px]:w-64"
        inputRef={inputRef}
      />
      {recent.length > 0 && <FormSection {...card} title="최근 쓴 양식" forms={recent} />}
      {matched.length > 0 ? (
        <FormSection {...card} title="모든 양식" forms={matched} />
      ) : (
        <EmptyState
          className="gap-3 py-8"
          title="조건에 맞는 양식이 없습니다"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery('')
                // 이 단추는 곧 사라지므로 초점을 입력 칸으로 돌려준다.
                inputRef.current?.focus()
              }}
            >
              필터 지우기
            </Button>
          }
        />
      )}
    </div>
  )
}

/** 제목이 붙은 카드 묶음 하나. */
function FormSection({ title, forms, ...card }: CardProps & { title: string; forms: ComposeFormChoice[] }) {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId} className="space-y-2">
      <h2 id={titleId} className="text-sm font-medium text-muted-foreground">
        {title}
      </h2>
      <ul className="grid gap-3 @min-[560px]:grid-cols-2 @min-[840px]:grid-cols-3">
        {forms.map((form) => (
          <li key={form.id} className="min-w-0">
            <FormCard {...card} form={form} />
          </li>
        ))}
      </ul>
    </section>
  )
}

/** 양식 카드 — 접근 이름은 양식 이름만, 설명과 「사용 중지」는 접근 설명으로 읽힌다. */
function FormCard({ form, ...props }: CardProps & { form: ComposeFormChoice }) {
  const nameId = useId()
  const descriptionId = useId()
  const retiredId = useId()
  const Icon = BUILT_IN_ICONS[form.builtInCode ?? ''] ?? FileText
  const current = form.id === props.currentId
  const describedBy = [form.description && descriptionId, !form.enabled && retiredId].filter(Boolean).join(' ')
  const attributes = {
    'aria-labelledby': nameId,
    'aria-describedby': describedBy || undefined,
    'aria-current': current ? ('true' as const) : undefined,
    className: cn(
      'flex h-full w-full items-start gap-3 rounded-lg border bg-card p-4 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      current && 'border-primary',
    ),
  }
  const content = (
    <>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
        <Icon aria-hidden="true" className="size-5 text-primary" />
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex flex-wrap items-center gap-2">
          <span id={nameId} className="min-w-0 font-medium wrap-anywhere">
            {form.name}
          </span>
          {!form.enabled && (
            <Badge id={retiredId} variant="secondary">
              사용 중지
            </Badge>
          )}
        </span>
        {form.description && (
          <span id={descriptionId} className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
            {form.description}
          </span>
        )}
      </span>
    </>
  )
  return 'hrefOf' in props ? (
    <Link to={props.hrefOf(form.id)} {...attributes}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={() => props.onPick(form)} {...attributes}>
      {content}
    </button>
  )
}
