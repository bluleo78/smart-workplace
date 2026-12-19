// WP-1458 — 모델 목록 쿼리 키에 묶음 계정 id 가 들어 있다: 계정이 바뀌면 같은 엔드포인트라도 새 키로 다시 받는다.
// 네트워크는 vi.mock 으로 끊고, 훅을 렌더해 실제 쿼리 키 전환을 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const m = vi.hoisted(() => ({ getAgentModels: vi.fn(), refreshAgentModels: vi.fn() }));
vi.mock('../../api/models', () => ({
  getAgentModels: m.getAgentModels,
  refreshAgentModels: m.refreshAgentModels,
  getMyAssistantModels: vi.fn(),
  probeAgentModels: vi.fn(),
  // useAssistant 가 쓰는 나머지 모듈 형상(쓰기 쪽에서 안 부른다).
}));

import { useAgentModels, useRefreshAgentModels } from './useAssistant';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

test('같은 AI 라도 묶음 계정이 바뀌면 모델 목록을 다시 받는다', async () => {
  m.getAgentModels.mockResolvedValue({ provider: 'anthropic', models: [] });
  const { rerender } = renderHook(
    ({ userId, accountId }: { userId: number | null; accountId: number | null }) => useAgentModels(userId, accountId),
    { wrapper, initialProps: { userId: 7, accountId: 42 } },
  );
  await waitFor(() => expect(m.getAgentModels).toHaveBeenCalledWith(7));

  rerender({ userId: 7, accountId: 43 });

  await waitFor(() => expect(m.getAgentModels).toHaveBeenCalledTimes(2));
});

// WP-3014 — Gemini 계정 모델 목록 받기: 서버가 probe=PENDING 이면 5초마다 다시 조회하고, 목록이 오거나 FAILED 가 되면 멈춘다.
// 서버가 5분 지난 PENDING 을 FAILED 로 돌려주므로 그때 저절로 멈춘다. fake timers 라 waitFor 대신 시간을 직접 보낸다.
const PENDING = { provider: 'gemini', models: [], probe: 'PENDING' };
const READY = { provider: 'gemini', models: [{ id: 'gemini-5-test', label: 'Gemini 5 Test' }], probe: null };

/** 시간을 보내고 그 사이 일어난 조회·다시 그리기를 모두 마친다. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

test('PENDING 이면 5초마다 다시 조회하고 목록이 오면 멈춘다', async () => {
  vi.useFakeTimers();
  m.getAgentModels.mockResolvedValueOnce(PENDING).mockResolvedValueOnce(PENDING).mockResolvedValue(READY);
  const { result } = renderHook(() => useAgentModels(7, 42), { wrapper });
  await advance(0);
  expect(m.getAgentModels).toHaveBeenCalledTimes(1);
  expect(result.current.data?.probe).toBe('PENDING');

  await advance(4_000);
  expect(m.getAgentModels).toHaveBeenCalledTimes(1);
  await advance(1_000);
  expect(m.getAgentModels).toHaveBeenCalledTimes(2);
  await advance(5_000);
  expect(m.getAgentModels).toHaveBeenCalledTimes(3);
  await advance(100); // 받은 결과가 훅에 반영되는 알림 몇 틱
  expect(result.current.data?.models).toHaveLength(1);

  // READY 가 된 뒤에는 더 부르지 않는다
  await advance(60_000);
  expect(m.getAgentModels).toHaveBeenCalledTimes(3);
});

test('probe 가 없거나 FAILED 이면 다시 조회하지 않는다', async () => {
  vi.useFakeTimers();
  m.getAgentModels.mockResolvedValue({ provider: 'gemini', models: [], probe: 'FAILED' });
  renderHook(() => useAgentModels(7, 42), { wrapper });
  await advance(0);
  await advance(60_000);

  expect(m.getAgentModels).toHaveBeenCalledTimes(1);
});

test('다시 받기 성공 응답(PENDING)이 같은 키의 목록 캐시를 채워 받는 중으로 바뀐다', async () => {
  m.getAgentModels.mockResolvedValue({ provider: 'gemini', models: [], probe: 'FAILED' });
  m.refreshAgentModels.mockResolvedValue(PENDING);
  const { result } = renderHook(() => ({ models: useAgentModels(7, 42), refresh: useRefreshAgentModels(7, 42) }), { wrapper });
  await waitFor(() => expect(result.current.models.data?.probe).toBe('FAILED'));

  await act(async () => {
    await result.current.refresh.mutateAsync();
  });

  expect(m.refreshAgentModels).toHaveBeenCalledWith(7);
  await waitFor(() => expect(result.current.models.data?.probe).toBe('PENDING'));
});
