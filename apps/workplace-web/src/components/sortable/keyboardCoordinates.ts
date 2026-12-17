// 키보드 좌표 계산기 — 일부 놓을 자리(예: 그룹 머리줄)를 키보드 정지 지점에서 뺀다(WP-2916).
// 머리줄은 마우스로는 놓을 자리지만, 키보드가 거기서 멈추면 바로 윗줄과 같은 결과인데 방향키만 한 번 더 눌러야 하고
// 낭독도 「<그룹> N번째 자리」가 아니라 머리줄 문구가 된다.

import type { KeyboardCoordinateGetter } from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';

/**
 * 후보 놓을 자리(droppableContainers)에서 skip 이 참인 id 를 뺀 키보드 좌표 계산기를 만든다.
 * sortableKeyboardCoordinates 는 getEnabled()·get(id) 만 쓰므로, Map 상속 객체 대신 두 메서드만 가진 얇은 래퍼로 거른다.
 * 마우스 충돌 감지는 이 계산기를 거치지 않으므로 거른 자리도 마우스로는 그대로 놓을 수 있다.
 */
export function createSkippingKeyboardCoordinates(skip: (id: string) => boolean): KeyboardCoordinateGetter {
  return (event, args) => {
    const { droppableContainers } = args.context;
    const filtered = {
      getEnabled: () => droppableContainers.getEnabled().filter((c) => !skip(String(c.id))),
      get: (id: Parameters<typeof droppableContainers.get>[0]) => droppableContainers.get(id),
    } as unknown as typeof droppableContainers;
    return sortableKeyboardCoordinates(event, { ...args, context: { ...args.context, droppableContainers: filtered } });
  };
}

/** 끌기를 시작한 입력이 키보드인지(WP-2961) — dnd-kit 의 activatorEvent 로 가른다. 마우스·터치 끌기는 false. */
export function isKeyboardDrag(activatorEvent: Event | null): boolean {
  return typeof KeyboardEvent !== 'undefined' && activatorEvent instanceof KeyboardEvent;
}
