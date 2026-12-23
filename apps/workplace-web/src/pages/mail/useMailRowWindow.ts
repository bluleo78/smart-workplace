// useMailRowWindow — 메일 목록 창 렌더링(WP-3280). 드라이브(useDriveRowWindow)와 같은 틀이되, 메일 행은 미리보기·배지·대화 펼침에 따라
// 높이가 제각각이라 행 키마다 잰 높이를 쓰고, 아직 재지 않은 행은 호출 측의 어림 높이를 쓴다.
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

import { useMailEnableAnchor, useMailRevealAnchor } from './useMailRevealAnchor'

/** 잰 높이와 그때의 어림 높이 — 보기가 바뀌어 배지가 달라지면(어림이 다르면) 옛 높이를 쓰지 않는다. */
type Measured = { height: number; estimate: number }

/** 행 높이 — 잰 적이 있고 그때와 어림이 같으면 잰 높이, 아니면 어림 높이. */
function rowOffsets(heightKeys: readonly string[], estimates: readonly number[], heights: ReadonlyMap<string, Measured>): number[] {
  return prefixOffsets(
    heightKeys.map((key, i) => {
      const seen = heights.get(key)
      return seen && seen.estimate === estimates[i] ? seen.height : estimates[i]
    }),
  )
}

type Options = {
  /** 화면 순서의 행 키(메일 id). */
  keys: readonly string[]
  /** keys 와 같은 길이의 높이 키 — 잰 높이를 이 키로 기억한다. 같은 행도 펼침처럼 높이가 다른 모양이면 다른 키를 준다. */
  heightKeys: readonly string[]
  /** keys 와 같은 길이의 어림 높이(px). */
  estimates: readonly number[]
  /** 스크롤 요소 — 상태로 받아 붙는 즉시 구독이 걸린다. */
  scrollEl: HTMLElement | null
  /** 목록(role=list) — 직계 자식 `[data-index]` 가 행이며, data-index 는 keys 의 인덱스다. */
  listEl: HTMLElement | null
  /** 범위 밖이어도 늘 그릴 행. 초점 행과 그 앞·뒤 행은 이 훅이 더한다. */
  pinnedKeys: readonly string[]
  /** 바뀌면(다른 메일함·검색) 옛 스크롤 앵커를 버린다. */
  resetKey: string
}

