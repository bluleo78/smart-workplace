// 에이전트 그룹 훅(WP-2916) — 만들기 payload·그룹 순서 낙관적 갱신과 실패 롤백.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../api/agents', () => ({
  createAgentGroup: vi.fn(),
  reorderAgentGroups: vi.fn(),
  listAgentGroups: vi.fn(),
  listAgents: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { toast } from 'sonner';

import { createAgentGroup, reorderAgentGroups } from '../../api/agents';
import { agentGroupKeys, GROUP_REORDER_ERROR_TOAST_ID, useCreateAgentGroup, useReorderAgentGroups } from './useAgentGroups';

const GROUPS = [
  { id: 1, name: 'A', sortOrder: 1 },
  { id: 2, name: 'B', sortOrder: 2 },
];

function wrapperFor(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

beforeEach(() => vi.clearAllMocks());

test('그룹 만들기는 name 과 agentId 를 그대로 보낸다', async () => {
  vi.mocked(createAgentGroup).mockResolvedValue({ id: 3, name: '개발', sortOrder: 3 });
  const { result } = renderHook(() => useCreateAgentGroup(), { wrapper: wrapperFor(newClient()) });
  await act(() => result.current.mutateAsync({ name: '개발', agentId: 3 }));
  expect(createAgentGroup).toHaveBeenCalledWith({ name: '개발', agentId: 3 });
});

test('이름 중복 409 는 토스트를 띄우지 않는다', async () => {
  vi.mocked(createAgentGroup).mockRejectedValue({
    isAxiosError: true,
    response: { status: 409, data: { errors: { code: 'AGENT_GROUP_NAME_TAKEN' } } },
  });
  const { result } = renderHook(() => useCreateAgentGroup(), { wrapper: wrapperFor(newClient()) });
  await act(async () => {
    await result.current.mutateAsync({ name: 'A' }).catch(() => undefined);
  });
  expect(toast.error).not.toHaveBeenCalled();
});

test('그룹 순서는 응답 전에 바뀌고 실패하면 되돌아가며 토스트가 뜬다', async () => {
  const qc = newClient();
  qc.setQueryData(agentGroupKeys.all, GROUPS);
  let fail!: () => void;
  vi.mocked(reorderAgentGroups).mockReturnValue(new Promise((_r, reject) => (fail = () => reject(new Error('boom')))));
  const { result } = renderHook(() => useReorderAgentGroups(), { wrapper: wrapperFor(qc) });
  act(() => result.current.mutate([2, 1]));
  await waitFor(() => expect(qc.getQueryData<typeof GROUPS>(agentGroupKeys.all)?.map((g) => g.id)).toEqual([2, 1]));
  fail();
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(qc.getQueryData<typeof GROUPS>(agentGroupKeys.all)?.map((g) => g.id)).toEqual([1, 2]);
});

test('연달아 옮기다 앞 저장이 실패해도 뒤 이동의 낙관적 순서를 되돌리지 않고 토스트는 고정 id 한 장', async () => {
  const qc = newClient();
  const three = [...GROUPS, { id: 3, name: 'C', sortOrder: 3 }];
  qc.setQueryData(agentGroupKeys.all, three);
  const fails: (() => void)[] = [];
  vi.mocked(reorderAgentGroups).mockImplementation(() => new Promise((_r, reject) => fails.push(() => reject(new Error('boom')))));
  const { result } = renderHook(() => useReorderAgentGroups(), { wrapper: wrapperFor(qc) });
  act(() => result.current.mutate([3, 1, 2]));
  await waitFor(() => expect(qc.getQueryData<typeof three>(agentGroupKeys.all)?.map((g) => g.id)).toEqual([3, 1, 2]));
  act(() => result.current.mutate([2, 3, 1]));
  await waitFor(() => expect(qc.getQueryData<typeof three>(agentGroupKeys.all)?.map((g) => g.id)).toEqual([2, 3, 1]));
  // scope 직렬화 — 앞 저장이 끝나기 전에는 두 번째 요청이 나가지 않는다.
  expect(reorderAgentGroups).toHaveBeenCalledTimes(1);
  fails[0]();
  await waitFor(() => expect(reorderAgentGroups).toHaveBeenCalledTimes(2));
  // 앞 저장 실패 — 뒤에 대기 건이 있어 롤백하지 않는다.
  expect(qc.getQueryData<typeof three>(agentGroupKeys.all)?.map((g) => g.id)).toEqual([2, 3, 1]);
  fails[1]();
  // 마지막 저장이 실패하면 그제야 롤백한다(뒤 요청 직전 스냅샷) — 이어서 서버 목록 다시 받기가 최종 순서를 맞춘다.
  await waitFor(() => expect(qc.getQueryData<typeof three>(agentGroupKeys.all)?.map((g) => g.id)).toEqual([3, 1, 2]));
  for (const call of vi.mocked(toast.error).mock.calls) expect(call[1]).toEqual({ id: GROUP_REORDER_ERROR_TOAST_ID });
});

test('409 AGENT_GROUP_ORDER_MISMATCH 면 전용 문구를 고정 id 로 띄운다', async () => {
  const qc = newClient();
  qc.setQueryData(agentGroupKeys.all, GROUPS);
  vi.mocked(reorderAgentGroups).mockRejectedValue({
    isAxiosError: true,
    response: { status: 409, data: { errors: { code: 'AGENT_GROUP_ORDER_MISMATCH' } } },
  });
  const { result } = renderHook(() => useReorderAgentGroups(), { wrapper: wrapperFor(qc) });
  act(() => result.current.mutate([2, 1]));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('그룹 목록이 바뀌어 다시 불러왔어요 — 다시 순서를 정해 주세요', { id: GROUP_REORDER_ERROR_TOAST_ID }),
  );
});

test('그룹을 만들면 받아 둔 프로젝트 구성원 목록도 낡음 표시한다(WP-2917) — 구성원 응답이 그룹 이름·순서를 싣는다', async () => {
  vi.mocked(createAgentGroup).mockResolvedValue({ id: 3, name: '개발', sortOrder: 3 });
  const qc = newClient();
  const membersKey = ['projects', 'detail', 'WP', 'members'];
  const otherKey = ['projects', 'detail', 'WP', 'member-groups'];
  qc.setQueryData(membersKey, []);
  qc.setQueryData(otherKey, []);
  const { result } = renderHook(() => useCreateAgentGroup(), { wrapper: wrapperFor(qc) });
  await act(() => result.current.mutateAsync({ name: '개발' }));
  expect(qc.getQueryState(membersKey)?.isInvalidated).toBe(true);
  expect(qc.getQueryState(otherKey)?.isInvalidated).toBe(false);
});
