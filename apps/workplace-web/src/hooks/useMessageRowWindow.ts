// 메시지 행 껍데기(WP-3282)의 창 — 채널·DM 의 긴 목록에서 화면에서 먼 행을 접고, 가까워지면 펼친다.
// 접힘 상태 계산은 순수 함수(lib/messageRowWindow)가 하고, 이 훅은 「언제」를 맡는다: 교차 관찰, 프레임 나누기,
// 접지 않는 행 판정, 보던 위치 지키기, 먼 행으로 가기 요청 받기.
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import type { ScrollDistanceKeeper } from '@/components/chat/messageScrollContext'
import { flipToolbarIfClipped } from '@/components/chat/messageToolbar'
import { useLatestLayout } from '@/hooks/useLatest'
import {
  collapseRows,
  EMPTY_MESSAGE_ROW_WINDOW,
  expandRows,
  FOCUS_RETURN_ATTR,
  MESSAGE_ROW_COLLAPSE_EVENT,
  MESSAGE_ROW_REVEAL_EVENT,
  type MessageRowRevealDetail,
  type MessageRowWindow,
  REVEAL_RADIUS,
  ROW_CHUNK,
  rowsAround,
  syncMessageRowWindow,
} from '@/lib/messageRowWindow'
import type { MessageResponse } from '@/types/messaging'

/** 화면 위아래로 이만큼까지는 가까운 행으로 본다. */
const ROOT_MARGIN = '1000px 0px'
/** 안에 열린 것(팝오버·메뉴·호버 카드)이 있는 표식. */
const OPEN_SELECTOR = '[aria-expanded="true"], [data-state="open"]'

const messageIdOf = (el: HTMLElement) => Number(el.dataset.messageId)

/**
 * 접지 말라고 스스로 알리는 행·내용의 표식 — 수정 중인 행, 열린 스레드의 원글, 첨부 뷰어를 연 행, 링크 메뉴를 연 행, 고친 값을 가진
 * 카드(위임자의 대기 중 AI 제안), 스레드 칸을 닫으면 초점이 돌아갈 단추가 있는 행.
 */
const KEEP_SELECTOR = `[data-keep-mounted], [data-editing], [${FOCUS_RETURN_ATTR}]`

/** 화면(view)에서 떨어진 거리 — 0 이면 보이는 중이다. */
function distanceFrom(el: Element, view: DOMRect): number {
  const rect = el.getBoundingClientRect()
  if (rect.bottom <= view.top) return view.top - rect.bottom + 1
  if (rect.top >= view.bottom) return rect.top - view.bottom + 1
  return 0
}

/** 접으면 사용자가 하던 일이 끊기는 행 — 보이는 중, 초점, 접지 말라는 표식, 열린 것, 재생, 글자 선택. */
function mustStay(el: HTMLElement, view: DOMRect): boolean {
  if (distanceFrom(el, view) === 0 || el.contains(document.activeElement)) return true
  if (el.matches(KEEP_SELECTOR) || el.querySelector(`${KEEP_SELECTOR}, ${OPEN_SELECTOR}`)) return true
  if (Array.from(el.querySelectorAll<HTMLMediaElement>('audio, video')).some((media) => !media.paused)) return true
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed) return false
  return Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i)).some((range) => range.intersectsNode(el))
}

/**
 * 보던 위치의 기준 행 — 화면에 보이는 초점 행, 링크 강조 행, 첫 펼친 행, 첫 행 순. 없으면 null(keeper 가 첫 행을 쓴다).
 * 접힌 행보다 펼친 행이 먼저다 — 화면 위 끝에 걸친 접힌 행은 이번 묶음에서 펼쳐지며 아래로 늘어나, 그 윗변을 지키면 읽던 행이 밀린다.
 */
function findAnchor(list: HTMLElement, view: DOMRect): Element | null {
  const rows = Array.from(list.querySelectorAll<HTMLElement>(':scope > [data-message-id]'))
  const focused = rows.find((el) => el.contains(document.activeElement))
  const highlighted = rows.find((el) => el.dataset.linkHighlight)
  const visible = (el: HTMLElement) => distanceFrom(el, view) === 0
  return (
    [focused, highlighted].find((el) => el && visible(el)) ??
    rows.find((el) => el.childElementCount > 0 && visible(el)) ??
    rows.find(visible) ??
    null
  )
}

/** 켜진 동안의 관찰자·대기열 — 효과가 만들고 다른 효과가 부른다. */
interface RowWindowController {
  /** 목록의 직계 행이 늘거나 준 만큼만 관찰 대상을 맞춘다. */
  sync: () => void
  /** 펼친 행들의 거리를 다시 판정받는다. */
  reobserve: (ids: ReadonlySet<number>) => void
}

