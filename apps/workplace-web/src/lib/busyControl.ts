// 처리 중(aria-busy)·잠긴(aria-disabled) 단추·스위치·칸의 옅은 모양(WP-3328, 같은 방식 WP-3291).
// 요소에 opacity 를 걸면 초점 링까지 흐려져 초점 자리가 보이지 않으므로 글자·테두리·바탕 색만 옅게 하고 호버 색도 멈춘다.
// Tailwind 가 소스에서 클래스를 찾으므로 문자열을 조립하지 않고 그대로 적는다. 커서 모양은 쓰는 자리가 정한다.
import type { KeyboardEvent } from 'react'

import { cn } from '@/lib/utils'

/** default(채움) 단추. */
export const BUSY_PRIMARY_CLASS = 'bg-primary/50 hover:bg-primary/50'

/** outline 단추 — 자기 색이 있는 자식(muted 숫자, AiLabel 의 AI 색)도 함께 옅게 한다. */
export const BUSY_OUTLINE_CLASS =
  'border-border/50 bg-background text-foreground/50 hover:bg-background hover:text-foreground/50 dark:border-input/50 dark:hover:bg-input/30 [&_.text-muted-foreground]:text-muted-foreground/50 [&_.text-ai-accent]:text-ai-accent/50'

/** 바탕·테두리 없는 아이콘 단추(글자색 muted) — 아이콘 색만 옅게 하고 호버 바탕도 멈춘다(WP-3561). */
export const BUSY_ICON_CLASS = 'text-muted-foreground/50 hover:bg-transparent hover:text-muted-foreground/50'

/** ghost 아이콘 단추(기본 글자색) — 위와 같되 평소 색을 그대로 옅게 하고, ghost 가 다크 모드에 따로 준 호버 바탕도 멈춘다(WP-3570). */
export const BUSY_GHOST_ICON_CLASS =
  'text-foreground/50 hover:bg-transparent hover:text-foreground/50 dark:hover:bg-transparent'

/** 켜진 것을 호박색(warning-text)으로 보이는 ghost 아이콘 단추(조직 리더 왕관) — BUSY_GHOST_ICON_CLASS 뒤에 두어 색만 바꾼다. 회색이 되면 꺼진 것처럼 보인다(WP-3668). */
export const BUSY_WARNING_ICON_CLASS = 'text-warning-text/50 hover:text-warning-text/50'

/** 바탕 없이 테두리만 있는 단추(글자색 foreground) — 글자·테두리만 옅게 하고 호버 바탕도 멈춘다(WP-3561). */
export const BUSY_BORDERED_CLASS = 'border-border/50 text-foreground/50 hover:bg-transparent'

/** destructive(빨간 채움) 단추 — AlertDialogAction 은 Slot 이 클래스를 이어 붙이기만 해 cn() 으로 이기지 못하므로 ! 로 덮는다(WP-3566). */
export const BUSY_DESTRUCTIVE_CLASS = 'bg-destructive/50! hover:bg-destructive/50!'

/** 빨간 link 단추 — 바탕·테두리 없이 글자만. */
export const BUSY_DESTRUCTIVE_LINK_CLASS = 'text-destructive/50 hover:text-destructive/50'

/** 스위치 — 다크는 손잡이가 밝아 손잡이도 옅게 한다. */
export const BUSY_SWITCH_CLASS =
  'data-[state=checked]:bg-primary/50 data-[state=unchecked]:bg-input/50 data-[state=unchecked]:border-switch-off-border/50 dark:data-[state=unchecked]:bg-input/40 dark:*:opacity-50'

/**
 * 잠긴 입력칸·선택 칸 — disabled 대신 readOnly·aria-disabled 로 잠근 칸에 쓴다(WP-3291).
 * 값을 고르지 않은 선택 칸은 SelectTrigger 가 data-[placeholder] 로 글자색을 정하므로 그것도 옅게 한다(WP-3386).
 */
export const LOCKED_FIELD_CLASS =
  'cursor-progress border-input/50 text-foreground/50 placeholder:text-muted-foreground/50 data-[placeholder]:text-muted-foreground/50 dark:hover:bg-input/30'

