// useProgressiveRows 훅 테스트(WP-2550) — 끝 15행만 먼저 그리고 나머지는 한 태스크에 10행씩 늘리는지 확인한다.
import { act, renderHook } from '@testing-library/react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_SYNC_REVEAL_ROUNDS, PROGRESSIVE_CHUNK_ROWS, PROGRESSIVE_INITIAL_ROWS, useProgressiveRows } from './useProgressiveRows';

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

  // WP-3214: 첫 묶음이 영역을 못 채우면 페인트 전(타이머 없이)에 더 드러낸다.
  describe('needsMore', () => {
    it('참이면 페인트 전(타이머 없이) 한 묶음씩 더 드러내고, 이후는 기존 예약이 잇는다', () => {
      const needsMore = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
      const { result } = renderHook(() => useProgressiveRows(50, true, { needsMore }));
      expect(result.current.hidden).toBe(15);
      step();
      expect(result.current.hidden).toBe(5);
    });

    it('넘치면 더 드러내지 않는다', () => {
      const { result } = renderHook(() => useProgressiveRows(50, true, { needsMore: () => false }));
      expect(result.current.hidden).toBe(35);
    });

    it('다 드러내도 못 채우면 hidden 0 에서 멈춘다', () => {
      const { result } = renderHook(() => useProgressiveRows(40, true, { needsMore: () => true }));
      expect(result.current.hidden).toBe(0);
      expect(result.current.complete).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('fromStart 에서도 같은 판정', () => {
      const needsMore = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
      const { result } = renderHook(() => useProgressiveRows(50, true, { needsMore, fromStart: true }));
      expect(result.current.hidden).toBe(15);
      expect(result.current.fromStart).toBe(true);
    });

    it('needsMore 가 늘 참이어도 동기 라운드는 상한에서 멈추고 나머지는 타이머로 드러난다', () => {
      const needsMore = vi.fn().mockReturnValue(true);
      const { result } = renderHook(() => useProgressiveRows(200, true, { needsMore }));
      // 185 숨김에서 상한(5)만큼만 동기로 줄고 던지지 않는다.
      expect(result.current.hidden).toBe(185 - MAX_SYNC_REVEAL_ROUNDS * PROGRESSIVE_CHUNK_ROWS);
      expect(needsMore).toHaveBeenCalledTimes(MAX_SYNC_REVEAL_ROUNDS);
      step();
      expect(result.current.hidden).toBe(185 - (MAX_SYNC_REVEAL_ROUNDS + 1) * PROGRESSIVE_CHUNK_ROWS);
    });

    it('한 번 찼다고 판정되면 이후 묶음에서는 needsMore 를 다시 부르지 않는다', () => {
      const needsMore = vi.fn().mockReturnValue(false);
      const { result } = renderHook(() => useProgressiveRows(50, true, { needsMore }));
      expect(needsMore).toHaveBeenCalledTimes(1);
      step();
      step();
      expect(result.current.hidden).toBe(15);
      expect(needsMore).toHaveBeenCalledTimes(1);
    });

    it('잴 수 없을 때(null — 숨은 컬럼·영역 없음)는 찼다고 래치하지 않고, 보이게 된 뒤 못 채우면 다시 동기로 드러낸다', () => {
      // WP-3214 리뷰 후속: 높이 0 인 숨은 컬럼에서 진입하면 needsMore 가 null — 그때 래치하면 컬럼이 보일 때 동기 드러내기가 꺼진 채라 시프트가 돌아온다.
      const needsMore = vi.fn<() => boolean | null>().mockReturnValueOnce(null).mockReturnValueOnce(true).mockReturnValue(false);
      const { result } = renderHook(() => useProgressiveRows(50, true, { needsMore }));
      expect(result.current.hidden).toBe(35);
      step();
      // 타이머 묶음(35→25) 뒤 needsMore 가 참이라 페인트 전에 한 묶음 더(25→15), 그다음 거짓이라 래치.
      expect(result.current.hidden).toBe(15);
      expect(needsMore).toHaveBeenCalledTimes(3);
    });

    it('동기 드러내기에서는 beforeChunk 를 부르지 않는다', () => {
      const beforeChunk = vi.fn();
      const needsMore = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
      renderHook(() => useProgressiveRows(50, true, { beforeChunk, needsMore }));
      expect(beforeChunk).not.toHaveBeenCalled();
    });
  });
});

describe('useProgressiveRows 묶음 커밋 (WP-3282)', () => {
  // 위치를 재는 beforeChunk 와 그 묶음의 커밋 사이에 다른 커밋(행 접기 창)이 끼면 재 둔 기준이 덮인다 — 같은 태스크에서 커밋해야 한다.
  it('위치를 잰 태스크 안에서 묶음을 커밋한다', () => {
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const env = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.createElement('div');
    const root = createRoot(host);
    const beforeChunk = vi.fn();
    function Probe() {
      return <>{useProgressiveRows(50, true, { beforeChunk }).hidden}</>;
    }
    try {
      flushSync(() => root.render(<Probe />));
      expect(host.textContent).toBe('35');
      vi.advanceTimersToNextFrame();
      vi.advanceTimersByTime(1);
      expect(beforeChunk).toHaveBeenCalledTimes(1);
      expect(host.textContent).toBe('25');
    } finally {
      root.unmount();
      g.IS_REACT_ACT_ENVIRONMENT = env;
    }
  });
});
