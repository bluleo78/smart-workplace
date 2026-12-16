// 에이전트 순서 바꾸기 훅(WP-2915) — 낙관적 갱신(개인 비서 표시 여부와 무관하게 비개인 줄만 새 순서, 개인 비서는 뒤에 그대로)·실패 되돌림·토스트.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../api/agents', () => ({ reorderAgents: vi.fn(), listAgents: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { toast } from 'sonner';

import { reorderAgents } from '../../api/agents';
import { createAgent } from '../../test/kits/admin/agentRuntime';
import { agentKeys, REORDER_ERROR_TOAST_ID, useReorderAgents } from './useAgents';

const A = createAgent(1);
const B = createAgent(2);
const C = createAgent(3);
const P = createAgent(9, { type: 'PERSONAL', username: '__assistant_u9' });

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  qc.setQueryData(agentKeys.list(false), [A, B, C]);
  qc.setQueryData(agentKeys.list(true), [A, B, C, P]);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, ...renderHook(() => useReorderAgents(), { wrapper }) };
}

const ids = (qc: QueryClient, inc: boolean) => qc.getQueryData<typeof A[]>(agentKeys.list(inc))?.map((a) => a.id);

beforeEach(() => vi.clearAllMocks());

test('reorder_sendsGroupIds — groupIds 를 그대로 보내고 캐시의 groupId 도 낙관적으로 바꾼다', async () => {
  let release!: () => void;
  vi.mocked(reorderAgents).mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
  const { qc, result } = setup();
  act(() => result.current.mutate({ agentIds: [3, 1, 2], groupIds: [7, null, 7] }));
  await waitFor(() => expect(ids(qc, false)).toEqual([3, 1, 2]));
  expect(reorderAgents).toHaveBeenCalledWith([3, 1, 2], [7, null, 7]);
  expect(qc.getQueryData<typeof A[]>(agentKeys.list(false))?.map((a) => a.groupId)).toEqual([7, null, 7]);
  release();
});

/** 실패 토스트는 늘 같은 고정 id 로 띄운다 — 여러 건이 실패해도 한 장만 남는다(WP-2915 리뷰 후속). */
const ERROR_TOAST = { id: REORDER_ERROR_TOAST_ID };

test('응답 전에 두 캐시를 새 순서로 바꾸고 개인 비서는 뒤에 둔다 — 요청 본문에 개인 비서가 없다', async () => {
  let release!: () => void;
  vi.mocked(reorderAgents).mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
  const { qc, result } = setup();
  act(() => result.current.mutate({ agentIds: [3, 1, 2] }));
  await waitFor(() => expect(ids(qc, false)).toEqual([3, 1, 2]));
  expect(ids(qc, true)).toEqual([3, 1, 2, 9]);
  expect(reorderAgents).toHaveBeenCalledWith([3, 1, 2], undefined);
  release();
});

