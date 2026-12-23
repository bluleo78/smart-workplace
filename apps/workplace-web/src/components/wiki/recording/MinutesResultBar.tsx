// 회의록을 쓴 사람에게 편집 영역 오른쪽 아래에 남는 「회의록 작성됨 · 되돌리기」 막대(WP-3234). 알림은 녹음 칸의 status 영역이 맡아 role 을 달지 않는다.
import { Button } from '@/components/ui/button'
import { BUSY_OUTLINE_CLASS } from '@/lib/busyControl'
import { cn } from '@/lib/utils'

export interface MinutesResultBarProps {
  /** 되돌리는 중 — 단추를 잠그되 초점은 지킨다. */
  pending: boolean
  /** 지금은 서버가 되돌리기를 거절한다(수정 잠금·동기화 끊김·기능 꺼짐) — 작성 단추처럼 잠근다. */
  blocked: boolean
  onUndo(): void
}

export function MinutesResultBar({ pending, blocked, onUndo }: MinutesResultBarProps) {
  const locked = pending || blocked
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-popover py-2 pr-2 pl-3 text-sm text-popover-foreground shadow-md">
      <span>회의록 작성됨</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-disabled={locked || undefined}
        className={cn(locked && BUSY_OUTLINE_CLASS, pending && 'cursor-progress')}
        onClick={() => !locked && onUndo()}
      >
        되돌리기
      </Button>
    </div>
  )
}
