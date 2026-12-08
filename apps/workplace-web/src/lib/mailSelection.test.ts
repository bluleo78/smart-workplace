import { describe, expect, it } from 'vitest';

import {
  bulkOverLimit,
  EMPTY_MAIL_SELECTION,
  pruneSelection,
  rangeSelection,
  selectAllSelection,
  toggleSelection,
} from './mailSelection';

describe('mailSelection', () => {
  it('toggle 은 없으면 더하고 있으면 빼며 anchor 를 그 id 로 둔다', () => {
    const a = toggleSelection(EMPTY_MAIL_SELECTION, 3);
    expect(a).toEqual({ ids: [3], anchor: 3 });
    const b = toggleSelection(a, 5);
    expect(b).toEqual({ ids: [3, 5], anchor: 5 });
    expect(toggleSelection(b, 3)).toEqual({ ids: [5], anchor: 3 });
    expect(EMPTY_MAIL_SELECTION.ids).toEqual([]);
  });

  it('range 는 정방향·역방향 구간을 더한다', () => {
    const ordered = [1, 2, 3, 4, 5];
    expect(rangeSelection({ ids: [2], anchor: 2 }, ordered, 4)).toEqual({ ids: [2, 3, 4], anchor: 2 });
    expect(rangeSelection({ ids: [4], anchor: 4 }, ordered, 2)).toEqual({ ids: [4, 2, 3], anchor: 4 });
  });

  it('range 는 기존 선택에 더하되 중복이 없다', () => {
    const r = rangeSelection({ ids: [5, 2], anchor: 2 }, [1, 2, 3, 4, 5], 4);
    expect([...r.ids].sort()).toEqual([2, 3, 4, 5]);
    expect(r.anchor).toBe(2);
  });

  it('range 는 anchor 가 없거나 목록 밖이면 그 행 하나만 더한다', () => {
    expect(rangeSelection(EMPTY_MAIL_SELECTION, [1, 2, 3], 2)).toEqual({ ids: [2], anchor: 2 });
    expect(rangeSelection({ ids: [9], anchor: 9 }, [1, 2, 3], 2)).toEqual({ ids: [9, 2], anchor: 2 });
  });

  it('selectAll 은 anchor 없이 전부 선택한다', () => {
    expect(selectAllSelection([1, 2])).toEqual({ ids: [1, 2], anchor: null });
  });

  it('prune 은 보이지 않는 id 를 빼고 변화가 없으면 같은 객체를 돌려준다', () => {
    const sel = { ids: [1, 2, 3], anchor: 3 };
    expect(pruneSelection(sel, new Set([1, 2, 3, 4]))).toBe(sel);
    expect(pruneSelection(sel, new Set([1, 3])).ids).toEqual([1, 3]);
  });

  it('bulkOverLimit 은 100 초과만 true', () => {
    expect(bulkOverLimit(100)).toBe(false);
    expect(bulkOverLimit(101)).toBe(true);
  });
});
