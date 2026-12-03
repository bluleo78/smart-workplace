// parentDetailKey(WP-2307) — 자식을 바꾼 뒤 무효화할 부모 상세 키를 캐시된 자식 상세에서 찾는지 지킨다.
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { parentDetailKey } from './useIssue';
import { issueKeys } from './useIssues';

/** 부모 칸만 채운 최소 상세 캐시를 넣는다 — 함수는 summary.parent 만 읽는다. */
function seed(qc: QueryClient, parent: unknown) {
  qc.setQueryData(issueKeys.detail('WP', 7), { summary: { parent } });
}

describe('parentDetailKey', () => {
  it('같은 프로젝트 부모면 자식 프로젝트 키로 부모 상세 키를 낸다', () => {
    const qc = new QueryClient();
    seed(qc, { number: 3, title: '상위', type: null });
    expect(parentDetailKey(qc, 'WP', 7)).toEqual(issueKeys.detail('WP', 3));
  });

  it('다른 프로젝트 에픽 부모면 부모의 프로젝트 키를 쓴다', () => {
    const qc = new QueryClient();
    seed(qc, { number: 12, title: '에픽', type: null, projectKey: 'EPIC' });
    expect(parentDetailKey(qc, 'WP', 7)).toEqual(issueKeys.detail('EPIC', 12));
  });

  it('부모가 없거나 가려졌거나 상세 캐시가 없으면 null', () => {
    const none = new QueryClient();
    seed(none, null);
    expect(parentDetailKey(none, 'WP', 7)).toBeNull();
    const hidden = new QueryClient();
    seed(hidden, { number: 0, title: '', type: null, hidden: true });
    expect(parentDetailKey(hidden, 'WP', 7)).toBeNull();
    expect(parentDetailKey(new QueryClient(), 'WP', 7)).toBeNull();
  });
});
