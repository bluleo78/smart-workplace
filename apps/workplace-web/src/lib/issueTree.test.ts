import { describe, expect, it } from 'vitest';

import { createIssue } from '../../e2e/factories/issue.factory';
import { makeEpicType, makeSubtaskType } from '../../e2e/factories/issueType.factory';
import type { IssueResponse } from '../types/issue';
import { buildIssueTreeRows } from './issueTree';

// 테스트용 이슈 — 번호·상태·상위 번호만 지정한다. parentType 을 주면 상위가 그 유형인 하위로 만든다.
function issue(
  number: number,
  opts: { status?: IssueResponse['status']; parent?: number; parentType?: 'EPIC' | 'TASK' } = {},
): IssueResponse {
  return createIssue({
    id: number,
    number,
    status: opts.status ?? 'TODO',
    type: opts.parent ? makeSubtaskType() : undefined,
    parent:
      opts.parent === undefined
        ? null
        : {
            number: opts.parent,
            title: '상위',
            type: opts.parentType === 'EPIC' ? makeEpicType() : { ...makeSubtaskType(), name: 'TASK' },
          },
  });
}

const nums = (rows: { issue: IssueResponse }[]) => rows.map((r) => r.issue.number);

describe('buildIssueTreeRows', () => {
  it('buildIssueTreeRows_putsChildrenRightBelowParentEvenWhenChildComesFirst', () => {
    const rows = buildIssueTreeRows([issue(11, { parent: 10 }), issue(10), issue(12)]);
    expect(nums(rows)).toEqual([10, 11, 12]);
    expect(rows.map((r) => r.treeChild)).toEqual([false, true, false]);
  });

  it('buildIssueTreeRows_ordersOpenChildrenBeforeClosedKeepingServerOrderInside', () => {
    const rows = buildIssueTreeRows([
      issue(10),
      issue(11, { parent: 10, status: 'DONE' }),
      issue(12, { parent: 10, status: 'TODO' }),
      issue(13, { parent: 10, status: 'CANCELED' }),
      issue(14, { parent: 10, status: 'IN_PROGRESS' }),
    ]);
    expect(nums(rows)).toEqual([10, 12, 14, 11, 13]);
  });

  it('buildIssueTreeRows_keepsChildAsStandaloneWhenParentNotInItems', () => {
    const rows = buildIssueTreeRows([issue(11, { parent: 99 })]);
    expect(nums(rows)).toEqual([11]);
    expect(rows[0].treeChild).toBe(false);
  });

  it('buildIssueTreeRows_doesNotNestChildOfEpicParent', () => {
    const rows = buildIssueTreeRows([issue(11, { parent: 10, parentType: 'EPIC' }), issue(10)]);
    expect(nums(rows)).toEqual([11, 10]);
    expect(rows.every((r) => !r.treeChild)).toBe(true);
  });

  it('buildIssueTreeRows_keepsTopLevelOrderAndNeverDuplicates', () => {
    const rows = buildIssueTreeRows([issue(30), issue(10), issue(20), issue(10)]);
    expect(nums(rows)).toEqual([30, 10, 20]);
    expect(new Set(nums(rows)).size).toBe(rows.length);
  });

  it('buildIssueTreeRows_emptyReturnsEmpty', () => {
    expect(buildIssueTreeRows([])).toEqual([]);
  });
});
