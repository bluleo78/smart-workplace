// 일정 끌어 옮기기(WP-1328) 제스처 훅 — 월 보기 칸·주/일 보기 종일 줄·시간 그리드가 함께 쓴다.
// 시간 구간 끌어 만들기(TimeGrid, WP-949)와 같은 생 포인터 이벤트 방식이다: 마우스·펜만, 4px 넘게 움직여야 끌기로 보고
// 그때 포인터를 붙잡는다(움직임·놓기는 window 에서 받아, 잡은 칩이 끄는 동안 언마운트돼도 이어진다)(누르자마자 붙잡으면 움직이지 않은 클릭이 흔들린다). 놓을 자리는 포인터 아래 요소의 data-move-day 로 찾는다.
import { parse } from 'date-fns'
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react'

import { DRAG_THRESHOLD_PX } from '@/lib/calendar'
import { type MovedRange, moveTimedInGrid, moveToDay, type ResizeEdge, resizeTimedInGrid } from '@/lib/calendarMove'
import { swallowNextClick } from '@/lib/swallowNextClick'
import type { CalendarEvent } from '@/types/calendar'

// 끌기를 마친 뒤 그 제스처의 click 을 막아 두는 시간(ms) — click 이 오지 않은 채 남은 막음이 한참 뒤의 클릭(새 일정 만들기 등)을 삼키지 않게.
const SUPPRESS_CLICK_MS = 600

/**
 * 끄는 방식 — day: 날짜 칸 사이(월 보기 칸·종일 줄), grid: 시간 그리드 열 사이(날짜 + 30분 칸).
 * 놓을 자리 요소는 `data-move-day="yyyy-MM-dd"` 와 `data-move-kind` 를 단다 — 같은 방식의 자리에만 놓인다(종일 ↔ 타임드 바꾸지 않음).
 */
export type MoveKind = 'day' | 'grid'

/** 끄는 중 화면에 그릴 미리보기 — 어떤 일정이 어디로(range, 제자리면 null) 갈지. */
export interface MovePreview {
  event: CalendarEvent
  range: MovedRange | null
}

interface MoveDrag {
  event: CalendarEvent
  kind: MoveKind
  fromDay: Date
  /** 누른 요소·포인터 — 끌기가 시작될 때 포인터를 붙잡는 데 쓴다(요소가 언마운트돼도 window 리스너가 이어 받는다). */
  el: HTMLElement
  pointerId: number
  startX: number
  startY: number
  /** 누른 점의 y — 잡은 열 맨 위 기준(px). 열마다 같은 높이라 놓은 열의 y 와 빼면 옮긴 거리다(스크롤해도 맞다). */
  startColumnY: number
  moved: boolean
  range: MovedRange | null
  /** Esc 로 취소한 끌기 — 리스너는 포인터를 놓을 때까지 두고, 움직임은 무시하며 놓으면 저장 없이 정리하고 click 만 삼킨다. */
  cancelled?: boolean
  /** 테두리 늘이기(WP-1518) — 일정 블록 위·아래 손잡이에서 눌렀을 때만. 있으면 옮기지 않고 그 쪽 시각만 바꾼다. */
  resize?: ResizeEdge
}

/** 포인터 아래 놓을 자리 요소 — 미리보기는 pointer-events-none 이라 걸리지 않는다. jsdom 엔 elementFromPoint 가 없을 수 있다. */
function dropTargetAt(x: number, y: number, kind: MoveKind): HTMLElement | null {
  // 종일 줄 막대 겹층(WP-3024, data-move-overlay)이 칸 위에 얹혀 맨 위 요소가 막대일 수 있어, 겹층 안 요소만 건너뛴 맨 위 요소로 판정한다
  // (팝오버 등 다른 덮개 아래 칸까지 뚫고 찾지 않게). jsdom 등 elementsFromPoint 가 없으면 맨 위 요소 하나로 찾는다.
  // 맨 위 요소가 겹층 밖이면 그대로 쓰고(대부분의 이동), 겹층 안일 때만 elementsFromPoint 로 아래를 뚫어 본다 — 매 이동의 비용을 줄인다.
  const top = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null
  const hit =
    top && !top.closest('[data-move-overlay]')
      ? top
      : typeof document.elementsFromPoint === 'function'
        ? document.elementsFromPoint(x, y).find((h) => !h.closest('[data-move-overlay]'))
        : top
  const el = hit?.closest<HTMLElement>('[data-move-day]') ?? null
  return el && el.dataset.moveKind === kind ? el : null
}

