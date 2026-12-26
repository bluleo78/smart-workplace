// 카탈로그 위젯 설정 팝오버 — 라벨(표시 이름) + catalogDef.fields 기반 필터 폼.
// "추가 시점 기본값 편집"과 "이후 편집"이 이 컴포넌트 하나로 통일된다(Dashboard.tsx EditableWidgetCard 의 ⚙ 아이콘).
// 모바일 편집 카드에서는 팝오버 대신 바텀시트(MobileSheetShell)로 연다 — 좁은 화면에서 팝오버가 배경 딤 없이
// 아래 위젯 카드 위에 겹쳐 떠, 다른 모바일 편집 흐름(위젯 추가·선택 시트)과 같은 시트 패턴으로 맞춘다(WP-642).
import { Slot } from 'radix-ui'
import { type ReactNode, useEffect, useState } from 'react'

import { MobileSheetShell } from '@/components/mobile/MobileSheetShell'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAccessibleSavedViews } from '@/hooks/queries/useSavedViews'
import { showsLoadError } from '@/lib/queryFailure'
import type { DashboardWidgetConfig } from '@/types/dashboard'
import type { AccessibleSavedView } from '@/types/savedView'

import type { CatalogWidget } from './catalogRegistry'
import { normalizeAllowedCsv } from './normalizeAllowedCsv'

/** 위젯 표시 이름 최대 길이 — 서버 DashboardService.MAX_LABEL_LENGTH 와 맞춘다(WP-519). */
const WIDGET_LABEL_MAX_LENGTH = 40

/**
 * 빈 값 선택지(저장한 뷰의 「없음」, select 칸의 「전체」)를 화면에서만 나타내는 값 — Radix Select 는 빈 문자열 항목을 허용하지 않는다.
 * params 에는 담지 않고, 이 값을 고르면 그 키를 지운다. 지운 키는 다시 열 때 defaultParams 로 채워지므로, 기본값이 있는 칸에는 빈 값 선택지를 두지 않는다.
 */
const EMPTY_OPTION = '__none__'

/** 저장한 뷰 선택지 한 줄 — 「뷰 이름 · 프로젝트 이름」, 프로젝트가 없는(모든 이슈) 뷰는 「모든 이슈」. */
function savedViewOptionLabel(v: AccessibleSavedView): string {
  return `${v.name} · ${v.projectName ?? '모든 이슈'}`
}

/**
 * 설정 창이 화면에 있는 동안을 알린다(WP-3647 리뷰 후속) — 창 안에 두어, 닫는 애니메이션이 끝나거나 카드째 사라질 때까지를 센다.
 * 떠남은 다음 틱에 알린다. Radix 도 다음 틱에 초점을 설정 단추로 돌려주는데, 그보다 먼저 카드가 다시 만들어지면 초점을 잃는다.
 */
function SettingsPresence({ onChange }: { onChange: (present: boolean) => void }) {
  useEffect(() => {
    onChange(true)
    return () => {
      setTimeout(() => onChange(false))
    }
  }, [onChange])
  return null
}

