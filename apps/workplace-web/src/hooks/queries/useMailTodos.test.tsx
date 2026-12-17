// 「완료된 듯」 확정·「아직 남음」의 404 처리(WP-2395 리뷰 후속) — 404 는 표시가 이미 지워진 경우(조용히)와 서버가 멤버 아님으로 404 를 준 경우(오류 토스트)가 있어,
// 목록을 다시 받아 그 항목이 아직 「완료된 듯」으로 남았는지로 가른다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MailTodoList, MailTodoSuggestion } from '../../types/mailTodo';

const api = vi.hoisted(() => ({
  listMailTodos: vi.fn(),
  confirmMailTodoDone: vi.fn(),
  keepMailTodoOpen: vi.fn(),
  acceptMailTodo: vi.fn(),
  dismissMailTodo: vi.fn(),
  undoMailTodoComplete: vi.fn(),
  completeMailTodo: vi.fn(),
  reopenMailTodo: vi.fn(),
}));
vi.mock('../../api/mailTodos', () => api);

const toastError = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
const toastBase = vi.hoisted(() => vi.fn());
// toast(...) 자체(action 토스트)와 toast.error·toast.success 를 모두 쓴다
vi.mock('sonner', () => ({ toast: Object.assign(toastBase, { error: toastError, success: toastSuccess }) }));

import { issueKeys } from './useIssues';
import { useCompleteMailTodo, useConfirmMailTodoDone, useKeepMailTodoOpen, useMailTodos, useReopenMailTodo } from './useMailTodos';

function item(likelyDone: boolean): MailTodoSuggestion {
  return { id: 7, status: 'ACCEPTED', likelyDoneKind: likelyDone ? 'DONE' : null } as MailTodoSuggestion;
}

function list(likelyDone: boolean): MailTodoList {
  return { items: [item(likelyDone)], suggestedCount: 0, acceptedCount: 1, doneCount: 0, defaultProjectKey: null };
}

/** 404 응답 오류 — 서버 문구 없이 상태만. */
function notFound(): AxiosError {
  return new AxiosError('nf', '404', undefined, undefined, {
    status: 404,
    data: {},
    statusText: '',
    headers: {},
    config: {} as never,
  });
}

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  // 목록 쿼리를 활성으로 두어 404 뒤 다시 받기가 실제로 일어나게 한다
  const view = renderHook(() => ({ q: useMailTodos('ACCEPTED'), confirm: useConfirmMailTodoDone(), keep: useKeepMailTodoOpen() }), {
    wrapper,
  });
  return view;
}

describe('「완료된 듯」 404 처리', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('확정이 404 이고 다시 받은 목록에서 표시가 사라졌으면 토스트 없이 넘긴다', async () => {
    api.listMailTodos.mockResolvedValueOnce(list(true)).mockResolvedValue(list(false));
    api.confirmMailTodoDone.mockRejectedValue(notFound());
    const { result } = setup();
    await waitFor(() => expect(result.current.q.data).toBeDefined());

    await act(async () => {
      await result.current.confirm.mutateAsync({ id: 7, kind: 'DONE' }).catch(() => undefined);
    });

    await waitFor(() => expect(api.listMailTodos).toHaveBeenCalledTimes(2));
    expect(toastError).not.toHaveBeenCalled();
  });

  it('확정이 404 인데 다시 받은 목록에도 표시가 남아 있으면 오류 토스트를 보인다', async () => {
    api.listMailTodos.mockResolvedValue(list(true));
    api.confirmMailTodoDone.mockRejectedValue(notFound());
    const { result } = setup();
    await waitFor(() => expect(result.current.q.data).toBeDefined());

    await act(async () => {
      await result.current.confirm.mutateAsync({ id: 7, kind: 'DONE' }).catch(() => undefined);
    });

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    // 목록을 다시 받아 확인했다(오류 뒤 낡은 목록 무효화로 더 받을 수 있다)
    expect(api.listMailTodos.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('「아직 남음」도 같다 — 사라졌으면 조용히, 남아 있으면 오류 토스트', async () => {
    api.keepMailTodoOpen.mockRejectedValue(notFound());
    api.listMailTodos.mockResolvedValueOnce(list(true)).mockResolvedValue(list(false));
    const gone = setup();
    await waitFor(() => expect(gone.result.current.q.data).toBeDefined());
    await act(async () => {
      await gone.result.current.keep.mutateAsync(7).catch(() => undefined);
    });
    await waitFor(() => expect(api.listMailTodos).toHaveBeenCalledTimes(2));
    expect(toastError).not.toHaveBeenCalled();

    vi.clearAllMocks();
    api.keepMailTodoOpen.mockRejectedValue(notFound());
    api.listMailTodos.mockResolvedValue(list(true));
    const marked = setup();
    await waitFor(() => expect(marked.result.current.q.data).toBeDefined());
    await act(async () => {
      await marked.result.current.keep.mutateAsync(7).catch(() => undefined);
    });
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
  });
});

describe('「이미 완료」·되돌리기(WP-2973)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function setupComplete() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const view = renderHook(() => ({ complete: useCompleteMailTodo(), reopen: useReopenMailTodo() }), { wrapper });
    return { ...view, spy };
  }

  it('완료 성공 — 되돌리기 action 토스트를 띄우고 action 이 reopen 을 부른다', async () => {
    api.completeMailTodo.mockResolvedValue(undefined);
    api.reopenMailTodo.mockResolvedValue({ status: 'SUGGESTED' });
    const { result } = setupComplete();

    await act(async () => {
      await result.current.complete.mutateAsync(7);
    });

    expect(api.completeMailTodo).toHaveBeenCalledWith(7);
    expect(toastBase).toHaveBeenCalledTimes(1);
    const [message, options] = toastBase.mock.calls[0] as [string, { action: { label: string; onClick: () => void } }];
    expect(message).toBe('완료로 옮겼습니다');
    expect(options.action.label).toBe('되돌리기');

    await act(async () => {
      options.action.onClick();
    });
    await waitFor(() => expect(api.reopenMailTodo).toHaveBeenCalledWith(7));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('제안으로 되돌렸습니다'));
  });

  it('되돌리기 — 상태별 토스트 문구, 이슈 캐시는 무효화하지 않는다', async () => {
    api.reopenMailTodo.mockResolvedValue({ status: 'ACCEPTED' });
    const { result, spy } = setupComplete();

    await act(async () => {
      await result.current.reopen.mutateAsync(7);
    });

    expect(toastSuccess).toHaveBeenCalledWith('담은 할 일로 옮겼습니다');
    const keys = spy.mock.calls.map((c) => (c[0] as { queryKey: readonly unknown[] }).queryKey);
    expect(keys).toContainEqual(['mailTodos']);
    expect(keys).not.toContainEqual(issueKeys.all);
  });
});
