// src/components/filter/usePopoverStepFocus.ts
// 필터 팝오버(항목 목록 ↔ 값 목록 2단계)에서 단계가 바뀔 때 키보드 초점을 팝오버 안에 둔다(WP-2883).
// 왜: 단계가 바뀌면 눌린 단추(항목/뒤로)가 DOM 에서 사라져 초점이 BODY 로 떨어져, 키보드 사용자가 다시 Tab 으로 팝오버를 찾아 들어와야 했다.
import { useCallback, useLayoutEffect, useRef } from 'react'

import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'

/** 비활성·숨김을 뺀 조작 요소 — 대체 초점 대상으로 쓸 수 있는 것만. */
const ENABLED = ':not([disabled]):not([aria-disabled="true"])'
const FALLBACK_CONTROL = `button${ENABLED}, input${ENABLED}:not([type="hidden"]), [role="checkbox"]${ENABLED}`

/**
 * 대체 초점 순서 — 같은 data-facet-key 단추 → 남은 첫 항목 단추 → 남은 첫 조작 요소 → 트리거(팝오버를 연 단추).
 * 값 단계에서 돌아올 때와, 값 반영이 늦어 초점 항목이 사라졌을 때(WP-2889)가 함께 쓴다.
 */
function focusFallback(container: HTMLElement, key: string | null, trigger: HTMLElement | null): HTMLElement | null {
  const items = Array.from(container.querySelectorAll<HTMLElement>(`[data-facet-key]${ENABLED}`))
  // 고른 항목이 목록에서 빠졌으면(값이 걸려 칩으로 나간 「더 보기」 항목) 「다른 필터」의 남은 항목부터 — 맨 위 「칩으로 보이기」 체크박스에 두면
  // 습관적인 Space 가 다른 칩 고정을 풀어 버린다(리뷰 지적).
  const target =
    items.find((el) => el.dataset.facetKey === key) ?? items[0] ?? container.querySelector<HTMLElement>(FALLBACK_CONTROL)
  if (target) {
    target.focus()
    return target
  }
  // 조작 요소가 하나도 없으면 팝오버를 연 단추로 — 링 없는 상자에 두면 초점이 어디 있는지 보이지 않는다.
  trigger?.focus()
  return trigger
}

/**
 * activeKey 가 새 키로 바뀌면(null→키·키→키 모두) backRef(뒤로 단추)에, 키→null 이면 containerRef 안 [data-facet-key="<그 키>"] 단추에 초점을 옮긴다.
 * 그 단추가 없으면(값이 걸려 칩으로 빠진 항목 등) 남은 항목 단추([data-facet-key]) 중 첫째에, 그것도 없으면 남은 첫 조작 요소(칩 고정 체크박스 등)에,
 * 조작 요소가 하나도 없으면 triggerRef(팝오버를 연 단추)로 돌려보낸다 — 초점 링이 보이는 곳에만 둔다.
 * open 이 거짓이면 아무것도 하지 않는다 — 팝오버를 닫을 때 activeKey 가 null 로 돌아와도 트리거 복귀(Radix 기본)를 가로채지 않는다.
 * itemRef 는 항목 목록 단추에 거는 ref 콜백이다 — 초점이 있는 항목 단추가 목록에서 빠지면(값 반영이 늦어 뒤로 간 뒤 칩으로 나가는 경우, WP-2889)
 * 정리 단계(DOM 제거 전, 아직 초점이 있음)에서 그 키를 잡아 두고, 커밋이 끝난 뒤 초점을 잃었으면 같은 대체 순서로 옮긴다.
 * 항목 목록 단계·열린 팝오버에서만 하고, 사용자가 일부러 옮긴 초점(BODY 가 아님)은 건드리지 않는다. 전역 리스너는 쓰지 않는다.
 */
export function usePopoverStepFocus(activeKey: string | null, open: boolean) {
  const backRef = useRef<HTMLButtonElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  // 직전 activeKey — 첫 렌더·재열림에서는 전환이 아니므로 건드리지 않기 위해 기억한다.
  const prevKeyRef = useRef<string | null>(activeKey)
  // 최신 open — ref 정리·마이크로태스크는 렌더 밖에서 돌아 props 를 못 보므로 ref 로 읽는다.
  const openRef = useRef(open)

  // 항목 단추 ref 콜백 — 모듈 수준처럼 안정된 함수여야 렌더마다 정리·재호출되지 않는다.
  const itemRef = useCallback((el: HTMLElement | null) => {
    if (!el) return
    return () => {
      // 정리는 커밋 중 DOM 제거 전에 돈다 — 이때 초점이 이 단추에 있었는지 볼 수 있다.
      // 닫힌 뒤(Radix Presence 가 퇴장 애니메이션 끝에 내용을 제거)·초점 없는 단추는 건너뛴다.
      if (!openRef.current || document.activeElement !== el) return
      const key = el.dataset.facetKey ?? null
      // 커밋이 끝난 뒤(layout effect 까지 돈 뒤) 아직 항목 목록 단계이고 초점을 잃었으면 같은 대체 순서로 옮긴다.
      // 사용자가 일부러 옮긴 초점(BODY 가 아님)·값 단계로의 전환(뒤로 단추로 감)은 건드리지 않는다.
      queueMicrotask(() => {
        if (!openRef.current || prevKeyRef.current != null || !focusLostOrDetached()) return
        const container = containerRef.current
        if (container) focusFallback(container, key, triggerRef.current)
      })
    }
  }, [])

  useLayoutEffect(() => {
    const prev = prevKeyRef.current
    prevKeyRef.current = activeKey
    openRef.current = open
    if (!open || prev === activeKey) return
    if (activeKey != null) {
      // 항목 → 값 목록: 눌린 항목 단추가 사라졌으니 뒤로 단추로. 키→키(값 단계가 열린 채 항목 목록이 바뀌어 옛 키가 남은 뒤 다른 항목을 고름)도 같다.
      backRef.current?.focus()
      return
    }
    // 값 목록 → 항목 목록: 방금 고른 항목 단추로 되돌린다.
    const container = containerRef.current
    if (!container) return
    focusFallback(container, prev, triggerRef.current)
  }, [activeKey, open])

  return { backRef, containerRef, triggerRef, itemRef }
}
