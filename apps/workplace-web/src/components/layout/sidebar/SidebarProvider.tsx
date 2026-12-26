// 앱 왼쪽 메뉴의 고정·숨김·잠깐 열기 상태(WP-3398). 두 모듈 레이아웃이 메뉴와 본문을 함께 감싼다 —
// 접기 버튼은 메뉴에, 여는 버튼은 본문에 있어 공통 부모가 상태를 가져야 한다.
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

import { useOptionalAssistant } from '@/components/ai/AIAssistantContext'
import { BESIDE_PANELS_ATTR } from '@/components/ai/useAiPanelAwareDialog'
import { useIsMobile } from '@/hooks/useIsMobile'
import { focusLost } from '@/hooks/useRestoreFocusOnExit'
import { isPlainEscape } from '@/lib/escapeOverlay'

import { readSidebarCollapsed, writeSidebarCollapsed } from '../sidebarWidth'
import { MAIN_CONTENT_ID } from '../SkipToMainLink'
import { keepsSidebarPeek, menuEvents, type SidebarActions, SidebarContext, type SidebarMode, type SidebarState } from './sidebarContext'

/**
 * widthKey: 접힘을 기억하는 앱 이름. hidden: 메뉴 자체를 숨긴 화면(메일 크게 보기) — 여는 버튼도 단축키도 없다.
 * 모바일과 hidden 에서도 공급자는 같은 자리에 두고 값만 null 로 내린다(본문이 다시 마운트되지 않게, WP-1468·1472).
 */
