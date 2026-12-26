import { ListTree } from 'lucide-react'
import { type RefObject, useRef } from 'react'

import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { Button } from '@/components/ui/button'

import { CompactTooltip } from '../CompactTooltip'
import type { TocItem } from './wikiToc'
import { WikiTocList } from './WikiTocList'

/** 목차 표시에 필요한 값 — useWikiToc 의 결과와 같은 모양. */
interface TocProps {
  items: TocItem[]
  activeIndex: number
  onSelect: (item: TocItem) => void
}

/**
 * WP-3209: 넓은 화면의 오른쪽 고정 패널 — 본문 스크롤 영역 옆 형제로 두어 본문 칼럼 폭은 그대로다.
 * 목록 자신이 스크롤 컨테이너(패널이 높이를 정해 주고 목록이 줄어든다)라 지금 항목 따라가기가 본문 스크롤을 건드리지 않는다.
 */
export function WikiTocPanel({ items, activeIndex, onSelect }: TocProps) {
  return (
    <aside data-testid="wiki-toc-panel" className="flex h-full min-h-0 w-60 shrink-0 flex-col border-l px-2 py-4">
      <WikiTocList items={items} activeIndex={activeIndex} onSelect={onSelect} title />
    </aside>
  )
}

/**
 * WP-3209: 패널을 둘 폭이 모자란 넓은 화면의 머리 「목차」 단추 — 누르면 펼침 목록, 항목을 누르면 이동하고 닫힌다.
 * 열림 상태는 부모(WikiEditor)가 쥔다(제어형) — 열렸을 때만 목차를 계산하게 하고, 이 컴포넌트가 사라질 때의 정리도 부모가 한다.
 * WP-3644 좁은 머리 줄: iconOnly 면 아이콘 단추, anchorRef 가 있으면 단추 없이(⋯ 메뉴 「목차」가 연다) 그 단추에 붙여 띄운다.
 */
export function WikiTocPopover({
  items,
  activeIndex,
  onSelect,
  open,
  onOpenChange,
  iconOnly = false,
  anchorRef,
}: TocProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
  iconOnly?: boolean
  anchorRef?: RefObject<HTMLButtonElement | null>
}) {
  // 바깥을 눌러 닫았는지 — 그때는 초점을 ⋯ 로 끌어오지 않는다(누른 자리에 남아야 한다).
  const dismissedOutside = useRef(false)
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {anchorRef ? (
        <PopoverAnchor virtualRef={anchorRef as RefObject<HTMLButtonElement>} />
      ) : (
        <CompactTooltip label="목차" enabled={iconOnly}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size={iconOnly ? 'icon' : 'default'} data-testid="wiki-toc-button">
              <ListTree aria-hidden="true" />
              <span className={iconOnly ? 'sr-only' : undefined}>목차</span>
            </Button>
          </PopoverTrigger>
        </CompactTooltip>
      )}
      {/* PopoverContent 타입이 접근 이름을 요구해 지울 수 없다 — 안의 nav(「목차」)와 겹치지 않게 「목차 목록」으로 구분한다. */}
      <PopoverContent
        align="end"
        aria-label="목차 목록"
        data-testid="wiki-toc-popover"
        className="flex max-h-[min(70vh,28rem)] w-72 flex-col p-2"
        {...(anchorRef && {
          // 메뉴가 닫히며 ⋯ 로 돌려주는 초점은 바깥 초점이 아니다 — 목록이 열리자마자 닫히지 않게 한다.
          onFocusOutside: (e) => {
            if (e.target === anchorRef.current) e.preventDefault()
          },
          onInteractOutside: (e) => {
            if (!e.defaultPrevented) dismissedOutside.current = true
          },
          // 토스트처럼 눌러도 닫히지 않는 바깥이 있어 표시가 남을 수 있다 — Esc·항목 고르기로 닫을 때는 지운다.
          onEscapeKeyDown: () => {
            dismissedOutside.current = false
          },
          // 돌아갈 단추(Trigger)가 없어 초점이 body 로 빠지지 않게 ⋯ 로 돌린다.
          onCloseAutoFocus: (e) => {
            e.preventDefault()
            if (!dismissedOutside.current) anchorRef.current?.focus()
            dismissedOutside.current = false
          },
        })}
      >
        <WikiTocList
          items={items}
          activeIndex={activeIndex}
          onSelect={(item) => {
            dismissedOutside.current = false
            onOpenChange(false)
            onSelect(item)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