/** 누른 요소가 든 늘이기 손잡이의 테두리(data-resize-edge) — 손잡이 밖이거나 모르는 값이면 undefined(옮기기). */
function resizeEdgeAt(target: HTMLElement): ResizeEdge | undefined {
  const value = target.closest<HTMLElement>('[data-resize-edge]')?.dataset.resizeEdge
  return value === 'start' || value === 'end' ? value : undefined
}

/** data-move-day 값(yyyy-MM-dd) → 로컬 자정 Date */
function parseMoveDay(value: string): Date {
  return parse(value, 'yyyy-MM-dd', new Date())
}

/**
 * 일정 칩·블록에 붙일 끌기 처리기와 미리보기 상태를 돌려준다.
 * - bind(event, fromDay, kind): 그 일정 버튼에 펼쳐 넣을 포인터 처리기. 옮길 수 없는 일정(canMove=false)·터치·오른쪽 버튼은 끌지 않는다.
 * - consumeClick(): 끌기를 마친 같은 제스처의 click 이면 true(한 번만) — 버튼·칸 onClick 이 먼저 불러 일정 열기·새 일정을 막는다.
 * - preview: 끄는 중이면 일정과 놓일 범위 — 뷰가 놓일 자리에 반투명 사본을 그리고 원래 자리는 흐리게 둔다.
 */
