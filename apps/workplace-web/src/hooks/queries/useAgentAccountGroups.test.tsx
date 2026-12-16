// 계정 그룹 훅(WP-2905) — 만들기 payload·409 이름 중복 알림·그룹 순서 낙관적 갱신/롤백·그룹 없음 보내기·계정 순서 저장의 소속 갱신.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../api/agentAccounts', () => ({
  createAgentAccountGroup: vi.fn(),
  reorderAgentAccountGroups: vi.fn(),
  setAgentAccountGroup: vi.fn(),
  reorderAgentAccounts: vi.fn(),
  listAgentAccountGroups: vi.fn(),
  listAgentAccounts: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { toast } from 'sonner';

import { createAgentAccountGroup, reorderAgentAccountGroups, reorderAgentAccounts, setAgentAccountGroup } from '../../api/agentAccounts';
import { createAccount } from '../../test/kits/admin/agentAccounts';
import {
  ACCOUNT_GROUP_REORDER_ERROR_TOAST_ID,
  agentAccountGroupKeys,
  useCreateAgentAccountGroup,
  useReorderAgentAccountGroups,
  useSetAgentAccountGroup,
} from './useAgentAccountGroups';
import { agentAccountKeys, useReorderAgentAccounts } from './useAgentAccounts';

const GROUPS = [
  { id: 1, name: 'A', sortOrder: 1 },
  { id: 2, name: 'B', sortOrder: 2 },
];

function wrapperFor(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

beforeEach(() => vi.clearAllMocks());

test('create_postsNameAndAccountId', async () => {
  vi.mocked(createAgentAccountGroup).mockResolvedValue({ id: 3, name: '개발', sortOrder: 3 });
  const { result } = renderHook(() => useCreateAgentAccountGroup(), { wrapper: wrapperFor(newClient()) });
  await act(() => result.current.mutateAsync({ name: '개발', accountId: 7 }));
  expect(createAgentAccountGroup).toHaveBeenCalledWith('개발', 7);
});

// 이름 중복(409)은 이름 입력이 mutateAsync 의 거절로 받아 입력 아래에 보인다 — 훅은 토스트를 띄우지 않는다.
test('create_409_rejectsWithoutToast', async () => {
  vi.mocked(createAgentAccountGroup).mockRejectedValue({
    isAxiosError: true,
    response: { status: 409, data: { errors: { code: 'AGENT_ACCOUNT_GROUP_NAME_TAKEN' } } },
  });
  const { result } = renderHook(() => useCreateAgentAccountGroup(), { wrapper: wrapperFor(newClient()) });
  let rejected = false;
  await act(async () => {
    await result.current.mutateAsync({ name: 'A' }).catch(() => (rejected = true));
  });
  expect(rejected).toBe(true);
  expect(toast.error).not.toHaveBeenCalled();
});

test('reorderGroups_optimisticThenRollbackOnError', async () => {
  const qc = newClient();
  qc.setQueryData(agentAccountGroupKeys.all, GROUPS);
  let fail!: () => void;
  vi.mocked(reorderAgentAccountGroups).mockReturnValue(new Promise((_r, reject) => (fail = () => reject(new Error('boom')))));
  const { result } = renderHook(() => useReorderAgentAccountGroups(), { wrapper: wrapperFor(qc) });
  act(() => result.current.mutate([2, 1]));
  await waitFor(() => expect(qc.getQueryData<typeof GROUPS>(agentAccountGroupKeys.all)?.map((g) => g.id)).toEqual([2, 1]));
  fail();
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('그룹 순서를 저장하지 못했습니다', { id: ACCOUNT_GROUP_REORDER_ERROR_TOAST_ID }));
  expect(qc.getQueryData<typeof GROUPS>(agentAccountGroupKeys.all)?.map((g) => g.id)).toEqual([1, 2]);
});

test('setGroup_putsGroupIdNull_forUngrouped', async () => {
  vi.mocked(setAgentAccountGroup).mockResolvedValue([]);
  const { result } = renderHook(() => useSetAgentAccountGroup(), { wrapper: wrapperFor(newClient()) });
  await act(() => result.current.mutateAsync({ accountId: 5, groupId: null }));
  expect(setAgentAccountGroup).toHaveBeenCalledWith(5, null);
});

