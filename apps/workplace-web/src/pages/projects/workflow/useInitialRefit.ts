import { useNodesInitialized } from '@xyflow/react'
import { type RefObject, useCallback, useEffect, useRef } from 'react'

/**
 * 노드를 다 잰 뒤 한 번 거는 처음 맞춤(WP-2282) — 편집기와 읽기 전용 캔버스가 함께 쓴다.
 * ReactFlow 내장 fitView 는 80% 에서도 넘치는 큰 그래프를 위 정렬하지 못하므로, 노드 크기가 정해진 뒤 fitNow(0) 로 같은 시야를 직접 건다.
 *
 * - 완료 표시는 실제로 맞췄을 때만 한다 — 캔버스 크기 0·노드 없음에 막히면 retryKey(노드 목록)가 바뀔 때 다시 시도한다.
 * - 사용자가 이미 시야를 만졌거나(viewTouched) skip 이면(편집기 서랍이 열린 채 잼 — 닫을 때 서랍을 연 동안의 시야를 되돌리지 않게)
 *   맞추지 않고 이 한 번을 쓰고 넘긴다.
 * - 크기 변화 다시 맞춤처럼 다른 경로가 이미 맞췄으면 markDone 으로 알려 뒤늦은 노드 변화가 시야를 다시 튀게 하지 않는다.
 *
 * @param fitNow 지금 시야를 맞추고 실제로 맞췄으면 true 를 돌려주는 함수
 * @param viewTouched 사용자가 시야를 만졌는지
 * @param skip 이번에는 맞추지 않고 넘길지
 * @param retryKey 바뀌면 막혔던 처음 맞춤을 다시 시도하는 값(노드 목록)
 * @returns markDone — 다른 경로가 맞췄을 때 부른다
 */
export function useInitialRefit(fitNow: (duration?: number) => boolean, viewTouched: RefObject<boolean>, skip: boolean, retryKey: unknown): () => void {
  const nodesInitialized = useNodesInitialized()
  const done = useRef(false)
  useEffect(() => {
    if (!nodesInitialized || done.current) return
    if (viewTouched.current || skip) { done.current = true; return }
    if (fitNow(0)) done.current = true
  }, [nodesInitialized, fitNow, viewTouched, skip, retryKey])
  return useCallback(() => { done.current = true }, [])
}
