import { expect, test } from 'vitest';

import { moveBy, moveTo } from './order';

test('moveBy — 중간 항목을 위·아래로 한 칸 옮긴다', () => {
  expect(moveBy([1, 2, 3], 2, -1)).toEqual([2, 1, 3]);
  expect(moveBy([1, 2, 3], 2, 1)).toEqual([1, 3, 2]);
});

test('moveBy — 맨 위에서 위로, 맨 아래에서 아래로, 없는 id 는 null', () => {
  expect(moveBy([1, 2, 3], 1, -1)).toBeNull();
  expect(moveBy([1, 2, 3], 3, 1)).toBeNull();
  expect(moveBy([1, 2, 3], 9, 1)).toBeNull();
});

test('moveTo — 다른 항목 자리로 옮기고, 같은 자리·없는 id 는 null', () => {
  expect(moveTo([1, 2, 3], 1, 3)).toEqual([2, 3, 1]);
  expect(moveTo([1, 2, 3], 3, 1)).toEqual([3, 1, 2]);
  expect(moveTo([1, 2, 3], 2, 2)).toBeNull();
  expect(moveTo([1, 2, 3], 9, 2)).toBeNull();
  expect(moveTo([1, 2, 3], 1, 9)).toBeNull();
});
