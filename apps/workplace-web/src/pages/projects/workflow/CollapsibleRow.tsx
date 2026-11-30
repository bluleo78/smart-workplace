import { ChevronDown, ChevronRight, CircleAlert, Trash2, TriangleAlert } from 'lucide-react'
import { type ReactNode, useEffect, useRef } from 'react'

import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DisabledReasonTooltip } from '@/components/ui/disabled-reason-tooltip'
import { cn } from '@/lib/utils'

/**
 * 노드 서랍의 펼침 줄(WP-2179) — 출력·결과 줄이 같이 쓴다. 머리 `[⌄/›][굵은 이름][요약(오른쪽)][휴지통]`, 펼치면 아래에 칸들.
 * 펼침 단추(머리)와 휴지통은 형제로 둔다 — 단추 안의 단추는 HTML 로 틀리고, 휴지통을 누를 때 줄이 함께 접히고 펼쳐지지 않게.
 * 펼침은 읽기 전용이어도 늘 된다(값을 보려면 펼쳐야 한다). 휴지통만 removeDisabled 로 끈다 — 사라지지 않고 꺼진 채 보인다.
 * 펼침 상태는 부모가 든다(open·onOpenChange) — 새로 더한 줄·검사 문제로 연 줄을 펼친 채 시작하게.
 * 줄에 검사 문제가 있으면(problemLevel) 머리에 문제 아이콘을 단다 — 접혀 있어도 문제가 있는 줄을 알아보게.
 */
export function CollapsibleRow({ title, plainTitle = false, titleSuffix, summary, problemLevel, open, onOpenChange, onRemove, removeLabel, removeDisabled = false, removeDisabledHint, focusHead = false, onFocused, children }: {
  /** 머리의 굵은 이름 */
  title: string
  /** 이름을 보통 굵기로 — 시작 단계 줄처럼 뒤의 도착 노드 이름을 굵게 강조할 때 쓴다 */
  plainTitle?: boolean
  /** 이름 뒤 글(예: 결과 줄의 「→ 코드 리뷰」) — 없으면 그리지 않는다. 일부를 굵게 하려고 요소도 받는다 */
  titleSuffix?: ReactNode
  /** 줄에 걸린 가장 센 검사 등급 — 있으면 머리에 아이콘(오류 destructive·경고 warning)과 스크린리더용 「문제 있음」 */
  problemLevel?: 'ERROR' | 'WARNING'
  /** 머리 오른쪽 요약(예: 「URL · 필수」) — 없으면 그리지 않는다 */
  summary?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 휴지통을 누르면 부른다 — 없으면 휴지통을 그리지 않는다 */
  onRemove?: () => void
  /** 휴지통 접근 이름(예: 「PR 출력 지우기」) */
  removeLabel: string
  /** 읽기 전용 등으로 지울 수 없을 때 휴지통을 끈다 */
  removeDisabled?: boolean
  /** 휴지통이 꺼졌을 때 이유를 툴팁으로 — 꺼진 단추는 포인터를 받지 못해 span 으로 감싸 띄운다. 없으면 툴팁 없음 */
  removeDisabledHint?: string
  /** true 면 그린 직후 머리(펼침 단추)가 초점을 받는다(WP-2194) — 줄을 지운 뒤 초점을 이웃 줄에 남기려고. 받으면 onFocused 로 알린다 */
  focusHead?: boolean
  onFocused?: () => void
  children: ReactNode
}) {
  const headRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!focusHead) return
    headRef.current?.focus()
    onFocused?.()
  }, [focusHead, onFocused])
  const trash = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      // 터치 화면(거친 포인터)에서는 40px 터치 대상
      className="shrink-0 text-destructive hover:text-destructive pointer-coarse:size-10"
      aria-label={removeLabel}
      disabled={removeDisabled}
      onClick={onRemove}
    >
      <Trash2 className="size-3.5" />
    </Button>
  )
  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className={cn('rounded-md border', open && 'border-primary')}
    >
      <div className="flex items-center gap-1 pr-1">
        {/* 머리 전체가 펼침 단추 — 손가락으로 누르기 쉽게 40px 높이 */}
        <CollapsibleTrigger ref={headRef} className="flex min-h-10 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {open
            ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <span className="min-w-0 flex-1 truncate">
            <span className={plainTitle ? undefined : 'font-semibold'}>{title}</span>
            {titleSuffix && <> <span>{titleSuffix}</span></>}
          </span>
          {problemLevel && (
            <>
              {problemLevel === 'ERROR'
                ? <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
                : <TriangleAlert className="size-3.5 shrink-0 text-warning-text" aria-hidden="true" />}
              <span className="sr-only">문제 있음</span>
            </>
          )}
          {summary && <span className="shrink-0 text-xs text-muted-foreground">{summary}</span>}
        </CollapsibleTrigger>
        {onRemove && (
          <DisabledReasonTooltip reason={removeDisabled ? removeDisabledHint ?? null : null} className="shrink-0">
            {trash}
          </DisabledReasonTooltip>
        )}
      </div>
      <CollapsibleContent className="space-y-2 border-t px-2 py-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}
