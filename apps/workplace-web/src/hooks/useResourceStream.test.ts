import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { wikiKeys } from './queries/wikiKeys';
import { handleResourceEvent } from './useResourceStream';

describe('handleResourceEvent', () => {
  it('issue 변경 → 배처를 거쳐 프로젝트 검색 키 무효화', async () => {
    vi.useFakeTimers();
    const qc = { invalidateQueries: vi.fn() } as unknown as QueryClient;
    handleResourceEvent(qc, { resource: 'issue', op: 'deleted', projectKey: 'EX', issueNumber: 3 });
    vi.advanceTimersByTime(150);
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['issues', 'search', 'EX'], exact: false });
    vi.useRealTimers();
  });

  // 스페이스 삭제는 그 안의 노트를 하나씩 알리지 않는다(WP-3636) — 열어 둔 상세를 다시 받아야 지워진 것을 안다.
  it('스페이스 삭제 → 그 스페이스의 노트 상세만, 보고 있으면 낡음 처리하고 아니면 버린다(WP-3636)', () => {
    const stale = (op: string) => {
      const qc = new QueryClient();
      qc.setQueryData(wikiKeys.page(7), { id: 7, spaceId: 1 });
      qc.setQueryData(wikiKeys.page(8), { id: 8, spaceId: 2 });
      qc.setQueryData(wikiKeys.page(9), { id: 9, spaceId: 1 });
      // 7 만 보고 있다.
      const stop = new QueryObserver(qc, { queryKey: wikiKeys.page(7), queryFn: () => new Promise(() => {}), staleTime: Infinity }).subscribe(() => {});
      handleResourceEvent(qc, { resource: 'wiki-space', op, spaceId: 1 });
      const result = [7, 8, 9].map((id) => qc.getQueryState(wikiKeys.page(id))?.isInvalidated);
      stop();
      return result;
    };
    expect(stale('deleted')).toEqual([true, false, undefined]);
    expect(stale('updated')).toEqual([false, false, false]);
  });

  it('비정상 payload 는 무시', () => {
    const qc = { invalidateQueries: vi.fn() } as unknown as QueryClient;
    expect(() => handleResourceEvent(qc, undefined)).not.toThrow();
  });
});
