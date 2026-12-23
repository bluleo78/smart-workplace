// useRowFocusPin — 창 렌더링 목록에서 초점이 있는 항목을 기억하는 훅(WP-2881 프로젝트 목록에서 꺼냄, WP-3278 드라이브와 함께 쓴다).
// 초점이 있는 항목이 창 밖으로 나가 DOM 에서 사라지면 키보드 초점이 body 로 떨어지므로, 호출 측이 그 키의 항목을 늘 그린다.
import { type FocusEvent, useCallback, useLayoutEffect } from 'react'

import { useResetOnChange } from '@/hooks/useResetOnChange'

/** 요소가 속한 항목(data-index)의 키. 항목 밖이면 null. */
function keyAt(el: EventTarget | null, keys: readonly string[]): string | null {
  const index = el instanceof Element ? el.closest('[data-index]')?.getAttribute('data-index') : null
  return index == null ? null : (keys[Number(index)] ?? null)
}

/**
 * @param keys 평탄 인덱스 순서의 항목 키 — 항목 요소(또는 감싸개)는 data-index 에 그 인덱스를 단다.
 * @param enabled 창 렌더링이 켜졌는지. 켜지거나 꺼지면 초점 키를 비운다 — 꺼진 동안은 초점 핸들러가 떨어져(작은 목록) 뒤이은 blur 를
 *   못 보므로, 다시 켜졌을 때 옛 초점 항목이 창 밖에 고정돼 그려지지 않게 한다.
 * @param listEl 목록 요소 — 켜질 때 이 안의 항목에 이미 초점이 있으면 그 키로 채운다.
 */
export function useRowFocusPin(keys: readonly string[], enabled: boolean, listEl: HTMLElement | null) {
  const [focusedKey, setFocusedKey] = useResetOnChange<string | null>(enabled, null)
  // 창이 켜지기 전에 들어온 초점은 핸들러가 없어 모른다 — 켜진 커밋(항목에 data-index 가 붙은 뒤)에 지금 초점 항목을 채운다(WP-3278).
  // 목록 안 항목에서 찾지 못하면 건드리지 않는다.
  useLayoutEffect(() => {
    if (!enabled || !listEl) return
    const active = document.activeElement
    const key = listEl.contains(active) ? keyAt(active, keys) : null
    if (key != null) setFocusedKey(key)
  }, [enabled, listEl, keys, setFocusedKey])
  /** 초점이 들어온 요소가 속한 항목(data-index)의 키를 기억한다. 항목 밖(정렬 단추 등)이면 비운다. */
  const onFocusCapture = useCallback(
    (e: FocusEvent<HTMLElement>) => setFocusedKey(keyAt(e.target, keys)),
    [keys, setFocusedKey],
  )
  /** 목록 밖으로 초점이 빠지면 고정을 푼다. 창을 바꿨다 돌아오는 blur(relatedTarget 없음 + 문서 초점 없음)는 돌아오면 복원되므로 그대로 둔다(IssueListView 와 같다). */
  const onBlurCapture = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      const next = e.relatedTarget as Node | null
      if (e.currentTarget.contains(next)) return
      if (next === null && !document.hasFocus()) return
      setFocusedKey(null)
    },
    [setFocusedKey],
  )
  return { focusedKey, onFocusCapture, onBlurCapture }
}
