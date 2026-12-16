// 계정 순서 바꾸기 훅(WP-2822) — 낙관적 갱신의 건너뛰기 분기. 보낸 id 가 캐시 목록과 어긋나면(그 사이 다른 관리자가 계정을 더하거나 지움)
// 캐시를 건드리지 않는다 — 어긋난 순서로 줄이 사라지거나 엉뚱한 계정이 보이지 않게, 서버가 409 로 거절하면 다시 받아 맞춘다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, test, vi } from 'vitest';

vi.mock('../../api/agentAccounts', () => ({ reorderAgentAccounts: vi.fn(), listAgentAccounts: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

import { reorderAgentAccounts } from '../../api/agentAccounts';
import { createAccount } from '../../test/kits/admin/agentAccounts';
import { agentAccountKeys, useReorderAgentAccounts } from './useAgentAccounts';

const SEED = [createAccount({ id: 1 }), createAccount({ id: 2 }), createAccount({ id: 3 })];

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  qc.setQueryData(agentAccountKeys.list(), SEED);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, ...renderHook(() => useReorderAgentAccounts(), { wrapper }) };
}

const cachedIds = (qc: QueryClient) => qc.getQueryData<typeof SEED>(agentAccountKeys.list())?.map((a) => a.id);

test('보낸 id 가 캐시 목록과 어긋나면 낙관적으로 바꾸지 않는다', async () => {
  let release!: () => void;
  vi.mocked(reorderAgentAccounts).mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
  const { qc, result } = setup();
  act(() => result.current.mutate({ accountIds: [1, 2, 9] })); // 9 는 캐시에 없다
  await waitFor(() => expect(reorderAgentAccounts).toHaveBeenCalledWith([1, 2, 9], undefined));
  expect(cachedIds(qc)).toEqual([1, 2, 3]);
  release();
});

test('id 가 맞으면 응답 전에 캐시를 새 순서로 바꾼다', async () => {
  let release!: () => void;
  vi.mocked(reorderAgentAccounts).mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
  const { qc, result } = setup();
  act(() => result.current.mutate({ accountIds: [3, 1, 2] }));
  await waitFor(() => expect(cachedIds(qc)).toEqual([3, 1, 2]));
  release();
});
