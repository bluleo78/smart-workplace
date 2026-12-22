import { useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

import type { TocItem } from './wikiToc'

/** 단계별 들여쓰기 — H1 은 그대로, H2·H3 만 안쪽으로. */
const INDENT: Record<TocItem['level'], string> = { 1: '', 2: 'pl-3', 3: 'pl-6' }

/**
 * WP-3209: 목차 목록 — 넓은 패널·Popover·모바일 시트가 함께 쓰는 표시 컴포넌트.
 * 항목은 button 이고 지금 항목은 aria-current="location"·굵게·왼쪽 막대. 위/아래 화살표·Home·End 로 항목 사이를 옮긴다.
 */
export function WikiTocList({
  items,
  activeIndex,
  onSelect,
  title = false,
}: {
  items: TocItem[]
  activeIndex: number
  onSelect: (item: TocItem) => void
  /** true 면 위에 「목차」 제목을 보인다(고정 패널). */
  title?: boolean
}) {
  const listRef = useRef<HTMLUListElement>(null)
  // WP-3209 roving tabindex — 목록 전체가 Tab 정지 하나가 되게, 화살표로 옮긴 항목(없으면 지금 항목, 그것도 없으면 첫 항목)만 tabIndex 0.
  const [focusIndex, setFocusIndex] = useState<number | null>(null)
  const tabStop = focusIndex !== null && focusIndex < items.length ? focusIndex : activeIndex >= 0 ? activeIndex : 0

  // 지금 항목이 목록 안에서 보이게 따라간다. scrollIntoView 는 본문 스크롤 같은 바깥 조상까지 움직이므로 쓰지 않고,
  // 목록 자신(패널·펼침 목록·시트가 높이를 정해 주면 목록이 스크롤 컨테이너다)의 scrollTop 만 맞춘다.
  useEffect(() => {
    const list = listRef.current
    const current = list?.querySelector('[aria-current="location"]')
    if (!list || !(current instanceof HTMLElement)) return
    const box = list.getBoundingClientRect()
    const row = current.getBoundingClientRect()
    if (row.top < box.top) list.scrollTop -= box.top - row.top
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom
  }, [activeIndex, items])

  const onKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
    const buttons = Array.from(listRef.current?.querySelectorAll('button') ?? [])
    const at = buttons.findIndex((b) => b === document.activeElement)
    let next = -1
    if (e.key === 'ArrowDown') next = Math.min(buttons.length - 1, at + 1)
    else if (e.key === 'ArrowUp') next = Math.max(0, at < 0 ? 0 : at - 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = buttons.length - 1
    else return
    e.preventDefault()
    // roving tabindex — 화살표로 옮긴 항목이 다음 Tab 정지가 된다.
    setFocusIndex(next)
    buttons[next]?.focus()
  }

  return (
    <nav aria-label="목차" className="flex min-h-0 flex-col text-sm">
      {title && <h2 className="mb-2 px-2 text-xs font-semibold text-muted-foreground">목차</h2>}
      {/* 완료 기준 9: 제목(H1~H3)이 하나도 없는 노트는 빈 목록 대신 「제목 없음」 한 줄을 보인다. */}
      {items.length === 0 && <p className="px-2 py-1 text-muted-foreground">제목 없음</p>}
      <ul
        ref={listRef}
        onKeyDown={onKeyDown}
        // 포커스가 목록 밖으로 나가면 고정을 풀어 다음 Tab 정지가 다시 지금 항목을 따르게 한다(마우스 클릭의 포커스는 고정하지 않는다).
        onBlur={(e) => {
          if (!listRef.current?.contains(e.relatedTarget as Node | null)) setFocusIndex(null)
        }} className="min-h-0 overflow-y-auto">
        {items.map((item, i) => {
          const active = i === activeIndex
          return (
            <li key={item.pos} className={INDENT[item.level]}>
              <button
                type="button"
                tabIndex={i === tabStop ? 0 : -1}
                aria-current={active ? 'location' : undefined}
                onClick={() => onSelect(item)}
                className={cn(
                  'block w-full truncate border-l-2 border-transparent px-2 py-1 text-left text-muted-foreground hover:text-foreground',
                  active && 'border-primary font-semibold text-foreground',
                )}
              >
                {item.text}
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
