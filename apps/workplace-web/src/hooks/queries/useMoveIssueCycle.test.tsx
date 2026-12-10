// 사이클 이동 토스트 문구 — 이름 받침에 맞는 조사(을/를, 으로/로)를 붙이는지 검증 (WP-2676).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { successMock, moveMock } = vi.hoisted(() => ({ successMock: vi.fn(), moveMock: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: successMock, error: vi.fn() } }));
vi.mock('../../api/cycles', () => ({ moveIssueCycle: moveMock }));

import type { CycleSectionRef } from '../../lib/epicDnd';
import type { IssueResponse } from '../../types/issue';
import { useMoveIssueCycle } from './useMoveIssueCycle';

const section = (name: string | null, id: number): CycleSectionRef =>
  ({ cycle: name ? { id, name } : null, queryKey: ['sec', id] }) as unknown as CycleSectionRef;

function run(vars: { from: CycleSectionRef | null; to: CycleSectionRef | null }, number = 12) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useMoveIssueCycle('WP'), { wrapper });
  act(() => {
    result.current.mutate({ issue: { id: 1, number, status: 'TODO' } as unknown as IssueResponse, ...vars });
  });
  return waitFor(() => expect(successMock).toHaveBeenCalled());
}

describe('useMoveIssueCycle 토스트 조사', () => {
  beforeEach(() => {
    successMock.mockClear();
    moveMock.mockResolvedValue({ cycles: [], addedTo: true, removedFrom: true });
  });

  it('받침 없는 한글 이름은 「로」', async () => {
    await run({ from: null, to: section('스프린트', 2) });
    expect(successMock.mock.calls[0][0]).toBe('WP-12를 스프린트로 옮겼습니다');
  });

  it('숫자로 끝나면 끝 숫자를 읽어 3은 「으로」', async () => {
    await run({ from: null, to: section('사이클 3', 3) });
    expect(successMock.mock.calls[0][0]).toBe('WP-12를 사이클 3으로 옮겼습니다');
  });

  it('끝 숫자가 2면 「로」, 10이면 「으로」', async () => {
    await run({ from: null, to: section('사이클 2', 6) });
    expect(successMock.mock.calls[0][0]).toBe('WP-12를 사이클 2로 옮겼습니다');
    successMock.mockClear();
    await run({ from: null, to: section('사이클 10', 7) });
    expect(successMock.mock.calls[0][0]).toBe('WP-12를 사이클 10으로 옮겼습니다');
  });

  it('이슈 번호 끝이 3이면 「을」', async () => {
    await run({ from: null, to: section('스프린트', 2) }, 13);
    expect(successMock.mock.calls[0][0]).toBe('WP-13을 스프린트로 옮겼습니다');
  });

  it('받침 있는 한글 이름은 「으로」', async () => {
    await run({ from: null, to: section('개발팀', 5) });
    expect(successMock.mock.calls[0][0]).toBe('WP-12를 개발팀으로 옮겼습니다');
  });

  it('ㄹ 받침은 「로」', async () => {
    await run({ from: null, to: section('이월', 4) });
    expect(successMock.mock.calls[0][0]).toBe('WP-12를 이월로 옮겼습니다');
  });

  it('백로그에서 뺄 때 목적격 조사만 붙인다', async () => {
    moveMock.mockResolvedValue({ cycles: [{ status: 'ACTIVE' }], addedTo: false, removedFrom: true });
    await run({ from: section('스프린트', 2), to: null });
    expect(successMock.mock.calls[0][0]).toBe(
      'WP-12를 스프린트에서 뺐습니다 (다른 진행 중·예정 사이클에 남아 있어 백로그에는 표시되지 않습니다)',
    );
  });
});
