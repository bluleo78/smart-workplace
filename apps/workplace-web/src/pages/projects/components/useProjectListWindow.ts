// useProjectListWindow — 프로젝트 목록 창 렌더링(WP-2881). 이슈 목록이 쓰는 창 렌더링(WP-2241: lib/rowWindow·useRowWindow·useScrollAnchor)을
// 프로젝트 목록에 잇는다. 521건에서 정렬·즐겨찾기 토글이 전체 행을 다시 맞추느라 메인 스레드를 막던 것을, 화면 근처 행만 그려 일의 크기를 묶는다.
// 행은 문서 흐름 그대로 두고 생략한 구간만 같은 높이의 spacer 로 대신한다(이슈 목록과 같은 방식).
import type { FocusEvent, RefObject } from 'react'
import { useCallback, useLayoutEffect, useMemo, useState } from 'react'

import { useResetOnChange } from '@/hooks/useResetOnChange'
import { useRowWindow } from '@/hooks/useRowWindow'
import { useScrollAnchor } from '@/hooks/useScrollAnchor'
import { prefixOffsets, ROW_WINDOW_THRESHOLD, type RowWindowSegment, windowedSegments } from '@/lib/rowWindow'
import type { ProjectResponse } from '@/types/project'

/** 평탄화한 목록 항목 — 머리글 두 종류와 행. `pos` 는 머리글을 뺀 1부터의 행 순번(aria-posinset). */
export type ProjectListItem =
  | { kind: 'favHeader' }
  | { kind: 'allHeader' }
  | { kind: 'row'; project: ProjectResponse; fav: boolean; pos: number }

/** 항목 키 — 정렬·즐겨찾기로 순서가 바뀌어도 같은 프로젝트·머리글은 같은 키라 스크롤 앵커·초점 고정이 따라간다. */
export function projectListItemKey(item: ProjectListItem): string {
  if (item.kind === 'row') return `row:${item.project.id}`
  return item.kind === 'favHeader' ? 'fav-header' : 'all-header'
}

/** 행·머리글 기본 높이(px) — 실제로 재기 전(첫 커밋·jsdom)에 쓴다. 데스크톱 61·모바일 64 는 행의 content-visibility 자리 높이와 같다.
 *  머리글 24 는 ProjectGroupHeader(pt-2 8px + text-xs 줄 16px)의 실제 높이 — 머리글이 창 밖이라 아직 못 쟀을 때도 offset 이 어긋나지 않게 맞춘다. */
const DEFAULT_ROW_H_DESKTOP = 61
const DEFAULT_ROW_H_MOBILE = 64
const DEFAULT_HEADER_H = 24

/** 그룹 머리글(「★ 즐겨찾기」·「전체」)에 다는 표지 — 둘 중 그려진 것으로 머리글 높이를 잰다. */
export const PROJECT_GROUP_HEADER_ATTR = 'data-project-group-header'

type Options = {
  items: ProjectListItem[]
  /** 머리글을 뺀 행 수 — ROW_WINDOW_THRESHOLD 를 넘을 때만 창 렌더링을 켠다. */
  rowCount: number
  /** 스크롤 요소(Page.Body 바깥 div) — 상태로 받아 붙는 즉시 구독이 다시 걸린다. */
  scrollEl: HTMLDivElement | null
  /** 목록 컨테이너(role="list") — 행·머리글 높이를 이 안에서 잰다. 상태로 받아 목록이 다시 붙으면(오류 → 다시 시도) 다시 잰다. */
  listEl: HTMLDivElement | null
  /** 정렬 머리 줄 — 그 아랫면이 항목 영역의 시작(스크롤 내용 안 목록 위치)이다. */
  headRef: RefObject<HTMLDivElement | null>
  isMobile: boolean
  /** 바뀌면 옛 스크롤 앵커를 버린다 — 정렬 전환처럼 순서가 통째로 바뀌면 보던 행을 쫓지 않고 스크롤 위치를 그대로 둔다. */
  resetKey: string
}

