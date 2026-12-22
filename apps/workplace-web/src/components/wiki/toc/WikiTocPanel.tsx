import { ListTree } from 'lucide-react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { Button } from '@/components/ui/button'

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
 */
export function WikiTocPopover({ items, activeIndex, onSelect, open, onOpenChange }: TocProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" data-testid="wiki-toc-button">
          <ListTree aria-hidden="true" />
          목차
        </Button>
      </PopoverTrigger>
      {/* PopoverContent 타입이 접근 이름을 요구해 지울 수 없다 — 안의 nav(「목차」)와 겹치지 않게 「목차 목록」으로 구분한다. */}
      <PopoverContent align="end" aria-label="목차 목록" data-testid="wiki-toc-popover" className="flex max-h-[min(70vh,28rem)] w-72 flex-col p-2">
        <WikiTocList
          items={items}
          activeIndex={activeIndex}
          onSelect={(item) => {
            onOpenChange(false)
            onSelect(item)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