/**
 * 메시지 목록의 접힌 행(id → 높이)을 돌려준다. enabled 가 거짓이면 늘 비어 있다.
 * @param o.rows 오래된→최신 순 전체 메시지.
 * @param o.fromStart·o.around 처음 열 때 펼칠 쪽과 그 주변을 펼칠 메시지들(미읽음 구분선·링크 대상).
 * @param o.drawnKey 아직 그리지 않은 행 수 — 바뀌면 관찰 대상을 다시 맞춘다.
 */
export function useMessageRowWindow({
  rows,
  enabled,
  fromStart,
  around,
  drawnKey,
  listRef,
  keeper,
}: {
  rows: readonly MessageResponse[]
  enabled: boolean
  fromStart: boolean
  around: readonly number[]
  drawnKey: number
  listRef: RefObject<HTMLElement | null>
  keeper: ScrollDistanceKeeper
}): ReadonlyMap<number, number> {
  const ids = useMemo(() => rows.map((m) => m.id), [rows])
  const [state, setState] = useState<MessageRowWindow>(EMPTY_MESSAGE_ROW_WINDOW)
  // 렌더 중 파생 — 효과로 미루면 새로 받은 앞 페이지가 펼친 채 한 번 그려진다. 바뀐 것이 없으면 같은 객체라 반복하지 않는다.
  const next = syncMessageRowWindow(state, ids, { active: enabled, fromStart, around })
  if (next !== state) setState(next)

  const latest = useLatestLayout({ state: next, ids, keeper })
  const controllerRef = useRef<RowWindowController | null>(null)
  // 먼 행으로 가기 요청 — 펼칠 것이 없어도 커밋이 생기게 상태로 둔다. 한 커밋에 겹치면 마지막 요청으로 간다.
  const [reveal, setReveal] = useState<{ ids: ReadonlySet<number>; onReady: () => void } | null>(null)

  // 순서 중요: 위치 되돌리기가 onReady(그 행으로 스크롤)보다 먼저 선언돼야 같은 커밋에서 먼저 돈다.
  // 재 두지 않은 커밋에서는 restore 가 아무것도 하지 않는다.
  const shownCollapsed = useRef(next.collapsed)
  useLayoutEffect(() => {
    latest.current.keeper.restore()
    // 접힌 채 초점을 받았거나(Home·End) 멈춘 포인터 아래로 온 행은 그때 잴 툴바가 없었다 — 펼쳐져 제자리에 선 지금 위 끝에 잘리는지 잰다.
    const before = shownCollapsed.current
    shownCollapsed.current = next.collapsed
    const rows = listRef.current?.querySelectorAll<HTMLElement>(':scope > :is(:focus, :hover)[data-message-id]') ?? []
    for (const row of rows) {
      const id = messageIdOf(row)
      if (before.has(id) && !next.collapsed.has(id)) flipToolbarIfClipped(row)
    }
  }, [next.collapsed, latest, listRef])
  useLayoutEffect(() => {
    if (!reveal) return
    // 펼치며 바뀐 높이를 하단 고정의 기준에 먼저 알린다 — 안 그러면 이어지는 스크롤을 「높이가 자라 밀린 것」으로 보고 바닥으로 끌어내린다.
    latest.current.keeper.resync()
    reveal.onReady()
    controllerRef.current?.reobserve(reveal.ids)
  }, [reveal, latest])

  useEffect(() => {
    const list = listRef.current
    const root = list?.closest<HTMLElement>('[data-message-scroll-area]')
    if (!enabled || !list || !root) return

    const observed = new Set<HTMLElement>()
    const toExpand = new Set<HTMLElement>()
    const toCollapse = new Set<HTMLElement>()
    // 가려고 막 펼친 행 — 다음 교차 판정 전까지 접지 않는다.
    const held = new Set<number>()
    let frame: number | null = null

    /** 한 묶음을 커밋한다 — 재기·커밋·되돌리기 사이에 사용자 스크롤이 끼지 않게 동기로. */
    const commit = (view: DOMRect, update: (s: MessageRowWindow) => MessageRowWindow) => {
      if (update(latest.current.state) === latest.current.state) return
      latest.current.keeper.save(findAnchor(list, view))
      flushSync(() => setState(update))
    }
    /** 펼칠 행을 화면에 가까운 순으로 — 이미 펼쳐졌거나 사라진 행은 버린다. */
    const expandCandidates = (view: DOMRect) => {
      const { collapsed } = latest.current.state
      for (const el of toExpand) if (!el.isConnected || !collapsed.has(messageIdOf(el))) toExpand.delete(el)
      return Array.from(toExpand, (el) => ({ el, distance: distanceFrom(el, view) })).sort((a, b) => a.distance - b.distance)
    }

    const run = () => {
      frame = null
      const view = root.getBoundingClientRect()
      // 숨겨진 컬럼(모바일에서 스레드를 연 동안)은 기하가 무너져 있다 — 다음 판정까지 손대지 않는다.
      if (view.height === 0) return
      const candidates = expandCandidates(view)
      // 보이는 행은 한 번에 다 펼치고(빈 칸이 보이지 않게), 남는 몫만 나머지에 쓴다.
      const visible = candidates.filter((c) => c.distance === 0).length
      const expanding = candidates.slice(0, Math.max(ROW_CHUNK, visible))
      const budget = ROW_CHUNK - expanding.length
      const heights = new Map<number, number>()
      const collapsing: HTMLElement[] = []
      let cut = false
      for (const el of toCollapse) {
        const id = messageIdOf(el)
        if (!el.isConnected || id < 0 || latest.current.state.collapsed.has(id)) {
          toCollapse.delete(el)
          continue
        }
        if (held.has(id) || mustStay(el, view)) continue
        const height = el.getBoundingClientRect().height
        if (height === 0) continue
        if (heights.size >= budget) {
          cut = true
          break
        }
        heights.set(id, height)
        collapsing.push(el)
        toCollapse.delete(el)
      }
      for (const { el } of expanding) toExpand.delete(el)
      commit(view, (s) => collapseRows(expandRows(s, expanding.map((c) => messageIdOf(c.el))), heights))
      for (const el of collapsing) el.dispatchEvent(new CustomEvent(MESSAGE_ROW_COLLAPSE_EVENT, { bubbles: true }))
      // 접지 않는 행만 남았으면 더 예약하지 않는다 — 다음 판정·초점 이동 때 다시 본다.
      if (cut || toExpand.size > 0) schedule()
    }
    const schedule = () => {
      if (frame === null && (toExpand.size > 0 || toCollapse.size > 0)) frame = requestAnimationFrame(run)
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const view = root.getBoundingClientRect()
        // 높이 0 인 root 의 판정(숨은 컬럼)은 거리를 뜻하지 않는다. rootBounds 는 여백(1000px)이 더해져 0 이 아닐 수 있어 root 도 잰다.
        if (view.height === 0) return
        for (const entry of entries) {
          if (!entry.rootBounds || entry.rootBounds.height === 0) continue
          const el = entry.target as HTMLElement
          held.delete(messageIdOf(el))
          const [add, remove] = entry.isIntersecting ? [toExpand, toCollapse] : [toCollapse, toExpand]
          remove.delete(el)
          add.add(el)
        }
        // 화면에 보이는 접힌 행은 프레임을 기다리지 않는다.
        const visible = expandCandidates(view).filter((c) => c.distance === 0)
        if (visible.length > 0) {
          for (const { el } of visible) toExpand.delete(el)
          commit(view, (s) => expandRows(s, visible.map((c) => messageIdOf(c.el))))
        }
        schedule()
      },
      { root, rootMargin: ROOT_MARGIN },
    )

    const onReveal = (event: Event) => {
      event.preventDefault()
      const { messageId, onReady } = (event as CustomEvent<MessageRowRevealDetail>).detail
      const revealed = new Set(rowsAround(latest.current.ids, messageId, REVEAL_RADIUS))
      for (const id of revealed) held.add(id)
      // 이 이벤트는 효과 안에서도 온다 — flushSync 를 쓰지 않고 커밋 뒤 효과에서 이어 간다.
      setState((s) => expandRows(s, revealed))
      setReveal({ ids: revealed, onReady })
    }

    controllerRef.current = {
      sync: () => {
        const current = new Set(list.querySelectorAll<HTMLElement>(':scope > [data-message-id]'))
        for (const el of observed) {
          if (current.has(el)) continue
          observer.unobserve(el)
          for (const set of [observed, toExpand, toCollapse]) set.delete(el)
        }
        for (const el of current) {
          if (observed.has(el)) continue
          observer.observe(el)
          observed.add(el)
        }
      },
      reobserve: (revealed) => {
        for (const el of observed) {
          if (!revealed.has(messageIdOf(el))) continue
          observer.unobserve(el)
          observer.observe(el)
        }
      },
    }
    list.addEventListener(MESSAGE_ROW_REVEAL_EVENT, onReveal)
    list.addEventListener('focusout', schedule)
    return () => {
      list.removeEventListener(MESSAGE_ROW_REVEAL_EVENT, onReveal)
      list.removeEventListener('focusout', schedule)
      if (frame !== null) cancelAnimationFrame(frame)
      observer.disconnect()
      controllerRef.current = null
    }
  }, [enabled, listRef, latest])

  // 위 효과보다 뒤에 선언한다 — 창이 켜지는 커밋에서 관찰자를 만든 다음 대상을 건다.
  useEffect(() => {
    controllerRef.current?.sync()
  }, [enabled, ids, drawnKey])

  return next.collapsed
}
