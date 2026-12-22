import type { Editor } from '@tiptap/core'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'

import { prefersReducedMotion } from '@/lib/scrollIntoViewCentered'

import { extractTocItems, pickActiveIndex, sameTocItems, type TocItem } from './wikiToc'

/** WP-3209: 제목을 스크롤 영역 맨 위에서 띄우는 여백(px). 동기화 안내 띠가 있으면 그 높이를 더한다. */
const SCROLL_MARGIN = 16

/**
 * 스크롤 영역 맨 위에 sticky 로 붙는 동기화 안내 띠(WikiSyncNotice)의 높이.
 * 띠는 스크롤 영역의 첫 자식이고 sticky 라 가려지는 만큼을 오프셋에 더해야 제목이 띠 밑에 숨지 않는다. 없으면 0.
 */
function syncStripHeight(scroll: HTMLElement): number {
  const first = scroll.firstElementChild
  return first instanceof HTMLElement && first.classList.contains('sticky') ? first.offsetHeight : 0
}

/** requestAnimationFrame 묶음 — run 을 여러 번 불러도 프레임당 fn 한 번. cancel 은 대기 중인 프레임을 취소한다. */
function rafThrottle(fn: () => void): { run: () => void; cancel: () => void } {
  let frame = 0
  return {
    run: () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        fn()
      })
    },
    cancel: () => {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
    },
  }
}

/**
 * 제목 DOM 의 화면 글자 — textContent 는 <br>(줄바꿈)을 빠뜨려 「1분기<br>목표」가 「1분기목표」가 되므로,
 * <br> 을 공백으로 세며 글자를 모은다(문서 쪽 headingText 와 같은 공백 규칙, 연속 공백은 extractTocItems 가 접는다).
 */
export function domHeadingText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
  if (node instanceof HTMLBRElement) return ' '
  // 위젯 장식(ProseMirror 위젯·AI 표식·공동 편집 커서·편집 불가 장식)은 문서 글자가 아니다. 멘션 칩(data-mtype)은 이름이 글자라 살린다.
  // 멘션 노드뷰는 바깥 래퍼(react-renderer, contenteditable=false) 안에 data-mtype 칩이 있으므로 래퍼도 건너뛰지 않는다.
  if (node instanceof HTMLElement && !node.hasAttribute('data-mtype') && !node.querySelector('[data-mtype]')) {
    if (node.matches('.ProseMirror-widget, .wiki-ai-marker, .wiki-presence-cursor, [contenteditable="false"]')) return ''
  }
  return Array.from(node.childNodes).map(domHeadingText).join('')
}

/** 변경 기록이 제목(h1~h3) 안쪽 변화인가 — 본문 문단만 바뀐 기록은 목차와 무관하다. */
function touchesHeading(record: MutationRecord): boolean {
  const target = record.target
  const el = target instanceof Element ? target : target.parentElement
  return !!el?.closest('h1,h2,h3')
}

/** 제목 노드(pos)의 DOM 요소. 문서가 바뀌어 위치가 어긋났거나 아직 그려지지 않았으면 null. */
function headingElement(editor: Editor, pos: number): HTMLElement | null {
  try {
    const dom = editor.view.nodeDOM(pos)
    return dom instanceof HTMLElement ? dom : null
  } catch {
    return null
  }
}

/**
 * WP-3209: 노트 목차 — 편집기 문서의 H1~H3 항목, 지금 읽는 항목, 항목으로 이동을 돌려준다.
 *
 * - 문서가 바뀐 update 에서만 다시 뽑고, 같은 프레임의 여러 update 는 requestAnimationFrame 한 번으로 묶는다(타자마다 계산하지 않는다).
 * - 원격(동시 편집) 변경도 editor update 로 따라온다. editable 과 무관해 보기 권한에서도 동작한다.
 * - enabled 가 false(목차가 보이지 않음)면 update 구독·스크롤 리스너를 걸지 않는다 — 안 보이는 목차 때문에 입력·스크롤이 느려지지 않게(설계 반목표).
 *   true 가 되는 순간 한 번 뽑아 최신으로 맞춘다.
 * - 스크롤도 requestAnimationFrame 한 번으로 묶어, 프레임당 모든 제목 위치를 한 번만 읽는다.
 * - 지금 항목은 스크롤 영역 위쪽(여백+띠 아래)을 지난 마지막 제목이다.
 */
