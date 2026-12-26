// useMenuPickFocus — 입력을 여는 항목(「+ 새 그룹…」·「이름 바꾸기」)을 고른 뒤 닫힐 때만 Radix 의 포커스 복귀를 막는지 직접 확인한다(WP-2955·WP-3673).
// jsdom 은 실제 포커스 복귀 시점을 흉내 내지 못해, 훅이 돌려주는 핸들러를 가짜 이벤트로 부른다.
import { renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { useMenuPickFocus } from './useMenuPickFocus';

const fakeEvent = () => ({ preventDefault: vi.fn() }) as unknown as Event & { preventDefault: ReturnType<typeof vi.fn> };

test('itemPicked_closeAutoFocusPrevented_once_andOpenCallbackCalled', () => {
  const open = vi.fn();
  const { result } = renderHook(() => useMenuPickFocus(open));
  result.current.onPick();
  expect(open).toHaveBeenCalledTimes(1);

  const first = fakeEvent();
  result.current.onCloseAutoFocus(first);
  expect(first.preventDefault).toHaveBeenCalledTimes(1);

  // 기억은 한 번만 쓰인다 — 다음에 다른 항목으로 닫히면 포커스가 ⋯ 로 돌아간다.
  const second = fakeEvent();
  result.current.onCloseAutoFocus(second);
  expect(second.preventDefault).not.toHaveBeenCalled();
});

test('itemNotPicked_closeAutoFocusNotPrevented', () => {
  const open = vi.fn();
  const { result } = renderHook(() => useMenuPickFocus(open));
  const e = fakeEvent();
  result.current.onCloseAutoFocus(e);
  expect(e.preventDefault).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

test('itemPicked_focusTargetCalled_onlyWhenClosedByPick', () => {
  const focusTarget = vi.fn();
  const { result } = renderHook(() => useMenuPickFocus(vi.fn(), focusTarget));
  result.current.onCloseAutoFocus(fakeEvent());
  expect(focusTarget).not.toHaveBeenCalled();

  result.current.onPick();
  result.current.onCloseAutoFocus(fakeEvent());
  expect(focusTarget).toHaveBeenCalledTimes(1);
});

test('itemPicked_reopenedBeforeCloseFinished_pickForgotten', () => {
  const { result } = renderHook(() => useMenuPickFocus(vi.fn()));
  // 고른 뒤 닫힘 처리 없이 다시 열렸다 — 이번에 그냥 닫으면 포커스가 ⋯ 로 돌아가야 한다.
  result.current.onPick();
  result.current.onOpenChange(false);
  result.current.onOpenChange(true);
  const e = fakeEvent();
  result.current.onCloseAutoFocus(e);
  expect(e.preventDefault).not.toHaveBeenCalled();
});
