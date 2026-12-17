// 그룹 줄 계산(WP-2916) — 줄 만들기·끌어 놓기·한 칸 이동·자리 안내.
import { describe, expect, test } from 'vitest';

import { buildGroupedRows, groupPositionText, moveByInGroups, moveInGroupedRows, visibleGroupRows } from './groupedRows';

const G = [
  { id: 10, name: '개발' },
  { id: 20, name: '운영' },
];
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('buildGroupedRows', () => {
  test('buildGroupedRows_noGroups_flat', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: null }, { id: 2, groupId: null }], [], { dragging: false, personal: [{ id: 9 }] });
    expect(ids(rows)).toEqual(['1', '2', '9']);
  });

  test('buildGroupedRows_emptyGroupHasEmptyRow', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }], G, { dragging: false });
    expect(ids(rows)).toEqual(['group:10', '1', 'group:20', 'empty:20']);
  });

  test('buildGroupedRows_hidesUngroupedWhenAllGrouped', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 20 }], G, { dragging: false });
    expect(ids(rows)).toEqual(['group:10', '1', 'group:20', '2']);
  });

  test('buildGroupedRows_showsUngroupedDropTargetWhileDragging', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 20 }], G, { dragging: true });
    expect(ids(rows)).toEqual(['group:10', '1', 'group:20', '2', 'group:none', 'empty:none']);
    expect(rows[5]).toEqual({ kind: 'empty', id: 'empty:none', groupId: null });
  });

  test('buildGroupedRows_personalHeaderWhenGroupsExist', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: null }], G, { dragging: false, personal: [{ id: 9 }] });
    expect(ids(rows)).toEqual(['group:10', 'empty:10', 'group:20', 'empty:20', 'group:none', '1', 'group:personal', '9']);
    const none = buildGroupedRows([{ id: 1, groupId: null }], [], { dragging: false, personal: [{ id: 9 }] });
    expect(none.some((r) => r.kind === 'header')).toBe(false);
  });
});

describe('moveInGroupedRows', () => {
  const rows = () =>
    buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 10 }, { id: 3, groupId: 20 }], G, { dragging: false, personal: [{ id: 9 }] });

  test('moveInGroupedRows_acrossGroup_changesGroup', () => {
    // 1 을 3 자리로 — 3 뒤(운영 그룹)에 놓인다.
    expect(moveInGroupedRows(rows(), '1', '3')).toEqual({ agentIds: [2, 3, 1], groupIds: [10, 20, 20] });
  });

  test('moveInGroupedRows_ontoEmptyRow_joinsEmptyGroup', () => {
    const r = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 10 }], G, { dragging: true });
    expect(moveInGroupedRows(r, '2', 'empty:20')).toEqual({ agentIds: [1, 2], groupIds: [10, 20] });
  });

  test('moveInGroupedRows_ontoPersonal_null', () => {
    expect(moveInGroupedRows(rows(), '1', '9')).toBeNull();
    expect(moveInGroupedRows(rows(), '1', 'group:personal')).toBeNull();
  });
});

describe('모르는 그룹 소속 보존·머리줄 위로 놓기', () => {
  test('unknownGroupAgent_keepsSavedGroupId_inDrag', () => {
    // 에이전트 3 은 캐시에 없는 그룹 99 소속 — 다른 항목을 끌어도 3 의 소속은 99 로 남는다.
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 10 }, { id: 3, groupId: 99 }], G, { dragging: false });
    expect(moveInGroupedRows(rows, '2', '1')).toEqual({ agentIds: [2, 1, 3], groupIds: [10, 10, 99] });
  });

  test('unknownGroupAgent_keepsSavedGroupId_inMoveBy', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 3, groupId: 99 }, { id: 4, groupId: null }], G, { dragging: false });
    expect(moveByInGroups(rows, 4, -1)).toEqual({ agentIds: [1, 4, 3], groupIds: [10, null, 99] });
  });

  test('unknownGroupAgent_explicitMoveUsesNewGroup', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 3, groupId: 99 }], G, { dragging: true });
    expect(moveInGroupedRows(rows, '3', 'group:20')).toEqual({ agentIds: [1, 3], groupIds: [10, 20] });
  });

  test('dropOnHeaderFromBelow_landsFirstInThatGroup', () => {
    // 위로 끌어 운영 머리줄에 놓아도 개발 끝이 아니라 운영 맨 앞이다.
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 20 }, { id: 3, groupId: null }], G, { dragging: false });
    expect(moveInGroupedRows(rows, '3', 'group:20')).toEqual({ agentIds: [1, 3, 2], groupIds: [10, 20, 20] });
  });

  test('dropOnHeaderFromAbove_landsFirstInThatGroup', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 20 }], G, { dragging: false });
    expect(moveInGroupedRows(rows, '1', 'group:20')).toEqual({ agentIds: [1, 2], groupIds: [20, 20] });
  });
});

