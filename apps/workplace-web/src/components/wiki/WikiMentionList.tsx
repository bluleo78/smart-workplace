// 위키 @ 통합 멘션 후보 리스트. MentionList/WikiSlashMenu 미러 — 키보드 네비(↑↓ Enter)는
// forwardRef 의 onKeyDown 으로 노출(suggestion render 가 위임 호출). 각 행에 타입 배지(유저/페이지/이슈)
// + label + sublabel. 디자인 시스템 시맨틱 토큰만 사용(hex 금지).

import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from 'react'

import type { WikiEntityCandidate } from '../../hooks/queries/useWikiEntitySearch'
import { revealInScrollY } from '../../lib/revealInScrollY'
import type { WikiMentionType } from '../../types/wiki'
import type { SuggestionPopupState } from './wikiSuggestionPopup'

export interface WikiMentionListHandle {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean
}

interface WikiMentionListProps {
  items: WikiEntityCandidate[]
  command: (item: WikiEntityCandidate) => void
  /** 처음 그릴 때와 활성 후보가 바뀔 때 부른다(WP-3294). null 은 목록 없음(결과 없음). */
  onPopupChange?: (state: SuggestionPopupState | null) => void
}

// 타입별 배지 라벨(한국어). 배지는 시맨틱 토큰(secondary)만 사용해 테마 대응.
const BADGE_LABEL: Record<WikiMentionType, string> = {
  USER: '유저',
  PAGE: '페이지',
  ISSUE: '이슈',
}

/** 후보의 유일 키 — 타입 사이에는 id 가 겹칠 수 있어 mtype 을 함께 쓴다. */
const candidateKey = (item: WikiEntityCandidate) => `${item.mtype}-${item.id}`

export const WikiMentionList = forwardRef<WikiMentionListHandle, WikiMentionListProps>(
  ({ items, command, onPopupChange }, ref) => {
    const [selected, setSelected] = useState(0)

    // 후보가 바뀌면 첫 후보로 되돌린다. 배열이 아니라 후보 키로 견준다 — 재조회·공동 편집으로 같은 후보가 새 배열로 와도
    // 고르던 것을 잃지 않는다(WP-3294). 옛 순번이 한 번 알려지지 않게 effect 가 아니라 렌더 중에 되돌린다.
    const itemsKey = items.map(candidateKey).join()
    const [shownItemsKey, setShownItemsKey] = useState(itemsKey)
    if (itemsKey !== shownItemsKey) {
      setShownItemsKey(itemsKey)
      setSelected(0)
    }

    // 편집 영역에는 포커스가 남으므로, 고른 후보를 보조기술이 읽으려면 id 로 알려야 한다(WP-3294).
    const baseId = useId()
    const listId = `${baseId}-list`
    const optionId = (item: WikiEntityCandidate) => `${baseId}-opt-${candidateKey(item)}`
    const activeItem = items[selected]
    const activeId = activeItem ? optionId(activeItem) : null
    const hasItems = items.length > 0
    useEffect(() => {
      onPopupChange?.(hasItems ? { kind: 'listbox', popupId: listId, activeId } : null)
    }, [hasItems, listId, activeId, onPopupChange])

    // 고른 후보가 늘 보이게 스크롤한다(WP-3294) — 화살표로 옮길 때와, 내려간 채 후보가 바뀌어 첫 후보로 돌아갈 때.
    // 마우스로 고를 때만 뺀다 — 스크롤하면 목록이 손 밑에서 움직인다.
    const pickedByMouse = useRef(false)
    useEffect(() => {
      if (pickedByMouse.current) {
        pickedByMouse.current = false
        return
      }
      const option = activeId ? document.getElementById(activeId) : null
      if (option?.parentElement) revealInScrollY(option.parentElement, option)
      // itemsKey — 고르던 후보가 바뀐 목록의 첫 후보가 되면 id 는 그대로지만 자리가 달라진다.
    }, [activeId, itemsKey])

    function move(step: number) {
      pickedByMouse.current = false
      setSelected((i) => (i + step + items.length) % items.length)
    }

    function select(index: number) {
      const item = items[index]
      if (item) command(item)
    }

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        if (items.length === 0) return false
        if (event.key === 'ArrowUp') {
          move(-1)
          return true
        }
        if (event.key === 'ArrowDown') {
          move(1)
          return true
        }
        if (event.key === 'Enter') {
          select(selected)
          return true
        }
        return false
      },
    }))

    // 검색 결과가 없을 때 팝업을 닫지 않고 "결과 없음" 메시지를 표시한다.
    // null 반환 시 DOM에서 제거돼 사용자가 검색 실패인지 결과 없음인지 구분 불가.
    if (items.length === 0) {
      return (
        <div
          className="w-80 rounded-md border bg-popover px-3 py-2 text-sm text-muted-foreground shadow-md"
          data-testid="wiki-mention-empty"
        >
          결과 없음
        </div>
      )
    }

    return (
      <div
        id={listId}
        role="listbox"
        aria-label="멘션 후보"
        className="max-h-60 w-80 overflow-auto rounded-md border bg-popover shadow-md"
        data-testid="wiki-mention-popover"
      >
        {items.map((item, idx) => (
          <button
            type="button"
            key={candidateKey(item)}
            id={optionId(item)}
            role="option"
            aria-selected={idx === selected}
            data-testid={`wiki-mention-option-${candidateKey(item)}`}
            // mouseenter 가 아니라 mousemove — 목록이 스크롤되면 멈춰 있는 마우스에도 mouseenter 가 나 선택이 튄다(WP-3294).
            onMouseMove={(e) => {
              // 스크롤 뒤 포인터가 움직이지 않았는데도 mousemove 를 내는 브라우저가 있어, 이동량이 0 이면 넘긴다.
              if (e.movementX === 0 && e.movementY === 0) return
              // 이미 고른 후보면 effect 가 돌지 않아 표시가 남는다 — 다음 화살표의 스크롤을 삼키지 않게 바뀔 때만 켠다.
              if (idx === selected) return
              pickedByMouse.current = true
              setSelected(idx)
            }}
            // 누르는 순간 에디터가 포커스를 잃지 않게 한다(WP-302) — 잃으면 삽입 명령이 다음 프레임에 포커스를 되돌리기 전까지
            // 친 키가 에디터 밖으로 샌다. 슬래시 메뉴·버블 툴바와 같은 방식.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => select(idx)}
            // hover 배경은 두지 않는다 — 목록이 스크롤되면 멈춘 마우스 밑 후보와 고른 후보가 함께 강조된다(WP-3294).
            className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${
              idx === selected ? 'bg-accent' : ''
            }`}
          >
            {/* 타입 배지 — 시맨틱 토큰만(hex 금지). */}
            <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-xs font-medium text-secondary-foreground">
              {BADGE_LABEL[item.mtype]}
            </span>
            <span className="truncate font-medium">{item.label}</span>
            {item.sublabel && (
              <span className="truncate text-xs text-muted-foreground">{item.sublabel}</span>
            )}
          </button>
        ))}
      </div>
    )
  },
)
WikiMentionList.displayName = 'WikiMentionList'
