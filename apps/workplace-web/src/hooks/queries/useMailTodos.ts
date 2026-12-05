// 메일 할 일 제안(WP-2392) 목록 조회 + 담기·할 일 아님 mutation.

import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { acceptMailTodo, dismissMailTodo, listMailTodos, undoMailTodoComplete } from '../../api/mailTodos';
import { handleApiError, isConflictError, isNotFoundError } from '../../lib/api-error';
import type { MailTodoAcceptRequest, MailTodoListStatus } from '../../types/mailTodo';
import { issueKeys } from './useIssues';

/** 쿼리 키 — all 로 목록·배지를 한 번에 무효화한다. */
export const mailTodoKeys = {
  all: ['mailTodos'] as const,
  list: (s: MailTodoListStatus) => ['mailTodos', 'list', s] as const,
  dismiss: ['mailTodos', 'dismiss'] as const,
  accept: ['mailTodos', 'accept'] as const,
  undo: ['mailTodos', 'undo'] as const,
};

/**
 * 상태별 제안 목록. 새 메일 분석이 제안을 더하는 것은 SUGGESTED 뿐이라 그것만 안 읽은 수와 같은 주기(1분)로 다시 받는다.
 * enabled=false 면 받지 않는다(담은 목록은 그 탭을 볼 때만).
 */
export function useMailTodos(status: MailTodoListStatus, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: mailTodoKeys.list(status),
    queryFn: () => listMailTodos(status),
    refetchInterval: status === 'SUGGESTED' ? 60_000 : false,
    enabled: options?.enabled ?? true,
  });
}

/** 이미 처리됐거나(409) 없는(404) 제안에 대한 실패인가 — 그러면 화면의 목록이 낡은 것이다. */
export function isStaleMailTodoError(e: unknown): boolean {
  return isConflictError(e) || isNotFoundError(e);
}

/** 제안 담기 — 성공 토스트는 대화상자가 띄운다(여기서는 무효화·실패 토스트만). */
export function useAcceptMailTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.accept,
    mutationFn: ({ id, body }: { id: number; body: MailTodoAcceptRequest }) => acceptMailTodo(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      // 담으면 이슈가 새로 생기므로 이슈 쪽 캐시도 낡는다(WP-2392).
      qc.invalidateQueries({ queryKey: issueKeys.all });
    },
    onError: (e) => {
      handleApiError(e, '할 일을 담지 못했어요');
      if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

/** 자동 완료 되돌리기 — 이슈를 다시 열고 목록을 다시 받는다(이슈 캐시도 낡는다). 이미 바뀐 건(409)은 목록을 갱신한다. */
export function useUndoMailTodoComplete() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.undo,
    mutationFn: (id: number) => undoMailTodoComplete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      qc.invalidateQueries({ queryKey: issueKeys.all });
      toast.success('이슈를 다시 열었습니다');
    },
    onError: (e) => {
      handleApiError(e, '되돌리지 못했습니다');
      if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

/** 되돌리기를 보내는 중인 제안 id 집합 — 카드별 연타 방지. */
export function useUndoingMailTodoIds(): ReadonlySet<number> {
  const ids = useMutationState({
    filters: { mutationKey: mailTodoKeys.undo, status: 'pending' },
    select: (m) => m.state.variables as number,
  });
  return new Set(ids);
}

/** 「할 일 아님」 — 목록에서 빠지고 토스트로 알린다. */
export function useDismissMailTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: mailTodoKeys.dismiss,
    mutationFn: (id: number) => dismissMailTodo(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: mailTodoKeys.all });
      toast.success('할 일 아님으로 옮겼어요');
    },
    onError: (e) => {
      handleApiError(e, '할 일 아님으로 옮기지 못했어요');
      if (isStaleMailTodoError(e)) qc.invalidateQueries({ queryKey: mailTodoKeys.all });
    },
  });
}

export function useAcceptingMailTodoIds(): ReadonlySet<number> {
  // 「담기」를 보내는 중인 제안 id 집합(WP-2392 리뷰 후속) — 요청 중 대화상자를 닫고 같은 제안을 다시 열면 새 폼의 훅은 처음 상태라, 앞 요청이
  // 도는 것을 모르고 다시 담아 409 토스트가 성공 토스트 뒤에 붙었다. 대화상자 밖(뮤테이션 캐시)에서 읽어 다시 연 폼도 진행 중으로 보이게 한다.
  const ids = useMutationState({
    filters: { mutationKey: mailTodoKeys.accept, status: 'pending' },
    select: (m) => (m.state.variables as { id: number }).id,
  });
  return new Set(ids);
}

/**
 * 「할 일 아님」을 보내는 중인 제안 id 집합 — mutate() 에 넘긴 콜백은 마지막 호출에만 불려서(TanStack Query v5)
 * 여러 카드를 연달아 누르면 앞 카드의 진행 표시가 풀리지 않는다. 진행 중 mutation 상태에서 바로 읽는다.
 */
export function useDismissingMailTodoIds(): ReadonlySet<number> {
  const ids = useMutationState({
    filters: { mutationKey: mailTodoKeys.dismiss, status: 'pending' },
    select: (m) => m.state.variables as number,
  });
  return new Set(ids);
}
