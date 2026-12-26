import { Star } from 'lucide-react'

import { DropdownMenuItem } from '@/components/overlay/dropdown-menu'
import { useIsWikiPageStarred, useToggleWikiStar } from '@/hooks/queries/useWikiStars'
import { ROW_ICON_BUTTON } from '@/lib/driveRecent'
import { cn } from '@/lib/utils'

import { Button } from '../ui/button'

/** 별 단추·메뉴 항목이 함께 쓰는 상태·문구·바꾸기 — 두 곳의 말과 동작이 어긋나지 않게 한곳에 둔다. */
function useStarToggle(pageId: number) {
  const starred = useIsWikiPageStarred(pageId)
  const { toggle } = useToggleWikiStar()
  return { starred, label: starred ? '즐겨찾기 빼기' : '즐겨찾기', toggle: () => toggle(pageId, !starred) }
}

/**
 * 노트 즐겨찾기 별 단추(WP-1765) — 이름은 늘 「즐겨찾기」이고 상태는 aria-pressed 가 말한다(WP-3707). title 은 할 일을 말한다. 누르면 바로 바꾼다(낙관적 갱신, 실패 시 되돌림).
 * 즐겨찾기하면 별을 채운다(드라이브 ViewerStarButton 과 같은 모양). 터치에서는 다른 머리줄 단추처럼 44px.
 * variant="row" 는 목록 행용 — 크기를 키우지 않고 드라이브 행 단추(ROW_ICON_BUTTON)처럼 누름 영역만 넓혀 좁은 칸을 넘치지 않게 한다.
 * 머리줄·최근 행처럼 페이지 id 만 알면 어디든 둘 수 있게 상태를 스스로 읽는다.
 */
export function WikiStarButton({ pageId, className, variant = 'header' }: { pageId: number; className?: string; variant?: 'header' | 'row' }) {
  const { starred, label: title, toggle } = useStarToggle(pageId)
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(variant === 'row' ? ROW_ICON_BUTTON : 'pointer-coarse:size-11', className)}
      aria-label="즐겨찾기"
      aria-pressed={starred}
      title={title}
      data-testid="wiki-star-button"
      onClick={toggle}
    >
      <Star className={cn(starred && 'fill-current text-primary')} />
    </Button>
  )
}

/**
 * 좁은 머리 줄의 ⋯ 「즐겨찾기」(WP-3644) — 별 단추를 대신한다. 「전체 폭」·「수정 잠금」처럼 상태를 menuitemcheckbox 로 알리고,
 * 눌러도 메뉴를 닫지 않아(preventDefault) 채워진 별로 바뀐 것을 바로 본다.
 */
export function WikiStarMenuItem({ pageId }: { pageId: number }) {
  const { starred, label, toggle } = useStarToggle(pageId)
  return (
    <DropdownMenuItem
      role="menuitemcheckbox"
      aria-checked={starred}
      data-testid="wiki-menu-star"
      onSelect={(e) => {
        e.preventDefault()
        toggle()
      }}
    >
      <Star className={cn('mr-2 h-4 w-4', starred && 'fill-current text-primary')} aria-hidden="true" /> {label}
    </DropdownMenuItem>
  )
}