describe('moveByInGroups', () => {
  test('moveByInGroups_upAcrossHeader_joinsPrevGroupEnd', () => {
    const r = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 10 }, { id: 3, groupId: 20 }], G, { dragging: false });
    expect(moveByInGroups(r, 3, -1)).toEqual({ agentIds: [1, 2, 3], groupIds: [10, 10, 10] });
    expect(moveByInGroups(r, 1, 1)).toEqual({ agentIds: [2, 1, 3], groupIds: [10, 10, 20] });
  });

  test('moveByInGroups_intoEmptyGroup', () => {
    const r = buildGroupedRows([{ id: 1, groupId: 10 }], G, { dragging: false });
    expect(moveByInGroups(r, 1, 1)).toEqual({ agentIds: [1], groupIds: [20] });
  });

  test('moveByInGroups_edges_null', () => {
    const r = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 20 }], G, { dragging: false });
    expect(moveByInGroups(r, 1, -1)).toBeNull();
    expect(moveByInGroups(r, 2, 1)).toBeNull();
    expect(moveByInGroups(r, 99, 1)).toBeNull();
  });
});

test('groupPositionText_variants', () => {
  const r = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 10 }, { id: 3, groupId: null }], G, { dragging: false, personal: [{ id: 9 }] });
  expect(groupPositionText(r, '2')).toBe('개발 그룹 2번째 자리');
  expect(groupPositionText(r, '3')).toBe('그룹 없음 1번째 자리');
  expect(groupPositionText(r, '9')).toBe('개인 비서 1번째 자리');
  const flat = buildGroupedRows([{ id: 1, groupId: null }, { id: 2, groupId: null }], [], { dragging: false });
  expect(groupPositionText(flat, '2')).toBe('2번째 자리');
});

describe('visibleGroupRows', () => {
  const groups = [{ id: 1, name: '개발' }];
  const rows = () =>
    buildGroupedRows([{ id: 1, groupId: 1 }, { id: 2, groupId: null }], groups, { dragging: false, personal: [{ id: 9 }] });

  test('visibleGroupRows_collapsedGroup_hidesItsItemsOnly', () => {
    const r = visibleGroupRows(rows(), new Set(['group:1']));
    expect(ids(r)).toEqual(['group:1', 'group:none', '2', 'group:personal', '9']);
  });

  test('visibleGroupRows_collapsedPersonal_hidesPersonalItems', () => {
    const r = visibleGroupRows(rows(), new Set(['group:personal']));
    expect(ids(r)).toEqual(['group:1', '1', 'group:none', '2', 'group:personal']);
  });

  test('visibleGroupRows_collapsedEmptyGroup_hidesEmptyRow', () => {
    const base = buildGroupedRows([{ id: 1, groupId: 1 }], [...groups, { id: 2, name: '운영' }], { dragging: false });
    expect(ids(base)).toContain('empty:2');
    const r = visibleGroupRows(base, new Set(['group:2']));
    expect(ids(r)).toEqual(['group:1', '1', 'group:2']);
  });

  test('visibleGroupRows_emptySet_returnsSameArray', () => {
    const base = rows();
    expect(visibleGroupRows(base, new Set())).toBe(base);
  });

  test('visibleGroupRows_flatRowsWithoutHeaders_unchanged', () => {
    const flat = buildGroupedRows([{ id: 1, groupId: null }, { id: 2, groupId: null }], [], { dragging: false });
    expect(visibleGroupRows(flat, new Set(['group:1'])).length).toBe(flat.length);
  });
});
