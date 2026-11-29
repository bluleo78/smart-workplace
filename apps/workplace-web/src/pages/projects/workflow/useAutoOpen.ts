import { useState } from 'react'

import { addedKeys, sameKeys, toggleIn } from './drawerModel'

/**
 * 서랍 펼침 줄 묶음의 펼침 상태(WP-2179) — 결과 줄·출력 줄·시작 단계 줄이 같은 규칙을 함께 쓴다.
 * - 처음에는 initial 이 고른 줄(문제가 걸린 줄·focus 로 고른 줄)을 펼친다.
 * - 서랍이 열린 뒤 새로 문제가 생긴 키(problemKeys 에 새로 든 키)도 펼친다 — 접힌 줄에 문제가 숨지 않게.
 *   문제 키(P)와 펼침 키(K)가 다르면(출력 줄은 키로 문제를 받고 줄 id 로 펼친다) toOpen 이 바꾼다.
 * - focus 가 바뀌면(검사 결과에서 다시 열기·⋯ 「출력 추가」) onFocusChange 를 부른다 — 서랍은 노드가 같으면 다시 마운트되지 않는다.
 *   같은 줄을 다시 골라도(접은 뒤) 펼치도록 고를 때마다 바뀌는 nonce 도 함께 본다.
 * 둘 다 렌더 중 이전 값과 비교해 맞추는 React 권장 방식이다(effect 로 미루면 줄이 접힌 채 한 번 그려진다).
 */
export function useAutoOpen<K, P = K>({ initial, problemKeys, toOpen, focusNonce, focusKey, onFocusChange }: {
  initial: () => Iterable<K>
  problemKeys: Iterable<P>
  /** 새로 문제가 생긴 키 → 펼칠 키. 없으면 같은 키 */
  toOpen?: (added: P[]) => K[]
  focusNonce: number | undefined
  /** focus 가 가리키는 줄(범위 밖 값도 그대로 — 값이 바뀐 것만 본다) */
  focusKey: string | number | undefined
  /** focus 가 바뀌었을 때 — 그 줄을 펼치려면 openKey 를 부른다 */
  onFocusChange: (openKey: (key: K) => void) => void
}) {
  const [open, setOpenSet] = useState<ReadonlySet<K>>(() => new Set(initial()))
  const openKey = (key: K) => setOpenSet((prev) => new Set(prev).add(key))

  // 새로 문제가 생긴 키 — 이전 묶음과 내용이 다를 때만 상태를 바꾼다(키 배열은 렌더마다 새로 만들어진다)
  const current = new Set(problemKeys)
  const [seenProblems, setSeenProblems] = useState<ReadonlySet<P>>(current)
  if (!sameKeys(seenProblems, current)) {
    const fresh = addedKeys(seenProblems, current)
    setSeenProblems(current)
    const keys = fresh.length === 0 ? [] : toOpen ? toOpen(fresh) : (fresh as unknown as K[])
    if (keys.length > 0) setOpenSet((prev) => new Set([...prev, ...keys]))
  }

  const focusToken = `${focusNonce ?? ''}|${focusKey ?? ''}`
  const [seenFocusToken, setSeenFocusToken] = useState(focusToken)
  if (seenFocusToken !== focusToken) {
    setSeenFocusToken(focusToken)
    onFocusChange(openKey)
  }

  /** 줄 하나를 펼치거나 접는다(줄 머리 ▸) */
  const setOpen = (key: K, value: boolean) => setOpenSet((prev) => toggleIn(prev, key, value))
  return { open, setOpen, openKey, setOpenSet }
}
