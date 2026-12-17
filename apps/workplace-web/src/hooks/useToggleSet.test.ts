// @vitest-environment jsdom
// useToggleSet — 넣고 빼기·토글 함수 참조 유지를 지킨다(WP-2961).
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useToggleSet } from './useToggleSet';

describe('useToggleSet', () => {
  it('처음엔 비어 있고, 같은 키를 두 번 토글하면 넣었다가 뺀다', () => {
    const { result } = renderHook(() => useToggleSet<string>());
    expect(result.current[0].size).toBe(0);
    act(() => result.current[1]('group:1'));
    expect([...result.current[0]]).toEqual(['group:1']);
    act(() => result.current[1]('group:2'));
    act(() => result.current[1]('group:1'));
    expect([...result.current[0]]).toEqual(['group:2']);
  });

  it('토글 함수는 다시 그려도 같은 참조다', () => {
    const { result, rerender } = renderHook(() => useToggleSet<string>());
    const first = result.current[1];
    act(() => first('a'));
    rerender();
    expect(result.current[1]).toBe(first);
  });
});
