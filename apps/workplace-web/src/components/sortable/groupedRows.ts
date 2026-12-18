// 그룹 머리줄이 낀 정렬 목록 계산(WP-2916) — 에이전트 목록·계정 탭이 함께 쓰는 순수 함수.
// 화면 줄(머리줄·빈 그룹 자리·항목)을 만들고, 끌어 놓기·⋯ 메뉴 이동 결과를 서버에 보낼 {순서, 소속} 으로 바꾼다.
// 소속은 따로 저장하지 않는다 — 항목이 「위쪽 가장 가까운 머리줄」의 그룹에 속한다는 화면 규칙으로 계산한다.

import { arrayMove } from '@dnd-kit/sortable';

import { moveBy } from './order';

/** 그룹 없는 구역·개인 비서 구역의 머리줄 이름 — fixed 머리줄(⋯ 없음). */
export const UNGROUPED_NAME = '그룹 없음';
export const PERSONAL_NAME = '개인 비서';

/**
 * 표의 한 줄. item=항목, header=그룹 머리줄(그룹 없음·개인 비서는 fixed), empty=비어 있는 그룹에 놓을 자리.
 * keepGroupId 는 캐시에 없는 그룹(다른 관리자가 만든 것)의 id 를 가진 항목이 「그룹 없음」 구역에 놓였을 때의 저장된 소속 — 저장 때 지우지 않고 그대로 보낸다.
 * header id 는 group:<id>·group:none·group:personal, empty id 는 empty:<id>(그룹 없음은 empty:none), item id 는 String(itemId).
 */
export type GroupRow =
  | { kind: 'item'; id: string; itemId: number; groupId: number | null; keepGroupId?: number }
  | { kind: 'header'; id: string; groupId: number | null; name: string; count: number; fixed: boolean }
  | { kind: 'empty'; id: string; groupId: number | null };

/** 저장에 보낼 결과 — groupIds[i] 는 agentIds[i] 의 새 소속(null=그룹 없음). */
export interface GroupedOrder {
  agentIds: number[];
  groupIds: (number | null)[];
}

const PERSONAL_HEADER_ID = 'group:personal';

/**
 * 화면 줄을 만든다. 그룹이 없으면 항목만 평평하게(개인 비서도 머리줄 없이 뒤에).
 * 그룹이 있으면 그룹마다 머리줄+항목(비면 빈 자리), 그다음 「그룹 없음」(항목이 있거나 끄는 중일 때만 — 끌어 옮길 목적지가 되도록),
 * 마지막에 개인 비서 구역.
 */
export function buildGroupedRows(
  items: { id: number; groupId: number | null }[],
  groups: { id: number; name: string }[],
  opts: { dragging: boolean; personal?: { id: number }[] },
): GroupRow[] {
  const personal = opts.personal ?? [];
  const personalRows: GroupRow[] = personal.map((p) => ({ kind: 'item', id: String(p.id), itemId: p.id, groupId: null }));
  if (groups.length === 0) {
    return [...items.map<GroupRow>((i) => ({ kind: 'item', id: String(i.id), itemId: i.id, groupId: null })), ...personalRows];
  }
  const known = new Set(groups.map((g) => g.id));
  const rows: GroupRow[] = [];
  for (const g of groups) {
    const members = items.filter((i) => i.groupId === g.id);
    rows.push({ kind: 'header', id: `group:${g.id}`, groupId: g.id, name: g.name, count: members.length, fixed: false });
    if (members.length === 0) rows.push({ kind: 'empty', id: `empty:${g.id}`, groupId: g.id });
    for (const m of members) rows.push({ kind: 'item', id: String(m.id), itemId: m.id, groupId: g.id });
  }
  // 모르는 그룹 id 를 가진 항목은 그룹 없음으로 본다.
  const ungrouped = items.filter((i) => i.groupId == null || !known.has(i.groupId));
  if (ungrouped.length > 0 || opts.dragging) {
    rows.push({ kind: 'header', id: 'group:none', groupId: null, name: UNGROUPED_NAME, count: ungrouped.length, fixed: true });
    if (ungrouped.length === 0) rows.push({ kind: 'empty', id: 'empty:none', groupId: null });
    for (const u of ungrouped) {
      rows.push({ kind: 'item', id: String(u.id), itemId: u.id, groupId: null, ...(u.groupId != null ? { keepGroupId: u.groupId } : {}) });
    }
  }
  if (personal.length > 0) {
    rows.push({ kind: 'header', id: PERSONAL_HEADER_ID, groupId: null, name: PERSONAL_NAME, count: personal.length, fixed: true });
    rows.push(...personalRows);
  }
  return rows;
}

