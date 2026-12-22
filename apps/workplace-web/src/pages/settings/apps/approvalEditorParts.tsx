// 결재 양식 편집기 공용 부품(WP-3192) — 입력 칸·기본 결재선 편집기가 함께 쓰는 select 모양과 위·아래·삭제 단추 묶음.
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'

/** 네이티브 select 공통 모양 — 입력 칸과 같은 테두리·시맨틱 토큰. */
export const nativeSelectClass =
  'h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px]'

interface RowActionsProps {
  /** 접근성 이름의 앞부분(예: "2번째 칸") — 뒤에 위로·아래로·삭제가 붙는다. */
  label: string
  isFirst: boolean
  isLast: boolean
  onMove: (delta: -1 | 1) => void
  onRemove: () => void
}

/** 한 행의 위로·아래로·삭제 단추 묶음 — 첫 행은 위로, 마지막 행은 아래로가 비활성. */
export function RowActions({ label, isFirst, isLast, onMove, onRemove }: RowActionsProps) {
  return (
    <>
      <Button type="button" variant="ghost" size="icon" aria-label={`${label} 위로`} disabled={isFirst} onClick={() => onMove(-1)}>
        <ArrowUp className="h-4 w-4" />
      </Button>
      <Button type="button" variant="ghost" size="icon" aria-label={`${label} 아래로`} disabled={isLast} onClick={() => onMove(1)}>
        <ArrowDown className="h-4 w-4" />
      </Button>
      <Button type="button" variant="ghost" size="icon" aria-label={`${label} 삭제`} onClick={onRemove}>
        <Trash2 className="h-4 w-4" />
      </Button>
    </>
  )
}
