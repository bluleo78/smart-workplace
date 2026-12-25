// useMeasuredRowWindow — 행 높이가 제각각인 표의 창 렌더링(WP-3292 에서 구성원 목록용으로 만들고 WP-3574 에서 공용으로 꺼냄).
// 이슈·프로젝트 목록의 창 렌더링(lib/rowWindow·useRowWindow·useScrollAnchor)을 표에 잇는다. 첫 커밋부터 화면 근처 행만 그리며,
// 한 높이가 아니라 행마다 잰 높이를 쓴다. tbody 가 여럿인 표는 table 을 받아 그 안의 모든 행을 잰다.
// 사용 조건: 행에서 메뉴·창을 여는 표는 여는 단추가 초점을 받게 하거나(Safari 는 눌러도 주지 않는다) pinKey 를 불러 그 행을 고정해야 한다 —
// 아니면 창이 열린 채 행이 창 밖으로 옮겨 갈 때 함께 사라진다.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useOverflowAnchorOff } from '@/hooks/useOverflowAnchorOff'
import { useRowFocusPin } from '@/hooks/useRowFocusPin'
import { useRowWindow } from '@/hooks/useRowWindow'
import { useScrollAnchor } from '@/hooks/useScrollAnchor'
import {
  computeRowWindow,
  prefixOffsets,
  ROW_WINDOW_OVERSCAN_PX,
  ROW_WINDOW_THRESHOLD,
  type RowWindowSegment,
  windowedSegments,
} from '@/lib/rowWindow'

/** 잰 높이가 없는 상태 — 늘 같은 객체라 비울 때 다시 그리지 않는다. */
const NO_HEIGHTS: ReadonlyMap<string, number> = new Map()

/** 이미 잰 값과 이보다 작게 다르면(px) 같은 것으로 본다. */
const HEIGHT_EPSILON_PX = 0.5

/** i 번째 항목의 어림 높이. */
const estimateAt = (estimate: number | readonly number[], i: number) => (typeof estimate === 'number' ? estimate : (estimate[i] ?? 0))

/** 스크롤 내용 안에서 첫 항목이 시작하는 위치(px) — table 을 받으면 표 머리 아래 첫 tbody 가 기준이다. */
function measureHeadOffset(scrollEl: HTMLElement, bodyEl: HTMLTableElement | HTMLTableSectionElement) {
  const first = bodyEl instanceof HTMLTableElement ? (bodyEl.tBodies[0] ?? bodyEl) : bodyEl
  const top = first.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop
  return Math.max(0, Math.round(top))
}

type Options = {
  /** 화면 순서의 항목 키. */
  keys: readonly string[]
  /** 스크롤 요소 — 상태로 받아 붙는 즉시 구독이 걸린다. */
  scrollEl: HTMLElement | null
  /** 행(tr[data-index])을 담은 tbody. tbody 가 여럿인 표는 table 을 준다. */
  bodyEl: HTMLTableElement | HTMLTableSectionElement | null
  /** 안 잰 행의 어림 높이(px) — 모두 같으면 수 하나, 항목마다 다르면 keys 와 같은 순서의 배열(안정 참조). */
  estimate: number | readonly number[]
  /** 검색 조건 등 — 바뀌면 옛 스크롤 앵커를 버린다. */
  resetKey: string
  /** 초점 항목의 앞뒤로 함께 고정할 항목 수(기본 1). */
  pinNeighbors?: number
}