/** 개인 비서 구역(머리줄부터 끝까지)을 뺀 줄 — 순서 저장 대상이 아니다. */
function withoutPersonal(rows: GroupRow[]): GroupRow[] {
  const at = rows.findIndex((r) => r.kind === 'header' && r.id === PERSONAL_HEADER_ID);
  return at < 0 ? rows : rows.slice(0, at);
}

/** 줄 순서를 저장 형태로 — 각 항목의 그룹은 위쪽 가장 가까운 머리줄의 것(머리줄이 없으면 그룹 없음). */
function toOrder(rows: GroupRow[]): GroupedOrder {
  const agentIds: number[] = [];
  const groupIds: (number | null)[] = [];
  const firstHeader = rows.find((r) => r.kind === 'header');
  let current: number | null = firstHeader && firstHeader.kind === 'header' ? firstHeader.groupId : null;
  for (const r of rows) {
    if (r.kind === 'header') current = r.groupId;
    else if (r.kind === 'item') {
      agentIds.push(r.itemId);
      // 모르는 그룹 소속 항목이 그룹 없음 구역에 그대로 있으면 저장된 소속을 유지한다(다른 관리자가 만든 소속을 지우지 않게).
      groupIds.push(current == null && r.keepGroupId != null ? r.keepGroupId : current);
    }
  }
  return { agentIds, groupIds };
}

/**
 * 끌어 놓기 — activeId 줄을 overId 줄 자리로 옮긴 뒤의 {순서, 소속}. 개인 비서 구역은 대상이 아니라
 * active/over 가 그 안이면 null, 같은 줄이거나 active 가 항목이 아니어도 null.
 * 머리줄·빈 줄 위로 놓아도 끄는 중 표시(arrayMove)와 같은 자리에 놓는다 — 위로 끌면 머리줄 앞(앞 그룹 맨 끝), 아래로 끌면 그 줄 뒤.
 * 단 overId 가 접힌 그룹의 머리줄이면(collapsed 에 든 id, WP-2961) 끌기 방향과 무관하게 그 그룹 맨 끝으로 넣는다 —
 * 접힌 그룹은 항목 줄이 안 보여 「머리줄 앞·뒤」 구분이 의미 없고, 머리줄이 곧 그 그룹에 넣는 놓을 자리(키보드 정지 지점)이기 때문이다.
 * collapsed 는 키보드 놓기에만 넘긴다 — 마우스 끌기는 미리보기(arrayMove)를 따라야 해 넘기지 않는다(호출하는 화면이 가른다).
 */
export function moveInGroupedRows(rows: GroupRow[], activeId: string, overId: string, collapsed?: ReadonlySet<string>): GroupedOrder | null {
  const base = withoutPersonal(rows);
  const from = base.findIndex((r) => r.id === activeId);
  const to = base.findIndex((r) => r.id === overId);
  if (from < 0 || to < 0 || from === to) return null;
  if (base[from].kind !== 'item') return null;
  if (collapsed?.has(overId) && base[to].kind === 'header') {
    // 접힌 그룹 맨 끝 — active 를 뺀 줄에서 그 머리줄 구역(다음 머리줄 앞)의 끝에 끼운다. 숨은 빈 자리 줄이 있어도 소속 계산에는 영향이 없다.
    const rest = base.filter((_, i) => i !== from);
    let end = rest.findIndex((r) => r.id === overId) + 1;
    while (end < rest.length && rest[end].kind !== 'header') end++;
    return toOrder([...rest.slice(0, end), base[from], ...rest.slice(end)]);
  }
  return toOrder(arrayMove(base, from, to));
}

