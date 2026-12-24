// useRowFocusPin — 창 렌더링 목록에서 초점이 있는 항목을 기억하는 훅(WP-2881 프로젝트 목록에서 꺼냄, WP-3278 드라이브와 함께 쓴다).
// 초점이 있는 항목이 창 밖으로 나가 DOM 에서 사라지면 키보드 초점이 body 로 떨어지므로, 호출 측이 그 키의 항목을 늘 그린다.
// 항목에서 연 메뉴·대화상자에 초점이 가 있는 동안에도 고정을 지킨다 — 닫힐 때 초점이 돌아올 항목이 DOM 에 있어야 한다.
import { type FocusEvent, useCallback, useEffect, useLayoutEffect, useState } from 'react'

import { inOverlayFromList } from '@/lib/escapeOverlay'

/** 요소가 속한 항목(data-index)의 키. 항목 밖이면 null. */
function keyAt(el: EventTarget | null, keys: readonly string[]): string | null {
  const index = el instanceof Element ? el.closest('[data-index]')?.getAttribute('data-index') : null
  return index == null ? null : (keys[Number(index)] ?? null)
}

/**
 * @param keys 평탄 인덱스 순서의 항목 키 — 항목 요소(또는 감싸개)는 data-index 에 그 인덱스를 단다.
 * @param enabled 창 렌더링이 켜졌는지. 켜지거나 꺼지면 초점 키를 비운다 — 꺼진 동안은 초점 핸들러가 떨어져(작은 목록) 뒤이은 blur 를
 *   못 보므로, 다시 켜졌을 때 옛 초점 항목이 창 밖에 고정돼 그려지지 않게 한다. 예외: 켜지는 순간 초점이 항목에서 연 메뉴·대화상자에
 *   있으면 고정을 지킨다 — 작은 목록에서 연 사이 창이 켜져도 닫을 때 초점이 돌아올 항목이 남아야 한다(WP-3378).
 *   꺼진 동안의 초점은 모르므로, 메뉴를 열 때 pinKey 로 적어 둔 목록(이슈)만 지켜진다.
 * @param listEl 목록 요소 — 켜질 때 이 안의 항목에 이미 초점이 있으면 그 키로 채운다.
 */
export function useRowFocusPin(keys: readonly string[], enabled: boolean, listEl: HTMLElement | null) {
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  // 창이 켜지거나 꺼진 렌더에서 곧바로 비운다(위 예외 빼고) — 이펙트로 미루면 지켜야 할 항목이 그 전에 창 밖으로 빠진다(WP-3378).
  const [prevEnabled, setPrevEnabled] = useState(enabled)
  if (prevEnabled !== enabled) {
    setPrevEnabled(enabled)
    const active = document.activeElement
    if (!enabled || !listEl || !active || !inOverlayFromList(active, listEl)) setFocusedKey(null)
  }
  // 창이 켜지기 전에 들어온 초점은 핸들러가 없어 모른다 — 켜진 커밋(항목에 data-index 가 붙은 뒤)에 지금 초점 항목을 채운다(WP-3278).
  // 목록 안 항목에서 찾지 못하면 건드리지 않는다.
  useLayoutEffect(() => {
    if (!enabled || !listEl) return
    const active = document.activeElement
    const key = listEl.contains(active) ? keyAt(active, keys) : null
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 초점 행은 커밋된 DOM(data-index)에서만 알 수 있다.
    if (key != null) setFocusedKey(key)
  }, [enabled, listEl, keys, setFocusedKey])
  // 초점이 목록 밖 요소로 가면 고정을 푼다. 메뉴·대화상자는 예외 — 그 사이 항목이 창 밖으로 옮겨 가도(이름 변경) 닫힐 때 초점이 돌아온다(WP-3278 리뷰 후속).
  // 목록의 blur 가 아니라 문서에서 듣는 까닭: 대화상자를 거쳐 다른 곳으로 간 초점은 목록이 볼 수 없다. 목록을 담은 대화상자는 예외로 치지 않는다.
  const pinned = focusedKey != null
  useEffect(() => {
    if (!pinned || !listEl) return
    const onFocusIn = (e: globalThis.FocusEvent) => {
      if (!(e.target instanceof Element) || listEl.contains(e.target)) return
      if (!inOverlayFromList(e.target, listEl)) setFocusedKey(null)
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [pinned, listEl, setFocusedKey])
  /** 초점이 들어온 요소가 속한 항목(data-index)의 키를 기억한다. 항목 밖(정렬 단추 등)이면 비운다. 행이 연 메뉴(포털)의 초점도 React 트리로 올라오지만 무시한다. */
  const onFocusCapture = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.target)) setFocusedKey(keyAt(e.target, keys))
    },
    [keys, setFocusedKey],
  )
  /** 초점이 아무 데로도 가지 않고 빠지면(빈 곳 클릭) 고정을 푼다 — 다른 요소로 간 것은 위 focusin 이 가린다. 창을 바꿨다 돌아오는 blur(relatedTarget 없음 + 문서 초점 없음)는 돌아오면 복원되므로 그대로 둔다. */
  const onBlurCapture = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      if (e.relatedTarget !== null || !e.currentTarget.contains(e.target) || !document.hasFocus()) return
      setFocusedKey(null)
    },
    [setFocusedKey],
  )
  // pinKey — 초점이 항목에 없어도(우클릭 메뉴·상세에서 돌아온 창 밖 행) 그 항목을 고정한다(WP-3302).
  return { focusedKey, onFocusCapture, onBlurCapture, pinKey: setFocusedKey }
}
