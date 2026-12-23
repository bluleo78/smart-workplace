// 위키 에디터 슬래시(/) 명령 메뉴. MentionList 미러 — 키보드 네비(↑↓ Enter)는
// forwardRef 의 onKeyDown 으로 노출(suggestion render 가 위임 호출). 선택 시 command(item) 호출.
//
// 원래 AI 전용 메뉴였으나 #748 에서 표 삽입이 들어오며 일반 명령 메뉴가 됐다. AI 여부는
// kind 로 구분하고, 실행 분기는 wikiSlashSuggestion 의 command 가 담당한다.

import {
  forwardRef,
  type MouseEvent,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { AiLabel } from '@/components/ai/AiLabel'
import { ResultStatus } from '@/components/ResultStatus'
import { nearestVisibleIndex } from '@/lib/nearestVisibleIndex'
import { revealInScrollY } from '@/lib/revealInScrollY'

export type WikiAiAction =
  | 'draft'
  | 'continue'
  | 'rewrite_tone'
  | 'translate'
  | 'expand'
  | 'condense'
  | 'polish'

/** AI 가 아닌 삽입 명령 키. 표·이미지(#751)·상자(WP-1303)·HTML 블록(WP-1242)·HTML 파일 넣기(WP-1241). */
export type WikiInsertCommand = 'table' | 'image' | 'file' | 'box' | 'aiInstruction' | 'htmlEmbed' | 'htmlImport'

/** 기본 서식 블록 타입 키(#687) — 제목1/제목2/불릿목록/번호목록/체크리스트(WP-1546)/인용/구분선. */
export type WikiBlockCommand =
  | 'heading1'
  | 'heading2'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'horizontalRule'

export interface WikiSlashItem {
  key: WikiAiAction | WikiInsertCommand | WikiBlockCommand
  label: string
  /** ai=LLM 스트림 트리거, insert=에디터 로컬 삽입(네트워크 없음), block=기본 서식 블록 전환/삽입.
   *  command 분기 기준. */
  kind: 'ai' | 'insert' | 'block'
  /** 표 삽입 확정 시에만 채워진다(그리드에서 고른 크기). 헤더 행 포함 행 수. */
  rows?: number
  cols?: number
}

export interface WikiSlashMenuHandle {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean
}

const EMPTY_MESSAGE = '일치하는 명령이 없습니다'

/** 메뉴가 지금 보이는 모습 — 편집 영역 aria 속성으로 옮긴다. activeId=null 은 고를 항목 없음. */
export interface WikiSlashPopupState {
  kind: 'listbox' | 'grid'
  popupId: string
  activeId: string | null
}

interface WikiSlashMenuProps {
  items: WikiSlashItem[]
  command: (item: WikiSlashItem) => void
  /** 처음 그릴 때와 목록·그리드 전환, 활성 항목이 바뀔 때 부른다(WP-3256). */
  onPopupChange?: (state: WikiSlashPopupState) => void
}

// 그리드 상한 — 그 이상은 삽입 후 툴바로 늘린다. 팝업 폭(w-56)에 8열이 들어가는 크기다.
const MAX_ROWS = 5
const MAX_COLS = 8
// 초기값은 기존 기본값(3×3)과 같게 둬서, 바로 Enter 를 눌러도 이전과 동일한 표가 나온다.
const DEFAULT_SIZE = { rows: 3, cols: 3 }

// 사용자가 마우스를 실제로 움직였는가 — 멈춘 포인터 밑에 항목·칸이 나타나도 고르지 않기 위한 판정(WP-3329).
// 움직이지 않았는데도 mousemove 를 내는 브라우저가 있어 이동량으로 거른다.
function movedByUser(e: MouseEvent<HTMLElement>) {
  return e.movementX !== 0 || e.movementY !== 0
}

export const WikiSlashMenu = forwardRef<WikiSlashMenuHandle, WikiSlashMenuProps>(
  ({ items, command, onPopupChange }, ref) => {
    const [selected, setSelected] = useState(0)
    const [mode, setMode] = useState<'list' | 'tableSize'>('list')
    const [size, setSize] = useState(DEFAULT_SIZE)

    // 쿼리가 바뀌어 항목이 갱신되면 목록 모드로 되돌린다(그리드가 떠 있는 채로 필터가
    // 바뀌면 사용자가 무엇을 고르는 중인지 알 수 없다).
    // 배열이 아니라 항목 키로 견준다 — 다른 사람이 노트 앞쪽을 고치기만 해도 새 배열이 와 고르던 것을 잃는다(WP-3256).
    // effect 가 아니라 렌더 중에 되돌린다 — 옛 순번의 엉뚱한 항목이 한 번 그려져 스크린리더에 알려지지 않게.
    const itemsKey = items.map((item) => item.key).join()
    const [shownItemsKey, setShownItemsKey] = useState(itemsKey)
    if (itemsKey !== shownItemsKey) {
      setShownItemsKey(itemsKey)
      setSelected(0)
      setMode('list')
      setSize(DEFAULT_SIZE)
    }

    // 편집 영역에는 포커스가 남으므로, 고른 항목을 보조기술이 읽으려면 id 로 알려야 한다(WP-3256).
    // 메뉴가 둘 이상 떠도 겹치지 않게 useId 를 바탕으로 만든다.
    const baseId = useId()
    const listId = `${baseId}-list`
    const gridId = `${baseId}-grid`
    // 그룹 제목도 고정 id 면 메뉴 둘이 뜰 때 aria-labelledby 가 남의 제목을 가리킨다(WP-3256).
    const blockGroupId = `${baseId}-block-group`
    const aiGroupId = `${baseId}-ai-group`
    const optionId = (item: WikiSlashItem) => `${baseId}-opt-${item.key}`
    const cellId = (row: number, col: number) => `${baseId}-cell-${row}-${col}`

    const kind = mode === 'tableSize' ? 'grid' : 'listbox'
    const popupId = kind === 'grid' ? gridId : listId
    const activeItem = items[selected]
    const activeId =
      kind === 'grid' ? cellId(size.rows, size.cols) : activeItem ? optionId(activeItem) : null
    useEffect(() => {
      onPopupChange?.({ kind, popupId, activeId })
    }, [kind, popupId, activeId, onPopupChange])

    // 고른 항목이 목록의 보이는 높이 밖이면 목록만 굴려 따라간다(WP-3295).
    // 마우스로 고르거나 굴리다 골라졌을 때는 뺀다 — 스크롤하면 목록이 손 밑에서 움직인다. 멘션 후보 목록(WikiMentionList)과 같은 방식이다.
    // 그리기 전에(layout effect) 맞춘다 — 목록이 바뀌고 스크롤을 되돌리기 전에 온 scroll 이 첫 항목을 가려진 것으로 보지 않게.
    const listRef = useRef<HTMLDivElement>(null)
    // 스크롤 없이 고른 순번 — 순번으로 기억해, 같은 순간 목록이 바뀌어 선택이 첫 항목으로 돌아가면 이 표시를 따르지 않는다.
    const skipReveal = useRef<number | null>(null)
    useLayoutEffect(() => {
      const skip = skipReveal.current === selected
      skipReveal.current = null
      if (skip) return
      const list = listRef.current
      const option = activeId ? document.getElementById(activeId) : null
      if (!list || !option) return // 표 크기 선택이거나 맞는 명령이 없다
      // 첫 항목은 맨 위로 — 위에 붙은 그룹 제목까지 다시 보인다.
      if (selected === 0) list.scrollTop = 0
      else revealInScrollY(list, option)
      // itemsKey 는 목록이 바뀌어도 고른 항목(activeId)이 같은 경우를 위해 둔다.
    }, [activeId, itemsKey, selected])

    /** 스크롤을 옮기지 않고 고른다. 이미 고른 항목이면 effect 가 돌지 않아 표시가 남으므로(다음 화살표의 스크롤을 삼킨다) 바뀔 때만 켠다. */
    function pickWithoutReveal(index: number) {
      if (index === selected) return
      skipReveal.current = index
      setSelected(index)
    }

    function move(step: number) {
      setSelected((i) => (i + step + items.length) % items.length)
    }

    /** 휠·터치·스크롤 막대로 굴려 고른 항목이 가려지면 가장 가까운 보이는 항목을 고른다 — 화면 밖 항목이 Enter 로 실행되지 않게. */
    function keepSelectedVisible(list: HTMLElement) {
      const options = Array.from(list.querySelectorAll('[role="option"]'))
      pickWithoutReveal(nearestVisibleIndex(list, options, selected))
    }

    // 「표」 더블클릭의 두 번째 누름이 팝업 밖에 떨어질 수 있다 — 메뉴가 커서 위로 열렸으면 목록이 낮은 크기 선택으로 바뀌며
    // 상자가 커서 쪽으로 내려간다. 그대로 두면 팝업이 닫히고 커서가 옮겨 가므로, 크기 선택 중의 이어진 누름은 막는다(WP-3346).
    // document 가 아니라 window 의 캡처 단계다 — 바깥 누름을 듣는 tippy 의 document 캡처 리스너보다 먼저 들어야 한다.
    // 새로 누르기 시작하면(detail 1) 바로 뗀다 — 바깥을 눌러 팝업만 숨으면 이 컴포넌트는 남아 있어, 제목 등을 더블클릭해 낱말을 고르는 것까지 막게 된다.
    useEffect(() => {
      if (mode !== 'tableSize') return
      const stop = () => window.removeEventListener('mousedown', blockRepeatedPress, true)
      function blockRepeatedPress(e: globalThis.MouseEvent) {
        if (e.detail <= 1) {
          stop()
          return
        }
        e.preventDefault()
        e.stopPropagation()
      }
      window.addEventListener('mousedown', blockRepeatedPress, true)
      return stop
    }, [mode])

    function select(index: number) {
      const item = items[index]
      if (!item) return
      // 표는 크기를 먼저 고른다 — 팝업을 닫지 않고 같은 자리에서 그리드로 전환한다.
      if (item.key === 'table') {
        setMode('tableSize')
        return
      }
      command(item)
    }

    function confirmSize() {
      const table = items.find((i) => i.key === 'table')
      if (table) command({ ...table, rows: size.rows, cols: size.cols })
    }

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        if (mode === 'tableSize') {
          // 그리드 모드에서는 화살표가 크기 조절, Enter 가 확정, Escape 가 목록 복귀다.
          const delta: Record<string, [number, number]> = {
            ArrowUp: [-1, 0],
            ArrowDown: [1, 0],
            ArrowLeft: [0, -1],
            ArrowRight: [0, 1],
          }
          const d = delta[event.key]
          if (d) {
            setSize((s) => ({
              rows: Math.min(MAX_ROWS, Math.max(1, s.rows + d[0])),
              cols: Math.min(MAX_COLS, Math.max(1, s.cols + d[1])),
            }))
            return true
          }
          if (event.key === 'Enter') {
            confirmSize()
            return true
          }
          if (event.key === 'Escape') {
            setMode('list')
            setSize(DEFAULT_SIZE)
            return true
          }
          return false
        }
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

    // 필터 결과에서도 순서(삽입 → 서식 → AI)가 유지되므로, 세 그룹으로 나눠도 전역 인덱스는
    // 앞 그룹들의 개수만 더하면 복원된다. 키보드 네비는 전역 인덱스 기준이라 이 대응이 필요하다.
    const insertItems = items.filter((i) => i.kind === 'insert')
    const blockItems = items.filter((i) => i.kind === 'block')
    const aiItems = items.filter((i) => i.kind === 'ai')

    function option(item: WikiSlashItem, idx: number) {
      return (
        <button
          type="button"
          key={item.key}
          id={optionId(item)}
          role="option"
          aria-selected={idx === selected}
          data-testid={`wiki-slash-option-${item.key}`}
          // mouseenter 가 아니라 mousemove — 목록이 스크롤되면 멈춘 마우스에도 mouseenter 가 나 선택이 튄다.
          onMouseMove={(e) => {
            if (!movedByUser(e)) return
            pickWithoutReveal(idx)
          }}
          onMouseDown={(e) => e.preventDefault()}
          // 멈춘 마우스 밑 항목은 고른 항목과 다를 수 있다 — 누른 항목을 먼저 골라, 「표」에서 Escape 로 돌아와도 누른 항목이 골라져 있게 한다.
          onClick={() => {
            pickWithoutReveal(idx)
            select(idx)
          }}
          // 마우스 밑 항목은 고른 항목보다 옅게 — 둘이 다를 때도 클릭하면 무엇이 실행될지 보인다.
          className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${
            idx === selected ? 'bg-accent' : 'hover:bg-accent/50'
          }`}
        >
          <span className="font-medium">{item.label}</span>
        </button>
      )
    }

    let menu
    if (mode === 'tableSize') {
      menu = (
        <div
          className="w-56 rounded-md border bg-popover p-2 shadow-md"
          data-testid="wiki-slash-popover"
          // 칸뿐 아니라 글자·여백을 눌러도 편집 영역의 초점과 선택이 남아야 키보드로 이어 고른다(WP-3346).
          onMouseDown={(e) => e.preventDefault()}
        >
          <p
            className="pb-2 text-center text-xs text-muted-foreground"
            data-testid="wiki-table-size-label"
          >
            {size.rows} × {size.cols}
          </p>
          {/* 행 × 열 그리드. 셀 위에서 마우스를 움직이거나 화살표로 크기를 바꾸고 클릭·Enter 로 확정한다. */}
          <div
            id={gridId}
            className="grid gap-0.5"
            role="grid"
            aria-label="표 크기 선택"
            data-testid="wiki-table-size-grid"
          >
            {Array.from({ length: MAX_ROWS }, (_, r) => {
              const row = r + 1
              return (
                // grid 의 자식은 row, 칸은 그 안의 gridcell 이어야 보조기술이 행·열 위치를 읽는다(WP-3295).
                <div key={row} role="row" className="grid grid-cols-8 gap-0.5">
                  {Array.from({ length: MAX_COLS }, (_, c) => {
                    const col = c + 1
                    const on = row <= size.rows && col <= size.cols
                    const picked = row === size.rows && col === size.cols
                    return (
                      <button
                        key={col}
                        type="button"
                        id={cellId(row, col)}
                        role="gridcell"
                        aria-label={`${row} × ${col}`}
                        // 색칠은 범위 전체지만, 선택은 확정될 크기를 가리키는 끝 칸 하나다.
                        aria-selected={picked}
                        data-testid={`wiki-table-size-cell-${row}-${col}`}
                        // 그리드는 「표」를 고른 자리에 떠 멈춘 포인터 밑에 칸이 올 수 있다 — mouseenter 로 고르지 않는다(WP-3329).
                        onMouseMove={(e) => {
                          if (!movedByUser(e)) return
                          // 같은 칸 안에서 움직이는 동안에는 이전 상태를 돌려줘 다시 그리지 않는다.
                          setSize((s) => (s.rows === row && s.cols === col ? s : { rows: row, cols: col }))
                        }}
                        onClick={(e) => {
                          // 「표」를 더블클릭하면 두 번째 클릭이 같은 자리에 뜬 칸에 떨어진다 — 이어진 클릭은 확정으로 보지 않는다(WP-3346).
                          // 브라우저는 칸이 아니라 시간과 포인터가 움직인 거리로 센다 — 몇 px 넘게 옮겨 누르면 1 부터 다시 세어 빠른 클릭도 들어간다.
                          if (e.detail > 1) return
                          setSize({ rows: row, cols: col })
                          const table = items.find((it) => it.key === 'table')
                          if (table) command({ ...table, rows: row, cols: col })
                        }}
                        // 멈춘 마우스 밑의 칸은 고른 크기와 다를 수 있고, 누르면 그 칸의 크기가 들어간다 — 테두리로 알린다(WP-3329).
                        className={`h-4 w-4 rounded-[2px] border ${on ? 'border-primary bg-primary' : 'border-border'} ${
                          picked ? '' : 'hover:ring-1 hover:ring-primary hover:ring-offset-1 hover:ring-offset-popover'
                        }`}
                      />
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
      )
    } else {
      menu = (
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="슬래시 명령"
          className="max-h-60 w-56 overflow-auto rounded-md border bg-popover shadow-md"
          data-testid="wiki-slash-popover"
          onScroll={(e) => keepSelectedVisible(e.currentTarget)}
        >
          {/* 보조기술에는 아래 ResultStatus 가 알린다 — listbox 안의 글은 규칙에 어긋나고 두 번 읽힌다(WP-3295). */}
          {items.length === 0 && (
            <p
              aria-hidden="true"
              className="px-3 py-2 text-sm text-muted-foreground"
              data-testid="wiki-slash-empty"
            >
              {EMPTY_MESSAGE}
            </p>
          )}
          {insertItems.map((item, i) => option(item, i))}
          {/* 서식 그룹(#687) — 제목1/제목2/불릿·번호 목록/인용/구분선. 블록 삽입은 AI 액션이 아니므로
              섹션 헤더로 명확히 구분해 둘이 섞이지 않게 한다(listbox 자식은 option/group 이어야
              하므로 aria-labelledby 로 제목을 연결). */}
          {blockItems.length > 0 && (
            <div role="group" aria-labelledby={blockGroupId}>
              <div
                id={blockGroupId}
                className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground"
              >
                서식
              </div>
              {blockItems.map((item, i) => option(item, insertItems.length + i))}
            </div>
          )}
          {/* AI 행들은 group 으로 묶고 마킹을 그룹 헤더에서 한 번만 한다(07-iconography §7.2
              "마킹은 컨테이너 레벨에서 한 번만"). 행마다 AiLabel 을 붙이면 마커가 과포화되고,
              AiLabel 의 text-xs 가 본문 행의 text-sm 과 섞여 타이포도 어긋난다. 메뉴가 AI 전용이던
              시절엔 listbox 의 aria-label="AI 액션" 이 이 역할을 했는데, 표 삽입(#748)이 들어오며
              그 컨테이너 마킹이 사라져 여기서 복원한다. listbox 자식은 option/group 이어야 하므로
              섹션 제목은 group 밖이 아니라 aria-labelledby 로 연결한다. */}
          {aiItems.length > 0 && (
            <div role="group" aria-labelledby={aiGroupId}>
              <div id={aiGroupId} className="px-3 pb-1 pt-2">
                <AiLabel>AI</AiLabel>
              </div>
              {aiItems.map((item, i) => option(item, insertItems.length + blockItems.length + i))}
            </div>
          )}
        </div>
      )
    }

    // 맞는 명령이 없음을 알리는 영역(WP-3295). listbox 는 option/group 만 자식으로 둘 수 있어 밖에 두고,
    // 목록·표 크기 전환에도 같은 DOM 요소로 남게 늘 같은 자리에 그린다. 붙여넣기·커서 이동으로 처음부터 빈 채 열려도 알린다.
    return (
      <>
        {menu}
        <ResultStatus
          conditionKey={String(items.length === 0)}
          ready={items.length === 0}
          text={EMPTY_MESSAGE}
          testId="wiki-slash-status"
          announceInitial
        />
      </>
    )
  },
)
WikiSlashMenu.displayName = 'WikiSlashMenu'
