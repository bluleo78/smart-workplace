// 메일 끌어 옮기기(WP-2542) 화면 테스트 도우미 — jsdom 에서 dnd-kit PointerSensor 끌기를 흉내 낸다.
// pointerDown(행) → pointerMove(document) → pointerUp(document). 드롭 대상 사각형은 jsdom 이 레이아웃을 몰라 getBoundingClientRect 를 스텁한다.
import { act, fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

export type DragBox = { top: number; left?: number; width?: number; height?: number }

// 마지막 포인터 좌표 — moveDragBy·dropDrag 가 이어받는다.
let last = { x: 0, y: 0 }
// 마지막으로 누른 포인터 종류 — 이어지는 이동·뗌도 같은 종류로 보낸다.
let lastType = 'mouse'

const pointer = (x: number, y: number, buttons = 1) => ({
  pointerId: 1,
  pointerType: lastType,
  isPrimary: true,
  button: 0,
  buttons,
  clientX: x,
  clientY: y,
})

const rects = new Map<string, DragBox>()

/** data-testid 별 사각형을 정한다 — 적지 않은 요소는 0 사각형. 호출마다 이전 스텁을 덮는다(afterEach 의 restoreAllMocks 가 되돌린다). */
export function stubDragRects(boxes: Record<string, DragBox>): void {
  rects.clear()
  for (const [id, b] of Object.entries(boxes)) rects.set(id, b)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const b = rects.get(this.getAttribute('data-testid') ?? '')
    if (!b) return new DOMRect(0, 0, 0, 0)
    return new DOMRect(b.left ?? 0, b.top, b.width ?? 200, b.height ?? 30)
  })
}

/** 행에 포인터를 누른다(아직 끌기 시작 전) — 이후 moveDragBy 는 이 좌표에서 이어진다. */
export async function pressRow(
  row: HTMLElement,
  from: { x: number; y: number } = { x: 300, y: 100 },
  opts: { pointerType?: 'mouse' | 'pen' | 'touch' } = {},
): Promise<void> {
  last = { x: from.x, y: from.y }
  lastType = opts.pointerType ?? 'mouse'
  await act(async () => {
    fireEvent.pointerDown(row, pointer(from.x, from.y))
  })
}

/** 행을 잡고 10px 움직여 끌기를 시작한다(PointerSensor distance 5 를 넘김). */
export async function startRowDrag(
  row: HTMLElement,
  from: { x: number; y: number } = { x: 300, y: 100 },
  opts: { pointerType?: 'mouse' | 'pen' | 'touch' } = {},
): Promise<void> {
  await pressRow(row, from, opts)
  await moveDragBy(10, 0)
}

/** 지금 좌표에서 dx·dy 만큼 움직인다. */
export async function moveDragBy(dx: number, dy: number): Promise<void> {
  last = { x: last.x + dx, y: last.y + dy }
  await act(async () => {
    fireEvent.pointerMove(document, pointer(last.x, last.y))
  })
}

/** 스텁한 사각형(data-testid) 가운데로 움직인다. */
export async function moveDragTo(testId: string): Promise<void> {
  const b = rects.get(testId)
  if (!b) throw new Error(`stubDragRects 에 ${testId} 가 없습니다`)
  last = { x: (b.left ?? 0) + (b.width ?? 200) / 2, y: b.top + (b.height ?? 30) / 2 }
  await act(async () => {
    fireEvent.pointerMove(document, pointer(last.x, last.y))
  })
}

/** 마지막 좌표에서 포인터를 뗀다. */
export async function dropDrag(): Promise<void> {
  await act(async () => {
    fireEvent.pointerUp(document, pointer(last.x, last.y, 0))
  })
  // dnd-kit 은 끝난 뒤 50ms 에 document 의 click 차단을 거둔다 — 가짜 타이머면 넘겨 주어야 다음 테스트로 새지 않는다.
  if (vi.isFakeTimers()) await act(() => vi.advanceTimersByTimeAsync(60))
}
