// 위키 @ 통합 멘션 후보 리스트. MentionList/WikiSlashMenu 미러 — 키보드 네비(↑↓ Enter)는
// forwardRef 의 onKeyDown 으로 노출(suggestion render 가 위임 호출). 각 행에 타입 배지(유저/페이지/이슈)
// + label + sublabel. 검색 중에는 앞 검색어의 후보를 흐리게 두고 고를 수 없게 한 채 「검색 중…」을
// 겹친다(WP-3314). 후보를 고를 수 없는 때는 상태(입력 안내·검색 중·실패·결과 없음)에 맞는 말을 보이고 알린다(WP-3412).
// 디자인 시스템 시맨틱 토큰만 사용(hex 금지).

import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'

import { ResultStatus } from '@/components/ResultStatus'

import type { WikiEntityCandidate } from '../../hooks/queries/useWikiEntitySearch'
import { nearestVisibleIndex } from '../../lib/nearestVisibleIndex'
import { revealInScrollY } from '../../lib/revealInScrollY'
import type { WikiMentionType } from '../../types/wiki'
import type { SuggestionPopupState } from './wikiSuggestionPopup'

export interface WikiMentionListHandle {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean
}

interface WikiMentionListProps {
  items: WikiEntityCandidate[]
  /** `@` 뒤에 친 검색어. 비면 아직 찾지 않은 것이라 후보 대신 입력 안내를 보인다(WP-3412). */
  query: string
  /** 지금 검색어의 결과를 아직 모른다. items 는 앞 검색어의 후보(없으면 빈 배열)이고 고를 수 없다(WP-3314). */
  searching: boolean
  /** 지금 검색어를 찾지 못했다 — 후보가 없는 것과 다르다(WP-3412). */
  failed: boolean
  command: (item: WikiEntityCandidate) => void
  /** 처음 그릴 때와 활성 후보가 바뀔 때 부른다(WP-3294). null 은 고를 목록 없음(입력 안내·검색 중·실패·결과 없음). */
  onPopupChange?: (state: SuggestionPopupState | null) => void
}

// 타입별 배지 라벨(한국어). 배지는 시맨틱 토큰(secondary)만 사용해 테마 대응.
const BADGE_LABEL: Record<WikiMentionType, string> = {
  USER: '유저',
  PAGE: '페이지',
  ISSUE: '이슈',
}

// 후보를 고를 수 없는 상태의 말 — 눈에 보이는 줄과 알림에 함께 쓴다(WP-3314·WP-3412).
const MESSAGE = {
  idle: '이름이나 제목을 입력하세요',
  searching: '검색 중…',
  failed: '후보를 불러오지 못했습니다',
  empty: '결과 없음',
}

/** 후보의 유일 키 — 타입 사이에는 id 가 겹칠 수 있어 mtype 을 함께 쓴다. */
const candidateKey = (item: WikiEntityCandidate) => `${item.mtype}-${item.id}`

