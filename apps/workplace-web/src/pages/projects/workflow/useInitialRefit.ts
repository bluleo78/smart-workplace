import { useNodesInitialized, useReactFlow, useReactFlowStoreApi } from '@xyflow/react'
import { type RefObject, useCallback, useEffect, useRef } from 'react'

/** ReactFlow 가 처음 쥐는 시야(defaultViewport) — 아무도 시야를 옮기지 않았는지 가린다 */
const isInitialViewport = (v: { x: number; y: number; zoom: number }) => v.x === 0 && v.y === 0 && v.zoom === 1

/**
 * 노드를 다 잰 뒤 한 번 거는 처음 맞춤(WP-2282) — 편집기와 읽기 전용 캔버스가 함께 쓴다.
 * ReactFlow 내장 fitView 는 80% 에서도 넘치는 큰 그래프를 위 정렬하지 못하므로, 노드 크기가 정해진 뒤 fitNow(0) 로 같은 시야를 직접 건다.
 *
 * - 완료 표시는 실제로 맞췄을 때만 한다 — 캔버스 크기 0·노드 없음에 막히면 retryKey 가 바뀔 때(그래프가 다시 계산될 때) 다시 시도한다.
 * - 사용자가 이미 시야를 만졌거나(viewTouched) skip 이면(편집기 서랍이 열린 채 잼 — 닫을 때 서랍을 연 동안의 시야를 되돌리지 않게)
 *   맞추지 않고 이 한 번을 쓰고 넘긴다.
 * - 크기 변화 다시 맞춤처럼 다른 경로가 이미 맞췄으면 markDone 으로 알려 뒤늦은 노드 변화가 시야를 다시 튀게 하지 않는다.
 * - 가상화한 그래프(virtualized, WP-2805)는 그려지지 않은 노드가 끝내 측정되지 않아 useNodesInitialized 가 true 가 되지 않으므로
 *   (내장 fitView 도 불발) 측정을 기다리지 않고 맞춘다 — 노드 크기는 처음부터 안다(nodeSize). 내장 fitView 를 대신하므로 skip 이어도 한 번 맞춘다.
 *   단 skip(서랍이 열림)인데 시야가 이미 처음 자리에서 움직였으면(막혔던 맞춤이 늦게 재시도될 때 서랍 노드로 드러낸 시야) 되돌리지 않고 넘긴다.
 *
 * @param fitNow 지금 시야를 맞추고 실제로 맞췄으면 true 를 돌려주는 함수
 * @param viewTouched 사용자가 시야를 만졌는지
 * @param skip 이번에는 맞추지 않고 넘길지
 * @param retryKey 바뀌면 막혔던 처음 맞춤을 다시 시도하는 값(그래프가 다시 계산될 때마다 새로 만들어지는 노드 배열)
 * @param virtualized 화면 밖 노드를 그리지 않는 그래프인지
 * @returns markDone — 다른 경로가 맞췄을 때 부른다
 */
export function useInitialRefit(fitNow: (duration?: number) => boolean, viewTouched: RefObject<boolean>, skip: boolean, retryKey: unknown, virtualized: boolean): () => void {
  const nodesInitialized = useNodesInitialized()
  const flow = useReactFlow()
  const done = useRef(false)
  // 가상화한 그래프는 내장 fitView 예약을 비운다 — 안 비우면 첫 측정 때 그려진 일부만으로 내장 맞춤이 돌아 아래 fitNow 의 시야를 덮어쓴다.
  // 마운트 직후(측정 콜백보다 먼저) 돈다. fitView prop 은 건드리지 않는다 — 껐다 켜면 다시 예약돼 시야가 튄다.
  const { optionsStore } = useReactFlowStoreApi()
  useEffect(() => {
    if (virtualized) optionsStore.setState({ fitViewQueued: false, fitViewOptions: undefined })
  }, [virtualized, optionsStore])
  const ready = nodesInitialized || virtualized
  useEffect(() => {
    if (!ready || done.current) return
    if (viewTouched.current || (skip && !virtualized)) { done.current = true; return }
    // 가상화한 그래프는 서랍이 열려 있어도 내장 fitView 를 대신해 개요 맞춤을 한 번 건다 — 단 그 전에 시야가 이미 움직였으면(서랍 노드로 드러내기 등)
    // 그 시야를 되돌리지 않고 이 한 번을 넘긴다. 처음 맞춤이 캔버스 크기 0 에 막혀 늦게 재시도될 때 일어난다(초기 시야 (0,0,1) 그대로인지로 가린다).
    if (skip && virtualized && !isInitialViewport(flow.getViewport())) { done.current = true; return }
    if (fitNow(0)) done.current = true
  }, [ready, fitNow, viewTouched, skip, retryKey, virtualized, flow])
  return useCallback(() => { done.current = true }, [])
}
