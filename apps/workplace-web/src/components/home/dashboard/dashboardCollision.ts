// 홈 대시보드 편집 모드의 충돌 판정(WP-2734에서 DashboardWidgetList 로부터 분리) — 순수 함수라 DOM 없이 테스트한다.
import { type ClientRect, closestCenter, type CollisionDetection, pointerWithin, rectIntersection } from '@dnd-kit/core'

// 키보드로 "이동했다"고 보는 최소 거리(px) — 부동소수 오차를 넘겨 실제로 옮겨진 경우만 센다.
const MOVED_EPSILON = 1

// 충돌 판정 — closestCenter 는 "드래그 중인 카드 자체의 rect 중심"과 다른 카드 rect 중심 간의
// 거리로 over 를 정한다. 전체 폭 위젯을 드래그하면 끄는 카드도 전체 폭 크기를 그대로 유지하므로
// 중심 x 좌표가 가운데 열 근처에 고정돼, 실제 마우스 포인터가 왼쪽 열 카드 위에 있어도
// 가운데 열 카드가 더 가깝게 계산되어 엉뚱한 위치로 건너뛴다(#645).
// 포인터의 실제 좌표가 어느 카드 rect 안에 들어있는지로 판정하는 pointerWithin 을 우선 사용하면
// 드래그 중인 카드의 크기/모양과 무관하게 정확한 over 를 얻을 수 있다. 포인터가 카드 사이 여백 등
// 어떤 rect 에도 속하지 않는 경우를 위해 rectIntersection → closestCenter 순으로 폴백한다.
//
// 키보드(포인터 좌표 없음, WP-2734) — sortableKeyboardCoordinates 는 사각형을 이웃의 변에 맞추므로, 옮긴 카드의 사각형은
// 원래 자리(자기 자신)와 이웃에 함께 걸친다. rectIntersection 은 겹침 비율이 큰 자기 자신을 1순위로 돌려 over 가 제자리에
// 머물러 놓아도 순서가 안 바뀐다. 그래서 이미 옮겨졌는데(원래 자리와 사각형이 다름) 1순위가 자기 자신이면 겹치는 다른 후보를
// 1순위로 올린다. 집은 직후(원래 자리)는 자기 자신 그대로 두고, 겹치는 다른 후보가 없으면 자기 자신을 돌려준다.
export const dashboardCollisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args)
  if (pointerCollisions.length > 0) return pointerCollisions
  const rectCollisions = rectIntersection(args)
  if (rectCollisions.length > 0) {
    if (args.pointerCoordinates == null && rectCollisions[0].id === args.active.id) {
      const origin = args.droppableRects.get(args.active.id)
      const moved =
        origin != null &&
        (Math.abs(origin.top - args.collisionRect.top) > MOVED_EPSILON ||
          Math.abs(origin.left - args.collisionRect.left) > MOVED_EPSILON)
      if (moved) {
        const other = rectCollisions.find((c) => c.id !== args.active.id)
        if (other) return [other, ...rectCollisions.filter((c) => c !== other)]
      }
    }
    return rectCollisions
  }
  return closestCenter(args)
}

/** 값 v 가 구간 [min, max] 에서 떨어진 거리 — 안이면 0. */
function gapTo(v: number, min: number, max: number): number {
  return Math.max(0, min - v, v - max)
}

/**
 * 카드 밖 빈 곳에 있는 포인터가 가리키는 카드(WP-3327) — 열 높이가 제각각이라 짧은 열 아래가 넓게 빈다.
 * 전체 폭 카드는 위아래 묶음을 나누므로, 포인터가 있는 묶음의 한 칸 카드 중에서만 고른다 — 전체 폭 카드 너머로 가지 않는다.
 * 포인터가 있는 열(가로 거리 0)이 먼저고, 그 열이 비었으면 가장 가까운 열이다. 같은 열 안에서는 세로로 가까운 카드다.
 * 묶음에 한 칸 카드가 없으면(전체 폭 카드 사이) 세로로 가장 가까운 카드다.
 */
function cardNearPointer(args: Parameters<CollisionDetection>[0]) {
  const { pointerCoordinates: pointer, droppableRects, droppableContainers } = args
  if (!pointer) return undefined
  const cards = droppableContainers.flatMap((container) => {
    const rect = droppableRects.get(container.id)
    return rect ? [{ container, rect }] : []
  })
  const gapX = (r: ClientRect) => gapTo(pointer.x, r.left, r.right)
  const gapY = (r: ClientRect) => gapTo(pointer.y, r.top, r.bottom)
  // 전체 폭 여부는 카드가 실어 준 값(EditableWidgetCard 의 data.wide)으로 본다 — 열 배치(layoutBlocks)와 같은 판정이다.
  const fullWidth = cards.filter(({ container }) => container.data.current?.wide)
  // 포인터와 카드 사이에 전체 폭 카드가 끼어 있으면 다른 묶음이다.
  const inGroup = cards.filter(
    ({ container, rect }) =>
      !container.data.current?.wide &&
      !fullWidth.some(
        ({ rect: w }) => (w.bottom > pointer.y && w.bottom <= rect.top) || (w.top < pointer.y && w.top >= rect.bottom),
      ),
  )
  const [nearest] = (inGroup.length > 0 ? inGroup : cards).sort(
    (a, b) => gapX(a.rect) - gapX(b.rect) || gapY(a.rect) - gapY(b.rect),
  )
  return nearest?.container
}

// 데스크톱 세 열 배치(WP-3327) — 키보드 좌표(columnKeyboardCoordinates)는 끄는 카드의 왼쪽 위를 목표 카드의 왼쪽 위에 맞춘다.
// 카드마다 폭·높이가 달라 겹침 비율로는 목표를 알 수 없으므로, 왼쪽 위가 가장 가까운 카드(집은 직후는 자기 자신)를 over 로 잡는다.
// 포인터로 끌 때는 포인터 아래 카드가 먼저고, 카드 밖 빈 곳이면 그 열의 가까운 카드(cardNearPointer)다 — 끄는 카드의 겹침으로
// 고르면 짧은 열 아래에 놓은 카드가 제자리에 남거나 옆 열로 간다.
export const desktopCollisionDetection: CollisionDetection = (args) => {
  if (args.pointerCoordinates != null) {
    const hits = pointerWithin(args)
    if (hits.length > 0) return hits
    const near = cardNearPointer(args)
    return near ? [{ id: near.id, data: { droppableContainer: near, value: 0 } }] : dashboardCollisionDetection(args)
  }
  const { collisionRect, droppableRects, droppableContainers } = args
  return droppableContainers
    .flatMap((droppableContainer) => {
      const rect = droppableRects.get(droppableContainer.id)
      if (!rect) return []
      const value = Math.hypot(rect.left - collisionRect.left, rect.top - collisionRect.top)
      return [{ id: droppableContainer.id, data: { droppableContainer, value } }]
    })
    .sort((a, b) => a.data.value - b.data.value)
}
