// 메뉴 접기·고정·열기 버튼의 공통 모양(WP-3398) — 32px 아이콘 버튼 + 이름·단축키 툴팁.
import type { LucideIcon } from 'lucide-react'
import type { ComponentProps } from 'react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { isMacLike } from '@/lib/platform'
import { cn } from '@/lib/utils'

export function SidebarButton({
  label,
  icon: Icon,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'aria-label' | 'variant' | 'size' | 'asChild'> & { label: string; icon: LucideIcon }) {
  return (
    // 앱 루트에 TooltipProvider 가 없어 여기서 직접 감싼다.
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger
          asChild
          // 단축키로 접을 때처럼 프로그램이 옮긴 초점에는 툴팁을 띄우지 않는다 — 키보드 초점(:focus-visible)만.
          onFocus={(e) => {
            if (!e.currentTarget.matches(':focus-visible')) e.preventDefault()
          }}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            aria-keyshortcuts={'Control+\\ Meta+\\'}
            // 터치 44px 는 제목 줄·페이지 헤더(h-14)를 넘지 않는다.
            className={cn('text-muted-foreground hover:text-foreground pointer-coarse:size-11', className)}
            {...props}
          >
            <Icon aria-hidden="true" />
            {children}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {label} ({isMacLike() ? '⌘' : 'Ctrl'}+\)
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