export function useEventMoveDrag({
  onMoveEvent,
  canMoveEvent,
}: {
  onMoveEvent?: (event: CalendarEvent, range: MovedRange) => void
  canMoveEvent?: (event: CalendarEvent) => boolean
}) {
  // setPreview 는 setDrag 로만 부른다 — 직접 부르면 previewRef 와 화면 상태가 어긋나 아래 건너뛰기가 틀린다.
  const [preview, setPreview] = useState<MovePreview | null>(null)
  // 처리기는 ref 의 최신 값을 읽는다 — 빠르게 끌면 다시 그리기 전에 pointerup 이 온다(만들기 끌기와 같은 이유).
  const dragRef = useRef<MoveDrag | null>(null)
  // 미리보기의 마지막 값 — setState 값이 그대로면 dispatch 를 아예 부르지 않는다(아래 setDrag 참조).
  const previewRef = useRef<MovePreview | null>(null)
  // 끌기를 마친 시각 — 그 직후(SUPPRESS_CLICK_MS 안) 같은 제스처의 click 이 일정을 열거나 새 일정을 만들지 않게 막는다. 0 이면 막지 않는다.
  const suppressClickRef = useRef(0)

  const setDrag = (next: MoveDrag | null) => {
    dragRef.current = next
    const nextPreview = next?.moved && !next.cancelled ? { event: next.event, range: next.range } : null
    // 미리보기가 그대로면(칩을 누르고 뗀 정도의 무시 가능한 호출) dispatch 를 건너뛴다 — React 은 값이 변하지
    // 않는 setState 를 조기 반환(eager bail)하면서도 Sync 레인 업데이트를 훅 큐에 남기고, 그 직후 열리는
    // 일정 창의 전환(startTransition) 렌더는 그 레인을 건너뛰어 월 보기를 한 번 더 그리게 만들었다(WP-2799).
    if (previewRef.current === nextPreview) return
    previewRef.current = nextPreview
    setPreview(nextPreview)
  }

  const consumeClick = () => {
    const at = suppressClickRef.current
    suppressClickRef.current = 0
    return at !== 0 && Date.now() - at < SUPPRESS_CLICK_MS
  }

  // 끄는 중 Esc — 끌기를 취소한다: window 리스너를 떼고 dragRef 를 비워 이후 엉뚱한 pointerup 이 저장·막음을 걸지 않게 한다.
  // 미리보기가 있을 때만 듣는다.
  const dragging = preview != null
  useEffect(() => {
    if (!dragging) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !dragRef.current) return
      ev.preventDefault()
      // 리스너는 그대로 두고 취소 표시만 한다 — 이 포인터를 놓을 때(handleUp)에만 click 을 삼켜 다른 포인터·한참 뒤 클릭은 건드리지 않는다.
      setDrag({ ...dragRef.current, cancelled: true })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dragging])

  // 최신 콜백 — window 리스너는 끌기를 시작한 렌더의 클로저에 묶이므로, 놓는 순간의 저장 콜백을 ref 로 읽는다.
  const onMoveEventRef = useRef(onMoveEvent)
  useEffect(() => {
    onMoveEventRef.current = onMoveEvent
  })
  // 끌기 동안 window 에 건 리스너를 떼는 함수 — 끌기마다 하나만 있다.
  const detachRef = useRef<(() => void) | null>(null)
  // 훅이 사라질 때(화면 전환 등) 남은 window 리스너를 떼어 새지 않게 한다.
  useEffect(
    () => () => {
      detachRef.current?.()
    },
    [],
  )

  /** 포인터 움직임 — 잡은 요소가 아니라 window 가 받는다(칩이 미리보기 때문에 언마운트돼도 끌기가 이어지게). */
  const handleMove = (ev: PointerEvent) => {
    const drag = dragRef.current
    // 끌기를 시작한 포인터의 이벤트만 받는다 — 다른 포인터(멀티 포인터)가 끌기를 옮기거나 끝내지 않게.
    if (!drag || ev.pointerId !== drag.pointerId) return
    // 단추를 누르고 있지 않은데 끌기가 남아 있으면(창 밖에서 놓아 pointerup 을 못 받음) 버린다 — 그냥 지나가는 포인터가 끌기를 잇지 않게.
    if (ev.buttons === 0) {
      detachRef.current?.()
      setDrag(null)
      return
    }
    // Esc 로 취소한 끌기는 움직임을 무시한다(놓을 때까지 리스너만 남는다).
    if (drag.cancelled) return
    // 늘이기는 손잡이를 따라 세로로만 끈다 — 가로 흔들림이 끌기로 번져 클릭을 삼키지 않게 세로 거리만 문턱과 비교한다.
    const moved =
      drag.moved ||
      Math.abs(ev.clientY - drag.startY) >= DRAG_THRESHOLD_PX ||
      (!drag.resize && Math.abs(ev.clientX - drag.startX) >= DRAG_THRESHOLD_PX)
    if (!moved) return
    // 끌기가 시작되면 포인터를 잡은 버튼에 붙잡는다 — 칸 밖으로 끌어도 계속 받고, 놓은 뒤 click 도 이 버튼으로 온다.
    // 늘이기는 누를 때 이미 붙잡았다. 이미 언마운트된 요소면 붙잡지 못해도 window 리스너가 이어 받는다.
    if (!drag.moved && !drag.resize) {
      try {
        drag.el.setPointerCapture?.(drag.pointerId)
      } catch {
        // 요소가 문서에서 빠졌으면 붙잡기를 건너뛴다.
      }
    }
    let range = drag.range
    if (drag.resize) {
      // 늘이기는 놓을 자리를 찾지 않고 누른 뒤 세로로 끈 거리만으로 범위를 계산한다(잡은 날 열 안에서만).
      range = resizeTimedInGrid(drag.event, drag.resize, drag.fromDay, ev.clientY - drag.startY)
    } else {
      const target = dropTargetAt(ev.clientX, ev.clientY, drag.kind)
      // 놓을 자리 밖(그리드 밖·다른 방식의 칸)이면 마지막으로 가리킨 자리를 그대로 둔다.
      if (target?.dataset.moveDay) {
        const toDay = parseMoveDay(target.dataset.moveDay)
        range =
          drag.kind === 'grid'
            ? moveTimedInGrid(
                drag.event,
                drag.fromDay,
                toDay,
                ev.clientY - target.getBoundingClientRect().top - drag.startColumnY,
              )
            : moveToDay(drag.event, drag.fromDay, toDay)
      }
    }
    // 놓일 범위가 그대로면(같은 칸 안에서 움직임) 다시 그리지 않는다 — 월 보기 42칸을 포인터가 움직일 때마다 다시 계산하지 않게.
    if (drag.moved && range?.startsAt === drag.range?.startsAt && range?.endsAt === drag.range?.endsAt) return
    setDrag({ ...drag, moved: true, range })
  }

  /** 포인터를 놓음 — 움직였고 놓일 범위가 있으면 저장한다. */
  const handleUp = (ev: PointerEvent) => {
    const drag = dragRef.current
    if (!drag || ev.pointerId !== drag.pointerId) return
    detachRef.current?.()
    setDrag(null)
    // Esc 로 취소한 끌기 — 저장 없이 이 포인터의 click 만 삼킨다.
    if (drag.cancelled) {
      swallowNextClick()
      return
    }
    if (!drag.moved) return // 움직이지 않았으면 click 이 일정을 연다.
    suppressClickRef.current = Date.now()
    // 잡은 요소가 사라져 click 이 조상에 떨어져도 막는다(다음 pointerdown 이 suppressClickRef 를 초기화하니 남아도 무해).
    swallowNextClick()
    // 제자리(range=null)는 저장하지 않는다.
    if (drag.range) onMoveEventRef.current?.(drag.event, drag.range)
  }

  /** 시스템이 포인터를 가져감(pointercancel) — 저장 없이 끌기만 버린다. */
  const handleCancel = (ev: PointerEvent) => {
    if (dragRef.current && ev.pointerId !== dragRef.current.pointerId) return
    detachRef.current?.()
    setDrag(null)
  }

  const bind = (event: CalendarEvent, fromDay: Date, kind: MoveKind) => ({
    // 눌렀을 때만 요소에 건다 — 움직임·놓기는 끌기가 시작될 때 window 에 걸어 잡은 요소가 사라져도 이어진다(요소에 따로 걸지 않아 이중 처리가 없다).
    onPointerDown: (ev: ReactPointerEvent<HTMLElement>) => {
      // 새 제스처마다 막음을 푼다 — 붙잡은 끌기 뒤엔 click 이 오지 않을 수도 있어 남은 막음이 다음 클릭을 삼키지 않게.
      suppressClickRef.current = 0
      // 터치는 스크롤과 겹쳐 끌지 않는다(만들기 끌기와 같은 이유). 오른쪽 버튼·옮길 수 없는 일정도.
      if (!onMoveEvent || ev.pointerType === 'touch' || ev.button !== 0) return
      if (canMoveEvent && !canMoveEvent(event)) return
      const column = ev.currentTarget.closest<HTMLElement>('[data-move-day]')
      const top = column?.getBoundingClientRect().top ?? 0
      // 시간 그리드 일정 안의 손잡이(data-resize-edge)에서 눌렀으면 옮기기 대신 그 쪽 테두리를 늘인다.
      const resize = kind === 'grid' ? resizeEdgeAt(ev.target as HTMLElement) : undefined
      // 손잡이는 6px 띠라 첫 움직임에 곧바로 블록 밖으로 나간다 — 누르는 즉시 포인터를 붙잡아 끄는 내내 이 버튼이 이벤트를 받게 한다.
      if (resize) ev.currentTarget.setPointerCapture?.(ev.pointerId)
      // 앞 끌기의 리스너가 남아 있으면 먼저 뗀다.
      detachRef.current?.()
      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', handleUp)
      window.addEventListener('pointercancel', handleCancel)
      detachRef.current = () => {
        window.removeEventListener('pointermove', handleMove)
        window.removeEventListener('pointerup', handleUp)
        window.removeEventListener('pointercancel', handleCancel)
        detachRef.current = null
      }
      setDrag({
        event,
        kind,
        resize,
        fromDay,
        el: ev.currentTarget,
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        startColumnY: ev.clientY - top,
        moved: false,
        range: null,
      })
    },
  })

  return { bind, consumeClick, preview }
}

/** 미리보기 대상인 일정인가 — 반복 회차는 회차 날짜까지 같아야 같은 칩이다(원래 자리를 흐리게 그릴 때). */
export function isMovingEvent(preview: MovePreview | null, e: CalendarEvent): boolean {
  return preview != null && preview.event.id === e.id && (preview.event.occurrenceDate ?? null) === (e.occurrenceDate ?? null)
}
