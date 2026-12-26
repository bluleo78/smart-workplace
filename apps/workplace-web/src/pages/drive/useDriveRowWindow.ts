// useDriveRowWindow — 드라이브 폴더 목록 창 렌더링(WP-3278). 이슈·프로젝트 목록의 창 렌더링(lib/rowWindow·useRowWindow·useScrollAnchor)을
// 드라이브에 잇는다. 휴지통 목록(DriveTrashList, WP-3676)도 쓴다. 파일 1,000건에서 모든 행을 한 번에 그려 첫 렌더가 1초 가까이 막히던 것을, 첫 커밋부터 화면 근처 행만 그린다.
import { useLayoutEffect, useMemo, useState } from 'react'

import { useOverflowAnchorOff } from '@/hooks/useOverflowAnchorOff'
import { useRowFocusPin } from '@/hooks/useRowFocusPin'
import { useRowWindow } from '@/hooks/useRowWindow'
import { useScrollAnchor } from '@/hooks/useScrollAnchor'
import { useScrollTopWhenSettled } from '@/hooks/useScrollTopWhenSettled'
import {
  computeRowWindow,
  prefixOffsets,
  ROW_WINDOW_OVERSCAN_PX,
  ROW_WINDOW_THRESHOLD,
  type RowWindowSegment,
  windowedSegments,
} from '@/lib/rowWindow'

/** 폴더 목록 행의 기본 높이(px) — 실제로 재기 전(첫 커밋·jsdom)에 쓴다. 내용 + py-2 + divide-y 1px 이며 폴더·파일이 같다. */
const DEFAULT_ROW_H_DESKTOP = 49
const DEFAULT_ROW_H_MOBILE = 57

type Options = {
  /** 화면 순서의 행 키(폴더 목록 `folder-<id>`·`file-<id>`, 휴지통 `trash-<종류>-<id>`). */
  keys: readonly string[]
  /** 스크롤 요소 — 상태로 받아 붙는 즉시 구독이 걸린다. */
  scrollEl: HTMLElement | null
  /** 목록(ul) — 스크롤 내용 안 시작 위치와 행 높이를 잰다. */
  listEl: HTMLElement | null
  isMobile: boolean
  /** 범위 밖이어도 늘 그릴 행(도착 강조·끌기). 초점 행과 그 앞·뒤 행은 이 훅이 더한다. */
  pinnedKeys: readonly string[]
  /** 지금 보는 위치(`공간:폴더`, 휴지통은 `공간:trash`) — 바뀌고 새 목록이 그려지면 맨 위로 간다(WP-3293). */
  location: string
  /** 새 위치의 행이 아직 안 그려졌는가 — 그동안은 앞 목록의 스크롤을 움직이지 않는다. */
  refreshing: boolean
  /** 재기 전에 쓸 행 높이(px) — 폴더 목록과 행 높이가 다른 목록만 준다. 어긋나면 창이 켜지는 순간 보던 행이 떨어져 초점을 잃는다. */
  estimatedRowH?: number
}

/** 드라이브 목록의 창 렌더링 조각을 계산한다. segments 가 null 이면 창이 꺼진 것(100행 이하)이라 전부 그린다. */
export function useDriveRowWindow({ keys, scrollEl, listEl, isMobile, pinnedKeys, location, refreshing, estimatedRowH }: Options) {
  // 다른 폴더·공간의 목록은 맨 위부터(WP-3293). 아래 레이아웃 효과들이 올라간 scrollTop 을 읽도록 가장 먼저 부르고,
  // 창이 꺼진 100행 이하 폴더도 스크롤되므로 늘 부른다.
  const topKey = useScrollTopWhenSettled(scrollEl, location, refreshing, { pendingOnMount: true })
  const enabled = keys.length > ROW_WINDOW_THRESHOLD
  // 잰 행 높이는 잰 화면 종류(모바일 여부)와 함께 둔다 — 전환 직후 다른 폭에서 잰 값을 쓰지 않는다.
  const [measuredRow, setMeasuredRow] = useState<{ mobile: boolean; h: number } | null>(null)
  const [headOffset, setHeadOffset] = useState(0)
  // 높이를 실제로 재 봤는지 — 기본 높이 좌표로 앵커를 기록하면 잰 뒤 튀므로, 잰 뒤부터 기록한다(IssueListView 와 같다).
  const [measured, setMeasured] = useState(false)
  const defaultRowH = estimatedRowH ?? (isMobile ? DEFAULT_ROW_H_MOBILE : DEFAULT_ROW_H_DESKTOP)
  const rowH = measuredRow && measuredRow.mobile === isMobile ? measuredRow.h : defaultRowH

  const offsets = useMemo(() => prefixOffsets(new Array<number>(keys.length).fill(rowH)), [keys.length, rowH])
  // 앵커용 오프셋은 스크롤 내용 좌표로 옮긴다 — 목록 위 막대·배너는 sticky 가 아니라 headOffset 으로 넘기면 앵커 행이 어긋난다(useProjectListWindow 와 같다).
  const anchorOffsets = useMemo(() => (headOffset === 0 ? offsets : offsets.map((o) => o + headOffset)), [offsets, headOffset])

  // 목록 시작 위치는 렌더마다 다시 잰다 — 위에 선택 막대·배너가 생기는 것은 크기 감시로 알 수 없다. 같은 값이면 다시 그리지 않는다.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 의존성 없이 렌더마다 돈다(위 주석).
  useLayoutEffect(() => {
    if (!enabled || !scrollEl || !listEl) return
    const top = listEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop
    setHeadOffset(Math.max(0, Math.round(top)))
  })

  // 반드시 useRowWindow 앞 — 범위 계산이 보정된 scrollTop 을 읽는다.
  useScrollAnchor(scrollEl, enabled && measured, keys, anchorOffsets, 0, topKey)
  const range = useRowWindow(scrollEl, offsets, enabled, headOffset, topKey)

  // 행 높이 재기 — 범위가 바뀌면 지금 그려진 첫 행으로 다시 재고 감시도 옮긴다. jsdom 처럼 0 이면 기본값을 유지한다.
  useLayoutEffect(() => {
    if (!enabled || !listEl) {
      setMeasured(false)
      return
    }
    const rowEl = listEl.querySelector('li[data-index]')
    const measure = () => {
      const h = rowEl?.getBoundingClientRect().height ?? 0
      if (h > 0) setMeasuredRow((prev) => (prev && prev.mobile === isMobile && prev.h === h ? prev : { mobile: isMobile, h }))
      setMeasured(true)
    }
    measure()
    // 첫 커밋에서 잰 높이는 스타일·글꼴이 다 적용되기 전 값일 수 있다.
    if (!rowEl || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(rowEl)
    return () => observer.disconnect()
  }, [enabled, listEl, isMobile, range])

  useOverflowAnchorOff(scrollEl, range !== null)
  const { focusedKey, onFocusCapture, onBlurCapture } = useRowFocusPin(keys, enabled, listEl)

  const segments = useMemo<RowWindowSegment[] | null>(() => {
    if (!enabled) return null
    // 범위는 레이아웃 뒤에 생긴다 — 첫 커밋에 전부 그리지 않게, 재기 전에는 지금 스크롤 위치에서 창 높이만큼으로 어림한다.
    // 재기 전의 range 는 이전에 켜졌을 때의 낡은 값일 수 있어 쓰지 않는다. 맨 위로 어림하면 100→101행으로 켜질 때 보던 행이 떨어졌다 다시 붙는다.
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
