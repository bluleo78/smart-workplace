import { AI_PAGE_ROOT_SELECTOR, TOP_CENTER_FRAME_SELECTOR } from '@/components/ai/aiPanelSurface'

/**
 * 변경된 노드가 상단 가운데 틀이거나 틀을 품고 있는지 — 셸·body 직속 자식 변화 중 틀과 무관한 것(토스트·팝오버·도킹 패널 등)은
 * 재측정을 걸지 않게 거른다(강제 레이아웃을 줄인 WP-2799 를 되돌리지 않게, WP-2934 코드 리뷰).
 */
export function touchesFrame(records: MutationRecord[]) {
  return records.some((r) =>
    [...r.addedNodes, ...r.removedNodes].some(
      (n) => n instanceof Element && (n.matches(TOP_CENTER_FRAME_SELECTOR) || n.querySelector(TOP_CENTER_FRAME_SELECTOR) != null),
    ),
  )
}

/**
 * 요소가 지금 속한 AI 페이지 셸(`[data-ai-page-root]`)의 직속 자식 변화를 관찰하는 도우미.
 *
 * 왜: 상단 가운데 틀은 셸의 직속 자식이고(WP-2925) 헤더는 다른 셸로 옮겨질 수 있다.
 * 처음 잡은 셸에만 묶이면 셸이 바뀐 뒤 새 틀을 못 찾으므로, track 이 불릴 때마다
 * 요소의 현재 셸을 다시 확인해 달라졌을 때만 관찰 대상을 옮긴다.
 * attach 경로에서 불리므로 레이아웃을 읽지 않고 closest 만 쓴다(WP-2078/WP-2799).
 * track 을 부르는 것은 쓰는 쪽의 크기 변화 경로다. 창 resize 는 셸 교체 커밋보다 먼저 올 수 있어 그때는 아직 옛 셸을 보고,
 * 실제로 새 셸로 옮기는 것은 헤더가 옮겨진 뒤 오는 ResizeObserver 알림 경로(측정 → track)다(WP-2934 리뷰 후속 —
 * NodeSlot 의 재부모화 자체는 관찰할 수 있는 변화가 없고, 옮겨진 헤더·액션의 크기 알림이 그 계기다).
 */
export function createShellRootObserver(callback: MutationCallback): {
  track(element: Element | null | undefined): boolean
  disconnect(): void
} {
  const observer = new MutationObserver(callback)
  // 지금 관찰 중인 셸 — 같은 셸로 다시 track 해도 observe 를 중복해 걸지 않기 위해 기억한다.
  let current: Element | null = null

  return {
    /** 요소의 현재 셸을 찾아 달라졌으면 관찰을 옮기고 true 를 돌려준다(같으면 false). 셸이 없으면 관찰만 푼다. */
    track(element) {
      const next = element?.closest(AI_PAGE_ROOT_SELECTOR) ?? null
      if (next === current) return false
      // 옛 셸에서 이미 일어났지만 아직 전달되지 않은 변화(같은 작업 안의 틀 제거 등)를 버리지 않고 먼저 넘긴다.
      const pending = observer.takeRecords()
      if (pending.length) callback(pending, observer)
      observer.disconnect()
      current = next
      // 본문 DOM 변화에 깨지 않도록 subtree 없이 직속 자식(childList)만 본다.
      if (next) observer.observe(next, { childList: true })
      return true
    },
    /** 관찰을 풀고 기억한 셸을 비운다 — 다음 track 이 다시 건다. */
    disconnect() {
      observer.disconnect()
      current = null
    },
  }
}