type Result = {
  /** 창 렌더링이 켜졌으면 그릴 조각(행·spacer — 범위 전에는 전부), 아니면 null(작은 목록 — 감싸개 없이 전부 그린다). */
  segments: RowWindowSegment[] | null
  /** 창 렌더링이 켜졌는지(행 수 기준) — 초점 추적 핸들러를 달지 정한다. */
  windowEnabled: boolean
  /** 그리는 범위가 계산됐는지 — 범위 전 첫 렌더는 조각이 있어도 전부 그리므로, 행의 렌더 건너뛰기(content-visibility)를 끄거나
   *  aria-setsize·posinset 을 붙이는 것은 이것으로 정한다(WP-2881 리뷰 — 범위 전에 끄면 큰 목록 전체가 건너뛰기 없이 그려진다). */
  ranged: boolean
  /** spacer 높이 계산용 누적 오프셋(항목 영역 기준). */
  offsets: readonly number[]
  onFocusCapture: (e: FocusEvent<HTMLElement>) => void
  onBlurCapture: (e: FocusEvent<HTMLElement>) => void
}

/**
 * 프로젝트 목록의 창 렌더링 범위를 계산한다.
 * - 높이: 첫 행·즐겨찾기 머리글을 실제로 재고(0 이면 기본값 유지), 잰 뒤부터 스크롤 앵커를 기록한다(IssueListView 와 같다).
 * - 항목 영역의 위치(headOffset): 스크롤 내용 안에서 정렬 머리 줄 아랫면까지의 거리. sticky 가 아니므로 useRowWindow 에는 그대로 넘기고,
 *   useScrollAnchor 에는 오프셋에 미리 더해 넘긴다(아래 anchorOffsets 주석).
 * - 초점: 초점이 있는 항목은 창 밖으로 나가도 그려 키보드 초점이 body 로 떨어지지 않게 한다.
 */