/**
 * 접힘 모음에 남겨도 되는 머리줄 id 모음(WP-2961) — useToggleSet 의 validKeys 로 넘겨 지워진 그룹의 id 만 덜어 낸다.
 * 고정 구역(그룹 없음·개인 비서)은 줄에서 잠시 빠져도(모두 그룹에 듦) 접힘을 지키려 늘 넣고,
 * 줄이 비었으면(불러오는 중) undefined — 정리하지 않는다(불러오는 사이 접힘을 지우지 않게).
 */
export function headerIdsOf(rows: GroupRow[]): ReadonlySet<string> | undefined {
  if (rows.length === 0) return undefined;
  const ids = new Set<string>(['group:none', PERSONAL_HEADER_ID]);
  for (const r of rows) if (r.kind === 'header') ids.add(r.id);
  return ids;
}

/** 머리줄 위치 안내 — 접힌 그룹 머리줄은 「그 그룹 맨 끝」에 놓는 자리라 그렇게 읽는다(WP-2961). 두 탭이 같은 문구를 쓰게. */
export function headerPositionText(name: string, collapsed: boolean): string {
  return collapsed ? `${name} 그룹 맨 끝 자리` : `${name} 머리줄 자리`;
}

/** 그룹 id(null=그룹 없음)의 머리줄 id — group:<id>·group:none. 접힌 그룹 집합의 키와 같다. */
export function headerIdOfGroup(groupId: number | null): string {
  return groupId == null ? 'group:none' : `group:${groupId}`;
}

/** 저장 결과에서 itemId 항목이 놓인 구역의 머리줄 id — 항목이 결과에 없으면 null. 접힌 구역으로 옮겼는지 보는 데 쓴다(WP-2961). */
export function movedHeaderId(order: GroupedOrder | null, itemId: number): string | null {
  if (!order) return null;
  const at = order.agentIds.indexOf(itemId);
  return at < 0 ? null : headerIdOfGroup(order.groupIds[at]);
}

/**
 * 키보드 방향키가 멈추지 않을 머리줄 판정(WP-2961) — 머리줄(group:*)은 건너뛰되, 접힌 그룹의 머리줄은 정지 지점으로 남긴다.
 * 접힌 그룹은 항목 줄·빈 자리 줄이 없어 머리줄이 유일한 놓을 자리이기 때문이다(놓으면 그 그룹 맨 끝으로, moveInGroupedRows).
 */
export function isSkippedHeaderId(id: string, collapsed: ReadonlySet<string>): boolean {
  return id.startsWith('group:') && !collapsed.has(id);
}

/**
 * 새 그룹 줄을 넣을 자리 — 돌려준 인덱스 줄 `앞`에 넣는다(rows.length 면 맨 끝).
 * 「그룹 없음」 머리줄 앞 → 없으면 개인 비서 머리줄 앞 → 둘 다 없으면 맨 끝. 머리줄이 하나도 없으면(그룹 없음) 표 맨 위(0).
 * 만든 그룹이 고정 구역보다 위(일반 그룹 끝)에 놓이게 하려는 것이다.
 */
export function newGroupRowIndex(rows: GroupRow[]): number {
  if (!rows.some((r) => r.kind === 'header')) return 0;
  const none = rows.findIndex((r) => r.kind === 'header' && r.id === 'group:none');
  if (none >= 0) return none;
  const personal = rows.findIndex((r) => r.kind === 'header' && r.id === PERSONAL_HEADER_ID);
  return personal >= 0 ? personal : rows.length;
}

/** 구역(머리줄 하나와 그 아래 항목 id 들) — 한 칸 이동 계산용. */
interface Segment {
  groupId: number | null;
  ids: number[];
}

