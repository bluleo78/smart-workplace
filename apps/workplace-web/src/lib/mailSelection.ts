/**
 * 메일 목록 다중 선택 상태의 순수 함수 모음 (WP-2541).
 * 입력을 바꾸지 않고 새 객체를 돌려줘 React 상태에 그대로 쓸 수 있다.
 */

/** 한 번에 옮길 수 있는 최대 메일 수. 서버 벌크 한도와 맞춘다. */
export const MAIL_BULK_MAX = 100;
export const MAIL_BULK_LIMIT_MESSAGE = '한 번에 100통까지 옮길 수 있습니다';

/** 선택된 id 들과 Shift 범위 선택의 기준(anchor) 행. */
export interface MailSelection {
  ids: readonly number[];
  anchor: number | null;
}

export const EMPTY_MAIL_SELECTION: MailSelection = { ids: [], anchor: null };

/** 체크박스 토글: 있으면 빼고 없으면 더하며, 어느 쪽이든 anchor 를 그 행으로 옮긴다. */
export function toggleSelection(sel: MailSelection, id: number): MailSelection {
  const ids = sel.ids.includes(id) ? sel.ids.filter((x) => x !== id) : [...sel.ids, id];
  return { ids, anchor: id };
}

/**
 * Shift 범위 선택: anchor~id 닫힌 구간을 기존 선택에 더한다(anchor 유지).
 * anchor 가 없거나 현재 목록에 없으면 범위를 알 수 없으므로 그 행 하나만 더한다.
 */
export function rangeSelection(
  sel: MailSelection,
  orderedIds: readonly number[],
  id: number,
): MailSelection {
  const from = sel.anchor === null ? -1 : orderedIds.indexOf(sel.anchor);
  const to = orderedIds.indexOf(id);
  if (from < 0 || to < 0) {
    return { ids: sel.ids.includes(id) ? sel.ids : [...sel.ids, id], anchor: id };
  }
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  const ids = [...sel.ids];
  for (const x of orderedIds.slice(lo, hi + 1)) {
    if (!ids.includes(x)) ids.push(x);
  }
  return { ids, anchor: sel.anchor };
}

/** 전체 선택: 현재 목록 순서대로, 기준 행 없이. */
export function selectAllSelection(orderedIds: readonly number[]): MailSelection {
  return { ids: [...orderedIds], anchor: null };
}

/** 목록에서 사라진 id 를 선택에서 뺀다. 바뀐 게 없으면 같은 객체를 돌려줘 불필요한 리렌더를 막는다. */
export function pruneSelection(sel: MailSelection, visible: ReadonlySet<number>): MailSelection {
  const ids = sel.ids.filter((x) => visible.has(x));
  const anchor = sel.anchor !== null && visible.has(sel.anchor) ? sel.anchor : null;
  if (ids.length === sel.ids.length && anchor === sel.anchor) return sel;
  return { ids, anchor };
}

/** 벌크 한도(100통) 초과 여부. */
export function bulkOverLimit(count: number): boolean {
  return count > MAIL_BULK_MAX;
}