/** 잠긴 체크박스(ui/checkbox) — 채움·테두리만 옅게 한다. */
export const LOCKED_CHECKBOX_CLASS =
  'cursor-progress border-input/50 data-[state=checked]:border-primary/50 data-[state=checked]:bg-primary/50 dark:data-[state=checked]:bg-primary/50'

/** 잠긴 색상 견본·아이콘 고르개 단추(ColorTokenPicker·IssueTypeIconPicker) — 견본마다 바탕색이 달라, 바탕색 막을 덮어 옅게 한다(막이 닿지 않는 테두리는 색으로). 초점 링은 단추 바깥이라 그대로 보인다(WP-3590). */
export const LOCKED_SWATCH_CLASS =
  'relative cursor-progress border-border/50 after:absolute after:inset-0 after:rounded-full after:bg-background/50'

/** 잠긴 체크·라디오의 글자(label). */
export const LOCKED_LABEL_CLASS = 'cursor-progress text-foreground/50'

/** 누르고 있는 Enter 의 반복 입력은 클릭이 되지 않게 막는다 — 첫 입력과, 뗐다가 다시 누른 입력은 그대로 눌린다. */
export function preventHeldEnter(e: KeyboardEvent<HTMLElement>): void {
  if (e.key === 'Enter' && e.repeat) e.preventDefault()
}

/**
 * 저장하는 기본(채움) 단추의 속성 — 누르기는 막지 않으므로 처리 함수가 무시해야 한다(WP-3427).
 * 단추가 꺼지지 않아, Enter 를 누르고 있는 동안 저장이 실패해 잠금이 풀리면 반복 입력이 다시 저장한다 — 그래서 반복 Enter 는 늘 막는다.
 * @param unavailable 지금은 누를 수 없음(바뀐 것이 없는 「저장」 등) — 저장을 마친 순간 이 상태가 되는 단추는 disabled 로 끄면 초점을 잃는다(WP-3590).
 */
export function busyPrimaryProps(busy: boolean, unavailable = false) {
  return busyProps(busy, BUSY_PRIMARY_CLASS, unavailable)
}

/** outline 단추의 속성 — busyPrimaryProps 와 같고 모양만 다르다(WP-3607). */
export function busyOutlineProps(busy: boolean) {
  return busyProps(busy, BUSY_OUTLINE_CLASS)
}

/** ghost 아이콘 단추의 속성 — busyPrimaryProps 와 같고 모양만 다르다(WP-3664). */
export function busyGhostIconProps(busy: boolean, unavailable = false) {
  return busyProps(busy, BUSY_GHOST_ICON_CLASS, unavailable)
}

/** 처리하는 동안의 빨간 채움 단추 속성 — busyPrimaryProps 와 같다(WP-3566). */
export function busyDestructiveProps(busy: boolean) {
  return busyProps(busy, BUSY_DESTRUCTIVE_CLASS)
}

/** 단추 공용 — 알림 속성과 반복 Enter 막기는 같고 옅은 색만 단추 종류마다 다르다. */
function busyProps(busy: boolean, busyClass: string, unavailable = false) {
  return {
    'aria-disabled': busy || unavailable || undefined,
    'aria-busy': busy || undefined,
    className: busy || unavailable ? cn(busy ? 'cursor-progress' : 'cursor-not-allowed', busyClass) : undefined,
    onKeyDown: preventHeldEnter,
  }
}

/** 저장하는 동안 잠그는 체크박스(ui/checkbox)의 속성 — 알림·모양·누르기 무시를 함께 준다(WP-3427). 글자(label)에는 LOCKED_LABEL_CLASS 를 따로 단다. */
export function lockedCheckboxProps(locked: boolean, onChange: (checked: boolean) => void) {
  return {
    'aria-disabled': locked || undefined,
    className: locked ? LOCKED_CHECKBOX_CLASS : undefined,
    onCheckedChange: (checked: boolean | 'indeterminate') => { if (!locked) onChange(checked === true) },
  }
}

/** 저장하는 동안 잠그는 Input·Textarea 의 속성 — 칸에 따로 준 클래스는 className 으로 넘긴다(WP-3427). */
export function lockedFieldProps(locked: boolean, className?: string) {
  return { readOnly: locked, className: cn(className, locked && LOCKED_FIELD_CLASS) }
}
