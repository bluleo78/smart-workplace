// @vitest-environment jsdom
// useToggleSet — 넣고 빼기·토글 함수 참조 유지를 지킨다(WP-2961).
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { retainKeys, useToggleSet } from './useToggleSet';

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

  it('remove 는 키를 빼고, 없는 키면 모음 참조를 그대로 둔다 (WP-2961)', () => {
    const { result } = renderHook(() => useToggleSet<string>());
    act(() => result.current[1]('a'));
    const before = result.current[0];
    act(() => result.current[2]('zzz'));
    expect(result.current[0]).toBe(before);
    act(() => result.current[2]('a'));
    expect(result.current[0].size).toBe(0);
  });

  it('validKeys 에 없는 키는 정리한다 — 지워진 그룹의 머리줄 id 가 남지 않는다 (WP-2961)', () => {
    const { result, rerender } = renderHook(({ valid }) => useToggleSet<string>(valid), {
      initialProps: { valid: ['group:1', 'group:2'] },
    });
    act(() => result.current[1]('group:1'));
    act(() => result.current[1]('group:2'));
    expect([...result.current[0]].sort()).toEqual(['group:1', 'group:2']);
    // group:2 가 지워졌다
    rerender({ valid: ['group:1'] });
    expect([...result.current[0]]).toEqual(['group:1']);
  });

  it('정리할 키가 없으면 모음 참조가 바뀌지 않는다', () => {
    const { result, rerender } = renderHook(({ valid }) => useToggleSet<string>(valid), {
      initialProps: { valid: ['a', 'b'] },
    });
    act(() => result.current[1]('a'));
    const before = result.current[0];
    rerender({ valid: ['a', 'b', 'c'] });
    expect(result.current[0]).toBe(before);
  });
});

describe('retainKeys', () => {
  it('유효한 키만 남기고, 뺄 게 없으면 같은 참조를 돌려준다', () => {
    const set = new Set(['a', 'b']);
    expect(retainKeys(set, ['a', 'b', 'c'])).toBe(set);
    expect([...retainKeys(set, new Set(['b']))]).toEqual(['b']);
    expect(retainKeys(set, []).size).toBe(0);
  });
});
