// 홈 대시보드 편집 모드의 충돌 판정(WP-2734에서 DashboardWidgetList 로부터 분리) — 순수 함수라 DOM 없이 테스트한다.
import { closestCenter, type CollisionDetection, pointerWithin, rectIntersection } from '@dnd-kit/core'

// 키보드로 "이동했다"고 보는 최소 거리(px) — 부동소수 오차를 넘겨 실제로 옮겨진 경우만 센다.
const MOVED_EPSILON = 1

// 충돌 판정 — closestCenter 는 "드래그 중인 카드 자체의 rect 중심"과 다른 카드 rect 중심 간의
// 거리로 over 를 정한다. wide(col-span-3) 위젯을 드래그하면 그 오버레이도 전체 폭(3컬럼) 크기를
// 그대로 유지하므로 중심 x 좌표가 그리드 가운데(2번째 컬럼) 근처에 고정돼, 실제 마우스 포인터가
// 1번째 컬럼 카드 위에 있어도 2번째 컬럼 카드가 더 가깝게 계산되어 엉뚱한 위치로 건너뛴다(#645).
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