function segmentsOf(rows: GroupRow[]): Segment[] {
  const segs: Segment[] = [];
  for (const r of withoutPersonal(rows)) {
    if (r.kind === 'header') segs.push({ groupId: r.groupId, ids: [] });
    else if (r.kind === 'item') {
      if (segs.length === 0) segs.push({ groupId: null, ids: [] });
      segs[segs.length - 1].ids.push(r.itemId);
    }
  }
  return segs;
}

/**
 * ⋯ 메뉴의 위로·아래로 — 화면 순서로 한 칸. 같은 구역 안이면 이웃과 자리를 바꾸고, 구역 끝이면 이웃 구역(빈 구역 포함)의
 * 맨 끝(위로)·맨 앞(아래로)으로 들어간다. 첫 줄 위·마지막 줄 아래거나 항목이 없으면 null.
 */
export function moveByInGroups(rows: GroupRow[], itemId: number, delta: -1 | 1): GroupedOrder | null {
  const segs = segmentsOf(rows);
  // 모르는 그룹 소속 항목의 저장된 소속 — 그룹 없음 구역에 남아 있으면 그대로 보낸다.
  const keep = new Map<number, number>();
  for (const r of rows) if (r.kind === 'item' && r.keepGroupId != null) keep.set(r.itemId, r.keepGroupId);
  const s = segs.findIndex((g) => g.ids.includes(itemId));
  if (s < 0) return null;
  const swapped = moveBy(segs[s].ids, itemId, delta);
  if (swapped) {
    // 같은 구역 안 — 이웃과 자리를 바꾼다
    segs[s].ids = swapped;
  } else {
    const target = s + delta;
    if (target < 0 || target >= segs.length) return null;
    segs[s].ids.splice(segs[s].ids.indexOf(itemId), 1);
    if (delta < 0) segs[target].ids.push(itemId);
    else segs[target].ids.unshift(itemId);
  }
  const agentIds: number[] = [];
  const groupIds: (number | null)[] = [];
  for (const g of segs) {
    for (const id of g.ids) {
      agentIds.push(id);
      groupIds.push(g.groupId == null && keep.has(id) ? keep.get(id)! : g.groupId);
    }
  }
  return { agentIds, groupIds };
}

/**
 * 스크린리더용 자리 안내 — 「개발 그룹 2번째 자리」·「그룹 없음 1번째 자리」·그룹이 없으면 「3번째 자리」.
 * 항목 줄이 아니면 빈 문자열.
 */
export function groupPositionText(rows: GroupRow[], id: string): string {
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0 || rows[at].kind !== 'item') return '';
  const headerAt = rows.slice(0, at).map((r) => r.kind).lastIndexOf('header');
  // 머리줄(없으면 처음)부터 이 줄까지 항목 수 = 구역 안 순번
  const n = rows.slice(headerAt + 1, at + 1).filter((r) => r.kind === 'item').length;
  if (headerAt < 0) return `${n}번째 자리`;
  const header = rows[headerAt];
  const name = header.kind === 'header' ? header.name : '';
  const label = header.kind === 'header' && header.fixed ? name : `${name} 그룹`;
  return `${label} ${n}번째 자리`;
}

/**
 * 접힌 그룹의 항목·빈 자리 줄을 뺀 화면 줄 — 머리줄은 접혀도 남긴다(다시 펼칠 단추가 그 줄에 있다).
 * collapsed 는 접힌 머리줄의 id(group:<id>·group:none·group:personal). 한 번 훑으며 접힌 머리줄을 만나면
 * 다음 머리줄 전까지의 item·empty 를 건너뛴다. 접은 게 없으면 같은 배열(참조 그대로)을 돌려줘 불필요한 재계산을 피한다.
 * 머리줄이 없는 평평한 목록은 건너뛸 구역이 없어 그대로다.
 */
export function visibleGroupRows(rows: GroupRow[], collapsed: ReadonlySet<string>): GroupRow[] {
  if (collapsed.size === 0) return rows;
  const out: GroupRow[] = [];
  let hiding = false;
  for (const r of rows) {
    if (r.kind === 'header') {
      hiding = collapsed.has(r.id);
      out.push(r);
    } else if (!hiding) {
      out.push(r);
    }
  }
  return out;
}
