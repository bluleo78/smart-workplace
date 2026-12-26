// WP-3644 — 좁은 머리 줄에서 글자를 접은 단추의 이름 툴팁.
import type { ReactElement } from 'react'

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useResetOnChange } from '@/hooks/useResetOnChange'
import { isKeyboardFocused } from '@/hooks/useRestoreFocusOnExit'

/**
 * 아이콘만 남은 단추에 마우스·키보드 초점이 오면 이름을 보인다. enabled 가 아니어도 같은 트리를 그려
 * 머리 줄 단계가 바뀔 때 단추가 다시 마운트되지 않는다(초점·열린 상태 유지).
 */
export function CompactTooltip({ label, enabled, children }: { label: string; enabled: boolean; children: ReactElement }) {
  // 열린 채 꺼지면 Radix 는 이미 닫힌 줄 알고 닫힘을 알리지 않는다 — enabled 가 바뀔 때 내려 두지 않으면 다시 켜질 때 저절로 뜬다.
  const [open, setOpen] = useResetOnChange(enabled, false)
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip open={enabled && open} onOpenChange={(next) => setOpen(enabled && next)}>
        <TooltipTrigger
          asChild
          // 창·목록을 닫으며 저절로 돌아온 초점에는 열지 않는다 — 마우스를 치워도 툴팁이 남는다.
          onFocus={(e) => {
            if (!isKeyboardFocused(e.target)) e.preventDefault()
          }}
        >
          {children}
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
