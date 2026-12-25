// 모바일 헤더 ⋯ 메뉴(U1-2) — 페이지 actions(임의 ReactNode)를 세로 목록으로 담는 패널.
// Radix DropdownMenu 대신 직접 구현한 이유:
//  1) actions 안의 검색 입력(드라이브)에 DropdownMenu typeahead 가 키 입력을 가로챈다.
//  2) 패널을 닫아도 내용을 언마운트하지 않아야 한다 — 드라이브 업로드처럼 actions 안의 숨은 <input type=file> 이
//     파일 선택 중에 사라지면 onChange 가 오지 않고, 액션이 소유한 다이얼로그 상태도 함께 사라진다.
// 그래서 패널은 항상 마운트해 두고 열림 여부만 CSS 로 전환한다(닫힌 동안은 display:none → 보이지도 눌리지도 않음).
// 키보드(U2-9·U3-R13): 키보드(Enter/Space)로 열었을 때만 첫 항목에 포커스(터치·클릭으로 열면 포커스 링을 띄우지 않음),
// ↑↓ 로 항목 이동(입력·선택 상자 안에선 가로채지 않음), Esc 는 닫고 트리거로 포커스 복귀. 항목은 role="menuitem".
// 항목이 하나뿐이면(U3-R7) ⋯ 를 두지 않고 그 항목을 헤더에 바로 둔다 — 한 번 더 누르게 하는 메뉴는 이득이 없다.
// 다만 긴 글자 항목이 제목 폭을 먹는 화면은 항목에 data-keep-menu 를 달아 하나여도 ⋯ 에 둔다(게시판 글 목록, WP-3158).
import { MoreHorizontal } from 'lucide-react'
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

// 화살표 이동 대상 = 메뉴 항목(버튼·링크). 입력·선택 상자는 자체 키 조작이 있어 제외한다.
const ITEM_SELECTOR = 'button:not(:disabled), a[href]'
// 한 항목 판정용 — 비활성 항목도 항목이다(권한 로딩 등으로 잠시 비활성인 버튼이 있으면 메뉴로 둔다).
const ANY_ITEM_SELECTOR = 'button, a[href]'
// 이 요소 안에서 누른 화살표는 입력 조작(커서·옵션 이동)이므로 메뉴가 가로채지 않는다.
const isTextControl = (el: EventTarget | null) => el instanceof HTMLElement && el.closest('input, select, textarea') !== null

// 처리 중·잠긴 항목(aria-disabled, WP-3328) — 아래 두 모양의 색 규칙이 버튼이 스스로 준 옅은 색(lib/busyControl)을 이겨 평소와 똑같아 보이므로
// 여기서 옅게 한다. 바탕은 호버·다크의 버튼 바탕까지 걷도록 important 로 없앤다. 보통 글자색은 모양마다 달라 각 상수가 정한다.
const busyItemClass =
  '[&_.text-destructive[aria-disabled=true]]:text-destructive/50 [&_:is(button,a)[aria-disabled=true]]:bg-transparent!'

// 패널 안 버튼·링크를 메뉴 항목처럼 — 전폭·좌측 정렬·44px 높이·아이콘과 글자 가로 배치, 배경/테두리 제거(주 버튼의 흰 글자는 전경색으로).
// 링크(Button asChild + Link 등)도 버튼과 같은 모양이어야 해서 두 요소에 같은 규칙을 준다(U3-C3).
// 파괴적 항목(text-destructive)은 색을 유지한다.
// 켜진 토글(aria-pressed=true)은 위 규칙에 켜짐 표시까지 걷히므로 TOGGLE_ON_TEXT_CLASS 와 같은 값을 되살린다(파괴적 항목 제외, WP-368).
// Tailwind 는 소스의 리터럴만 생성하므로 상수를 조합하지 못한다 — selectionStyles 를 바꾸면 함께 바꾼다.
const panelClass = cn(
  'absolute right-0 top-full z-50 mt-1 w-56 max-w-[calc(100vw-2rem)] flex-col items-stretch gap-0.5 rounded-md border bg-popover p-1 text-popover-foreground shadow-md',
  '[&_input]:w-full [&_select]:w-full',
  '[&_:is(button,a)]:flex [&_:is(button,a)]:min-h-11 [&_:is(button,a)]:w-full [&_:is(button,a)]:items-center [&_:is(button,a)]:gap-2 [&_:is(button,a)]:justify-start [&_:is(button,a)]:rounded-sm [&_:is(button,a)]:border-0 [&_:is(button,a)]:bg-transparent [&_:is(button,a)]:px-3 [&_:is(button,a)]:text-left [&_:is(button,a)]:text-sm [&_:is(button,a)]:text-foreground [&_:is(button,a)]:shadow-none',
  '[&_:is(button,a):hover]:bg-accent [&_.text-destructive]:text-destructive',
  '[&_:is(button,a)[aria-pressed=true]:not(.text-destructive)]:font-semibold [&_:is(button,a)[aria-pressed=true]:not(.text-destructive)]:text-primary',
  busyItemClass,
  // 처리 중 글자색 — 켜진 토글은 위의 켜짐 규칙보다 조건이 하나 더 붙어야 이긴다.
  '[&_:is(button,a)[aria-disabled=true]:not(.text-destructive)]:text-foreground/50 [&_:is(button,a)[aria-pressed=true][aria-disabled=true]:not(.text-destructive)]:text-primary/50',
)

