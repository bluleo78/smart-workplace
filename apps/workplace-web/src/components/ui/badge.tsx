// 주의: shadcn 생성 파일이지만 destructive 배지의 포커스 틈(FOCUS_RING_GAP, WP-3228)을 손으로 더했다.
// `npx shadcn` 으로 다시 생성하면 사라지니, 다시 생성한 뒤 FOCUS_RING_GAP 을 되살린다.
import * as React from "react"
import { FOCUS_RING_GAP } from "@/lib/focusRing"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-full border border-transparent px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a&]:hover:bg-primary/90",
        secondary:
          "bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90",
        // WP-3228: 채움(bg-destructive)과 링(ring-destructive)이 같은 색이라 링이 채움에 붙어 보인다 — 배경색 틈(2px)을 둔다.
        destructive:
          `bg-destructive text-destructive-foreground [a&]:hover:bg-destructive/90 focus-visible:ring-destructive ${FOCUS_RING_GAP}`,
        outline:
          "border-border text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        ghost: "[a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        link: "text-primary underline-offset-4 [a&]:hover:underline",
        success:
          "bg-success/10 text-success border-success/20 [a&]:hover:bg-success/15",
        // 글자는 --warning-text: --warning(밝은 앰버)은 채움·아이콘용이라 bg-warning/10 위 글자로는
        // 라이트 대비가 1.5:1 에 그친다(WP-303). --warning-text 는 라이트 AA(약 5.6:1), 다크는 --warning 과 같다.
        warning:
          "bg-warning/10 text-warning-text border-warning/20 [a&]:hover:bg-warning/15",
        // 글자는 --info-text: --info(L 0.55)는 채움·아이콘용이라 bg-info/10 위 글자로는 라이트 대비가 3.55:1 에 그친다(WP-1430).
        // --info-text 는 라이트 AA(바탕에 따라 4.56~5.99:1), 다크는 --info 와 같다.
        info:
          "bg-info/10 text-info-text border-info/20 [a&]:hover:bg-info/15",
        // AI 가 만든·AI 와 관련된 표식(ai-accent 보라) — 라이트/다크는 토큰이 갈라 준다.
        ai:
          "bg-ai-accent/10 text-ai-accent border-ai-accent/20 [a&]:hover:bg-ai-accent/15",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
