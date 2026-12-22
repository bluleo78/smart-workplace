import { type RefObject, useEffect } from 'react'

const GRID_LABEL = '타임라인 이슈 목록'

// 값이 다를 때만 쓴다 — 같은 값을 다시 쓰지 않아 옵저버가 도는 일이 없다.
function setAttr(el: Element, name: string, value: string) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

/**
 * 타임라인 간트 왼쪽 표의 접근 이름(WP-3152). SVAR 는 이름·역할을 넣는 API 가 없어 그려진 DOM 에 직접 달고,
 * 다시 그려지거나 제목·접힘 상태(아이콘 class)가 바뀔 때마다 MutationObserver 로 다시 단다.
 */
export function useTimelineGridA11y(containerRef: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    // 테마 전환은 SVAR 를 통째로 다시 붙이므로 SVAR 노드가 아니라 간트 뿌리를 지켜본다.
    const root = containerRef.current
    if (!root) return
    const apply = () => {
      const grid = root.querySelector('.wx-table-box')
      if (grid) setAttr(grid, 'aria-label', GRID_LABEL)
      for (const icon of root.querySelectorAll('.wx-toggle-icon')) {
        setAttr(icon, 'role', 'button')
        // Tab 순서에는 넣지 않는다 — 키보드는 행에서 Space 로 접고 편다.
        setAttr(icon, 'tabindex', '-1')
        // 어느 행의 단추인지 알 수 있게 그 셀의 제목을 붙인다.
        const title = icon.closest('[role="gridcell"]')?.textContent?.trim() ?? ''
        const action = icon.classList.contains('wxi-menu-right') ? '펼치기' : '접기'
        setAttr(icon, 'aria-label', `${title} ${action}`.trim())
      }
    }
    apply()
    const observer = new MutationObserver(apply)
    // characterData — 셀 글자만 바뀌는 제목 갱신(진행률 등)에도 이름을 다시 단다.
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [containerRef])
}