export function useWikiToc(
  editor: Editor | null,
  scrollRef: RefObject<HTMLElement | null>,
  enabled = true,
): { items: TocItem[]; activeIndex: number; scrollToItem: (item: TocItem) => void } {
  const [items, setItems] = useState<TocItem[]>([])
  const [activeIndex, setActiveIndex] = useState(-1)
  const itemsRef = useRef<TocItem[]>([])
  // 목차에서 방금 누른 제목 pos — 스크롤 이동 동안 그 항목을 지금 항목으로 고정한다(끝쪽 제목은 바닥 경로가 다른 제목을 고르기 때문). 사용자가 직접 스크롤하면 해제.
  const pinnedPosRef = useRef<number | null>(null)
  // 누른 제목이 한 번이라도 화면 안에 들어왔는가 — 이동 중(아직 화면 밖)에는 고정을 풀지 않고, 도착한 뒤 화면 밖으로 나가면 푼다.
  const pinArrivedRef = useRef(false)

  /** 제목들의 현재 화면 위치로 지금 항목을 다시 고른다. */
  const updateActive = useCallback(() => {
    const scroll = scrollRef.current
    if (!editor || !scroll) return
    const base = scroll.getBoundingClientRect().top
    const pinned = pinnedPosRef.current === null ? -1 : itemsRef.current.findIndex((item) => item.pos === pinnedPosRef.current)
    const tops = itemsRef.current.map((item) => {
      const el = headingElement(editor, item.pos)
      return el ? el.getBoundingClientRect().top - base : Number.POSITIVE_INFINITY
    })
    // 1px 여유 — 이동 직후 소수점 오차로 방금 누른 제목이 지금 항목에서 빠지지 않게 한다.
    // 누른 항목이 화면 안에 들어와 있으면 그 항목을 지금 항목으로 한다.
    // 화면 안(0 이상, clientHeight 미만)이면 고정. 도착한 뒤 화면 밖으로 나가면(스크롤러 밖 PageDown·원격 편집 등) 고정을 푼다.
    if (pinned >= 0) {
      if (tops[pinned] >= 0 && tops[pinned] < scroll.clientHeight) {
        pinArrivedRef.current = true
        setActiveIndex(pinned)
        return
      }
      if (pinArrivedRef.current) pinnedPosRef.current = null
    }
    // 스크롤이 바닥이면 끝쪽 제목이 threshold 에 못 닿으므로 화면 안 마지막 제목을 쓰게 보이는 높이를 넘긴다.
    // 실제로 스크롤되는 영역(넘치고 맨 위가 아님)에서만 — 짧은 노트는 늘 바닥이라 맨 위를 읽어도 마지막 제목이 강조되던 것을 막는다.
    const scrollable = scroll.scrollHeight > scroll.clientHeight && scroll.scrollTop > 0
    const atBottom = scrollable && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1
    const picked = pickActiveIndex(tops, SCROLL_MARGIN + syncStripHeight(scroll) + 1, atBottom ? scroll.clientHeight : undefined)
    // 아직 어느 제목도 위쪽 기준선을 지나지 않았어도(제목 영역 밑에서 첫 제목이 시작) 첫 제목이 화면 안이면 그것을 지금 항목으로 한다 — 맨 위에서 항목이 비지 않게.
    setActiveIndex(picked < 0 && tops.length > 0 && tops[0] < scroll.clientHeight ? 0 : picked)
  }, [editor, scrollRef])

  // 문서 변경 구독 — 프레임당 한 번만 뽑는다. 항목이 그대로면(제목과 무관한 입력) 상태·활성 계산을 건너뛰어 이전 참조를 유지한다.
  useEffect(() => {
    if (!editor || !enabled) return
    const refresh = (force: boolean) => {
      // 칩 이름은 렌더된 DOM 글자로 — 이름 조회가 끝나 칩 글자가 바뀌어도 크기 변화 관찰로 다시 뽑는다.
      const next = extractTocItems(editor.state.doc, (pos) => {
        const el = headingElement(editor, pos)
        return el ? domHeadingText(el) : null
      })
      const changed = !sameTocItems(itemsRef.current, next)
      if (changed) {
        itemsRef.current = next
        setItems(next)
      }
      if (changed || force) updateActive()
    }
    refresh(true)
    const frame = rafThrottle(() => refresh(false))
    // 문서가 안 바뀐 transaction(선택 이동 등)은 update 가 오지 않지만, 오더라도 추출을 생략한다.
    const onUpdate = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) frame.run()
    }
    editor.on('update', onUpdate)
    // 창 폭 변경·패널 열고 닫기·이미지 로드·칩 이름 로드로 제목이 움직이면 문서·스크롤이 그대로여도 다시 맞춘다 — 프레임당 한 번.
    const resizeFrame = rafThrottle(() => refresh(true))
    // ResizeObserver 가 없는 환경(구형 브라우저·테스트)에서는 만들지 않는다.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resizeFrame.run)
    if (scrollRef.current) observer?.observe(scrollRef.current)
    if (editor.view.dom) observer?.observe(editor.view.dom)
    // 칩 이름이 늦게 채워져도(크기가 안 바뀔 수 있다) 편집기 DOM 글자 변화로 다시 뽑는다. 항목이 같으면 setItems 를 건너뛴다.
    const mutationFrame = rafThrottle(() => refresh(false))
    // 제목 안쪽 변화만 — 본문 문단 입력은 docChanged 경로가 맡으므로 같은 프레임에 두 번 뽑지 않는다.
    const mutations = new MutationObserver((records) => {
      if (records.some(touchesHeading)) mutationFrame.run()
    })
    mutations.observe(editor.view.dom, { characterData: true, childList: true, subtree: true })
    return () => {
      mutations.disconnect()
      mutationFrame.cancel()
      editor.off('update', onUpdate)
      frame.cancel()
      observer?.disconnect()
      resizeFrame.cancel()
    }
  }, [editor, enabled, updateActive, scrollRef])

  // 스크롤 따라 지금 항목 갱신 — 프레임당 한 번.
  useEffect(() => {
    // editor·enabled 가 바뀌면(문서 교체·목차 닫힘) 이전 문서의 pos 고정을 비운다.
    pinnedPosRef.current = null
    pinArrivedRef.current = false
    const scroll = scrollRef.current
    if (!scroll || !enabled) return
    const frame = rafThrottle(updateActive)
    scroll.addEventListener('scroll', frame.run, { passive: true })
    // 사용자가 직접 움직이면 목차에서 누른 항목 고정을 푼다.
    const unpin = () => {
      pinnedPosRef.current = null
    }
    const userEvents = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
    userEvents.forEach((ev) => scroll.addEventListener(ev, unpin, { passive: true }))
    return () => {
      scroll.removeEventListener('scroll', frame.run)
      userEvents.forEach((ev) => scroll.removeEventListener(ev, unpin))
      frame.cancel()
    }
  }, [scrollRef, enabled, updateActive])

  /** 항목의 제목이 여백(+띠) 아래에 오도록 스크롤 영역을 옮긴다. 움직임 줄이기 설정이면 부드러운 이동 없이 바로. */
  const scrollToItem = useCallback(
    (item: TocItem) => {
      const scroll = scrollRef.current
      if (!editor || !scroll) return
      const el = headingElement(editor, item.pos)
      if (!el) return
      const top = el.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - (SCROLL_MARGIN + syncStripHeight(scroll))
      pinnedPosRef.current = item.pos
      pinArrivedRef.current = false
      scroll.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    },
    [editor, scrollRef],
  )

  // 편집기가 없으면(아직 안 만들어짐·해제) 비어 있는 목차.
  return editor ? { items, activeIndex, scrollToItem } : { items: [], activeIndex: -1, scrollToItem }
}
