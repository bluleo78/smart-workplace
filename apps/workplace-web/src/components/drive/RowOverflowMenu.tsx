// apps/workplace-web/src/components/drive/RowOverflowMenu.tsx
import { MoreHorizontal } from 'lucide-react'

import { ActionMenuItems } from '@/components/ActionMenuItems'
import type { MobileSheetAction } from '@/components/mobile/MobileActionSheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { Button } from '@/components/ui/button'

/** 데스크톱 드라이브 행 hover 묶음 끝의 ⋯ 더보기 메뉴 — 인라인으로 꺼내지 않은 행 작업을 담는다. */
export function RowOverflowMenu({
  items,
  triggerAriaLabel,
  onOpenChange,
}: {
  items: MobileSheetAction[]
  triggerAriaLabel: string
  /** 메뉴 여닫힘 알림 — 호출처가 여는 순간의 화면 상태로 항목을 고를 때 쓴다(WP-3508). */
  onOpenChange?: (open: boolean) => void
}) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={triggerAriaLabel}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <ActionMenuItems actions={items} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