/** 메일 목록의 창 렌더링 조각을 계산한다. segments 가 null 이면 창이 꺼진 것(100행 이하)이라 전부 그린다. */
export function useMailRowWindow({ keys, heightKeys, estimates, scrollEl, listEl, pinnedKeys, resetKey }: Options) {
  const enabled = keys.length > ROW_WINDOW_THRESHOLD
  // 높이 키별 잰 높이 — 원본은 ref(감시 콜백이 최신 값과 견준다), 바뀐 값이 있을 때만 새 Map 을 상태에 올린다.
  const heightsRef = useRef<ReadonlyMap<string, Measured>>(new Map())
  const [heights, setHeights] = useState<ReadonlyMap<string, Measured>>(() => new Map())
  const [headOffset, setHeadOffset] = useState(0)
  // 한 번 재 본 뒤부터 앵커를 기록한다 — 어림 좌표로 기록하면 잰 뒤 튄다(useDriveRowWindow 와 같다).
  const [measured, setMeasured] = useState(false)

  const offsets = useMemo(() => rowOffsets(heightKeys, estimates, heights), [heightKeys, estimates, heights])
  // 앵커용 오프셋은 스크롤 내용 좌표로 옮긴다 — 목록 위 배너는 sticky 가 아니라 headOffset 으로 넘기면 앵커 행이 어긋난다.
  const anchorOffsets = useMemo(() => (headOffset === 0 ? offsets : offsets.map((o) => o + headOffset)), [offsets, headOffset])

  // 목록 시작 위치는 렌더마다 다시 잰다 — 위에 배너가 생기는 것은 크기 감시로 알 수 없다. 숨은 동안은 잴 수 없어 둔다.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 의존성 없이 렌더마다 돈다(위 주석).
  useLayoutEffect(() => {
    if (!enabled || !scrollEl || !listEl || scrollEl.clientHeight === 0) return
    const top = listEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop
    setHeadOffset(Math.max(0, Math.round(top)))
  })

  const latestOffsets = useCallback(() => rowOffsets(heightKeys, estimates, heightsRef.current), [heightKeys, estimates])
  // 창이 꺼진 동안 보던 행은 켜지는 커밋에서 맞춘다(useScrollAnchor 는 꺼진 동안 앵커를 두지 않는다).
  useMailEnableAnchor({
    scrollEl,
    enabled,
    measured,
    keys,
    offsets: anchorOffsets,
    headOffset,
    latestOffsets,
    resetKey,
  })
  // 숨은 동안 바뀐 목록은 다시 보일 때 맞춘다(useScrollAnchor 는 숨으면 앵커를 잃는다).
  useMailRevealAnchor(scrollEl, enabled && measured, keys, anchorOffsets, resetKey)
  // 반드시 useRowWindow 앞 — 범위 계산이 보정된 scrollTop 을 읽는다.
  useScrollAnchor(scrollEl, enabled && measured, keys, anchorOffsets, 0, resetKey)
  const range = useRowWindow(scrollEl, offsets, enabled, headOffset)

  // 행 요소 → 높이 키·어림 높이. 커밋 시점의 값으로 잡아, 감시 콜백이 뒤늦게 와도 그 요소의 행에 기록한다.
  const rowOfRef = useRef(new WeakMap<Element, { key: string; estimate: number }>())
  const watchRef = useRef<{ observer: ResizeObserver; rows: Set<Element> } | null>(null)

  /** 행들을 재어 달라진 높이를 ref 에 담는다. 0(숨김·레이아웃 없음)은 무시한다. */
  const record = useCallback((rows: Iterable<Element>) => {
    let next: Map<string, Measured> | null = null
    for (const row of rows) {
      const of = rowOfRef.current.get(row)
      const height = row.getBoundingClientRect().height
      if (!of || height <= 0) continue
      const seen = (next ?? heightsRef.current).get(of.key)
      if (seen?.height === height && seen.estimate === of.estimate) continue
      next ??= new Map(heightsRef.current)
      next.set(of.key, { height, estimate: of.estimate })
    }
    if (next) heightsRef.current = next
  }, [])

  // 감시자는 하나 — 대화 펼침·글꼴 적용처럼 이 훅의 커밋 없이 바뀌는 행 높이를 잡는다. 아래 effect 보다 먼저 선언한다.
  // 창이 꺼진 동안에도 둔다: 그때 높이를 기억해 두어야 100행을 넘는 순간 화면 위 행이 어림 높이로 바뀌어 튀지 않는다.
  useLayoutEffect(() => {
    if (!listEl || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      record(entries.map((e) => e.target))
      // 꺼진 동안은 기억만 한다 — 상태에 올리면 작은 목록이 한 번 더 그려진다.
      if (enabled) setHeights(heightsRef.current)
    })
    watchRef.current = { observer, rows: new Set() }
    return () => {
      observer.disconnect()
      watchRef.current = null
    }
  }, [enabled, listEl, record])

  // 커밋마다 감시 대상을 맞추고, 창이 켜졌으면 그려진 행을 바로 잰다.
  // 꺼진 동안은 행에 data-index 가 없어 직계 자식 순서를 keys 에 맞추고, 강제 레이아웃이 없게 감시자로만 잰다.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 의존성 없이 렌더마다 돈다(위 주석).
  useLayoutEffect(() => {
    if (!listEl) return
    // 꺼진 동안 자식 수가 키 수와 다르면 순서를 믿을 수 없어 건너뛴다.
    const found = enabled ? listEl.querySelectorAll(':scope > [data-index]') : listEl.children.length === keys.length ? listEl.children : []
    const rows = new Set<Element>(found)
    let position = 0
    for (const row of rows) {
      const i = enabled ? Number(row.getAttribute('data-index')) : position++
      if (heightKeys[i] !== undefined) rowOfRef.current.set(row, { key: heightKeys[i], estimate: estimates[i] })
    }
    const watch = watchRef.current
    if (watch) {
      for (const row of watch.rows) if (!rows.has(row)) watch.observer.unobserve(row)
      // 이미 감시 중인 요소를 다시 observe 하면 알림이 또 오므로 새 요소만 건다.
      for (const row of rows) if (!watch.rows.has(row)) watch.observer.observe(row)
      watch.rows = rows
    }
    if (!enabled) {
      if (measured) setMeasured(false)
      return
    }
    record(rows)
    // 꺼진 동안 기억한 높이도 여기서 올라간다 — 켜지는 커밋이 화면에 나가기 전에 잰 높이로 다시 그려진다.
    setHeights(heightsRef.current)
    if (!measured) setMeasured(true)
  })

  useOverflowAnchorOff(scrollEl, range !== null)
  const { focusedKey, onFocusCapture, onBlurCapture } = useRowFocusPin(keys, enabled, listEl)

  const segments = useMemo<RowWindowSegment[] | null>(() => {
    if (!enabled) return null
    // range 가 없으면(첫 커밋·목록이 숨어 clientHeight 0) 전부 그리지 않고 지금 스크롤 위치에서 창 높이만큼으로 어림한다.
    // 재기 전의 range 는 이전에 켜졌을 때의 낡은 값일 수 있어 쓰지 않는다(useDriveRowWindow 와 같다).
    const visible = (measured && range) || computeRowWindow(offsets, scrollEl?.scrollTop ?? 0, window.innerHeight, ROW_WINDOW_OVERSCAN_PX)
    const wanted = new Set(pinnedKeys)
    if (focusedKey != null) wanted.add(focusedKey)
    const pinned = new Set<number>()
    if (wanted.size > 0) {
      keys.forEach((key, i) => {
        if (wanted.has(key)) pinned.add(i)
        // 초점 행은 앞·뒤 행도 고정한다 — 멀리 스크롤한 뒤 Tab·Shift+Tab 이 수백 행을 건너뛰지 않게 한다. 범위 밖 번호는 무시된다.
        if (key === focusedKey) pinned.add(i - 1).add(i + 1)
      })
    }
    return windowedSegments(keys.length, visible, pinned)
  }, [enabled, measured, range, scrollEl, offsets, pinnedKeys, focusedKey, keys])

  return { segments, offsets, onFocusCapture, onBlurCapture }
}
