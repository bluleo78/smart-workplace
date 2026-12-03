// parentDetailKeys(WP-2307) — 자식을 바꾼 뒤 무효화할 부모 상세 키를 상세 캐시·검색 캐시(목록·보드 행)·응답의 부모에서 찾는지 지킨다.
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { parentDetailKeys } from './parentDetailInvalidation';
import { issueKeys } from './useIssues';

/** 부모 칸만 채운 최소 상세 캐시 — 함수는 summary.parent 만 읽는다. */
function seedDetail(qc: QueryClient, parent: unknown) {
  qc.setQueryData(issueKeys.detail('WP', 7), { summary: { parent } });
}

/** 목록·보드 검색 캐시(InfiniteData) 한 페이지에 7번 행을 넣는다. */
function seedRow(qc: QueryClient, parent: unknown) {
  qc.setQueryData([...issueKeys.search('WP'), { q: '' }], { pages: [{ items: [{ number: 7, parent }] }], pageParams: [null] });
}

describe('parentDetailKeys', () => {
  it('상세 캐시의 같은 프로젝트 부모면 자식 프로젝트 키로 부모 상세 키를 낸다', () => {
    const qc = new QueryClient();
    seedDetail(qc, { number: 3, title: '상위', type: null });
    expect(parentDetailKeys(qc, 'WP', 7)).toEqual([issueKeys.detail('WP', 3)]);
  });

  it('다른 프로젝트 에픽 부모면 부모의 프로젝트 키를 쓴다', () => {
    const qc = new QueryClient();
    seedDetail(qc, { number: 12, title: '에픽', type: null, projectKey: 'EPIC' });
    expect(parentDetailKeys(qc, 'WP', 7)).toEqual([issueKeys.detail('EPIC', 12)]);
  });

  it('상세를 연 적 없으면 목록·보드 행(검색 캐시)의 부모로 찾는다', () => {
    const qc = new QueryClient();
    seedRow(qc, { number: 4, title: '상위', type: null });
    expect(parentDetailKeys(qc, 'WP', 7)).toEqual([issueKeys.detail('WP', 4)]);
  });

  it('응답이 알려 준 새 부모를 옛 부모와 함께 내고, 같은 부모는 한 번만 낸다', () => {
    const qc = new QueryClient();
    seedDetail(qc, { number: 3, title: '옛 상위', type: null });
    seedRow(qc, { number: 3, title: '옛 상위', type: null });
    expect(parentDetailKeys(qc, 'WP', 7, [{ number: 5, projectKey: null }])).toEqual([
      issueKeys.detail('WP', 3),
      issueKeys.detail('WP', 5),
    ]);
  });

  it('부모가 없거나 가려졌거나 캐시가 없으면 빈 목록', () => {
    const none = new QueryClient();
    seedDetail(none, null);
    expect(parentDetailKeys(none, 'WP', 7)).toEqual([]);
    const hidden = new QueryClient();
    seedDetail(hidden, { number: 0, title: '', type: null, hidden: true });
    expect(parentDetailKeys(hidden, 'WP', 7)).toEqual([]);
    expect(parentDetailKeys(new QueryClient(), 'WP', 7, [undefined, null])).toEqual([]);
  });
});
