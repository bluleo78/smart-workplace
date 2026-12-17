// @vitest-environment jsdom
import type { DroppableContainer } from '@dnd-kit/core';
import { expect, test } from 'vitest';

import { createSkippingKeyboardCoordinates, isKeyboardDrag } from './keyboardCoordinates';

// 가짜 후보 — sortableKeyboardCoordinates 가 쓰는 getEnabled()·get(id) 와 rect·node 만 갖춘다.
function rect(top: number): ClientRect {
  return { top, bottom: top + 40, left: 0, right: 200, width: 200, height: 40 } as ClientRect;
}
function drop(id: string, top: number): DroppableContainer {
  return { id, disabled: false, node: { current: document.createElement('div') }, rect: { current: rect(top) }, data: { current: {} } } as unknown as DroppableContainer;
}

// 화면 순서: 1(그룹 A 항목) · group:2(머리줄) · empty:2(비어 있음) · 3(그룹 B 항목). 3 을 집고 ↑.
const cs = [drop('1', 0), drop('group:2', 40), drop('empty:2', 80), drop('3', 120)];
const byId = new Map(cs.map((c) => [c.id, c]));
function press(skip: (id: string) => boolean) {
  const containers = { getEnabled: () => cs, get: (id: string) => byId.get(id) } as never;
  const r = rect(120);
  return createSkippingKeyboardCoordinates(skip)(new KeyboardEvent('keydown', { code: 'ArrowUp' }), {
    active: '3',
    currentCoordinates: { x: 0, y: 120 },
    context: {
      active: { id: '3', data: { current: {} }, rect: { current: { initial: r, translated: r } } },
      collisionRect: r,
      droppableRects: new Map(cs.map((c) => [c.id, c.rect.current!])),
      droppableContainers: containers,
      over: { id: '3' },
      scrollableAncestors: [],
    },
  } as never);
}

test('머리줄을 건너뛰어 ↑ 가 비어 있음 줄에 멈춘다', () => {
  expect(press((id) => id.startsWith('group:'))).toEqual({ x: 0, y: 80 });
});

test('skip 이 없으면 머리줄을 지나 ↑ 하면 머리줄이 정지 지점이다', () => {
  // 비어 있음 줄에서 한 번 더 ↑ — 머리줄을 건너뛰면 1번 줄, 안 건너뛰면 머리줄.
  const r = rect(80);
  const containers = { getEnabled: () => cs, get: (id: string) => byId.get(id) } as never;
  const up = (skip: (id: string) => boolean) =>
    createSkippingKeyboardCoordinates(skip)(new KeyboardEvent('keydown', { code: 'ArrowUp' }), {
      active: 'empty:2',
      currentCoordinates: { x: 0, y: 80 },
      context: {
        active: { id: 'empty:2', data: { current: {} }, rect: { current: { initial: r, translated: r } } },
        collisionRect: r,
        droppableRects: new Map(cs.map((c) => [c.id, c.rect.current!])),
        droppableContainers: containers,
        over: { id: 'empty:2' },
        scrollableAncestors: [],
      },
    } as never);
  expect(up(() => false)).toEqual({ x: 0, y: 40 });
  expect(up((id) => id.startsWith('group:'))).toEqual({ x: 0, y: 0 });
});

// 키보드로 시작한 끌기만 true — 접힌 그룹 맨 끝 규칙을 키보드 놓기에만 쓰려는 판정(WP-2961).
test('isKeyboardDrag_onlyKeyboardActivator', () => {
  expect(isKeyboardDrag(new KeyboardEvent('keydown', { code: 'Space' }))).toBe(true);
  expect(isKeyboardDrag(new Event('pointerdown'))).toBe(false);
  expect(isKeyboardDrag(new MouseEvent('mousedown'))).toBe(false);
  expect(isKeyboardDrag(null)).toBe(false);
});
