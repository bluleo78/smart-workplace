// 일정 끌어 옮기기(WP-1328) 미리보기 칩 — 월 보기와 주·일 보기 종일 줄이 함께 쓴다.
import type { MovePreview } from './useEventMoveDrag'

/**
 * 끌어 옮기는 일정이 놓일 날짜 칸의 반투명 사본(월 보기 칸·종일 줄, WP-1328). 포인터 이벤트를 막지 않아 놓을 칸을 가리지 않는다.
 * 두 보기 모두 칩과 같은 24px(h-6, WP-3177) — compact(종일 줄)는 그리드 줄 간격이 띄우므로 아래 여백 없이, 월 보기는 칩처럼 mb-0.5 를 둔다.
 */
export function MovePreviewChip({ preview, compact = false }: { preview: MovePreview | null; compact?: boolean }) {
  if (!preview) return null
  return (
    <div
      data-testid="calendar-move-preview"
      className={`pointer-events-none w-full truncate rounded border border-primary bg-background px-1 text-xs font-medium text-primary box-border flex h-6 items-center py-0 ${compact ? '' : 'mb-0.5'}`}
    >
      <span className="truncate">{preview.event.title}</span>
    </div>
  )
}
