import { Ellipsis } from 'lucide-react'

import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { Button } from '@/components/ui/button'

/**
 * 탭 머리의 「⋯」 워크플로우 메뉴(WP-3326) — 선택 상자·「+」 옆에서 고른 워크플로우의 이름 바꾸기·삭제를 연다.
 * 서랍 안에만 있어 찾지 못하던 두 기능을 어느 보기에서나 보이게 한다. 모양은 옆 「+」와 같고, 좁으면 터치 크기(size-10)다.
 */
export function WorkflowMenu({ narrow, disabled, onRename, onDelete }: {
  narrow: boolean
  /** 저장 중·초안 충돌 등 편집 잠금 */
  disabled: boolean
  onRename: () => void
  onDelete: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="icon-sm" className={narrow ? 'size-10' : undefined} aria-label="워크플로우 메뉴" disabled={disabled}>
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={onRename}>이름 바꾸기</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>워크플로우 삭제</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
