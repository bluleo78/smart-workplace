// 목록 행을 상위 아래 하위로 묶는 순수 함수(WP-2652) — 사이클 그룹 이슈 목록에서 하위 태스크를 상위 바로 아래 들여써 보인다.
import type { IssueResponse } from '../types/issue';
import { isClosedStatus, isDirectEpicParent } from './issueGrouping';

/** 트리 행 — treeChild 가 true 면 같은 목록 안 상위 바로 아래에 들여써 그린다. */
export interface IssueTreeRow {
  issue: IssueResponse;
  treeChild: boolean;
}

/** 자동 이어 받기 쪽수 상한 — 한 구간 500건 상한(50건 × 10쪽)보다 약간 넉넉하게. 이보다 많이 받아도 끝나지 않으면 서버 이상으로 보고 묶지 않는다. */
export const TREE_MAX_PAGES = 12;

/** 묶기 상한(건) — 이보다 많이 받으면 묶지 않고 평면 행으로 폴백한다(상위 끌어올림으로 행이 튀는 것을 막는 설계). */
export const TREE_MAX_ITEMS = 500;

/**
 * 이슈 목록을 트리 행으로 바꾼다.
 * 단일 프로젝트의 사이클 구간 목록용이다 — 번호(number)가 프로젝트 안에서만 유일해서, 여러 프로젝트가 섞인 목록에 쓰면 다른 프로젝트의 같은 번호를 상위로 잘못 묶는다.
 * - 하위 판정: parent 가 있고 직계 부모가 에픽이 아니며, 같은 items 에 그 번호의 이슈가 있을 때만 그 상위의 하위.
 *   (자기 자신을 가리키거나, 상위가 다시 하위인 경우는 행이 사라지지 않도록 최상위로 둔다.)
 * - 최상위 행은 입력 순서를 지키고, 각 상위 바로 뒤에 열린 하위 → 끝난 하위 순(안쪽은 입력 순서)으로 잇는다.
 * - 번호가 같은 중복 입력은 첫 하나만 쓴다.
 */
export function buildIssueTreeRows(items: IssueResponse[]): IssueTreeRow[] {
  const byNumber = new Map<number, IssueResponse>();
  for (const it of items) {
    if (!byNumber.has(it.number)) byNumber.set(it.number, it);
  }

  // 상위 번호를 돌려준다 — 하위가 아니면 null.
  const nestedParentOf = (it: IssueResponse): number | null => {
    const p = it.parent;
    if (!p || isDirectEpicParent(it)) return null;
    if (p.number === it.number || !byNumber.has(p.number)) return null;
    return p.number;
  };

  // 상위 자신이 하위이면 한 단계만 묶는다 — 그 상위의 하위는 최상위로 올린다.
  const childrenOf = new Map<number, IssueResponse[]>();
  const topLevel: IssueResponse[] = [];
  for (const it of byNumber.values()) {
    const parentNo = nestedParentOf(it);
    const parent = parentNo === null ? undefined : byNumber.get(parentNo);
    if (parent && nestedParentOf(parent) === null) {
      const list = childrenOf.get(parentNo as number) ?? [];
      list.push(it);
      childrenOf.set(parentNo as number, list);
    } else {
      topLevel.push(it);
    }
  }

  const rows: IssueTreeRow[] = [];
  for (const top of topLevel) {
    rows.push({ issue: top, treeChild: false });
    const kids = childrenOf.get(top.number) ?? [];
    for (const k of kids.filter((c) => !isClosedStatus(c.status))) rows.push({ issue: k, treeChild: true });
    for (const k of kids.filter((c) => isClosedStatus(c.status))) rows.push({ issue: k, treeChild: true });
  }
  return rows;
}