// 한 항목 인라인(R7) — 헤더 우측 텍스트 액션(탭 편집 [저장]과 같은 무게). 원래 버튼의 채움·테두리는 걷어낸다.
const inlineClass = cn(
  'flex items-center',
  '[&_:is(button,a)]:flex [&_:is(button,a)]:h-11 [&_:is(button,a)]:items-center [&_:is(button,a)]:gap-1 [&_:is(button,a)]:whitespace-nowrap [&_:is(button,a)]:rounded-md [&_:is(button,a)]:border-0 [&_:is(button,a)]:bg-transparent [&_:is(button,a)]:px-3 [&_:is(button,a)]:text-[15px] [&_:is(button,a)]:font-semibold [&_:is(button,a)]:text-primary [&_:is(button,a)]:shadow-none',
  '[&_:is(button,a):disabled]:text-muted-foreground [&_.text-destructive]:text-destructive',
  busyItemClass,
  '[&_:is(button,a)[aria-disabled=true]:not(.text-destructive)]:text-primary/50',
)

/** 메뉴를 머리 줄 안으로 밀어 넣을 때 양 끝에 남기는 틈(px). */
const EDGE_GAP = 8

export function MobileHeaderMore({
  children,
  label = '더보기',
}: {
  children: ReactNode
  label?: string
}) {
  const [open, setOpen] = useState(false)
  // 키보드로 열었는가 — 그때만 첫 항목에 포커스한다(R13).
  const [viaKeyboard, setViaKeyboard] = useState(false)
  // 항목이 하나뿐이라 메뉴 없이 헤더에 바로 두는가(R7).
  const [inline, setInline] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // 메뉴 이름을 ⋯ 단추에서 가져오며 둘을 잇는다(WP-3563) — 공용 초점 복원(useDialogFocusRestore 의 restoreTargetOf)이 이 연결로
  // 메뉴 항목 대신 ⋯ 단추를 찾는다.
  const triggerId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const items = () => Array.from(panelRef.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])

  // 항목 수 판정 + 메뉴 항목 role 부여. 페인트 전(layout effect)에 해서 ⋯ 가 잠깐 보였다 사라지지 않게 한다.
  // 자식 컴포넌트가 스스로 항목을 늘리거나 줄이면(권한 로딩 등) 이 컴포넌트는 재렌더되지 않으므로 MutationObserver 로도 다시 잰다.
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const measure = () => {
      const all = panel.querySelectorAll<HTMLElement>(ANY_ITEM_SELECTOR)
      // 입력·선택 상자가 있으면(드라이브 검색·숨은 파일 입력) 메뉴로 둔다 — 그 자체가 메뉴의 내용이다.
      const single = all.length === 1 && panel.querySelector('input, select, textarea, [data-keep-menu]') === null
      setInline(single)
      // 메뉴 모드일 때만 메뉴 의미를 준다. 눌림 상태(aria-pressed)가 있는 토글은 체크 항목으로 알린다.
      all.forEach((el) => {
        if (single) {
          // 메뉴 모드에서 붙였던 체크 상태도 걷는다 — 인라인 버튼은 aria-pressed 로 충분하다.
          el.removeAttribute('role')
          el.removeAttribute('aria-checked')
          return
        }
        const pressed = el.getAttribute('aria-pressed')
        if (pressed != null) {
          el.setAttribute('role', 'menuitemcheckbox')
          el.setAttribute('aria-checked', pressed)
        } else {
          el.setAttribute('role', 'menuitem')
        }
      })
    }
    measure()
    const mo = new MutationObserver(measure)
    // aria-pressed 변화(구독 토글)도 aria-checked 로 따라가게 속성 변경까지 본다. 우리가 바꾸는 role/aria-checked 는 제외.
    mo.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'disabled', 'href'] })
    return () => mo.disconnect()
  }, [])

  // 열린 메뉴를 머리 줄 폭 안에 둔다(WP-3429) — 데스크톱에서 옆 패널을 넓히면 본문이 메뉴(224px)만큼 좁아져 왼쪽이 본문 경계에서 잘렸다.
  // 평소에는 ⋯ 의 오른쪽 끝에 맞추고(right-0), 왼쪽으로 넘칠 때만 그만큼 오른쪽으로 민다. 머리 줄보다 넓으면 폭도 줄인다.
  useLayoutEffect(() => {
    const panel = panelRef.current
    const root = ref.current
    const header = root?.closest('header')
    if (!open || inline || !panel || !header) return
    const fit = () => {
      // 앞서 준 값을 걷고 제자리에서 다시 잰다 — 열린 채 폭이 바뀌어도 쌓이지 않게.
      panel.style.right = ''
      panel.style.maxWidth = ''
      const bounds = header.getBoundingClientRect()
      const room = bounds.width - EDGE_GAP * 2
      if (room <= 0) return
      if (panel.offsetWidth > room) panel.style.maxWidth = `${room}px`
      const overflow = bounds.left + EDGE_GAP - panel.getBoundingClientRect().left
      if (overflow > 0) panel.style.right = `${-overflow}px`
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(header)
    // 머리 줄 폭이 그대로여도 옆 단추가 생기거나 없어지면 ⋯ 가 움직인다 — ⋯ 를 담은 묶음의 폭도 본다.
    if (root?.parentElement) ro.observe(root.parentElement)
    return () => ro.disconnect()
  }, [open, inline])

  // 키보드로 열었으면 첫 항목으로 포커스 — 패널이 display:flex 로 바뀐 뒤(이펙트 시점)라 포커스가 먹는다.
  useEffect(() => {
    if (open && viaKeyboard) items()[0]?.focus()
  }, [open, viaKeyboard])

  // 열린 동안만 바깥 누름·Esc 로 닫는다. 메뉴에서 연 다이얼로그(포털)를 누르는 것도 "바깥"이지만 그땐 이미 닫혀 있다.
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // document 에서 먼저 Esc 를 소비해 window 의 AI 전역 단축키가 패널까지 닫지 않게 한다.
      e.preventDefault()
      setOpen(false)
      // 키보드 사용자가 제자리(⋯ 버튼)로 돌아오게 한다.
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // ↑↓: 항목 사이 순환 이동. 입력·선택 상자 안의 화살표는 그 컨트롤의 동작으로 둔다.
  // React 합성 이벤트는 포털을 넘어 버블링된다 — 메뉴 항목이 연 다이얼로그(포털)의 화살표 키가 여기로 올라와
  // preventDefault 되지 않도록, 열린 동안 + 실제 DOM 상 패널 안에서 누른 키만 다룬다(U3-C2).
  const onPanelKey = (e: ReactKeyboardEvent) => {
    if (inline || !open || !panelRef.current?.contains(e.target as Node)) return
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || isTextControl(e.target)) return
    const list = items()
    if (list.length === 0) return
    e.preventDefault()
    const i = list.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length
    list[next].focus()
  }

  return (
    <div ref={ref} className="relative flex shrink-0 items-center">
      {/* 한 항목 인라인이면 트리거를 두지 않는다. 자식 컨테이너는 같은 요소를 유지해(클래스만 전환) 액션 상태가 리셋되지 않는다. */}
      {!inline && (
        <button
          ref={triggerRef}
          id={triggerId}
          type="button"
          data-testid="mobile-header-more"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={(e) => {
            // detail === 0 — 포인터 없이 발생한 click(Enter/Space). 터치·마우스로 열면 포커스를 옮기지 않는다.
            setViaKeyboard(e.detail === 0)
            setOpen((o) => !o)
          }}
          className="flex h-11 w-11 items-center justify-center text-muted-foreground"
        >
          <MoreHorizontal className="h-5 w-5" />
        </button>
      )}
      <div
        ref={panelRef}
        data-testid={inline ? 'mobile-header-inline-action' : 'mobile-header-more-menu'}
        role={inline ? undefined : 'menu'}
        aria-labelledby={inline ? undefined : triggerId}
        onKeyDown={onPanelKey}
        // 항목(버튼·링크)을 누르면 닫는다 — 입력·선택 상자는 조작 중이므로 닫지 않는다.
        onClick={(e) => {
          if (inline || !(e.target as HTMLElement).closest('button, a')) return
          // 누른 항목은 패널과 함께 숨어 초점을 잃는다. 숨기 전에 ⋯ 로 옮긴다(WP-3563) — 주소로 여는 서랍(채널 「파일」)은 한 박자 늦게 떠서
          // 그때 초점이 이미 body 면 돌아올 곳을 모른다. 항목이 초점을 다른 곳에 두었거나 포털 안을 눌렀으면 건드리지 않는다.
          if (panelRef.current?.contains(document.activeElement)) triggerRef.current?.focus()
          setOpen(false)
        }}
        className={inline ? inlineClass : cn(panelClass, open ? 'flex' : 'hidden')}
      >
        {children}
      </div>
    </div>
  )
}