/** 행마다 잰 높이로 창 렌더링 조각을 계산한다. segments 가 null 이면 창이 꺼진 것(100행 이하)이라 전부 그린다. */
export function useMeasuredRowWindow({ keys, scrollEl, bodyEl, estimate, resetKey, pinNeighbors = 1 }: Options) {
  const enabled = keys.length > ROW_WINDOW_THRESHOLD
  // 행 키 → 잰 높이. 어림값과 한 번이라도 다르게 잰 행만 담는다(소수 배율의 52.6px 도 — 빠뜨리면 창 밖으로 나간 행 수만큼 오차가 쌓인다).
  // 창이 꺼진 동안에도 잰다 — 100행을 넘어 창이 켜지는 첫 커밋에 위쪽 행의 실제 높이를 알아야 보던 행이 건너뛰지 않는다.
  const [heights, setHeights] = useState(NO_HEIGHTS)
  const [headOffset, setHeadOffset] = useState(0)
  // 이번에 창이 켜진 뒤 높이를 쟀는지(꺼지면 false) — 어림 좌표로 앵커를 기록하면 잰 뒤 튀므로, 잰 뒤부터 기록한다(IssueListView 와 같다).
  const [measured, setMeasured] = useState(false)
  // 높이를 쟀을 때의 표 폭 — 폭이 바뀌면 줄바꿈이 달라져 옛 높이를 쓸 수 없다.
  const tableWidthRef = useRef(0)

  const offsets = useMemo(() => prefixOffsets(keys.map((key, i) => heights.get(key) ?? estimateAt(estimate, i))), [keys, heights, estimate])
  // 앵커용 오프셋은 스크롤 내용 좌표로 옮긴다 — 표 위의 검색 칸 등은 sticky 가 아니라 headOffset 으로 넘기면 앵커 행이 어긋난다(useProjectListWindow 와 같다).
  const anchorOffsets = useMemo(() => (headOffset === 0 ? offsets : offsets.map((o) => o + headOffset)), [offsets, headOffset])

  // 반드시 useRowWindow 앞 — 범위 계산이 보정된 scrollTop 을 읽는다.
  useScrollAnchor(scrollEl, enabled && measured, keys, anchorOffsets, 0, resetKey)
  const range = useRowWindow(scrollEl, offsets, enabled, headOffset)

  useOverflowAnchorOff(scrollEl, range !== null)
  // 초점은 창이 꺼져 있을 때도 기억한다 — 창이 켜지는 첫 커밋부터 초점 행이 고정돼야 초점이 body 로 떨어지지 않는다.
  const { focusedKey, onFocusCapture, onBlurCapture, pinKey } = useRowFocusPin(keys, true, bodyEl)

  const segments = useMemo<RowWindowSegment[] | null>(() => {
    if (!enabled) return null
    // 범위는 레이아웃 뒤에 생긴다 — 첫 커밋에 전부 그리지 않게, 재기 전에는 지금 스크롤 위치에서 창 높이만큼으로 어림한다.
    // 재기 전의 range 는 이전에 켜졌을 때의 낡은 값일 수 있어 쓰지 않는다.
    const visible = (measured && range) || computeRowWindow(offsets, (scrollEl?.scrollTop ?? 0) - headOffset, window.innerHeight, ROW_WINDOW_OVERSCAN_PX)
    const pinned = new Set<number>()
    // 초점 행은 앞·뒤 pinNeighbors 개도 고정한다 — 멀리 스크롤한 뒤 Tab·Shift+Tab 이 수백 행을 건너뛰지 않게 한다. 범위 밖 번호는 무시된다.
    const focused = focusedKey == null ? -1 : keys.indexOf(focusedKey)
    if (focused >= 0) for (let i = focused - pinNeighbors; i <= focused + pinNeighbors; i++) pinned.add(i)
    return windowedSegments(keys.length, visible, pinned)
  }, [enabled, measured, range, scrollEl, headOffset, offsets, focusedKey, keys, pinNeighbors])

  /** 그려진 행의 높이와 tbody 시작 위치를 잰다. jsdom 처럼 0 이면 어림값을 유지한다. */
  const measure = useCallback(() => {
    if (!bodyEl) return
    const width = bodyEl.closest('table')?.getBoundingClientRect().width ?? 0
    const widthChanged = tableWidthRef.current > 0 && width > 0 && Math.abs(width - tableWidthRef.current) > HEIGHT_EPSILON_PX
    if (width > 0) tableWidthRef.current = width
    // [키, 잰 높이, 어림값]
    const drawn: [string, number, number][] = []
    for (const row of bodyEl.querySelectorAll('tr[data-index]')) {
      const index = Number(row.getAttribute('data-index'))
      const key = keys[index]
      const height = row.getBoundingClientRect().height
      if (key !== undefined && height > 0) drawn.push([key, height, estimateAt(estimate, index)])
    }
    setHeights((prev) => {
      // 폭이 바뀌었으면 옛 높이를 모두 버리고 지금 그려진 행부터 다시 담는다.
      const base = widthChanged ? NO_HEIGHTS : prev
      const changed = drawn.filter(([key, height, estimated]) => {
        const known = base.get(key)
        return known === undefined ? height !== estimated : Math.abs(known - height) > HEIGHT_EPSILON_PX
      })
      // 달라진 것이 없으면 같은 객체를 돌려줘 다시 그리지 않는다 — 새 객체면 offsets 가 바뀌어 재기가 되풀이된다.
      if (changed.length === 0) return base
      return new Map([...base, ...changed.map(([key, height]) => [key, height] as const)])
    })
    setMeasured(enabled)
    if (scrollEl) setHeadOffset(measureHeadOffset(scrollEl, bodyEl))
  }, [enabled, scrollEl, bodyEl, keys, estimate])

  // 그리는 범위·행 목록·tbody(표)가 바뀔 때 잰다.
  useLayoutEffect(() => {
    // 창이 꺼지면 다음에 켜질 때 옛 range 를 쓰지 않게 표시를 되돌린다. 잰 높이는 남긴다.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 창이 꺼진 커밋에서 되돌려야 다시 켜지는 첫 렌더가 낡은 range 를 쓰지 않는다.
    if (!enabled) setMeasured(false)
    measure()
  }, [enabled, measure, segments])

  // 크기가 바뀔 때도 잰다 — 첫 커밋에서 잰 높이는 스타일·글꼴이 다 적용되기 전 값일 수 있고, 폭이 바뀌면 줄바꿈이 달라진다.
  // 표 위 줄이 접혀 높아지면 첫 tbody 시작 위치가 밀리므로 스크롤 내용의 덩이들도 함께 본다. 스크롤마다 다시 만들지 않게 위 재기와 나눈다.
  useLayoutEffect(() => {
    const table = bodyEl?.closest('table')
    if (!table || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(table)
    for (const block of scrollEl?.children ?? []) observer.observe(block)
    return () => observer.disconnect()
  }, [measure, scrollEl, bodyEl])

  return { segments, offsets, onFocusCapture, onBlurCapture, pinKey }
}
