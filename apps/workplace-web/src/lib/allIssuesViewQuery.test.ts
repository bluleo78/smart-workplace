// 「모든 이슈」 저장 뷰 쿼리 정규화·주소 — 순수 함수 판정(WP-2318).
import { describe, expect, it } from 'vitest';

import { allIssuesQueryKey, allIssuesViewMatches, allIssuesViewPath } from './allIssuesViewQuery';

describe('allIssuesQueryKey', () => {
  it('키 순서·view 가 달라도 같다', () => {
    expect(allIssuesQueryKey('project=A,B&statusName=진행')).toBe(
      allIssuesQueryKey('statusName=진행&project=A,B&view=3'),
    );
  });

  it('값이 다르면 다르다', () => {
    expect(allIssuesQueryKey('project=A')).not.toBe(allIssuesQueryKey('project=B'));
    expect(allIssuesQueryKey('label=버그')).not.toBe(allIssuesQueryKey('label=기능'));
    expect(allIssuesQueryKey('statusName=A')).not.toBe(allIssuesQueryKey('statusName=B'));
  });

  it('group 이 없으면 group=project 와 같다, group=none 은 다르다', () => {
    expect(allIssuesQueryKey('')).toBe(allIssuesQueryKey('group=project'));
    expect(allIssuesQueryKey('group=none')).not.toBe(allIssuesQueryKey(''));
  });

  it('cols(열 구성)는 저장 뷰에 담기지 않으므로 무시한다', () => {
    expect(allIssuesQueryKey('status=TODO&cols=priority%2Cassignee')).toBe(allIssuesQueryKey('status=TODO'));
  });

  it('빈 값은 무시한다', () => {
    expect(allIssuesQueryKey('project=&status=TODO')).toBe(allIssuesQueryKey('status=TODO'));
  });
});

describe('allIssuesViewMatches', () => {
  it('두 정규 키가 같으면 true', () => {
    expect(allIssuesViewMatches('project=A', '?project=A&view=2')).toBe(true);
    expect(allIssuesViewMatches('project=A', 'project=B')).toBe(false);
  });
});

describe('allIssuesViewPath', () => {
  it('쿼리를 그대로 붙이고, 비면 /issues', () => {
    expect(allIssuesViewPath('project=A&group=status')).toBe('/issues?project=A&group=status');
    expect(allIssuesViewPath('')).toBe('/issues');
  });
});