// 그룹 옮기기 직후의 순서 저장이 낡은 소속을 보내지 않게 — 캐시 groupId 를 먼저 바꾸고, 실패하면 되돌린다(WP-2905 리뷰).
test('setGroup_optimisticallyUpdatesGroupId_andRollsBackOnError', async () => {
  const qc = newClient();
  qc.setQueryData(agentAccountKeys.list(), [createAccount({ id: 1, groupId: 1 }), createAccount({ id: 2, groupId: null })]);
  let fail!: () => void;
  vi.mocked(setAgentAccountGroup).mockReturnValue(new Promise((_resolve, reject) => (fail = () => reject(new Error('x')))));
  const { result } = renderHook(() => useSetAgentAccountGroup(), { wrapper: wrapperFor(qc) });
  act(() => result.current.mutate({ accountId: 1, groupId: 2 }));
  await waitFor(() => expect(setAgentAccountGroup).toHaveBeenCalledWith(1, 2));
  const groupsOf = () => qc.getQueryData<ReturnType<typeof createAccount>[]>(agentAccountKeys.list())?.map((a) => [a.id, a.groupId]);
  expect(groupsOf()).toEqual([
    [1, 2],
    [2, null],
  ]);
  act(() => fail());
  await waitFor(() =>
    expect(groupsOf()).toEqual([
      [1, 1],
      [2, null],
    ]),
  );
});

test('reorderAccounts_sendsGroupIds_andOptimisticallyUpdatesGroupId', async () => {
  const qc = newClient();
  qc.setQueryData(agentAccountKeys.list(), [
    createAccount({ id: 1, groupId: null }),
    createAccount({ id: 2, groupId: null }),
    createAccount({ id: 3, groupId: 9 }),
  ]);
  let release!: () => void;
  vi.mocked(reorderAgentAccounts).mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
  const { result } = renderHook(() => useReorderAgentAccounts(), { wrapper: wrapperFor(qc) });
  act(() => result.current.mutate({ accountIds: [3, 1, 2], groupIds: [null, 9, 9] }));
  await waitFor(() => expect(reorderAgentAccounts).toHaveBeenCalledWith([3, 1, 2], [null, 9, 9]));
  const cached = qc.getQueryData<ReturnType<typeof createAccount>[]>(agentAccountKeys.list());
  expect(cached?.map((a) => [a.id, a.groupId])).toEqual([
    [3, null],
    [1, 9],
    [2, 9],
  ]);
  release();
});

// 리뷰 후속: 그룹 옮기기가 실패해도 뒤에 같은 차례로 기다리는 순서 저장(끌기)의 낙관 갱신은 지우지 않는다.
test('setGroup_errorWithQueuedReorder_keepsNewerOptimisticOrder', async () => {
  const qc = newClient();
  qc.setQueryData(agentAccountKeys.list(), [createAccount({ id: 1, groupId: 1 }), createAccount({ id: 2, groupId: null })]);
  let fail!: () => void;
  vi.mocked(setAgentAccountGroup).mockReturnValue(new Promise((_resolve, reject) => (fail = () => reject(new Error('x')))));
  vi.mocked(reorderAgentAccounts).mockReturnValue(new Promise(() => {}));
  const { result } = renderHook(() => ({ setGroup: useSetAgentAccountGroup(), reorder: useReorderAgentAccounts() }), {
    wrapper: wrapperFor(qc),
  });
  act(() => result.current.setGroup.mutate({ accountId: 1, groupId: 2 }));
  await waitFor(() => expect(setAgentAccountGroup).toHaveBeenCalled());
  act(() => result.current.reorder.mutate({ accountIds: [2, 1], groupIds: [2, 2] }));
  const groupsOf = () => qc.getQueryData<ReturnType<typeof createAccount>[]>(agentAccountKeys.list())?.map((a) => [a.id, a.groupId]);
  await waitFor(() =>
    expect(groupsOf()).toEqual([
      [2, 2],
      [1, 2],
    ]),
  );
  act(() => fail());
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  // 옛 스냅숏([1,1],[2,null])으로 되돌리지 않는다
  expect(groupsOf()).toEqual([
    [2, 2],
    [1, 2],
  ]);
});