test('실패하면 이전 목록으로 되돌리고 토스트를 띄운다', async () => {
  vi.mocked(reorderAgents).mockRejectedValue(new Error('boom'));
  const { qc, result } = setup();
  act(() => result.current.mutate({ agentIds: [3, 1, 2] }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('순서를 저장하지 못했습니다', ERROR_TOAST));
  expect(ids(qc, false)).toEqual([1, 2, 3]);
  expect(ids(qc, true)).toEqual([1, 2, 3, 9]);
});

test('409 AGENT_ORDER_MISMATCH 면 목록이 바뀌었다는 문구를 띄운다', async () => {
  vi.mocked(reorderAgents).mockRejectedValue({
    isAxiosError: true,
    response: { status: 409, data: { errors: { code: 'AGENT_ORDER_MISMATCH' } } },
  });
  const { result } = setup();
  act(() => result.current.mutate({ agentIds: [3, 1, 2] }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('에이전트 목록이 바뀌어 다시 불러왔어요 — 다시 순서를 정해 주세요', ERROR_TOAST));
});

test('404 AGENT_GROUP_NOT_FOUND 면 그룹이 바뀌었다는 문구를 띄우고 에이전트·그룹 목록을 다시 읽는다', async () => {
  vi.mocked(reorderAgents).mockRejectedValue({
    isAxiosError: true,
    response: { status: 404, data: { errors: { code: 'AGENT_GROUP_NOT_FOUND' } } },
  });
  const { qc, result } = setup();
  qc.setQueryData(['agent-groups'], []);
  act(() => result.current.mutate({ agentIds: [3, 1, 2], groupIds: [7, null, 7] }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('그룹이 바뀌었어요. 목록을 새로 불러왔어요.', ERROR_TOAST));
  await waitFor(() => expect(qc.getQueryState(['agent-groups'])?.isInvalidated).toBe(true));
  expect(qc.getQueryState(agentKeys.list(false))?.isInvalidated).toBe(true);
});

test('보낸 id 가 캐시와 어긋나면 낙관적으로 바꾸지 않는다', async () => {
  let release!: () => void;
  vi.mocked(reorderAgents).mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
  const { qc, result } = setup();
  act(() => result.current.mutate({ agentIds: [3, 1, 7] }));
  await waitFor(() => expect(reorderAgents).toHaveBeenCalled());
  expect(ids(qc, false)).toEqual([1, 2, 3]);
  release();
});

test('중복 id 가 섞이면 길이가 맞아도 낙관적으로 바꾸지 않는다', async () => {
  let release!: () => void;
  vi.mocked(reorderAgents).mockReturnValue(new Promise((resolve) => (release = () => resolve([]))));
  const { qc, result } = setup();
  act(() => result.current.mutate({ agentIds: [1, 1, 2] }));
  await waitFor(() => expect(reorderAgents).toHaveBeenCalled());
  expect(ids(qc, false)).toEqual([1, 2, 3]);
  expect(ids(qc, true)).toEqual([1, 2, 3, 9]);
  release();
});

test('연달아 옮기면 앞 저장이 끝나도 뒤 순서를 덮지 않고, 둘 다 끝난 뒤에만 다시 받는다', async () => {
  const releases: (() => void)[] = [];
  vi.mocked(reorderAgents).mockImplementation(() => new Promise((resolve) => releases.push(() => resolve([]))));
  const { qc, result } = setup();
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  act(() => result.current.mutate({ agentIds: [3, 1, 2] }));
  await waitFor(() => expect(ids(qc, false)).toEqual([3, 1, 2]));
  act(() => result.current.mutate({ agentIds: [2, 3, 1] }));
  await waitFor(() => expect(ids(qc, false)).toEqual([2, 3, 1]));
  // 첫 저장 끝 — 뒤 저장이 남았으니 다시 받지 않고 두 번째 낙관적 순서가 그대로다
  await act(async () => releases[0]());
  await waitFor(() => expect(releases.length).toBe(2));
  expect(invalidate).not.toHaveBeenCalled();
  expect(ids(qc, false)).toEqual([2, 3, 1]);
  await act(async () => releases[1]());
  // 마지막 저장 뒤 한 번만 다시 받는다 — 에이전트 목록 하나와, 구성원 응답이 순서를 싣는 프로젝트 구성원 목록 하나(WP-2917).
  await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
});

test('앞 저장이 실패해도 뒤 저장이 남았으면 되돌리지 않는다', async () => {
  const fns: { ok: () => void; fail: () => void }[] = [];
  vi.mocked(reorderAgents).mockImplementation(
    () => new Promise((resolve, reject) => fns.push({ ok: () => resolve([]), fail: () => reject(new Error('boom')) })),
  );
  const { qc, result } = setup();
  act(() => result.current.mutate({ agentIds: [3, 1, 2] }));
  await waitFor(() => expect(ids(qc, false)).toEqual([3, 1, 2]));
  act(() => result.current.mutate({ agentIds: [2, 3, 1] }));
  await waitFor(() => expect(ids(qc, false)).toEqual([2, 3, 1]));
  await act(async () => fns[0].fail());
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(ids(qc, false)).toEqual([2, 3, 1]);
  await act(async () => fns[1].ok());
});

test('연달아 옮기다 대기 중인 저장이 모두 409 로 실패해도 같은 id 토스트라 한 장만 남는다', async () => {
  const fails: (() => void)[] = [];
  const conflict = {
    isAxiosError: true,
    response: { status: 409, data: { errors: { code: 'AGENT_ORDER_MISMATCH' } } },
  };
  vi.mocked(reorderAgents).mockImplementation(() => new Promise((_resolve, reject) => fails.push(() => reject(conflict))));
  const { qc, result } = setup();
  act(() => result.current.mutate({ agentIds: [3, 1, 2] }));
  await waitFor(() => expect(ids(qc, false)).toEqual([3, 1, 2]));
  act(() => result.current.mutate({ agentIds: [2, 3, 1] }));
  await waitFor(() => expect(ids(qc, false)).toEqual([2, 3, 1]));
  await act(async () => fails[0]());
  await waitFor(() => expect(fails.length).toBe(2));
  await act(async () => fails[1]());
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
  // 두 번 불렸어도 id 가 같아 sonner 는 같은 토스트를 바꿔 쓴다 — 쌓이지 않는다
  for (const call of vi.mocked(toast.error).mock.calls) expect(call[1]).toEqual(ERROR_TOAST);
});