export function WidgetSettingsPopover({
  catalogDef,
  cfg,
  onApply,
  mobile = false,
  tooltip,
  onPresenceChange,
  children,
}: {
  catalogDef: CatalogWidget
  cfg: DashboardWidgetConfig
  onApply: (patch: { params: Record<string, unknown>; label: string | null }) => void
  /** 모바일 편집 카드면 true — 같은 폼을 바텀시트로 연다. */
  mobile?: boolean
  /** 데스크톱 편집 모드 ⚙ 트리거 버튼에 붙일 호버 툴팁 문구 — 제공되면 PopoverTrigger 를 Tooltip 으로 감싼다. */
  tooltip?: string
  /** 설정 팝오버가 뜨면 true, 사라지면 false — 들어옴과 나감이 짝을 이룬다. 렌더마다 바뀌지 않는 함수를 넘긴다. */
  onPresenceChange?: (present: boolean) => void
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState(cfg.label ?? '')
  const [values, setValues] = useState<Record<string, unknown>>({
    ...catalogDef.defaultParams,
    ...(cfg.params ?? {}),
  })

  // 필드별 값 오류 문구(key → 문구) — 적용 시도에서 채우고, 입력을 바꾸거나 다시 열면 비운다.
  const [errors, setErrors] = useState<Record<string, string>>({})

  function handleOpenChange(next: boolean) {
    if (next) {
      setErrors({})
      // 열 때마다 현재 저장된 값으로 폼을 리셋(이전 편집 취소 상태가 남지 않도록).
      setLabel(cfg.label ?? '')
      setValues({ ...catalogDef.defaultParams, ...(cfg.params ?? {}) })
    }
    setOpen(next)
  }

  // 저장한 뷰 필드가 있는 위젯만, 설정을 여는 동안에만 볼 수 있는 뷰 목록을 받는다(기본 모드 위젯은 대시보드 로드 때 요청 없음).
  // 표시 이름 자동 채움(apply·handleViewChange)은 열려 있는 동안에만 일어나므로 닫힌 때 목록이 없어도 된다.
  const hasSavedViewField = catalogDef.fields.some((f) => f.kind === 'savedView')
  const savedViewsQuery = useAccessibleSavedViews(hasSavedViewField && open)
  const savedViews = savedViewsQuery.data
  // 목록을 받는 중에만 고르기를 막는다 — 실패하면 막지 않아 「없음 — 내 이슈」로 되돌릴 수 있게 한다.
  const savedViewsLoading = savedViewsQuery.isPending && !showsLoadError(savedViewsQuery)
  // 목록이 없을 때 현재 값 자리에 보일 문구(받는 중 / 실패).
  const noListLabel = savedViewsLoading ? '불러오는 중…' : '목록을 불러오지 못함'
  // 볼 수 있는 뷰 중 id 로 찾고, 표시 이름 자동 채움에 쓰는 라벨(상한 40자)을 만든다.
  const findView = (id: unknown) => savedViews?.find((v) => String(v.id) === String(id))
  const viewLabel = (v: AccessibleSavedView) => v.name.slice(0, WIDGET_LABEL_MAX_LENGTH)

  // 선택지 하나를 고른다 — 빈 값 선택지(「없음」·「전체」)는 키를 지워 params 에 빈 값도 자리표시 값도 남지 않게 한다.
  function chooseOption(key: string, v: string, parse: (v: string) => unknown = String) {
    setValues((prev) => {
      const next = { ...prev }
      if (v === EMPTY_OPTION) delete next[key]
      else next[key] = parse(v)
      return next
    })
  }

  // 저장한 뷰 선택 변경 — 표시 이름이 앞서 고른 뷰 이름(자동 채움)과 같으면 새 뷰 이름으로 바꾸고, 「없음」이면 비운다. 직접 쓴 이름은 건드리지 않는다.
  function handleViewChange(key: string, v: string) {
    // 뷰를 고르면 개별 조건 칸이 숨겨지므로 묵은 값 오류도 비운다.
    setErrors({})
    const prevView = findView(values[key])
    if (prevView && label === viewLabel(prevView)) {
      const nextView = findView(v)
      setLabel(nextView ? viewLabel(nextView) : '')
    }
    chooseOption(key, v, Number)
  }

  function apply() {
    let nextLabel = label.trim()
    // 뷰를 골랐는데 표시 이름이 비어 있으면 뷰 이름으로 채운다 — 상한(40자)을 넘으면 자른다(저장 400 방지).
    if (!nextLabel) {
      const picked = findView(values.savedViewId)
      if (picked) nextLabel = viewLabel(picked)
    }
    // 허용 목록이 있는 text 칸을 검사한다 — 보이는 칸만(저장한 뷰로 숨겨진 칸은 쓰이지 않으므로 건너뜀). values 는 고치지 않고 복사본에 정규화 값을 담는다.
    const nextParams = { ...values }
    const nextErrors: Record<string, string> = {}
    for (const field of catalogDef.fields) {
      if (field.kind !== 'text' || !field.allowed) continue
      if (field.hideWhenSet && values[field.hideWhenSet]) continue
      const result = normalizeAllowedCsv(String(values[field.key] ?? ''), field.allowed)
      // 정규화로 값이 달라질 때만 덮어쓴다 — 빈 칸에 `''` 를 새로 써 넣으면 바꾼 것 없이 적용해도 params 가 달라져 되돌리기 단계가 남는다(WP-1762).
      if (result.ok) {
        if (result.value !== String(values[field.key] ?? '')) nextParams[field.key] = result.value
      }
      else nextErrors[field.key] = `'${result.bad.join(', ')}' 은(는) 없는 값입니다. 사용 가능: ${field.allowed.join(', ')}`
    }
    setErrors(nextErrors)
    // 오류가 있으면 적용하지 않고 팝오버(시트)를 열어 둔다 — 막힌 이유가 화면 밖에 있지 않게 첫 잘못된 칸으로 포커스·스크롤한다.
    const firstBad = Object.keys(nextErrors)[0]
    if (firstBad) {
      const el = document.getElementById(`widget-field-${cfg.id}-${firstBad}`)
      el?.focus()
      el?.scrollIntoView?.({ block: 'nearest' })
      return
    }
    onApply({ params: nextParams, label: nextLabel ? nextLabel : null })
    setOpen(false)
  }

  // 폼 본문 — 팝오버·바텀시트가 같은 입력·적용 버튼을 쓴다.
  const form = (
    <>
        <div className="space-y-1">
          <Label htmlFor={`widget-label-${cfg.id}`}>표시 이름</Label>
          <Input
            id={`widget-label-${cfg.id}`}
            data-testid="widget-settings-label"
            placeholder={catalogDef.title}
            // 서버 상한(DashboardService.MAX_LABEL_LENGTH)과 같은 40자 — 넘겨 저장하면 400 이 나고 헤더도 길어진다(WP-519).
            maxLength={WIDGET_LABEL_MAX_LENGTH}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        {catalogDef.fields
          // 다른 값(저장한 뷰)이 정해지면 의미 없는 필드는 숨긴다 — 값은 지우지 않아 「없음」으로 되돌리면 그대로 돌아온다.
          .filter((field) => !(field.hideWhenSet && values[field.hideWhenSet]))
          .map((field) => (
          <div key={field.key} className="space-y-1">
            {field.kind === 'boolean' ? (
              <div className="flex items-center gap-2">
                <Checkbox
                  id={`widget-field-${cfg.id}-${field.key}`}
                  data-testid={`widget-settings-field-${field.key}`}
                  checked={Boolean(values[field.key])}
                  onCheckedChange={(checked) =>
                    setValues((prev) => ({ ...prev, [field.key]: checked === true }))
                  }
                />
                <Label htmlFor={`widget-field-${cfg.id}-${field.key}`}>{field.label}</Label>
              </div>
            ) : (
              <>
                <Label htmlFor={`widget-field-${cfg.id}-${field.key}`}>{field.label}</Label>
                {field.kind === 'savedView' ? (
                  <Select
                    value={values[field.key] ? String(values[field.key]) : EMPTY_OPTION}
                    onValueChange={(v) => handleViewChange(field.key, v)}
                    // 목록이 오기 전에는 고를 수 없게 한다 — 이전 뷰를 못 찾으면 자동으로 채운 라벨인지 가를 수 없어
                    // 옛 뷰 이름이 라벨로 남는다(WP-2319 리뷰 후속).
                    disabled={savedViewsLoading}
                  >
                    <SelectTrigger
                      id={`widget-field-${cfg.id}-${field.key}`}
                      data-testid={`widget-settings-field-${field.key}`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={EMPTY_OPTION}>없음 — 내 이슈</SelectItem>
                      {(savedViews ?? []).map((v) => (
                        <SelectItem key={v.id} value={String(v.id)}>
                          {savedViewOptionLabel(v)}
                        </SelectItem>
                      ))}
                      {/* 저장된 뷰가 지워졌거나 공유가 풀려 목록에 없으면 현재 값을 보이게만 둔다. */}
                      {Boolean(values[field.key]) && (!savedViews || !findView(values[field.key])) && (
                        <SelectItem value={String(values[field.key])} disabled>
                          {savedViews ? '뷰를 찾을 수 없음' : noListLabel}
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                ) : field.kind === 'select' ? (
                  <Select
                    value={String(values[field.key] || EMPTY_OPTION)}
                    onValueChange={(v) => chooseOption(field.key, v)}
                  >
                    <SelectTrigger
                      id={`widget-field-${cfg.id}-${field.key}`}
                      data-testid={`widget-settings-field-${field.key}`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {field.options.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value || EMPTY_OPTION}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id={`widget-field-${cfg.id}-${field.key}`}
                    data-testid={`widget-settings-field-${field.key}`}
                    placeholder={field.placeholder}
                    value={String(values[field.key] ?? '')}
                    aria-invalid={errors[field.key] ? true : undefined}
                    aria-describedby={errors[field.key] ? `widget-field-${cfg.id}-${field.key}-error` : undefined}
                    onChange={(e) => {
                      setValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                      // 값을 고치기 시작하면 그 칸의 오류는 거둔다.
                      setErrors((prev) => {
                        if (!prev[field.key]) return prev
                        const rest = { ...prev }
                        delete rest[field.key]
                        return rest
                      })
                    }}
                  />
                )}
                {field.kind === 'text' && errors[field.key] && (
                  <p
                    id={`widget-field-${cfg.id}-${field.key}-error`}
                    role="alert"
                    className="text-xs text-destructive"
                    data-testid={`widget-settings-error-${field.key}`}
                  >
                    {errors[field.key]}
                  </p>
                )}
              </>
            )}
          </div>
          ))}
        <Button
          type="button"
          size="sm"
          // 모바일 시트에서는 44px 터치 대상(10-accessibility).
          className={mobile ? 'h-11 w-full' : 'w-full'}
          data-testid="widget-settings-apply"
          onClick={apply}
        >
          적용
        </Button>
    </>
  )

  if (mobile) {
    return (
      <>
        {/* 트리거(⚙ 버튼)는 그대로 두고 누르면 시트를 연다 — Slot 이 버튼에 onClick 을 합친다. */}
        <Slot.Root onClick={() => handleOpenChange(true)}>{children}</Slot.Root>
        <MobileSheetShell
          open={open}
          onClose={() => setOpen(false)}
          title="위젯 설정"
          description="위젯 표시 이름과 조건을 바꾼 뒤 적용을 누르세요"
          testId="widget-settings-sheet"
        >
          <div className="space-y-3 overflow-y-auto px-4 pb-4 pt-1">{form}</div>
        </MobileSheetShell>
      </>
    )
  }

  const trigger = <PopoverTrigger asChild>{children}</PopoverTrigger>

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {tooltip ? (
        <Tooltip>
          <TooltipTrigger asChild>{trigger}</TooltipTrigger>
          <TooltipContent>{tooltip}</TooltipContent>
        </Tooltip>
      ) : (
        trigger
      )}
      <PopoverContent className="w-72 space-y-3" aria-label="위젯 설정" data-testid="widget-settings-popover">
        {onPresenceChange && <SettingsPresence onChange={onPresenceChange} />}
        {form}
      </PopoverContent>
    </Popover>
  )
}
