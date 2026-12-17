// useNewGroupMenuFocus — 「+ 새 그룹…」을 고른 뒤 닫힐 때만 Radix 의 포커스 복귀를 막는지 직접 확인한다(WP-2955).
// jsdom 은 실제 포커스 복귀 시점을 흉내 내지 못해, 훅이 돌려주는 핸들러를 가짜 이벤트로 부른다.
import { renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { useNewGroupMenuFocus } from './useNewGroupMenuFocus';

const fakeEvent = () => ({ preventDefault: vi.fn() }) as unknown as Event & { preventDefault: ReturnType<typeof vi.fn> };

test('newGroupPicked_closeAutoFocusPrevented_once_andOpenCallbackCalled', () => {
  const open = vi.fn();
  const { result } = renderHook(() => useNewGroupMenuFocus(open));
  result.current.onNewGroup();
  expect(open).toHaveBeenCalledTimes(1);

  const first = fakeEvent();
  result.current.onCloseAutoFocus(first);
  expect(first.preventDefault).toHaveBeenCalledTimes(1);

  // 기억은 한 번만 쓰인다 — 다음에 다른 항목으로 닫히면 포커스가 ⋯ 로 돌아간다.
  const second = fakeEvent();
  result.current.onCloseAutoFocus(second);
  expect(second.preventDefault).not.toHaveBeenCalled();
});

test('newGroupNotPicked_closeAutoFocusNotPrevented', () => {
  const open = vi.fn();
  const { result } = renderHook(() => useNewGroupMenuFocus(open));
  const e = fakeEvent();
  result.current.onCloseAutoFocus(e);
  expect(e.preventDefault).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});
