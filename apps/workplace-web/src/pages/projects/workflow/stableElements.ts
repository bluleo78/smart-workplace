import { useMemo, useState } from 'react'

/**
 * 두 값이 내용까지 같은지 본다 — 일반 객체·배열은 재귀로, 그 밖(함수·Map·Set 등)은 같은 참조일 때만 같다고 친다.
 * 노드·선 객체는 일반 데이터(좌표·문자열·GraphNode)라 이 정도면 충분하고, 함수나 Map 이 끼어 있으면 보수적으로 「다름」이 되어 다시 그린다(안전한 쪽).
 */
export function isDeepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, i) => isDeepEqual(item, b[i]))
  }
  // 일반 객체만 내용으로 비교한다 — Map·Set·Date 같은 것은 위 참조 비교에서 이미 걸러야 하므로 여기서 다름으로 둔다
  const protoA = Object.getPrototypeOf(a)
  if (protoA !== Object.prototype && protoA !== null) return false
  if (Object.getPrototypeOf(b) !== protoA) return false
  const keysA = Object.keys(a)
  if (keysA.length !== Object.keys(b).length) return false
  return keysA.every((key) => Object.hasOwn(b, key)
    && isDeepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

/**
 * next 의 각 원소를 id 가 같은 prev 원소와 비교해 내용이 같으면 prev 의 객체로 바꾼다.
 * 모든 원소가 그대로고 길이·순서도 같으면 prev 배열 자체를 돌려준다(배열 참조도 안정 — setNodes·effect 가 다시 돌지 않게).
 */
export function reconcileById<T extends { id: string }>(prev: readonly T[], next: readonly T[]): T[] {
  // 같은 자리에 같은 id 가 있으면 Map 없이 바로 비교한다 — 평소(순서가 그대로인 갱신)에는 Map 을 만들지 않는다
  let prevById: Map<string, T> | undefined
  let changed = prev.length !== next.length
  const merged = next.map((item, i) => {
    let old: T | undefined = prev[i]
    if (old?.id !== item.id) {
      prevById ??= new Map(prev.map((p) => [p.id, p]))
      old = prevById.get(item.id)
    }
    const reused = old !== undefined && isDeepEqual(old, item) ? old : item
    if (prev[i] !== reused) changed = true
    return reused
  })
  return changed ? merged : (prev as T[])
}

/**
 * 렌더마다 새로 만든 노드·선 배열을 받아 값이 같은 원소는 이전 객체를 유지한 배열을 돌려주는 훅(WP-2805).
 * 왜 필요한가: useFlowElements 는 problems·지정표·선택 같은 입력이 새 객체로 바뀔 때마다 노드·선 배열을 처음부터 다시 만든다.
 * 내용이 같아도 객체가 전부 새것이면 ReactFlow 는 전부 바뀐 것으로 보고 모든 노드·선을 다시 그린다(노드 121개 그래프가 첫 진입에서 4번 전체 재렌더).
 * 이전 결과(prev)를 상태로 들고 next 가 바뀔 때만 비교한다(useMemo) — 비교 결과가 이전과 같으면(내용이 같은 재계산) 상태를 건드리지 않아 다시 그리기를 더 부르지 않는다.
 * 결과가 바뀌었을 때만 렌더 중 상태 조정으로 한 번 더 그려 곧바로 안정한 값으로 수렴한다.
 * 주의: next 는 반드시 useMemo 로 메모해 넘긴다 — 렌더마다 새 배열이면 매 렌더 전체를 다시 비교한다(깊은 비교 비용이 렌더마다 든다).
 */
export function useStableElements<T extends { id: string }>(next: readonly T[]): T[] {
  const [prev, setPrev] = useState<T[]>(() => next as T[])
  const out = useMemo(() => reconcileById(prev, next), [prev, next])
  if (out !== prev) setPrev(out)
  return out
}
