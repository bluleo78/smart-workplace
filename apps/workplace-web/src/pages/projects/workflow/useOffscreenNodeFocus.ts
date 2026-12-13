import { useReactFlow } from '@xyflow/react'
import { type KeyboardEvent, useCallback, useEffect, useRef } from 'react'

/** 시야를 옮긴 뒤 노드가 그려지길 기다리는 최대 프레임 수 — 넘으면 포기하고 가까운 그려진 노드로 초점을 옮긴다 */
const OFFSCREEN_FOCUS_MAX_FRAMES = 30

/**
 * 화면 밖 노드가 끝내 안 그려질 때 초점을 줄 노드 — 이동 방향(앞=Tab, 뒤=Shift+Tab)에서 그래프 순서상 가장 가까운 「그려진」 노드.
 * 앞이면 현재보다 뒤 순서 중 가장 앞 것, 뒤면 현재보다 앞 순서 중 가장 뒤 것. 그 방향에 그려진 노드가 없으면 null.
 *
 * @param order 그래프 노드 키(그래프 순서)
 * @param drawn 지금 DOM 에 그려진 노드 키
 * @param currentId 이동을 시작한 노드 키
 * @param forward Tab(앞)이면 true, Shift+Tab(뒤)이면 false
 */
export function fallbackNode(order: string[], drawn: string[], currentId: string, forward: boolean): string | null {
  const at = order.indexOf(currentId)
  if (at < 0) return null
  const drawnSet = new Set(drawn)
  if (forward) return order.slice(at + 1).find((id) => drawnSet.has(id)) ?? null
  return order.slice(0, at).reverse().find((id) => drawnSet.has(id)) ?? null
}

/** 캔버스 안에 그려진 노드 요소 — 없으면 null. 키는 속성 선택자 문자열에 넣으므로 따옴표·역슬래시를 이스케이프한다 */
function drawnNode(canvas: HTMLElement, id: string): HTMLElement | null {
  return canvas.querySelector<HTMLElement>(`.react-flow__node[data-id="${id.replace(/["\\]/g, '\\$&')}"]`)
}

/**
 * 화면 밖 노드를 그리지 않는 그래프(onlyRenderVisibleElements, WP-2805)의 Tab 이동.
 *
 * 왜 필요한가: 노드가 키보드로 닿는 자리는 DOM 의 Tab 순서(.react-flow__node, tabindex 0)뿐이다. 가상화하면 화면 밖 노드는 DOM 에 없어
 * 마지막으로 그려진 노드에서 Tab 을 누르면 다음 노드 대신 캔버스 밖(미니맵·배율 단추 등)으로 빠져 나머지 노드에 키보드로 닿을 수 없다.
 * 그래서 Tab·Shift+Tab 의 「다음/이전 노드」(그래프 노드 순서)가 아직 그려지지 않았으면 브라우저 기본 이동을 막고,
 * 그 노드가 화면 가운데 오도록 시야를 옮겨(배율은 그대로, 애니메이션 없이) 그려지게 한 뒤 초점을 준다.
 * 다음 노드가 이미 그려져 있으면 아무것도 하지 않아 브라우저 기본 Tab 이동에 맡긴다 — 노드가 40개 미만이면(enabled=false) 이 훅은 늘 아무것도 하지 않는다.
 *
 * @param enabled 가상화를 켠 그래프인지 — 꺼져 있으면 키 처리를 하지 않는다
 * @param onPan 시야를 옮기기 직전에 부른다 — 사용자가 시야를 만진 것으로 쳐 크기 변화 다시 맞춤이 되돌리지 않게(편집기의 markViewTouched)
 * @returns ReactFlow 의 onKeyDown 에 걸 처리기
 */
export function useOffscreenNodeFocus(enabled: boolean, onPan?: () => void): (event: KeyboardEvent<HTMLElement>) => void {
  const flow = useReactFlow()
  // 초점을 줄 노드가 그려지길 기다리는 타이머 — 새 이동이 오거나 사라질 때 걷는다
  const pending = useRef<number | null>(null)
  const cancelPending = useCallback(() => {
    if (pending.current !== null) cancelAnimationFrame(pending.current)
    pending.current = null
  }, [])
  useEffect(() => cancelPending, [cancelPending])

  return useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (!enabled || event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    // 초점이 노드 자체에 있을 때만 — 캔버스의 다른 요소(단추·메뉴)·노드 안쪽 요소의 Tab 은 그대로 둔다
    const nodeEl = (event.target as HTMLElement).closest<HTMLElement>('.react-flow__node')
    const canvas = nodeEl?.closest<HTMLElement>('.react-flow')
    const currentId = nodeEl?.getAttribute('data-id')
    if (!nodeEl || !canvas || !currentId) return
    if (event.target !== nodeEl) return
    // 그래프 노드 순서(= 그려진 노드의 DOM 순서와 같은 순서)에서 다음·이전 노드
    const order = flow.getNodes()
    const at = order.findIndex((node) => node.id === currentId)
    const target = at < 0 ? undefined : order[at + (event.shiftKey ? -1 : 1)]
    // 끝에서 더 나아갈 노드가 없으면 캔버스 밖으로 나가는 기본 Tab 이동에 맡긴다
    if (!target) return
    const find = () => drawnNode(canvas, target.id)
    // 이미 그려져 있으면 브라우저가 DOM 순서로 그 노드에 초점을 준다
    if (find()) return
    const internal = flow.getInternalNode(target.id)
    const width = internal?.measured.width ?? target.width ?? 0
    const height = internal?.measured.height ?? target.height ?? 0
    const origin = internal?.internals.positionAbsolute ?? target.position
    event.preventDefault()
    onPan?.()
    cancelPending()
    void flow.setCenter(origin.x + width / 2, origin.y + height / 2, { zoom: flow.getZoom(), duration: 0 })
    // 시야가 바뀐 뒤 노드가 그려질 때까지 몇 프레임 기다려 초점을 준다.
    // - 기다리는 동안 사용자가 다른 곳(다른 노드·단추·입력)을 눌러 초점이 옮겨 갔으면 포기한다 — 늦게 그려진 노드가 초점을 빼앗지 않게.
    //   초점이 원래 노드이거나(아직 그려져 있음) body(원래 노드가 시야 밖으로 밀려 사라짐)일 때만 우리 이동으로 본다.
    // - 끝내 안 그려지면(노드가 지워짐 등) Tab 이 죽지 않게 가까운 그려진 노드로 초점을 옮긴다(fallbackNode).
    const stillOurs = () => {
      const active = document.activeElement
      return active === null || active === document.body || active === nodeEl
    }
    let frames = 0
    const tick = () => {
      pending.current = null
      if (!stillOurs()) return
      const el = find()
      if (el) { el.focus(); return }
      if (++frames < OFFSCREEN_FOCUS_MAX_FRAMES) { pending.current = requestAnimationFrame(tick); return }
      const ids = order.map((node) => node.id)
      const fallbackId = fallbackNode(ids, ids.filter((id) => drawnNode(canvas, id)), currentId, !event.shiftKey)
      const fallbackEl = fallbackId === null ? null : drawnNode(canvas, fallbackId)
      // 원래 노드가 아직 그려져 있으면 거기로 돌려 초점이 body 로 떨어지지 않게 한다
      ;(fallbackEl ?? (nodeEl.isConnected ? nodeEl : null))?.focus()
    }
    pending.current = requestAnimationFrame(tick)
  }, [enabled, flow, onPan, cancelPending])
}
