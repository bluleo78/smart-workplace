// useProgressiveRows 훅 테스트(WP-2550) — 끝 15행만 먼저 그리고 나머지는 한 태스크에 10행씩 늘리는지 확인한다.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PROGRESSIVE_CHUNK_ROWS, PROGRESSIVE_INITIAL_ROWS, useProgressiveRows } from './useProgressiveRows';

/** 한 묶음 진행 — rAF 한 번 + setTimeout(0) 한 번을 돌린다. */
function step(): void {
  act(() => {
    vi.advanceTimersToNextFrame();
    vi.advanceTimersByTime(1);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useProgressiveRows', () => {
  it('상수는 15 / 10', () => {
    expect(PROGRESSIVE_INITIAL_ROWS).toBe(15);
    expect(PROGRESSIVE_CHUNK_ROWS).toBe(10);
  });

  it('hides all but last 15 on first non-empty render, then reveals 10 per task', () => {
    const { result } = renderHook(() => useProgressiveRows(50, true));
    expect(result.current.hidden).toBe(35);
    expect(result.current.complete).toBe(false);
    step();
    expect(result.current.hidden).toBe(25);
    step();
    expect(result.current.hidden).toBe(15);
    step();
    step();
    expect(result.current.hidden).toBe(0);
    expect(result.current.complete).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for first non-empty total', () => {
    const { result, rerender } = renderHook(({ n }) => useProgressiveRows(n, true), { initialProps: { n: 0 } });
    expect(result.current.hidden).toBe(0);
    rerender({ n: 50 });
    expect(result.current.hidden).toBe(35);
  });

  it('appended rows stay visible', () => {
    const { result, rerender } = renderHook(({ n }) => useProgressiveRows(n, true), { initialProps: { n: 50 } });
    expect(result.current.hidden).toBe(35);
    rerender({ n: 51 });
    expect(result.current.hidden).toBe(35);
  });

  it('disabled renders everything immediately', () => {
    const { result } = renderHook(() => useProgressiveRows(50, false));
    expect(result.current.hidden).toBe(0);
    expect(result.current.complete).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('disabling mid-way reveals all in the same render', () => {
    const { result, rerender } = renderHook(({ on }) => useProgressiveRows(50, on), { initialProps: { on: true } });
    expect(result.current.hidden).toBe(35);
    rerender({ on: false });
    expect(result.current.hidden).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    rerender({ on: true });
    expect(result.current.hidden).toBe(0);
  });

  it('total shrinking below hidden clamps hidden to total', () => {
    const { result, rerender } = renderHook(({ n }) => useProgressiveRows(n, true), { initialProps: { n: 50 } });
    expect(result.current.hidden).toBe(35);
    rerender({ n: 20 });
    expect(result.current.hidden).toBe(20);
    rerender({ n: 0 });
    expect(result.current.hidden).toBe(0);
    expect(result.current.complete).toBe(true);
  });

  it('total ≤ 15', () => {
    const { result } = renderHook(() => useProgressiveRows(15, true));
    expect(result.current.hidden).toBe(0);
  });

  it('언마운트하면 예약을 취소한다', () => {
    const { unmount } = renderHook(() => useProgressiveRows(50, true));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
