// 그룹 줄 계산(WP-2916) — 줄 만들기·끌어 놓기·한 칸 이동·자리 안내.
import { describe, expect, test } from 'vitest';

import {
  buildGroupedRows,
  groupPositionText,
  type GroupRow,
  headerIdOfGroup,
  headerIdsOf,
  headerPositionText,
  isSkippedHeaderId,
  moveByInGroups,
  movedHeaderId,
  moveInGroupedRows,
  newGroupRowIndex,
  visibleGroupRows,
} from './groupedRows';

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
    // 아래로 끌어 빈 운영 그룹 자리에 놓으면 운영 소속
    expect(moveInGroupedRows(rows, '3', 'empty:20')).toEqual({ agentIds: [1, 3], groupIds: [10, 20] });
  });

  test('dropOnHeaderFromBelow_landsLastInPreviousGroup', () => {
    // 위로 끌어 운영 머리줄에 놓으면 끄는 중 표시처럼 그 머리줄 앞 = 개발 맨 끝
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 20 }, { id: 3, groupId: null }], G, { dragging: false });
    expect(moveInGroupedRows(rows, '3', 'group:20')).toEqual({ agentIds: [1, 3, 2], groupIds: [10, 10, 20] });
  });

  test('dropOnTopHeaderFromBelow_landsFirstInTopGroup', () => {
    // 앞 그룹이 없는 맨 위 머리줄 — 첫 머리줄 앞 항목은 첫 그룹으로 본다
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 20 }], G, { dragging: false });
    expect(moveInGroupedRows(rows, '2', 'group:10')).toEqual({ agentIds: [2, 1], groupIds: [10, 10] });
  });

  test('dropOnHeaderFromAbove_landsFirstInThatGroup', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 20 }], G, { dragging: false });
    expect(moveInGroupedRows(rows, '1', 'group:20')).toEqual({ agentIds: [1, 2], groupIds: [20, 20] });
  });
});

describe('newGroupRowIndex', () => {
  test('beforeUngroupedHeader', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: null }], G, { dragging: false, personal: [{ id: 9 }] });
    expect(rows[newGroupRowIndex(rows)].id).toBe('group:none');
  });
  test('beforePersonalWhenUngroupedHidden', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }], G, { dragging: false, personal: [{ id: 9 }] });
    expect(rows[newGroupRowIndex(rows)].id).toBe('group:personal');
  });
  test('endWhenNoUngroupedNoPersonal', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: 10 }], G, { dragging: false });
    expect(newGroupRowIndex(rows)).toBe(rows.length);
  });
  test('topWhenNoGroups', () => {
    const rows = buildGroupedRows([{ id: 1, groupId: null }], [], { dragging: false, personal: [{ id: 9 }] });
    expect(newGroupRowIndex(rows)).toBe(0);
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

describe('접힌 그룹 놓을 자리 (WP-2961)', () => {
  const rows = () =>
    buildGroupedRows([{ id: 1, groupId: 10 }, { id: 2, groupId: 10 }, { id: 3, groupId: 20 }, { id: 4, groupId: null }], G, { dragging: false });

  test('moveInGroupedRows_overCollapsedHeaderFromAbove_appendsToThatGroupEnd', () => {
    // 개발(1,2) → 운영(3) 접힘. 1 을 운영 머리줄에 놓으면 운영 맨 끝(3 뒤)
    const out = moveInGroupedRows(rows(), '1', 'group:20', new Set(['group:20']));
    expect(out).toEqual({ agentIds: [2, 3, 1, 4], groupIds: [10, 20, 20, null] });
  });

  test('moveInGroupedRows_overCollapsedHeaderFromBelow_appendsToThatGroupEnd', () => {
    // 4(그룹 없음)를 위쪽 접힌 개발 머리줄에 놓으면 — 머리줄 앞(앞 그룹)이 아니라 개발 맨 끝
    const out = moveInGroupedRows(rows(), '4', 'group:10', new Set(['group:10']));
    expect(out).toEqual({ agentIds: [1, 2, 4, 3], groupIds: [10, 10, 10, 20] });
  });

  test('moveInGroupedRows_overCollapsedEmptyGroup_movesIntoIt', () => {
    const base = buildGroupedRows([{ id: 1, groupId: 10 }], G, { dragging: false });
    expect(ids(base)).toContain('empty:20');
    const out = moveInGroupedRows(base, '1', 'group:20', new Set(['group:20']));
    expect(out).toEqual({ agentIds: [1], groupIds: [20] });
  });

  test('moveInGroupedRows_withoutCollapsed_keepsArrayMoveBehavior', () => {
    // collapsed 를 넘기지 않으면(접히지 않음·마우스 끌기 — 미리보기와 같게) 위로 끌 때 머리줄 앞(앞 그룹 끝)에 놓인다
    const out = moveInGroupedRows(rows(), '3', 'group:20');
    expect(out).toEqual({ agentIds: [1, 2, 3, 4], groupIds: [10, 10, 10, null] });
  });

  test('headerIdOfGroup_and_movedHeaderId', () => {
    expect(headerIdOfGroup(20)).toBe('group:20');
    expect(headerIdOfGroup(null)).toBe('group:none');
    const order = { agentIds: [1, 2], groupIds: [20, null] };
    expect(movedHeaderId(order, 1)).toBe('group:20');
    expect(movedHeaderId(order, 2)).toBe('group:none');
    expect(movedHeaderId(order, 9)).toBeNull();
    expect(movedHeaderId(null, 1)).toBeNull();
  });

  test('isSkippedHeaderId_collapsedHeaderIsAStopPoint', () => {
    const collapsed = new Set(['group:20']);
    expect(isSkippedHeaderId('group:10', collapsed)).toBe(true);
    expect(isSkippedHeaderId('group:20', collapsed)).toBe(false);
    expect(isSkippedHeaderId('empty:20', collapsed)).toBe(false);
    expect(isSkippedHeaderId('7', collapsed)).toBe(false);
  });

  // 접힘 정리 기준(WP-2961) — 지워진 그룹 id 만 빠지고, 고정 구역은 줄에 없어도 남고, 불러오는 중(빈 줄)엔 정리하지 않는다.
  test('headerIdsOf_keepsFixedIds_undefinedWhenEmpty', () => {
    const r: GroupRow[] = [
      { kind: 'header', id: 'group:10', groupId: 10, name: '개발', count: 1, fixed: false },
      { kind: 'item', id: '1', itemId: 1, groupId: 10 },
    ];
    expect([...(headerIdsOf(r) ?? [])].sort()).toEqual(['group:10', 'group:none', 'group:personal']);
    expect(headerIdsOf([])).toBeUndefined();
  });

  test('headerPositionText_collapsedReadsAsGroupEnd', () => {
    expect(headerPositionText('개발', true)).toBe('개발 그룹 맨 끝 자리');
    expect(headerPositionText('개발', false)).toBe('개발 머리줄 자리');
  });
});