export function useProjectListWindow({ items, rowCount, scrollEl, listEl, headRef, isMobile, resetKey }: Options): Result {
  const windowEnabled = rowCount > ROW_WINDOW_THRESHOLD
  // 잰 행 높이는 잰 화면 종류(모바일 여부)와 함께 둔다 — 모바일 전환 직후 데스크톱에서 잰 값을 쓰지 않고 기본값으로 돌아갔다가 다시 잰다.
  const [measuredRow, setMeasuredRow] = useState<{ mobile: boolean; h: number } | null>(null)
  const [headerH, setHeaderH] = useState(DEFAULT_HEADER_H)
  const [headOffset, setHeadOffset] = useState(0)
  // 높이를 실제로 재 봤는지 — 기본 높이 좌표로 앵커를 기록하면 잰 뒤 한 행쯤 튀므로, 잰 뒤부터 기록한다(IssueListView 와 같다).
  const [heightsMeasured, setHeightsMeasured] = useState(false)
  const rowH = measuredRow && measuredRow.mobile === isMobile ? measuredRow.h : isMobile ? DEFAULT_ROW_H_MOBILE : DEFAULT_ROW_H_DESKTOP
  const hasHeader = items.length > 0 && items[0].kind === 'favHeader'

  const offsets = useMemo(() => prefixOffsets(items.map((it) => (it.kind === 'row' ? rowH : headerH))), [items, rowH, headerH])
  const keys = useMemo(() => items.map(projectListItemKey), [items])
  // 스크롤 앵커용 오프셋 — 스크롤 내용 좌표(항목 영역 시작 = headOffset)로 옮긴다. useScrollAnchor(firstVisibleEntry)의 headOffset 은
  // sticky 머리(이슈 목록 thead)가 그만큼 화면을 덮는다고 보고 「scrollTop 아래 첫 항목」을 앵커로 삼는데, 여기 정렬 머리 줄은 sticky 가 아니라
  // 그대로 넘기면 실제로 보이는 첫 행보다 headOffset 만큼 아래 행을 잡는다(그 행이 즐겨찾기로 맨 위로 옮겨 가면 스크롤이 맨 위로 튄다).
  // 오프셋에 미리 더하고 headOffset 0 으로 넘기면 화면 맨 위에 실제로 보이는 첫 항목이 앵커가 되고, 복원 식도 그대로 맞는다.
  const anchorOffsets = useMemo(() => (headOffset === 0 ? offsets : offsets.map((o) => o + headOffset)), [offsets, headOffset])

  // 반드시 useRowWindow 앞 — 같은 커밋의 레이아웃 effect 는 선언 순서대로 돌아, 범위 계산이 보정된 scrollTop 을 읽는다.
  useScrollAnchor(scrollEl, windowEnabled && heightsMeasured, keys, anchorOffsets, 0, resetKey)
  // 범위 계산은 sticky 가 아니어도 같다 — 항목 영역 기준 스크롤 위치 = scrollTop - headOffset.
  const range = useRowWindow(scrollEl, offsets, windowEnabled, headOffset)

  // 창을 쓰기 시작하거나 모바일 여부·머리글 유무·목록 요소·그리는 범위가 바뀌면 행·머리글 높이와 항목 영역 위치를 잰다.
  // 범위가 바뀔 때마다 다시 재는 까닭: 머리글은 창 안에 그려질 때만 잴 수 있고(창 밖이면 기본값으로 남는다), 잰 행은 스크롤하면 창 밖으로 빠져
  // unmount 되므로 지금 그려진 첫 행·머리글로 다시 재고 observer 도 그 요소에 다시 붙인다. 창 렌더링 행은 content-visibility 를 끄므로
  // (ProjectListRow windowed) 그려진 첫 행이 화면 밖 덧그림 행이어도 실제 높이를 낸다. 범위는 같으면 같은 객체라 스크롤마다 돌지 않는다.
  // 레이아웃이 없는 환경(jsdom)은 0 을 돌려주므로 0 이면 기본값을 유지한다. 같은 값이면 setState 가 바로 끝난다.
  useLayoutEffect(() => {
    const list = listEl
    if (!windowEnabled || !scrollEl || !list) {
      // 창이 꺼지면 잰 기록을 비워, 다시 켜질 때 재고 나서 앵커를 기록하게 한다(IssueListView 와 같다).
      setHeightsMeasured(false)
      return
    }
    // 잴 요소 — 효과가 돌 때 한 번 찾아 재기와 크기 감시에 같이 쓴다(둘이 늘 같은 요소를 본다).
    const rowEl = list.querySelector('[role="listitem"]')
    const headerEl = list.querySelector(`[${PROJECT_GROUP_HEADER_ATTR}]`)
    const measure = () => {
      const row = rowEl?.getBoundingClientRect().height ?? 0
      const header = headerEl?.getBoundingClientRect().height ?? 0
      const head = headRef.current
      // 정렬 머리 줄 아랫면의 스크롤 내용 좌표 — 화면 좌표 차이에 지금 scrollTop 을 더해 스크롤 위치와 무관하게 만든다.
      const top = head ? head.getBoundingClientRect().bottom - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop : 0
      // 같은 값이면 이전 객체를 그대로 돌려줘 다시 그리지 않는다 — 범위가 바뀔 때마다 다시 재므로 새 객체면 매번 1~2번 더 렌더된다(WP-2881 리뷰 후속).
      if (row > 0) setMeasuredRow((prev) => (prev && prev.mobile === isMobile && prev.h === row ? prev : { mobile: isMobile, h: row }))
      if (header > 0) setHeaderH(header)
      setHeadOffset(Math.max(0, Math.round(top)))
      setHeightsMeasured(true)
    }
    measure()
    // 잰 대상(그려진 첫 행·머리글·정렬 머리 줄)의 크기가 바뀌면 다시 잰다 — 첫 커밋에서 잰 높이가 스타일·글꼴이 다 적용되기 전 값일 수 있고(실측: 개발 서버에서
    // 첫 행이 86px 로 재어져 spacer 가 행 61px 기준보다 길어졌다), 폭이 바뀌면(창 크기·사이드 패널) 줄바꿈·안쪽 여백이 달라진다.
    // 스크롤 요소는 폭만 본다 — 높이만 바뀌는 크기 변화(창 세로)에는 다시 재지 않는다(IssueListView 와 같다). 같은 값이면 setState 가 바로 끝난다.
    if (typeof ResizeObserver === 'undefined') return
    let lastWidth = Math.round(scrollEl.getBoundingClientRect().width)
    const observer = new ResizeObserver((entries) => {
      if (entries.every((e) => e.target === scrollEl)) {
        const width = Math.round(scrollEl.getBoundingClientRect().width)
        if (width === lastWidth) return
        lastWidth = width
      }
      measure()
    })
    observer.observe(scrollEl)
    if (rowEl) observer.observe(rowEl)
    if (headerEl) observer.observe(headerEl)
    if (headRef.current) observer.observe(headRef.current)
    return () => observer.disconnect()
  }, [windowEnabled, scrollEl, listEl, headRef, isMobile, hasHeader, range])

  // 창 렌더링 중에는 spacer 높이가 바뀌어도 브라우저가 스크롤 위치를 보정하지 않게 한다(overflow-anchor) — 보정은 useScrollAnchor 가 맡고,
  // 브라우저 보정이 겹치면 scroll 이 되먹임돼 범위가 흔들린다. 스크롤 요소는 Page.Body 소유라 style prop 대신 붙어 있는 동안만 직접 걸고 푼다.
  const ranged = range !== null
  useLayoutEffect(() => {
    if (!ranged || !scrollEl) return
    scrollEl.style.setProperty('overflow-anchor', 'none')
    return () => {
      scrollEl.style.removeProperty('overflow-anchor')
    }
  }, [ranged, scrollEl])

  // 초점이 있는 항목의 키 — 창 밖으로 나가 DOM 에서 사라지면 키보드 초점이 body 로 떨어지므로 늘 그린다.
  // 창 렌더링이 켜지거나 꺼지면 비운다 — 꺼진 동안은 초점 핸들러가 떨어져(작은 목록) 뒤이은 blur 를 못 보므로, 다시 켜졌을 때
  // 옛 초점 행이 창 밖에 고정돼 그려지지 않게 한다.
  const [focusedKey, setFocusedKey] = useResetOnChange<string | null>(windowEnabled, null)
  /** 초점이 들어온 요소가 속한 항목(data-index 감싸개)의 키를 기억한다. 감싸개 밖(정렬 단추 등)이면 비운다. */
  const onFocusCapture = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      const wrapper = e.target instanceof Element ? e.target.closest('[data-index]') : null
      const index = wrapper ? Number(wrapper.getAttribute('data-index')) : -1
      setFocusedKey(index >= 0 ? (keys[index] ?? null) : null)
    },
    [keys, setFocusedKey],
  )
  /** 목록 밖으로 초점이 빠지면 고정을 푼다. 창을 바꿨다 돌아오는 blur(relatedTarget 없음 + 문서 초점 없음)는 돌아오면 복원되므로 그대로 둔다(IssueListView 와 같다). */
  const onBlurCapture = useCallback((e: FocusEvent<HTMLElement>) => {
    const next = e.relatedTarget as Node | null
    if (e.currentTarget.contains(next)) return
    if (next === null && !document.hasFocus()) return
    setFocusedKey(null)
  }, [setFocusedKey])

  // 창 렌더링 조각 — 초점 항목은 범위 밖이어도 고정해 그린다(키로 지금 인덱스를 다시 찾는다).
  // 범위가 아직 없는 첫 렌더(레이아웃 전)도 창이 켜졌으면 전부를 같은 조각으로 낸다 — null 로 내 호출 측이 감싸개 없는 마크업으로 그리면,
  // 범위가 생기는 순간 감싸개가 달라져 React 가 모든 행을 떼고 다시 붙인다(WP-2881 리뷰 후속). 같은 감싸개·키면 범위 밖 행만 빠진다.
  const segments = useMemo(() => {
    if (!windowEnabled) return null
    if (!range) return windowedSegments(items.length, { start: 0, end: items.length }, new Set<number>())
    const pinnedIndex = focusedKey == null ? -1 : keys.indexOf(focusedKey)
    return windowedSegments(items.length, range, pinnedIndex >= 0 ? new Set([pinnedIndex]) : new Set<number>())
  }, [windowEnabled, range, focusedKey, keys, items.length])

  return { segments, offsets, windowEnabled, ranged, onFocusCapture, onBlurCapture }
}
