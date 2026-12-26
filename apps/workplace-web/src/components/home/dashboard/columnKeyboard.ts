// 홈 편집(데스크톱 열 배치)의 키보드 이동(WP-3327) — 화살표마다 갈 카드를 사각형만으로 정한다.
// sortableKeyboardCoordinates 는 행이 맞는 격자를 전제해, 높이가 제각각인 열 배치에서는 엉뚱한 카드를 고른다.
import type { ClientRect, KeyboardCoordinateGetter } from '@dnd-kit/core'

export type MoveKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'

// 반올림 오차 여유(px) — 열 사이 간격(16px)보다 훨씬 작다.
const EPSILON = 1

/** 두 사각형의 세로 거리 — 겹치면 0. */
function verticalGap(a: ClientRect, b: ClientRect): number {
  return Math.max(0, a.top - b.bottom, b.top - a.bottom)
}

/**
 * 지금 카드에서 key 방향으로 갈 카드 id. 갈 곳이 없으면 null.
 * - 위·아래: 가로로 겹치는 카드 중 변 사이 거리가 가장 짧은 것, 같으면 왼쪽(전체 폭 카드 아래의 열 묶음이면 왼쪽 열).
 * - 좌·우: 지금 카드 바깥쪽의 가장 가까운 열에서 세로 거리가 가장 짧은 것, 같으면 top 이 가까운 것.
 */
export function nextCardId(key: MoveKey, currentId: string, rects: ReadonlyMap<string, ClientRect>): string | null {
  const current = rects.get(currentId)
  if (!current) return null
  let others = [...rects].filter(([id]) => id !== currentId)

  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const down = key === 'ArrowDown'
    const distance = (r: ClientRect) => (down ? r.top - current.bottom : current.top - r.bottom)
    const [best] = others
      .filter(([, r]) => r.left < current.right - EPSILON && r.right > current.left + EPSILON)
      .filter(([, r]) => (down ? r.top > current.top + EPSILON : r.top < current.top - EPSILON))
      .sort(([, a], [, b]) => distance(a) - distance(b) || a.left - b.left)
    return best?.[0] ?? null
  }

  const right = key === 'ArrowRight'
  others = others.filter(([, r]) =>
    right ? r.left >= current.right - EPSILON : r.right <= current.left + EPSILON,
  )
  const columnDistance = (r: ClientRect) => Math.abs(r.left - current.left)
  const nearest = Math.min(...others.map(([, r]) => columnDistance(r)))
  const [best] = others
    .filter(([, r]) => columnDistance(r) <= nearest + EPSILON)
    .sort(
      ([, a], [, b]) =>
        verticalGap(current, a) - verticalGap(current, b) ||
        Math.abs(a.top - current.top) - Math.abs(b.top - current.top),
    )
  return best?.[0] ?? null
}

const MOVE_KEYS: readonly string[] = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] satisfies MoveKey[]

/**
 * dnd-kit KeyboardSensor 의 좌표 계산 — 화살표만 처리하고, 끄는 카드를 다음 카드의 왼쪽 위에 맞춘다.
 * 지금 카드는 놓을 자리(over), 아직 없으면 집은 카드다. 갈 곳이 없으면 undefined(그대로 둔다).
 * 좌·우는 갈 카드를 먼저 화면에 들인다 — KeyboardSensor 는 위·아래로 갈 때만 세로로 스크롤해, 열 높이가 크게 다르면
 * 놓을 자리가 화면 밖에 남는다. droppableRects 의 사각형은 스크롤을 뺀 지금 위치를 돌려주므로 스크롤한 뒤에 읽는다.
 */
export const columnKeyboardCoordinates: KeyboardCoordinateGetter = (event, { context }) => {
  if (!MOVE_KEYS.includes(event.code)) return undefined
  const key = event.code as MoveKey
  event.preventDefault()
  const currentId = context.over?.id ?? context.active?.id
  if (currentId == null) return undefined
  // 홈 위젯 id 는 문자열이라 그대로 문자열 키 표로 옮긴다.
  const rects = new Map([...context.droppableRects].map(([id, rect]) => [String(id), rect]))
  const nextId = nextCardId(key, String(currentId), rects)
  const target = nextId == null ? undefined : rects.get(nextId)
  if (nextId == null || !target) return undefined
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const node = context.droppableContainers.get(nextId)?.node.current
    node?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  }
  return { x: target.left, y: target.top }
}
