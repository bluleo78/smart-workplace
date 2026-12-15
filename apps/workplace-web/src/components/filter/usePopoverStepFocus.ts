// src/components/filter/usePopoverStepFocus.ts
// 필터 팝오버(항목 목록 ↔ 값 목록 2단계)에서 단계가 바뀔 때 키보드 초점을 팝오버 안에 둔다(WP-2883).
// 왜: 단계가 바뀌면 눌린 단추(항목/뒤로)가 DOM 에서 사라져 초점이 BODY 로 떨어져, 키보드 사용자가 다시 Tab 으로 팝오버를 찾아 들어와야 했다.
import { useLayoutEffect, useRef } from 'react'

/** 비활성·숨김을 뺀 조작 요소 — 대체 초점 대상으로 쓸 수 있는 것만. */
const ENABLED = ':not([disabled]):not([aria-disabled="true"])'
const FALLBACK_CONTROL = `button${ENABLED}, input${ENABLED}:not([type="hidden"]), [role="checkbox"]${ENABLED}`

/**
 * activeKey 가 새 키로 바뀌면(null→키·키→키 모두) backRef(뒤로 단추)에, 키→null 이면 containerRef 안 [data-facet-key="<그 키>"] 단추에 초점을 옮긴다.
 * 그 단추가 없으면(값이 걸려 칩으로 빠진 항목 등) 남은 항목 단추([data-facet-key]) 중 첫째에, 그것도 없으면 남은 첫 조작 요소(칩 고정 체크박스 등)에,
 * 조작 요소가 하나도 없으면 triggerRef(팝오버를 연 단추)로 돌려보낸다 — 초점 링이 보이는 곳에만 둔다.
 * open 이 거짓이면 아무것도 하지 않는다 — 팝오버를 닫을 때 activeKey 가 null 로 돌아와도 트리거 복귀(Radix 기본)를 가로채지 않는다.
 */
export function usePopoverStepFocus(activeKey: string | null, open: boolean) {
  const backRef = useRef<HTMLButtonElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  // 직전 activeKey — 첫 렌더·재열림에서는 전환이 아니므로 건드리지 않기 위해 기억한다.
  const prevKeyRef = useRef<string | null>(activeKey)

  useLayoutEffect(() => {
    const prev = prevKeyRef.current
    prevKeyRef.current = activeKey
    if (!open || prev === activeKey) return
    if (activeKey != null) {
      // 항목 → 값 목록: 눌린 항목 단추가 사라졌으니 뒤로 단추로. 키→키(값 단계가 열린 채 항목 목록이 바뀌어 옛 키가 남은 뒤 다른 항목을 고름)도 같다.
      backRef.current?.focus()
      return
    }
    // 값 목록 → 항목 목록: 방금 고른 항목 단추로 되돌린다.
    const container = containerRef.current
    if (!container) return
    const items = Array.from(container.querySelectorAll<HTMLElement>(`[data-facet-key]${ENABLED}`))
    // 고른 항목이 목록에서 빠졌으면(값이 걸려 칩으로 나간 「더 보기」 항목) 「다른 필터」의 남은 항목부터 — 맨 위 「칩으로 보이기」 체크박스에 두면
    // 습관적인 Space 가 다른 칩 고정을 풀어 버린다(리뷰 지적).
    const target =
      items.find((el) => el.dataset.facetKey === prev) ?? items[0] ?? container.querySelector<HTMLElement>(FALLBACK_CONTROL)
    if (target) {
      target.focus()
      return
    }
    // 조작 요소가 하나도 없으면 팝오버를 연 단추로 — 링 없는 상자에 두면 초점이 어디 있는지 보이지 않는다.
    triggerRef.current?.focus()
  }, [activeKey, open])

  return { backRef, containerRef, triggerRef }
}
