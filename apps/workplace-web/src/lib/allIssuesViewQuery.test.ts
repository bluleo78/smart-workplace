// 「모든 이슈」 저장 뷰 쿼리 정규화·주소 — 순수 함수 판정(WP-2318).
import { describe, expect, it } from 'vitest';

import { allIssuesQueryKey, allIssuesResultKey, allIssuesViewMatches, allIssuesViewPath } from './allIssuesViewQuery';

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

  // 리뷰 후속(WP-2318) — 순서가 뜻이 없는 CSV 값은 토큰 순서·프로젝트 키 대소문자·여러 label 파라미터 순서와 무관하다.
  it('집합 CSV 값은 순서·프로젝트 대소문자와 무관하다', () => {
    expect(allIssuesQueryKey('project=B,A&statusName=완료,진행')).toBe(allIssuesQueryKey('project=a,b&statusName=진행,완료'));
    expect(allIssuesQueryKey('label=버그&label=기능')).toBe(allIssuesQueryKey('label=기능&label=버그'));
    // label 은 getAll 로 합쳐 읽으므로 CSV 한 값과 여러 파라미터가 같은 조건이다
    expect(allIssuesQueryKey('label=버그,기능')).toBe(allIssuesQueryKey('label=기능&label=버그'));
    expect(allIssuesQueryKey('priority=LOW,HIGH')).toBe(allIssuesQueryKey('priority=HIGH,LOW'));
  });

  it('sort 처럼 순서가 뜻인 CSV 와 label 이름 대소문자는 그대로 비교한다', () => {
    expect(allIssuesQueryKey('sort=a,b')).not.toBe(allIssuesQueryKey('sort=b,a'));
    // project 는 첫 파라미터만 읽으므로 여러 번 온 순서는 다른 조건이다
    expect(allIssuesQueryKey('project=A&project=B')).not.toBe(allIssuesQueryKey('project=B&project=A'));
    expect(allIssuesQueryKey('label=Bug')).not.toBe(allIssuesQueryKey('label=bug'));
  });

  it('빈 값은 무시한다', () => {
    expect(allIssuesQueryKey('project=&status=TODO')).toBe(allIssuesQueryKey('status=TODO'));
  });
});

describe('allIssuesResultKey', () => {
  it('정렬·묶기·view 와 CSV 순서는 무시한다', () => {
    expect(
      allIssuesResultKey('project=B,A&sort=priority&direction=desc&group=status&closedLast=off&view=3'),
    ).toBe(allIssuesResultKey('project=A,B'));
  });

  it('closed=all(완료 모두 보기)은 결과가 달라지므로 키에 남는다', () => {
    expect(allIssuesResultKey('closed=all')).not.toBe(allIssuesResultKey(''));
  });

  it('검색어가 다르면 다르다', () => {
    expect(allIssuesResultKey('q=a')).not.toBe(allIssuesResultKey('q=b'));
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