export const WikiMentionList = forwardRef<WikiMentionListHandle, WikiMentionListProps>(
  ({ items, query, searching, failed, command, onPopupChange }, ref) => {
    const [selected, setSelected] = useState(0)

    // 후보가 바뀌면 첫 후보로 되돌린다. 배열이 아니라 후보 키로 견준다 — 재조회·공동 편집으로 같은 후보가 새 배열로 와도
    // 고르던 것을 잃지 않는다(WP-3294). 옛 순번이 한 번 알려지지 않게 effect 가 아니라 렌더 중에 되돌린다.
    // 검색이 시작될 때도 첫 후보로 되돌린다 — 다음 결과가 같은 후보여도 처음부터 고른다(WP-3314).
    const itemsKey = items.map(candidateKey).join()
    const resetKey = `${searching}:${itemsKey}`
    const [shownResetKey, setShownResetKey] = useState(resetKey)
    if (resetKey !== shownResetKey) {
      setShownResetKey(resetKey)
      setSelected(0)
    }

    // 목록의 상태 — 보이는 말·알림·고르기·키 처리가 모두 이 값 하나를 본다(WP-3412).
    const state = !query.trim()
      ? 'idle'
      : searching
        ? 'searching'
        : items.length > 0
          ? 'items'
          : failed
            ? 'failed'
            : 'empty'
    const selectable = state === 'items'

    // 편집 영역에는 포커스가 남으므로, 고른 후보를 보조기술이 읽으려면 id 로 알려야 한다(WP-3294).
    const baseId = useId()
    const listId = `${baseId}-list`
    const optionId = (item: WikiEntityCandidate) => `${baseId}-opt-${candidateKey(item)}`
    // 고를 수 없는 상태(검색 중 등)에는 고른 후보가 없다(WP-3314).
    const activeItem = selectable ? items[selected] : undefined
    const activeId = activeItem ? optionId(activeItem) : null
    useEffect(() => {
      onPopupChange?.(selectable ? { kind: 'listbox', popupId: listId, activeId } : null)
    }, [selectable, listId, activeId, onPopupChange])

    // 고른 후보가 늘 보이게 스크롤한다(WP-3294) — 화살표로 옮길 때와, 내려간 채 후보가 바뀌어 첫 후보로 돌아갈 때.
    // 마우스로 고르거나 굴리다 골라졌을 때는 뺀다 — 스크롤하면 목록이 손 밑에서 움직인다.
    // 그리기 전에(layout effect) 맞춘다 — 후보가 바뀌고 스크롤을 되돌리기 전에 온 scroll 이 첫 후보를 가려진 것으로 보지 않게.
    // 스크롤 없이 고른 순번 — 순번으로 기억해, 같은 순간 목록이 바뀌어 선택이 첫 후보로 돌아가면 이 표시를 따르지 않는다.
    const skipReveal = useRef<number | null>(null)
    useLayoutEffect(() => {
      const skip = skipReveal.current === selected
      skipReveal.current = null
      if (skip) return
      const option = activeId ? document.getElementById(activeId) : null
      if (option?.parentElement) revealInScrollY(option.parentElement, option)
      // itemsKey — 고르던 후보가 바뀐 목록의 첫 후보가 되면 id 는 그대로지만 자리가 달라진다.
    }, [activeId, itemsKey, selected])

    /** 스크롤을 옮기지 않고 고른다. 이미 고른 후보면 effect 가 돌지 않아 표시가 남으므로(뒤이어 목록만 바뀔 때 스크롤을 삼킨다) 바뀔 때만 적는다. */
    function pickWithoutReveal(index: number) {
      if (index === selected) return
      skipReveal.current = index
      setSelected(index)
    }

    function move(step: number) {
      setSelected((i) => (i + step + items.length) % items.length)
    }

    /**
     * 휠·터치로 굴려 고른 후보가 가려지면 가장 가까운 보이는 후보를 고른다 — 화면 밖 후보가 Enter 로 들어가지 않게(WP-3294).
     * 화살표가 일으킨 스크롤은 고른 후보를 보이게 한 뒤라 여기서 바꿀 것이 없다.
     */
    function keepSelectedVisible(list: HTMLElement) {
      if (!selectable) return
      pickWithoutReveal(nearestVisibleIndex(list, Array.from(list.children), selected))
    }

    function select(index: number) {
      const item = items[index]
      // 검색 중의 후보는 앞 검색어의 것이라 넣지 않는다(WP-3314).
      if (item && selectable) command(item)
    }

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        // 보조 키와 함께 누른 키(선택 넓히기·Shift+Enter 등)는 어느 상태에서나 편집기로 넘긴다(WP-3412).
        if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
        // 검색 중에도 화살표·Enter 는 삼킨다 — 놓아주면 줄이 바뀌거나 커서가 떠나 친 글자가 일반 글로 남는다(WP-3314).
        if (state === 'searching') {
          return event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Enter'
        }
        if (!selectable) return false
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

    const message = state === 'items' ? '' : MESSAGE[state]

    // 후보가 없어도 팝업을 닫지 않고 상태에 맞는 말을 보인다 — 닫으면 찾는 중인지, 실패인지, 결과 없음인지 알 수 없다.
    // 보조기술에는 아래 ResultStatus 가 알리므로 보이는 줄은 숨긴다.
    const menu =
      // 검색어가 비면 앞 검색어의 후보가 남아 있어도 그리지 않는다(WP-3412).
      state === 'idle' || items.length === 0 ? (
        <div
          aria-hidden="true"
          // 누르는 순간 에디터가 포커스를 잃지 않게 한다 — 곧 후보가 도착해 이어 고를 수 있다(WP-3314).
          onMouseDown={(e) => e.preventDefault()}
          className="w-80 rounded-md border bg-popover px-3 py-2 text-sm text-muted-foreground shadow-md"
          data-testid={`wiki-mention-${state}`}
        >
          {message}
        </div>
      ) : (
        // 「검색 중…」은 목록 위에 겹친다 — 상자 크기가 변하지 않아 팝업이 흔들리지 않는다(WP-3314).
        // 누르는 순간 에디터가 포커스를 잃지 않게 상자에서 막는다(WP-302, inert 인 후보를 눌러도 같다) — 잃으면 삽입 명령이
        // 다음 프레임에 포커스를 되돌리기 전까지 친 키가 에디터 밖으로 샌다. 슬래시 메뉴·버블 툴바와 같은 목적.
        <div
          className="relative w-80 rounded-md border bg-popover shadow-md"
          onMouseDown={(e) => e.preventDefault()}
        >
          <div
            id={listId}
            role="listbox"
            aria-label="멘션 후보"
            inert={searching}
            className={`max-h-60 overflow-auto rounded-md ${searching ? 'opacity-50' : ''}`}
            data-testid="wiki-mention-popover"
            onScroll={(e) => keepSelectedVisible(e.currentTarget)}
          >
            {items.map((item, idx) => (
              <button
                type="button"
                key={candidateKey(item)}
                id={optionId(item)}
                role="option"
                aria-selected={item === activeItem}
                data-testid={`wiki-mention-option-${candidateKey(item)}`}
                // mouseenter 가 아니라 mousemove — 목록이 스크롤되면 멈춰 있는 마우스에도 mouseenter 가 나 선택이 튄다(WP-3294).
                onMouseMove={(e) => {
                  // 스크롤 뒤 포인터가 움직이지 않았는데도 mousemove 를 내는 브라우저가 있어, 이동량이 0 이면 넘긴다.
                  if (e.movementX === 0 && e.movementY === 0) return
                  pickWithoutReveal(idx)
                }}
                onClick={() => select(idx)}
                // 마우스 밑 후보는 고른 후보보다 옅게 — 목록이 굴러간 뒤 둘이 다를 수 있고, 클릭하면 마우스 밑 후보가 들어간다(WP-3294).
                className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${
                  item === activeItem ? 'bg-accent' : 'hover:bg-accent/50'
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
          {searching && (
            <div
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 rounded-b-md border-t bg-popover px-3 py-2 text-sm text-muted-foreground"
              data-testid="wiki-mention-searching"
            >
              {message}
            </div>
          )}
        </div>
      )

    // 알림 영역은 메뉴 밖 늘 같은 자리에 둔다 — 상자 모양이 바뀌어도 같은 DOM 요소로 남는다.
    return (
      <>
        {menu}
        <ResultStatus
          conditionKey={state}
          ready={state !== 'items'}
          text={message}
          testId="wiki-mention-status"
          announceInitial
        />
      </>
    )
  },
)
WikiMentionList.displayName = 'WikiMentionList'
