"use client"

// 주의: shadcn 생성 파일이지만 체크박스의 포커스 틈(FOCUS_RING_GAP, WP-3228)을 손으로 더했다.
// `npx shadcn` 으로 다시 생성하면 사라지니, 다시 생성한 뒤 FOCUS_RING_GAP 을 되살린다.

import * as React from "react"
import { FOCUS_RING_GAP } from "@/lib/focusRing"
import { CheckIcon } from "lucide-react"
import { Checkbox as CheckboxPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  // WP-3228: 체크된 채움(bg-primary)과 링(ring-ring)이 같은 계열이라 링이 채움에 붙어 보인다 — 배경색 틈(2px)을 둔다.
  // 체크 안 된 칸에도 같은 틈을 둔다(상태 조건 없음).
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer border-input dark:bg-input/30 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground dark:data-[state=checked]:bg-primary data-[state=checked]:border-primary focus-visible:border-ring focus-visible:ring-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive size-4 shrink-0 rounded-[4px] border shadow-xs transition-shadow outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
        FOCUS_RING_GAP,
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none"
      >
        <CheckIcon className="size-3.5" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