export function SidebarProvider({
  widthKey,
  appName,
  hidden = false,
  children,
}: {
  widthKey: string
  appName: string
  hidden?: boolean
  children: ReactNode
}) {
  const isMobile = useIsMobile()
  // 전체 화면 AI 는 메뉴까지 덮는다(옆 패널은 덮지 않는다).
  const covered = useOptionalAssistant()?.mode === 'fullscreen'
  const { pathname, state: navigationState } = useLocation()
  // keepSidebarPeek 는 방문 기록에 남는다 — 뒤로·앞으로 가기(POP)로 돌아온 것은 메뉴에서 고른 것이 아니라 인정하지 않는다.
  const keepsPeek = useNavigationType() !== 'POP' && keepsSidebarPeek(navigationState)
  const enabled = !isMobile && !hidden
  const [mode, setMode] = useState<SidebarMode>(() => (readSidebarCollapsed(widthKey) ? 'hidden' : 'pinned'))
  const [attention, setAttention] = useState(false)
  // 등록이 바뀔 때마다 새 객체를 넣어, 개수가 같아도(헤더 교체) 아래 초점 이펙트가 다시 돌게 한다.
  const [openerState, setOpenerState] = useState({ hasOpener: false })
  const frameRef = useRef<HTMLDivElement>(null)
  /** 떠 있는 여는 버튼들 → 안전망 줄의 것인지. */
  const openersRef = useRef(new Map<HTMLButtonElement, boolean>())
  /** 초점을 여는 버튼(고정이면 접기 버튼)으로 옮겨야 함 — from 은 사라질 요소. 그 사이 다른 곳이 초점을 가지면 버린다. */
  const claimRef = useRef<{ from: Element | null } | null>(null)
  /** 마지막으로 그린 mode — 바뀌었는지 비교하고, 이벤트 처리기(getMode)가 읽는다. */
  const modeRef = useRef(mode)

  // 링크가 아닌 이동(노트 페이지 행·만든 뒤 이동 등)도 메뉴를 닫는다. 이펙트 대신 렌더 중 이전 값과 비교한다(한 번 더 그리기만 생긴다).
  const [prevPathname, setPrevPathname] = useState(pathname)
  if (prevPathname !== pathname) {
    setPrevPathname(pathname)
    if (mode === 'peek' && !keepsPeek) setMode('hidden')
  }
  // 모바일 폭이 되거나 크게 보기로 들어가면 잠깐 연 것은 끝난다.
  if (!enabled && mode === 'peek') setMode('hidden')

  /** 초점을 줄 여는 버튼 — 본문이 그린 것이 먼저, 없으면 안전망. */
  const pickOpener = useCallback(() => {
    const entries = [...openersRef.current]
    return (entries.find(([, fallback]) => !fallback) ?? entries[0])?.[0]
  }, [])

  const registerOpener = useCallback((el: HTMLButtonElement, fallback = false) => {
    const openers = openersRef.current
    const sync = () => setOpenerState({ hasOpener: [...openers.values()].includes(false) })
    openers.set(el, fallback)
    sync()
    return () => {
      // 화면 전환으로 초점 있던 버튼이 사라지면 다음 여는 버튼이 이어받는다. 이 시점엔 아직 DOM 에 있어 초점으로 판정된다.
      if (document.activeElement === el) claimRef.current = { from: el }
      openers.delete(el)
      sync()
    }
  }, [])

  const collapse = useCallback(() => {
    setMode('hidden')
    writeSidebarCollapsed(widthKey, true)
  }, [widthKey])
  const pin = useCallback(() => {
    setMode('pinned')
    writeSidebarCollapsed(widthKey, false)
  }, [widthKey])
  const peek = useCallback(() => setMode('peek'), [])
  const getMode = useCallback(() => modeRef.current, [])
  /** 잠깐 연 것만 끝낸다 — 초점은 건드리지 않는다(옮기기 이펙트가 정한다). */
  const endPeek = useCallback(() => setMode((m) => (m === 'peek' ? 'hidden' : m)), [])
  // 초점은 이벤트 안에서 바로 옮긴다 — 메뉴를 닫으며 대화상자를 여는 항목도, 대화상자가 닫힐 때 여는 버튼으로 돌아오게.
  const closePeek = useCallback(() => {
    endPeek()
    pickOpener()?.focus({ preventScroll: true })
  }, [endPeek, pickOpener])

  // 초점 옮기기 — 자식(여는 버튼 등록·해제)의 레이아웃 이펙트가 끝난 뒤 돈다.
  useLayoutEffect(() => {
    const prev = modeRef.current
    modeRef.current = mode
    if (!enabled) {
      claimRef.current = null
      return
    }
    const frame = frameRef.current
    const active = document.activeElement
    if (mode !== prev) {
      if (mode === 'peek') {
        // 고정 버튼이 아니라 틀에 둔다 — 버튼에 두면 Enter 를 두 번 눌렀을 때 고정된다.
        claimRef.current = null
        frame?.focus({ preventScroll: true })
        return
      }
      // 숨긴 메뉴 안에 초점이 남으면 잃어버린다. 잠깐 열었다 닫힐 때는 아무 데도 없던 초점도 거둔다.
      if (mode === 'hidden' && (frame?.contains(active) || (prev === 'peek' && focusLost()))) claimRef.current = { from: active }
    }
    const claim = claimRef.current
    if (!claim) return
    if (!focusLost() && active !== claim.from) {
      claimRef.current = null
      return
    }
    const target = mode === 'pinned' ? frame?.querySelector<HTMLElement>('[data-sidebar-toggle]') : pickOpener()
    if (!target) return
    claimRef.current = null
    target.focus({ preventScroll: true })
  }, [mode, enabled, openerState, pickOpener])

  // Ctrl/Cmd+\ — 고정이면 숨기고, 숨김·잠깐 열기면 고정한다. 입력창 초점 중에도 동작한다(수정키가 있어 글자 입력과 겹치지 않는다).
  useEffect(() => {
    // 전체 화면 AI 에 가린 동안에는 듣지 않는다 — 보이지 않는 채 접힘이 저장된다.
    if (!enabled || covered) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      // AltGr 로 \ 를 치는 배열(독일·프랑스 Windows 등)은 ctrlKey+altKey 로 와 문자 입력이다 — altKey 면 건너뛴다(lib/platform.ts isAiToggleKey 와 같은 방침).
      if (e.altKey) return
      // e.code 는 e.key 가 글자가 아닐 때만 대체로 본다(키 배열이 달라 key 가 \ 가 아닌 경우).
      const isBackslash = e.key === '\\' || (e.code === 'Backslash' && !/^\p{L}$/u.test(e.key))
      if (!isBackslash || !(e.ctrlKey || e.metaKey)) return
      // 메뉴가 가려진 동안(뒤 메뉴가 접혀 저장되는 것)은 건너뛴다 — 모달, 그리고 옆 패널과 나란히 있을 때는
      // aria-modal 이 없는 첨부 미리 보기(WP-3507)·공존 창(파일 서랍, WP-3538). 문서 전체를 찾으므로 키를 가린 뒤에 본다.
      const covering = `[role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true], [data-viewer-root], [role=dialog][${BESIDE_PANELS_ATTR}]`
      if (document.querySelector(covering)) return
      e.preventDefault()
      // 누르고 있는 자동 반복은 무시한다 — 메뉴가 깜빡이지 않게.
      if (e.repeat) return
      if (mode === 'pinned') collapse()
      else pin()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled, covered, mode, collapse, pin])

  // 잠깐 연 메뉴를 Esc·바깥 누르기·바깥으로 간 초점으로 닫는다. 본문의 격리 iframe(메일 본문·노트 HTML) 안을 누른 것도 바깥 누르기다.
  useEffect(() => {
    if (!enabled || mode !== 'peek') return
    const { body } = document
    // body 의 버블 단계에 건다 — Radix(document 캡처)와 화면의 React 핸들러가 먼저 처리한 Esc 는 defaultPrevented 로 걸러지고,
    // 메뉴가 닫은 Esc 는 document·window 에 걸린 본문의 Esc(이슈 상세 닫기, AI 패널 닫기)까지 가지 않는다.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isPlainEscape(e)) return
      // 메뉴 안에서 항목을 끄는 중이면 그 Esc 는 끌기 취소 몫이다 — dnd-kit 은 document 에서 들어, 여기서 막으면 끌기가 남아 놓는 순간 옮겨진다.
      if (frameRef.current?.querySelector('[data-sidebar-dragging]')) return
      e.preventDefault()
      e.stopPropagation()
      closePeek()
    }
    /** 누른 곳이 초점을 받지 못하는 자리면 브라우저가 초점을 body 로 돌린다 — 누르기가 끝난 뒤 여는 버튼으로 거둔다. */
    const refocusAfterPress = () => {
      // 앱에서는 body 대신 본문 <main tabindex="-1"> 이 받는다 — 조작할 것이 없는 자리라 마찬가지로 거둔다.
      if (focusLost() || document.activeElement?.id === MAIN_CONTENT_ID) pickOpener()?.focus({ preventScroll: true })
    }
    const isOpener = (target: EventTarget | null) => target instanceof Element && target.closest('[data-sidebar-open]') != null
    let openerPressed = false
    const closeIfOutside = (e: Event) => {
      openerPressed = isOpener(e.target)
      if (menuEvents.has(e)) return
      // 여는 버튼을 누른 것은 그 버튼의 토글에 맡긴다 — 여기서 닫으면 이어지는 click 이 다시 연다.
      if (openerPressed) return
      // 초점은 옮기기 이펙트가 정한다 — 메뉴 안에 있던 초점만 여는 버튼으로 가고, 이어 누른 입력칸이 가져간다.
      endPeek()
      // 이 누르기의 click 만 기다린다 — 본문이 click 전파를 막아 오지 않으면 다음 누르기에서 뗀다(남으면 엉뚱한 때 초점을 가져온다).
      // 이 이펙트의 정리에서는 떼지 않는다 — 메뉴가 닫히며 click 보다 먼저 돈다.
      const press = new AbortController()
      const { signal } = press
      document.addEventListener('click', refocusAfterPress, { once: true, signal })
      document.addEventListener('pointerdown', () => press.abort(), { capture: true, once: true, signal })
    }
    // 판정은 대상 요소에서 한다 — 틀의 React 캡처(안쪽 표시)보다 늦고, 본문이 버블을 막은 누르기(목록 행의 ⋯ 등)도 놓치지 않는 자리다.
    const onPointerDown = (e: PointerEvent) => {
      // 모달 ⋯ 메뉴가 열려 있으면 body 가 pointer-events: none 이라 대상이 <html> 이다 — 그 누르기는 ⋯ 만 닫는다.
      if (!e.target || e.target === document.documentElement) return
      e.target.addEventListener('pointerdown', closeIfOutside, { once: true })
    }
    // 초점이 메뉴 밖으로 가면(Tab 으로 끝을 지남, 단축키로 연 AI 등) 닫는다 — 남으면 초점이 메뉴에 가리고 Esc 를 메뉴가 먼저 가져간다.
    // 초점은 간 곳에 둔다. 판정 자리는 누르기와 같다.
    const closeIfFocusOutside = (e: Event) => {
      if (menuEvents.has(e)) return
      // 여는 버튼을 눌러 생긴 초점은 위와 같이 토글에 맡긴다. Tab 으로 간 것은 닫는다.
      if (openerPressed && isOpener(e.target)) return
      endPeek()
    }
    const onFocusIn = (e: FocusEvent) => e.target?.addEventListener('focusin', closeIfFocusOutside, { once: true })
    // iframe 안의 누르기는 이 문서로 오지 않고 창의 blur 로만 보인다. 다른 창·탭으로 간 blur 는 초점 요소가 iframe 이 아니라 걸러진다.
    let blurTimer: number | undefined
    const onWindowBlur = () => {
      // activeElement 가 iframe 으로 바뀌는 것이 blur 보다 늦은 브라우저가 있어 다음 태스크에 본다.
      window.clearTimeout(blurTimer)
      blurTimer = window.setTimeout(() => {
        const active = document.activeElement
        if (active instanceof HTMLIFrameElement && !frameRef.current?.contains(active)) endPeek()
      }, 0)
    }
    window.addEventListener('blur', onWindowBlur)
    body.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      window.clearTimeout(blurTimer)
      window.removeEventListener('blur', onWindowBlur)
      body.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
    }
  }, [enabled, mode, endPeek, closePeek, pickOpener])

  const { hasOpener } = openerState
  const actions = useMemo<SidebarActions>(
    () => ({ frameRef, getMode, collapse, peek, closePeek, pin, registerOpener, setAttention }),
    [getMode, collapse, peek, closePeek, pin, registerOpener],
  )
  const value = useMemo<SidebarState>(() => ({ mode, appName, attention, hasOpener, actions }), [mode, appName, attention, hasOpener, actions])
  return <SidebarContext.Provider value={enabled ? value : null}>{children}</SidebarContext.Provider>
}
